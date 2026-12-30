#!/usr/bin/env bash
# Run on a clean runner. Keep each downloaded artifact in its own directory.
set -euo pipefail
case "$GITHUB_EVENT_NAME:$GITHUB_REF" in
  push:refs/tags/v*) apk=FocusLoop-Android.apk ;;
  workflow_dispatch:*) apk=FocusLoop-Android-rehearsal.apk ;;
  *) echo "Unexpected release event or ref" >&2; exit 1 ;;
esac

mkdir dist
for arch in x64 arm64; do
  cp "artefacts/windows-installers/FocusLoop-Setup-$arch.exe" dist/
  cp "artefacts/macos-installers/FocusLoop-Setup-$arch.dmg" dist/
done
cp artefacts/extension-zip/focusloop-extension.zip dist/
cp "artefacts/signed-android/$apk" dist/
cp artefacts/mobile-ios/FocusLoop-unsigned.ipa dist/FocusLoop-iOS-unsigned.ipa

cd dist
for asset in *; do
  if [[ ! -s "$asset" ]]; then
    echo "Empty release asset: $asset" >&2
    exit 1
  fi
done
# Only the final, renamed downloads enter the manifest.
sha256sum * > SHA256SUMS.txt
sha256sum -c SHA256SUMS.txt
