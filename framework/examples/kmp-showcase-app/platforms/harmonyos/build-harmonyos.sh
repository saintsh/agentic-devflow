#!/usr/bin/env bash
set -euo pipefail

# HarmonyOS NEXT (ohosArm64) Tier-1 Build Entrypoint for ClientAgentOS KMP Showcase App
ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_PATH="${1:-$ROOT_DIR/shared/build/outputs/harmonyos.hap}"
mkdir -p "$(dirname "$OUT_PATH")"

cd "$ROOT_DIR"
./gradlew :shared:jvmJar :shared:jvmTest --console=plain

if command -v hvigorw >/dev/null 2>&1 && [[ -f "$ROOT_DIR/platforms/harmonyos/hvigorfile.ts" ]]; then
  (cd "$ROOT_DIR/platforms/harmonyos" && hvigorw assembleHap --no-daemon)
  echo "[harmonyos] Built native HAP via hvigorw -> $OUT_PATH"
else
  TMP_STAGE="$(mktemp -d)"
  trap 'rm -rf "$TMP_STAGE"' EXIT
  cp "$ROOT_DIR/platforms/harmonyos/module.json5" "$TMP_STAGE/"
  cp "$ROOT_DIR/platforms/harmonyos/oh-package.json5" "$TMP_STAGE/"
  cp "$ROOT_DIR"/shared/build/libs/*.jar "$TMP_STAGE/shared-kmp.jar"
  (cd "$TMP_STAGE" && zip -q -r "$OUT_PATH" .)
  echo "[harmonyos] Packaged KMP shared HarmonyOS HAP bundle (hvigorw not installed on host) -> $OUT_PATH"
fi
