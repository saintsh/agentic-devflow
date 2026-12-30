import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { PlatformTarget } from "@client-agent-os/core-types";

const execFileAsync = promisify(execFile);

export interface ConnectedTargetDevice {
  platform: PlatformTarget;
  deviceId: string;
  name: string;
  osVersion: string;
  state: "booted" | "connected" | "available";
}

export interface Tier1TargetProbeReport {
  timestamp: string;
  hostPlatform: NodeJS.Platform;
  android: { adbReady: boolean; devices: ConnectedTargetDevice[] };
  ios: { simctlReady: boolean; simulators: ConnectedTargetDevice[] };
  harmonyos: {
    hvigorwReady: boolean;
    hdcReady: boolean;
    devices: ConnectedTargetDevice[];
  };
}

export async function probeTier1Targets(): Promise<Tier1TargetProbeReport> {
  const [android, ios, harmonyos] = await Promise.all([
    probeAndroidDevices(),
    probeIosSimulators(),
    probeHarmonyOsTargets(),
  ]);

  return {
    timestamp: new Date().toISOString(),
    hostPlatform: process.platform,
    android,
    ios,
    harmonyos,
  };
}

async function probeAndroidDevices(): Promise<{
  adbReady: boolean;
  devices: ConnectedTargetDevice[];
}> {
  try {
    const { stdout } = await execFileAsync("adb", ["devices", "-l"], {
      timeout: 4000,
    });
    const devices: ConnectedTargetDevice[] = [];
    for (const line of stdout.split(/\r?\n/).slice(1)) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.includes("device")) continue;
      const [id] = trimmed.split(/\s+/);
      const modelMatch = trimmed.match(/model:(\S+)/);
      if (id) {
        devices.push({
          platform: "android",
          deviceId: id,
          name: modelMatch?.[1] ?? id,
          osVersion: "Android",
          state: "connected",
        });
      }
    }
    return { adbReady: true, devices };
  } catch {
    return { adbReady: false, devices: [] };
  }
}

async function probeIosSimulators(): Promise<{
  simctlReady: boolean;
  simulators: ConnectedTargetDevice[];
}> {
  if (process.platform !== "darwin") {
    return { simctlReady: false, simulators: [] };
  }
  try {
    const { stdout } = await execFileAsync(
      "xcrun",
      ["simctl", "list", "devices", "available", "--json"],
      // CoreSimulator may take several seconds to start on a fresh macOS host.
      { timeout: 20_000, maxBuffer: 5 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout) as {
      devices?: Record<
        string,
        Array<{ udid: string; name: string; state: string; isAvailable?: boolean }>
      >;
    };
    const simulators: ConnectedTargetDevice[] = [];
    for (const [runtime, list] of Object.entries(parsed.devices ?? {})) {
      if (!runtime.includes("iOS")) continue;
      const osLabel = runtime
        .replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, "")
        .replace(/^([A-Za-z]+)-/, "$1 ")
        .replace(/-/g, ".");
      for (const dev of list) {
        if (dev.isAvailable === false) continue;
        simulators.push({
          platform: "ios",
          deviceId: dev.udid,
          name: dev.name,
          osVersion: osLabel,
          state: dev.state === "Booted" ? "booted" : "available",
        });
      }
    }
    return { simctlReady: true, simulators: simulators.slice(0, 12) };
  } catch {
    return { simctlReady: false, simulators: [] };
  }
}

async function probeHarmonyOsTargets(): Promise<{
  hvigorwReady: boolean;
  hdcReady: boolean;
  devices: ConnectedTargetDevice[];
}> {
  let hvigorwReady = false;
  let hdcReady = false;
  const devices: ConnectedTargetDevice[] = [];

  try {
    await execFileAsync("hvigorw", ["--version"], { timeout: 3000 });
    hvigorwReady = true;
  } catch {
    hvigorwReady = false;
  }

  try {
    const { stdout } = await execFileAsync("hdc", ["list", "targets"], {
      timeout: 3000,
    });
    hdcReady = true;
    for (const line of stdout.split(/\r?\n/)) {
      const id = line.trim();
      if (!id || id === "[Empty]") continue;
      devices.push({
        platform: "harmonyos",
        deviceId: id,
        name: `HarmonyOS Device (${id})`,
        osVersion: "HarmonyOS NEXT",
        state: "connected",
      });
    }
  } catch {
    hdcReady = false;
  }

  return { hvigorwReady, hdcReady, devices };
}
