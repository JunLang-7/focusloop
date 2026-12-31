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
adb shell am start -W -S -n "$app/dev.focusloop.mobile.MainActivity"
sleep 12
adb shell dumpsys window | grep -E 'mCurrentFocus|mFocusedApp' | head -5 || true
adb logcat -b crash -d | tail -35
adb exec-out screencap -p > smoke/start.png
# The live one-second timer prevents UIAutomator from reaching idle.
# Use the observed first chip position in the fixed Pixel 5 profile.
adb shell pidof "$app" || { adb logcat -b crash -d | tail -45; exit 1; }
adb shell wm size | grep -F '1080x2340'
adb shell input tap 154 1162
sleep 2
adb shell dumpsys alarm | grep -E 'dev.focusloop.mobile.debug' | head -15 || true
adb exec-out screencap -p > smoke/one-minute.png
adb shell input keyevent KEYCODE_HOME
adb shell input keyevent KEYCODE_SLEEP
adb shell dumpsys power | grep 'mWakefulness=' || true
sleep 63
adb shell dumpsys notification --noredact > "$RUNNER_TEMP/notify.txt"
grep -E 'NotificationRecord.*pkg=dev.focusloop.mobile.debug|该开始了|放下手机' "$RUNNER_TEMP/notify.txt" | head -10 || true
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
adb shell cmd statusbar expand-notifications
sleep 1
adb exec-out screencap -p > smoke/notifications.png
adb shell cmd statusbar collapse
adb shell am start -W -n "$app/dev.focusloop.mobile.MainActivity"
sleep 3
adb exec-out screencap -p > smoke/overdue-normal.png
adb shell input tap 540 1380
sleep 2
adb exec-out screencap -p > smoke/focus.png
adb shell dumpsys notification --noredact | grep -E 'NotificationRecord.*pkg=dev.focusloop.mobile.debug' | head -6 || true
adb shell input tap 540 1090
sleep 1
adb exec-out screencap -p > smoke/closed.png
adb shell am force-stop "$app"
adb shell settings put system font_scale 1.5
adb shell wm size 900x1600
adb shell am start -W -n "$app/dev.focusloop.mobile.MainActivity"
sleep 5
adb exec-out screencap -p > smoke/overdue.png
adb shell pidof "$app"
adb shell pm revoke "$app" android.permission.POST_NOTIFICATIONS
adb shell pm set-permission-flags "$app" android.permission.POST_NOTIFICATIONS user-set user-fixed
adb shell cmd appops set "$app" SCHEDULE_EXACT_ALARM deny
adb shell am start -W -S -n "$app/dev.focusloop.mobile.MainActivity"
sleep 6
adb exec-out screencap -p > smoke/permission.png
adb shell input swipe 400 1340 400 300 600
sleep 1
adb exec-out screencap -p > smoke/permission-scroll.png
adb shell pidof "$app"
grep -q 'NotificationRecord.*pkg=dev.focusloop.mobile.debug' "$RUNNER_TEMP/notify.txt" || { echo 'No posted reminder found'; exit 1; }
