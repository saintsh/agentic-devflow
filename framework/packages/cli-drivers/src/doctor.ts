import type { AgenticConfig } from "@client-agent-os/core-types";
import { probeBinary } from "./base-driver.js";
import { createDriverRegistry } from "./triad-router.js";
import type { DriverProbeResult } from "./types.js";

export interface ToolchainProbeItem {
  name: string;
  category: "core" | "android" | "ios" | "harmonyos" | "e2e";
  installed: boolean;
  binaryPath?: string;
  version?: string;
}

export interface DoctorReport {
  timestamp: string;
  cliDrivers: DriverProbeResult[];
  toolchains: ToolchainProbeItem[];
}

const TOOLCHAIN_PROBES: Array<{
  name: string;
  command: string;
  versionArgs: string[];
  category: ToolchainProbeItem["category"];
}> = [
  { name: "git", command: "git", versionArgs: ["--version"], category: "core" },
  { name: "node", command: "node", versionArgs: ["-v"], category: "core" },
  { name: "pnpm", command: "pnpm", versionArgs: ["-v"], category: "core" },
  { name: "java", command: "java", versionArgs: ["-version"], category: "core" },
  { name: "docker", command: "docker", versionArgs: ["--version"], category: "core" },
  { name: "adb", command: "adb", versionArgs: ["version"], category: "android" },
  { name: "xcodebuild", command: "xcodebuild", versionArgs: ["-version"], category: "ios" },
  { name: "xcrun", command: "xcrun", versionArgs: ["--version"], category: "ios" },
  { name: "hvigorw", command: "hvigorw", versionArgs: ["--version"], category: "harmonyos" },
  { name: "hdc", command: "hdc", versionArgs: ["-v"], category: "harmonyos" },
  { name: "maestro", command: "maestro", versionArgs: ["--version"], category: "e2e" },
];

export async function runEnvironmentDoctor(
  config: AgenticConfig,
): Promise<DoctorReport> {
  const registry = createDriverRegistry(config);
  const cliIds = ["agy-cli", "gemini-cli", "codex-cli", "claude-code", "cursor-agent"] as const;

  const [cliDrivers, toolchains] = await Promise.all([
    Promise.all(
      cliIds.map(async (id) => {
        const driver = registry[id]!;
        return driver.probe();
      }),
    ),
    Promise.all(
      TOOLCHAIN_PROBES.map(async (item): Promise<ToolchainProbeItem> => {
        const probed = await probeBinary(item.command, item.versionArgs);
        return {
          name: item.name,
          category: item.category,
          installed: probed.installed,
          binaryPath: probed.binaryPath,
          version: probed.version,
        };
      }),
    ),
  ]);

  return {
    timestamp: new Date().toISOString(),
    cliDrivers,
    toolchains,
  };
}
