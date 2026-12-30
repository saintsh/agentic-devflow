#!/usr/bin/env bash
set -euo pipefail

# Compiles the native SwiftUI iOS Shell against KMP ShowcaseShared.framework (statically linked),
# installs & launches it on the booted iOS Simulator, and captures a real PNG screenshot!
ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
APP_BUNDLE="${1:-$ROOT_DIR/iosApp/build/ShowcaseCheckout.app}"
SHOT_OUT="${2:-$ROOT_DIR/iosApp/build/ios-simulator-live.png}"
mkdir -p "$(dirname "$APP_BUNDLE")" "$(dirname "$SHOT_OUT")"

cd "$ROOT_DIR"

# 1. Link KMP Kotlin/Native static framework for Apple Silicon iOS Simulator
./gradlew :shared:linkDebugFrameworkIosSimulatorArm64 -PenableIosTargets=true --console=plain

FW_DIR="$ROOT_DIR/shared/build/bin/iosSimulatorArm64/debugFramework"
SDK_PATH="$(xcrun --sdk iphonesimulator --show-sdk-path)"

# 2. Build runnable ShowcaseCheckout.app bundle via swiftc (ShowcaseShared is statically linked into binary)
rm -rf "$APP_BUNDLE"
mkdir -p "$APP_BUNDLE"
cp "$ROOT_DIR/iosApp/Info.plist" "$APP_BUNDLE/Info.plist"

xcrun --sdk iphonesimulator swiftc \
  -sdk "$SDK_PATH" \
  -target arm64-apple-ios16.0-simulator \
  -F "$FW_DIR" \
  -framework ShowcaseShared \
  -framework SwiftUI \
  -framework UIKit \
  -framework Foundation \
  -parse-as-library \
  "$ROOT_DIR/iosApp/Sources/ShowcaseApp.swift" \
  -o "$APP_BUNDLE/ShowcaseCheckout"

codesign --force --sign - "$APP_BUNDLE"
echo "[ios-sim] Built runnable SwiftUI + KMP app bundle -> $APP_BUNDLE"

# 3. Install, launch, and capture real simulator screenshot if a simulator is booted
if xcrun simctl list devices booted | grep -q "(Booted)"; then
  xcrun simctl install booted "$APP_BUNDLE"
  xcrun simctl terminate booted org.example.devflow.checkout >/dev/null 2>&1 || true
  xcrun simctl launch booted org.example.devflow.checkout
  sleep 2.5
  xcrun simctl io booted screenshot "$SHOT_OUT"
  echo "[ios-sim] Launched org.example.devflow.checkout and captured screenshot -> $SHOT_OUT"
else
  echo "[ios-sim] No booted iOS simulator found; skipped live install/screenshot."
fi
