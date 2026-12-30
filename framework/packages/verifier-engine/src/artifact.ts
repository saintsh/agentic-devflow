import { unzipSync } from "fflate";
import type { PlatformTarget } from "@client-agent-os/core-types";

export const extension = { android: "apk", ios: "ipa", harmonyos: "hap" } as const;
export const nativeKind = { android: "android-apk", ios: "ios-device", harmonyos: "harmony-hap" } as const;
export type ArtifactKind = typeof nativeKind[PlatformTarget] | "ios-simulator" | "framework-only" | "shared-jar" | "unknown";
export const kindLabel: Record<ArtifactKind, string> = {
  "android-apk": "Android APK", "ios-device": "iOS 真机包", "ios-simulator": "iOS 模拟器 App",
  "framework-only": "仅 Framework", "shared-jar": "共享层 JAR", "harmony-hap": "HarmonyOS HAP", unknown: "无法识别产物",
};

function machoTarget(bytes: Buffer): ArtifactKind {
  // Thin arm64 Mach-O. CPU architecture alone cannot distinguish an Apple Silicon simulator.
  if (bytes.readUInt32LE(0) !== 0xfeedfacf || bytes.readUInt32LE(4) !== 0x100000c ||
      bytes.readUInt32LE(12) !== 2) return "unknown";
  let offset = 32;
  for (let n = bytes.readUInt32LE(16); n > 0; n--) {
    const cmd = bytes.readUInt32LE(offset);
    const length = bytes.readUInt32LE(offset + 4);
    if (length < 8 || offset + length > bytes.length) return "unknown";
    if (cmd === 0x32 && length >= 24) {
      const platform = bytes.readUInt32LE(offset + 8);
      return platform === 7 ? "ios-simulator" : platform === 2 ? "ios-device" : "unknown";
    }
    offset += length;
  }
  return "unknown";
}

// Byte-level structural classification only. Signing, app identity and install/launch evidence
// are independently required from the pinned platform verifier.
export function inspectArtifact(bytes: Buffer): ArtifactKind {
  try {
    const names = new Set<string>();
    let size = 0;
    const files = unzipSync(bytes, { filter: file => {
      if (names.has(file.name)) throw new Error("重复的压缩包条目");
      names.add(file.name);
      if (!/^(AndroidManifest\.xml|classes\.dex|module\.json|ets\/modules\.abc|Payload\/[^/]+\.app\/[^/]+)$/.test(file.name)) return false;
      // Debug apps can ship a large *.debug.dylib before their small launch stub.
      // An asset or dynamic library is never the host executable.
      if (file.name.startsWith("Payload/") && /\.(?:dylib|car|bundle|jsbundle|png|ttf|otf|storyboardc)$/i.test(file.name)) return false;
      size += file.originalSize;
      if (size > 192 * 1024 * 1024) throw new Error("产物超出结构检查范围");
      return true;
    } });
    const apps = [...names].filter(n => /^Payload\/[^/]+\.app\/Info\.plist$/.test(n));
    const dex = files["classes.dex"];
    const manifest = files["AndroidManifest.xml"];
    if ([!!apps.length, !!dex, !!files["ets/modules.abc"]].filter(Boolean).length > 1) return "unknown";
    if (manifest && dex && dex.length >= 112 && manifest.length >= 8 &&
        /^dex\n\d{3}\x00$/.test(Buffer.from(dex.subarray(0, 8)).toString("latin1")) &&
        Buffer.from(manifest).readUInt32LE() === 0x80003) return "android-apk";
    if (apps.length === 1) {
      const dir = apps[0]!.slice(0, -"Info.plist".length);
      const binary = Object.entries(files).find(([key, data]) => key.startsWith(dir) &&
        data.length >= 32 && Buffer.from(data.subarray(0, 4)).readUInt32LE() === 0xfeedfacf &&
        Buffer.from(data.subarray(12,16)).readUInt32LE() === 2);
      if (binary) return machoTarget(Buffer.from(binary[1]));
      if ([...names].some(n => n.startsWith(dir + "Frameworks/") && n.includes(".framework/"))) return "framework-only";
    }
    const abc = files["ets/modules.abc"];
    if (abc && Buffer.from(abc.subarray(0, 5)).toString() === "PANDA" && files["module.json"] &&
        JSON.parse(Buffer.from(files["module.json"]).toString()).module?.name) return "harmony-hap";
    if ([...names].some(n => /(^|\/)shared-kmp\.jar$|\.class$/.test(n))) return "shared-jar";
  } catch { /* A corrupt archive cannot establish the target. */ }
  return "unknown";
}

// Reference looks for EmbeddedRN first, then the root resource. Reject ambiguous archives.
export function embeddedBundle(bytes: Buffer, platform: PlatformTarget, size: number) {
  if (platform === "harmonyos" || size > 128 * 1024 * 1024) throw Error("不支持该内置包");
  const apps: string[] = [];
  const paths = new Set<string>();
  const files = unzipSync(bytes, { filter: entry => {
    if (/^Payload\/[^/]+\.app\/Info\.plist$/.test(entry.name)) apps.push(entry.name.slice(0, -"Info.plist".length));
    const match = platform === "android" ? entry.name === "assets/index.android.bundle" :
      /^Payload\/[^/]+\.app\/(?:EmbeddedRN\/)?main\.jsbundle$/.test(entry.name);
    if (!match) return false;
    if (paths.size || entry.originalSize !== size) throw Error("重复或尺寸错误的内置包");
    paths.add(entry.name);
    return true;
  } });
  const [path] = paths;
  if (!path || !files[path] || (platform === "ios" && (apps.length !== 1 || !path.startsWith(apps[0]!))))
    throw Error("未找到宿主内置包");
  return Buffer.from(files[path]);
}
