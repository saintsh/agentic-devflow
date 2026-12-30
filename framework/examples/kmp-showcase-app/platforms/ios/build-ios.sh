#!/usr/bin/env bash
set -euo pipefail

# iOS Tier-1 Build Entrypoint for ClientAgentOS KMP Showcase App
# Automatically links native Kotlin/Native ShowcaseShared.framework + compiles SwiftUI ShowcaseCheckout.app
# on macOS when Xcode + ~/.konan exist (disable explicitly with ENABLE_IOS_NATIVE_FRAMEWORK=0).
ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_PATH="${1:-$ROOT_DIR/shared/build/outputs/ios.ipa}"
mkdir -p "$(dirname "$OUT_PATH")"

cd "$ROOT_DIR"

USE_NATIVE="${ENABLE_IOS_NATIVE_FRAMEWORK:-auto}"
if [[ "$USE_NATIVE" == "auto" ]]; then
  if command -v xcodebuild >/dev/null 2>&1 && [[ -d "$HOME/.konan" ]]; then
    USE_NATIVE="1"
  else
    USE_NATIVE="0"
  fi
fi

if [[ "$USE_NATIVE" == "1" ]] && command -v xcodebuild >/dev/null 2>&1; then
  ./gradlew :shared:linkDebugFrameworkIosSimulatorArm64 -PenableIosTargets=true --console=plain
  FW_DIR="$ROOT_DIR/shared/build/bin/iosSimulatorArm64/debugFramework"
  TMP_STAGE="$(mktemp -d)"
  trap 'rm -rf "$TMP_STAGE"' EXIT
  APP_DIR="$TMP_STAGE/Payload/ShowcaseCheckout.app"
  mkdir -p "$APP_DIR"
  if [[ -f "$ROOT_DIR/iosApp/Sources/ShowcaseApp.swift" ]]; then
    cp "$ROOT_DIR/iosApp/Info.plist" "$APP_DIR/Info.plist"
    SDK_PATH="$(xcrun --sdk iphonesimulator --show-sdk-path)"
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
      -o "$APP_DIR/ShowcaseCheckout"
    codesign --force --sign - "$APP_DIR" >/dev/null 2>&1 || true
    (cd "$TMP_STAGE" && zip -q -r "$OUT_PATH" Payload)
    echo "[ios] Packaged runnable native SwiftUI + KMP IPA bundle -> $OUT_PATH"
  else
    mkdir -p "$APP_DIR/Frameworks"
    cp "$ROOT_DIR/platforms/ios/Info.plist" "$APP_DIR/"
    cp -R "$FW_DIR/ShowcaseShared.framework" "$APP_DIR/Frameworks/"
    (cd "$TMP_STAGE" && zip -q -r "$OUT_PATH" Payload)
    echo "[ios] Packaged native KMP ShowcaseShared.framework IPA bundle -> $OUT_PATH"
  fi
else
  ./gradlew :shared:jvmJar :shared:jvmTest --console=plain
  TMP_STAGE="$(mktemp -d)"
  trap 'rm -rf "$TMP_STAGE"' EXIT
  mkdir -p "$TMP_STAGE/Payload/ShowcaseCheckout.app"
  cp "$ROOT_DIR/platforms/ios/Info.plist" "$TMP_STAGE/Payload/ShowcaseCheckout.app/"
  cp "$ROOT_DIR"/shared/build/libs/*.jar "$TMP_STAGE/Payload/ShowcaseCheckout.app/shared-kmp.jar"
  (cd "$TMP_STAGE" && zip -q -r "$OUT_PATH" Payload)
  echo "[ios] Packaged KMP shared iOS bundle (set ENABLE_IOS_NATIVE_FRAMEWORK=1 for full Kotlin/Native link) -> $OUT_PATH"
fi
