#!/usr/bin/env bash
# The Android app, tried on a pretend phone: its hands turned on, a real tap by name in the phone's own Settings, the X
set -u
O="$1"; mkdir -p "$O"
adb install -r -g "$2" || exit 1
adb logcat -G 8M; adb logcat -c
adb shell appops set dev.pages.celestin ACCESS_RESTRICTED_SETTINGS allow || true
for i in $(seq 1 20); do adb shell ping -c 1 -W 2 celestin.pages.dev > /dev/null 2>&1 && break; sleep 2; done
adb shell am start -n dev.pages.celestin/.Main
sleep 12
adb exec-out screencap -p > "$O/android-page.png"
adb shell settings put secure enabled_accessibility_services dev.pages.celestin/.Hands
adb shell settings put secure accessibility_enabled 1
for i in $(seq 1 60); do
	sleep 2
	[ "$i" = 3 ] && adb exec-out screencap -p > "$O/android-1.png"
	[ "$i" = 7 ] && adb exec-out screencap -p > "$O/android-2.png"
	L=$(adb logcat -d -s CELESTIN-TEST:I)
	echo "$L" | grep -q "HANDS DONE" && echo "$L" | grep -q "PAGE DONE" && break
done
{ adb shell settings get secure enabled_accessibility_services; adb shell dumpsys accessibility | head -40; } > "$O/android-hands-log.txt"
adb logcat -d -s CELESTIN-TEST:I | sed 's/^.*CELESTIN-TEST: //' > "$O/android.txt"
adb logcat -d | grep -E "AndroidRuntime|Celestin|chromium.*(ERROR|CONSOLE)" | tail -60 | cut -c1-300 > "$O/android-log.txt"
cat "$O/android.txt"
grep -q "HANDS DONE" "$O/android.txt" && grep -q "PAGE DONE" "$O/android.txt" && ! grep -q "^FAIL" "$O/android.txt"
