#!/usr/bin/env bash
# Build device code with its JS bundle embedded. No Apple account is needed until signing.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
work="$(mktemp -d "${TMPDIR:-/tmp}/focusloop-ios.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
export NODE_ENV=production
export EXPO_NO_TELEMETRY=1
export COCOAPODS_DISABLE_STATS=true
xcodebuild -version
node_modules/.bin/expo prebuild --platform ios --no-install
(cd ios && pod install)

xcodebuild -quiet -workspace ios/FocusLoop.xcworkspace -scheme FocusLoop \
  -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' \
  -derivedDataPath "$work/derived" CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
  COMPILER_INDEX_STORE_ENABLE=NO build

app="$work/derived/Build/Products/Release-iphoneos/FocusLoop.app"
test -s "$app/main.jsbundle"
test "$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")" = dev.focusloop.mobile
test "$(plutil -extract DTPlatformName raw "$app/Info.plist")" = iphoneos
lipo -verify_arch arm64 "$app/FocusLoop"
test ! -e "$app/embedded.mobileprovision"

mkdir -p "$work/Payload" "$root/dist"
ditto "$app" "$work/Payload/FocusLoop.app"
ditto -c -k --norsrc --keepParent "$work/Payload" "$work/FocusLoop-unsigned.ipa"
unzip -tq "$work/FocusLoop-unsigned.ipa"
mv "$work/FocusLoop-unsigned.ipa" "$root/dist/"
shasum -a 256 "$root/dist/FocusLoop-unsigned.ipa"
