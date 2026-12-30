#!/usr/bin/env bash
set -euo pipefail

# Android Tier-1 Build Entrypoint for ClientAgentOS KMP Showcase App
# Builds real native debug APK via AGP when ANDROID_HOME + :androidApp exist.
ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_PATH="${1:-$ROOT_DIR/shared/build/outputs/android.apk}"
mkdir -p "$(dirname "$OUT_PATH")"

cd "$ROOT_DIR"

if [[ -n "${ANDROID_HOME:-}" && -d "${ANDROID_HOME}/platforms/android-35" && -f "$ROOT_DIR/androidApp/build.gradle.kts" ]]; then
  ./gradlew :androidApp:assembleDebug -PenableAndroidApp=true --console=plain
  cp "$ROOT_DIR/androidApp/build/outputs/apk/debug/androidApp-debug.apk" "$OUT_PATH"
  echo "[android] Built native debug APK -> $OUT_PATH"
else
  ./gradlew :shared:jvmJar :shared:jvmTest --console=plain
  TMP_STAGE="$(mktemp -d)"
  trap 'rm -rf "$TMP_STAGE"' EXIT
  cp "$ROOT_DIR/platforms/android/AndroidManifest.xml" "$TMP_STAGE/"
  cp "$ROOT_DIR"/shared/build/libs/*.jar "$TMP_STAGE/shared-kmp.jar"
  (cd "$TMP_STAGE" && zip -q -r "$OUT_PATH" .)
  echo "[android] Packaged KMP shared Android bundle (ANDROID_HOME/androidApp not attached) -> $OUT_PATH"
fi
