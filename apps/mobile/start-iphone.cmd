@echo off
setlocal
cd /d "%~dp0"
echo Start only on a trusted private network shared with your iPhone.
echo Scan the terminal QR with the iPhone camera. Press Ctrl+C to stop.
choice /M "Start FocusLoop for Expo Go on this network"
if errorlevel 2 exit /b 0
set EXPO_NO_TELEMETRY=1
call node_modules\.bin\expo.cmd start --go --lan
if errorlevel 1 pause
