#!/usr/bin/env bash
# An offline, debuggable install alongside the regular app. Never uses release credentials.
set -euo pipefail
cd "$(dirname "$0")/.."
export NODE_ENV=production EXPO_NO_TELEMETRY=1 EXPO_NO_DOTENV=1
tools="${ANDROID_HOME:?Set ANDROID_HOME to your Android SDK}/build-tools/37.0.0"
abi="${1:-arm64-v8a}"
case "$abi" in arm64-v8a|x86_64) ;; *) echo "Expected arm64-v8a or x86_64" >&2; exit 1 ;; esac
node_modules/.bin/expo prebuild --platform android --no-install

# Patch only generated files, and restore them even if the native build fails.
work="$(mktemp -d)"
files=(android/app/build.gradle
  android/app/src/main/java/dev/focusloop/mobile/MainApplication.kt
  android/app/src/main/res/values/strings.xml
  android/app/src/debug/AndroidManifest.xml)
restore() {
  for path in "${files[@]}"; do
    if [[ -f "$work/${path##*/}" ]]; then cp "$work/${path##*/}" "$path"; fi
  done
  rm -rf "$work"
}
trap restore EXIT
cp "${files[@]}" "$work/"
node --input-type=module - "${files[@]}" <<'NODE'
import { readFileSync,writeFileSync } from 'node:fs';
import { standaloneFiles } from './scripts/standalone-debug.mjs';
const paths = process.argv.slice(2);
const keys = ['gradle', 'application', 'strings', 'manifest'];
const next = standaloneFiles(Object.fromEntries(keys.map((key,i) => [key,readFileSync(paths[i],'utf8')])));
keys.forEach((key,i) => writeFileSync(paths[i],next[key]));
NODE

(cd android && ./gradlew :app:assembleDebug --no-daemon --max-workers=3 \
  -Dorg.gradle.jvmargs="-Xmx4g -XX:MaxMetaspaceSize=1g -Dfile.encoding=UTF-8" \
  -PreactNativeArchitectures="$abi")
apk=android/app/build/outputs/apk/debug/app-debug.apk
unzip -tq "$apk"
unzip -Z1 "$apk" | grep -Fx 'assets/index.android.bundle'
unzip -Z1 "$apk" | grep -Fx "lib/$abi/libreactnative.so"
"$tools/aapt" dump badging "$apk" > "$work/badging"
grep -F "package: name='dev.focusloop.mobile.debug'" "$work/badging"
grep -F "application-label:'FocusLoop Debug'" "$work/badging"
grep -F 'application-debuggable' "$work/badging"
"$tools/apksigner" verify --verbose "$apk"
"$tools/zipalign" -c -P 16 4 "$apk"
mkdir -p dist
out="dist/FocusLoop-debug-$abi.apk"
cp "$apk" "$out"
shasum -a 256 "$out"
