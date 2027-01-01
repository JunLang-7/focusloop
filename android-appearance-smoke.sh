#!/usr/bin/env bash
set -euo pipefail
export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
export ANDROID_USER_HOME="$HOME/.android"
export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
mkdir -p smoke "$ANDROID_AVD_HOME"
sdkmanager --install 'emulator' 'system-images;android-35;google_apis;x86_64'
echo no | avdmanager create avd -n fltest -k 'system-images;android-35;google_apis;x86_64' -d pixel_5 -p "$ANDROID_AVD_HOME/fltest.avd"
test -f "$ANDROID_AVD_HOME/fltest.avd/config.ini"
printf 'avd.ini.encoding=UTF-8\npath=%s/fltest.avd\ntarget=android-35\n' "$ANDROID_AVD_HOME" > "$ANDROID_AVD_HOME/fltest.ini"
emulator -list-avds
if [[ ! -w /dev/kvm ]]; then sudo setfacl -m u:"$(id -un)":rw /dev/kvm; fi
emulator -avd fltest -no-window -no-boot-anim -no-snapshot -noaudio -gpu swiftshader -cores 2 -memory 2800 > "$RUNNER_TEMP/emulator.log" 2>&1 &
pid=$!
trap 'adb emu kill || true' EXIT
for i in $(seq 1 100); do
  if ! kill -0 "$pid"; then tail -35 "$RUNNER_TEMP/emulator.log"; exit 1; fi
  if [[ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]]; then break; fi
  sleep 3
done
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
app=dev.focusloop.mobile.debug
adb install -g apps/mobile/dist/FocusLoop-debug-x86_64.apk
adb shell cmd appops set "$app" SCHEDULE_EXACT_ALARM allow
adb shell cmd connectivity airplane-mode enable
adb shell svc wifi disable
adb shell svc data disable
adb shell settings get global airplane_mode_on
adb shell wm size | grep -F 1080x2340
component="$app/dev.focusloop.mobile.MainActivity"
capture() {
  adb exec-out screencap -p > "smoke/$1.png"
}
assert_background() {
  capture "$1"
  node - "smoke/$1.png" "$2" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const modules = path.resolve('node_modules/.pnpm');
const png = fs.readdirSync(modules).find(name => name.startsWith('pngjs@'));
const { PNG } = require(path.join(modules, png, 'node_modules/pngjs'));
const [file, expected] = process.argv.slice(2);
const image = PNG.sync.read(fs.readFileSync(file));
const offset = (Math.floor(image.height / 2) * image.width + 10) * 4;
const actual = Buffer.from(image.data.subarray(offset, offset + 3)).toString('hex');
console.log(path.basename(file), actual);
if (actual !== expected) throw Error(`Expected ${expected}, received ${actual}`);
JS
}
open_appearance() {
  adb shell input tap 968 200
  sleep 1
  capture appearance-menu
}
choose_theme() {
  adb shell uiautomator dump --compressed /sdcard/fl-appearance.xml
  adb exec-out cat /sdcard/fl-appearance.xml > "$RUNNER_TEMP/fl-appearance.xml"
  python3 - "$RUNNER_TEMP/fl-appearance.xml" "$1" <<'PY'
from xml.etree import ElementTree
import re, subprocess, sys
root = ElementTree.parse(sys.argv[1]).getroot()
node = next(n for n in root.iter("node") if n.get("text") == sys.argv[2])
a,b,c,d=map(int,re.findall(r"[0-9]+",node.get("bounds")))
subprocess.run(["adb","shell","input","tap",str((a+c)//2),str((b+d)//2)],check=True)
PY
  sleep 1
  adb shell input keyevent KEYCODE_BACK
  sleep 2
}
adb shell cmd uimode night no
adb shell am start -W -S -n "$component" > "$RUNNER_TEMP/fl-start.log" &
start_pid=$!
sleep 0.75
capture splash
wait "$start_pid"
cat "$RUNNER_TEMP/fl-start.log"
sleep 8
assert_background system-light f5f7fc
open_appearance
choose_theme '夜间模式'
assert_background manual-dark 10141c
adb shell am start -W -S -n "$component"
sleep 8
assert_background restored-dark 10141c
adb shell cmd uimode night yes
sleep 4
open_appearance
choose_theme '日间模式'
assert_background manual-light f5f7fc
open_appearance
choose_theme '跟随系统'
assert_background system-dark 10141c
adb shell cmd uimode night no
sleep 4
assert_background system-light-again f5f7fc
adb logcat -b crash -d | tail -35
