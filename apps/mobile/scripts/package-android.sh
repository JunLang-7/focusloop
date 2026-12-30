#!/usr/bin/env bash
# Keep the signing key off CI. Produce an aligned release for local signing.
set -euo pipefail
cd "$(dirname "$0")/.."
export NODE_ENV=production
export EXPO_NO_TELEMETRY=1
tools="${ANDROID_HOME:?Set ANDROID_HOME to your Android SDK}/build-tools/37.0.0"
node_modules/.bin/expo prebuild --platform android --no-install

# The generated template signs Release with its public debug key. Temporarily remove only that line.
gradle_file=android/app/build.gradle
backup="$(mktemp)"
cp "$gradle_file" "$backup"
trap 'cp "$backup" "$gradle_file"; rm -f "$backup"' EXIT
node --input-type=commonjs <<'NODE'
const fs = require('node:fs');
const path = 'android/app/build.gradle';
const source = fs.readFileSync(path, 'utf8');
const release = /(\brelease\s*\{[^{}]*?)\bsigningConfig\s+signingConfigs\.debug\b/;
if (!release.test(source)) throw new Error('Check the release signing config in the Android template');
fs.writeFileSync(path, source.replace(release, '$1'));
NODE

(cd android && ./gradlew :app:assembleRelease --no-daemon --max-workers=3 \
  -Dorg.gradle.jvmargs="-Xmx4g -XX:MaxMetaspaceSize=1g -Dfile.encoding=UTF-8" \
  -PreactNativeArchitectures=arm64-v8a,armeabi-v7a,x86_64)
apk=android/app/build/outputs/apk/release/app-release-unsigned.apk
test -s "$apk"
unzip -tq "$apk"
unzip -Z1 "$apk" | grep -Fx 'assets/index.android.bundle'
"$tools/aapt" dump badging "$apk" | grep -E "^package: name='dev.focusloop.mobile'"
"$tools/zipalign" -c -P 16 4 "$apk"
mkdir -p dist
cp "$apk" dist/FocusLoop-unsigned.apk
shasum -a 256 dist/FocusLoop-unsigned.apk
