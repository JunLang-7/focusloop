#!/usr/bin/env bash
# Use a separate runner from Gradle. Keep the private key out of the artifact directory.
set -euo pipefail
umask 077
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
store="$work/signing.p12"

case "$GITHUB_EVENT_NAME:$GITHUB_REF" in
  push:refs/tags/v*)
    if [[ -z "${ANDROID_KEYSTORE_BASE64:-}" || -z "${ANDROID_KEYSTORE_PASSWORD:-}" ]]; then
      echo 'Set ANDROID_KEYSTORE_BASE64 and ANDROID_KEYSTORE_PASSWORD in android-release' >&2
      exit 1
    fi
    alias="${ANDROID_KEY_ALIAS:-focusloop}"
    printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 --decode > "$store"
    unset ANDROID_KEYSTORE_BASE64
    apk=FocusLoop-Android.apk
    ;;
  workflow_dispatch:*)
    # Even dispatches on a tag must never use a release key.
    alias=rehearsal
    ANDROID_KEYSTORE_PASSWORD="$(openssl rand -hex 32)"
    export ANDROID_KEYSTORE_PASSWORD
    keytool -genkeypair -noprompt -keystore "$store" -storetype PKCS12 \
      -storepass:env ANDROID_KEYSTORE_PASSWORD -alias "$alias" \
      -keyalg RSA -keysize 3072 -validity 7 -dname 'CN=FocusLoop Rehearsal'
    apk=FocusLoop-Android-rehearsal.apk
    ;;
  *) echo "Unexpected signing event or ref" >&2; exit 1 ;;
esac

tools="$ANDROID_HOME/build-tools/37.0.0"
input=unsigned/FocusLoop-unsigned.apk
test -s "$input"
"$tools/apksigner" sign --ks "$store" --ks-type PKCS12 --ks-key-alias "$alias" \
  --ks-pass env:ANDROID_KEYSTORE_PASSWORD --v4-signing-enabled false \
  --out "$work/$apk" "$input"
unset ANDROID_KEYSTORE_PASSWORD
"$tools/apksigner" verify --verbose --print-certs "$work/$apk"
"$tools/zipalign" -c -P 16 4 "$work/$apk"
mkdir signed
mv "$work/$apk" signed/
