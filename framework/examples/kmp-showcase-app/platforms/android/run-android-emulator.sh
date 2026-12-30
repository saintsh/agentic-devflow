#!/usr/bin/env bash
set -euo pipefail

# Compiles real native Android Debug APK, installs & launches on a connected ADB device/emulator,
# and captures a real screen PNG via `adb exec-out screencap -p`.
ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
SHOT_OUT="${1:-$ROOT_DIR/androidApp/build/android-emulator-live.png}"
mkdir -p "$(dirname "$SHOT_OUT")"

cd "$ROOT_DIR"
./gradlew :androidApp:assembleDebug -PenableAndroidApp=true --console=plain
APK_PATH="$ROOT_DIR/androidApp/build/outputs/apk/debug/androidApp-debug.apk"

if [[ -n "${ANDROID_SERIAL:-}" ]] && command -v adb >/dev/null 2>&1 && adb devices | awk 'NR>1 && $2=="device"{found=1} END{exit !found}'; then
  adb install -r "$APK_PATH"
  adb shell am start -W -n org.example.devflow.checkout/.MainActivity
  sleep 2
  adb exec-out screencap -p > "$SHOT_OUT"
  echo "[android-sim] Installed & captured live Android screenshot -> $SHOT_OUT"
else
  echo "[android-sim] APK built at $APK_PATH; set ANDROID_SERIAL to select a connected test emulator."
fi
