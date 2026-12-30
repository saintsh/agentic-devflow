import { referenceTarget } from "@client-agent-os/core-types";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  DeviceGrantSchema,
  type DeviceGrant,
  type DeviceObservation,
  type DeviceRound,
  type ReleaseDeviceRound,
  type DeviceTask,
} from "@client-agent-os/core-types";
import { buildTools } from "./reference-signing.js";
import { digest, sha256 } from "./manifest.js";

const exec = promisify(execFile);
const now = () => new Date().toISOString();
const app = referenceTarget.appId;
const activity = app + "/" + referenceTarget.androidActivity;
const cachePath = "code_cache/reference-hermes-debug/index.android.bundle";
type Step = Extract<DeviceObservation, { outcome: "blocked" }>["step"];
type Fence = () => Promise<void>;
type Command = (bin: string, args: string[]) => Promise<string>;
const command: Command = async (bin, args) => {
  // Child output may contain local paths or other apps. Persist only the fields below.
  const { PATH, HOME, USER, TMPDIR, DEVELOPER_DIR } = process.env;
  const { stdout } = await exec(bin, args, {
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 8 * 1024 * 1024,
    env: { PATH, HOME, USER, TMPDIR, DEVELOPER_DIR, LANG: "en_US.UTF-8" },
  });
  return stdout.trim();
};
function requireFact(ok: unknown): asserts ok {
  if (!ok) throw Error("设备事实缺失");
}

export function mappedHermesFile(maps: string, dir: string, inode: string) {
  const path = dir + "/" + cachePath;
  if (!/^\/data\/(?:user\/\d+|data)\/$/.test(dir.slice(0, -app.length)) || !dir.endsWith(app) || !/^[1-9]\d*$/.test(inode)) return false;
  const lines = maps.split("\n").filter((line) => line.includes("index.android.bundle"));
  return (
    lines.length > 0 &&
    lines.every((line) => {
      const fields = line.trim().split(/\s+/);
      return fields.length === 6 && fields[1]?.startsWith("r") && fields[4] === inode && fields[5] === path;
    })
  );
}

async function android(serial: string, dir: string, task: DeviceTask, run: Command, enter: (s: Step) => Promise<void>) {
  const adb = (...args: string[]) =>
    run(join(dirname(dirname(buildTools())), "platform-tools/adb"), ["-s", serial, ...args]);
  const shell = (...args: string[]) => adb("shell", ...args);
  const local = (...args: string[]) => shell("run-as", app, ...args);
  requireFact((await adb("get-devpath")).startsWith("usb:") && (await adb("get-serialno")) === serial);
  for (const prop of ["ro.boot.qemu", "ro.kernel.qemu"]) requireFact(["", "0"].includes(await shell("getprop", prop)));
  const osVersion = await shell("getprop", "ro.build.version.release");
  requireFact(osVersion && (await shell("getprop", "ro.product.cpu.abilist")).split(",").includes("arm64-v8a"));
  await enter("install");
  requireFact((await shell("pm", "list", "packages", "-u", app)) === "");
  await enter("install");
  requireFact(/^Success$/m.test(await adb("install", "-R", join(dir, "android.apk"))));
  const path = (await shell("pm", "path", app)).match(/^package:(\/data\/app\/[\w~+=./-]+\/base\.apk)$/)?.[1];
  requireFact(path);
  const installedSha256 = (await shell("sha256sum", path)).split(/\s+/)[0]!;
  const pkg = await shell("dumpsys", "package", app);
  const appId = pkg.match(/Package \[([\w.]+)\]/)?.[1];
  const buildId = pkg.match(/\bversionCode=(\d+)/)?.[1];
  requireFact(appId === task.appId && buildId === task.buildId && installedSha256 === task.installedSha256);
  const installedAt = now();
  await enter("launch");
  const result = await shell("am", "start", "-W", "-n", activity);
  requireFact(/^Status: ok$/m.test(result) && /^LaunchState: COLD$/m.test(result));
  const launchPid = Number(await shell("pidof", app));
  requireFact(Number.isSafeInteger(launchPid) && launchPid > 0);
  const instance = async () =>
    (await local("cat", "/proc/" + launchPid + "/stat")).split(") ").at(-1)?.split(/\s+/)[19];
  const token = await instance(),
    launchedAt = now();
  requireFact(token);
  await enter("runtime");
  const data = await local("pwd");
  await delay(3500);
  await enter("runtime");
  const inode = await local("stat", "-c", "%i", cachePath);
  const mapped = async () => mappedHermesFile(await local("cat", "/proc/" + launchPid + "/maps"), data, inode);
  requireFact(await mapped());
  const loadedBundleSha256 = (await local("sha256sum", cachePath)).split(/\s+/)[0]!;
  const observedAt = now();
  const foreground = (await shell("dumpsys", "activity", "activities"))
    .split("\n")
    .some((line) => /topResumedActivity|mResumedActivity/.test(line) && line.includes(activity));
  requireFact(
    (await local("stat", "-c", "%i", cachePath)) === inode && (await mapped()) && (await instance()) === token
  );
  const finalPid = Number(await shell("pidof", app));
  return {
    osVersion,
    appId,
    buildId,
    installedAt,
    launchedAt,
    observedAt,
    launchPid,
    finalPid,
    installedSha256,
    loadedBundleSha256,
    foreground,
    source: "android-hermes-file" as const,
  };
}

// Fixed diagnostic for Reference's development-signed app. Read the live RCTHost,
// not the URL provider (which would make a new Metro selection).
const expression = [
  "UIApplication *app = [UIApplication sharedApplication];",
  "NSBundle *b = [NSBundle mainBundle];",
  'NSURL *url = [(NSObject *)app.delegate valueForKeyPath:@"reactNativeFactory.rootViewFactory.reactHost.bundleManager.bundleURL"];',
  'NSURL *file = [b URLForResource:@"main" withExtension:@"jsbundle" subdirectory:@"EmbeddedRN"] ?: [b URLForResource:@"main" withExtension:@"jsbundle"];',
  "BOOL local = [url isFileURL] && [[url URLByResolvingSymlinksInPath] isEqual:[file URLByResolvingSymlinksInPath]];",
  'NSNumber *stage = [(NSObject *)app.delegate valueForKeyPath:@"window.rootViewController.view.surface.stage"];',
  'NSString *(^sum)(NSURL *) = ^NSString *(NSURL *f) { NSData *d = [NSData dataWithContentsOfURL:f]; if (!d.length || d.length > 134217728) return @""; unsigned char h[32]; CC_SHA256(d.bytes,(unsigned int)d.length,h); NSMutableString *s = [NSMutableString string]; for (int j=0;j<32;j++) [s appendFormat:@"%02x",h[j]]; return s; };',
  '[NSString stringWithFormat:@"AOS_RUN|%@|%@|%d|%d|%@|%@|%@",b.bundleIdentifier,[b objectForInfoDictionaryKey:@"CFBundleVersion"],(int)[[NSProcessInfo processInfo] processIdentifier],(int)(app.applicationState==0 && (stage.integerValue & 64)!=0),sum([b.bundleURL URLByAppendingPathComponent:@"_CodeSignature/CodeResources"]),sum(b.executableURL),local ? sum(url) : @"remote"]',
].join(" ");

export function parseReferenceRuntime(output: string) {
  const rows = [
    ...output.matchAll(
      /^AOS_RUN\|([\w.]+)\|(\d+)\|(\d+)\|([01])\|([a-f0-9]{64})\|([a-f0-9]{64})\|([a-f0-9]{64})\r?$/gm
    ),
  ];
  requireFact(rows.length === 1);
  const [, appId, buildId, pid, active, installedSha256, executableSha256, loadedBundleSha256] = rows[0]!;
  return {
    appId: appId!,
    buildId: buildId!,
    finalPid: Number(pid),
    foreground: active === "1",
    installedSha256: installedSha256!,
    executableSha256: executableSha256!,
    loadedBundleSha256: loadedBundleSha256!,
    source: "ios-rcthost-file" as const,
  };
}

async function ios(udid: string, dir: string, task: DeviceTask, run: Command, enter: (s: Step) => Promise<void>) {
  let seq = 0;
  const ctl = async (args: string[], tail: string[] = []) => {
    const out = join(dir, "device-" + ++seq + ".json");
    await run("/usr/bin/xcrun", [
      "devicectl",
      "device",
      ...args,
      "--device",
      udid,
      "--json-output",
      out,
      "--timeout",
      "90",
      ...tail,
    ]);
    const data = JSON.parse(readFileSync(out, "utf8"));
    requireFact(data.info?.outcome === "success" && data.result);
    return data.result;
  };
  const info = await ctl(["info", "details"]);
  const hw = info.hardwareProperties,
    properties = info.deviceProperties;
  requireFact(
    hw?.platform === "iOS" &&
      hw.reality === "physical" &&
      hw.udid === udid &&
      properties?.developerModeStatus === "enabled" &&
      properties.osVersionNumber
  );
  const osVersion: string = properties.osVersionNumber;
  const apps = async () => (await ctl(["info", "apps", "--bundle-id", app])).apps;
  await enter("install");
  const prior = await apps();
  requireFact(Array.isArray(prior) && !prior.length);
  await enter("install");
  const install = await ctl(["install", "app"], [join(dir, "Payload/" + referenceTarget.iosProduct + ".app")]);
  requireFact(install.installedApplications?.some((item: { bundleID: string }) => item.bundleID === app));
  const installed = await apps();
  requireFact(
    installed?.length === 1 &&
      installed[0].bundleIdentifier === app &&
      installed[0].builtByDeveloper === true &&
      String(installed[0].bundleVersion) === task.buildId
  );
  const installedAt = now();
  await enter("launch");
  const launch = await ctl(["process", "launch"], ["--", app, "-reference.rn.debug_prefer_metro", "NO"]);
  const launchPid = Number(launch.process?.processIdentifier ?? launch.launchedApplication?.processIdentifier);
  requireFact(Number.isSafeInteger(launchPid) && launchPid > 0);
  const launchedAt = now();
  await enter("runtime");
  await delay(5000);
  await enter("runtime");
  const output = await run("/usr/bin/xcrun", [
    "lldb",
    "--no-lldbinit",
    "--batch",
    "-o",
    "device select " + udid,
    "-o",
    "device process attach -p " + launchPid,
    "-o",
    "thread select 1",
    "-o",
    "expression -l objc++ -- @import UIKit; @import CommonCrypto;",
    "-o",
    "expression -l objc++ -O -- " + expression,
    "-o",
    "process detach",
  ]);
  const runtime = parseReferenceRuntime(output);
  const observedAt = now();
  requireFact(
    runtime.buildId === String(installed[0].bundleVersion) && runtime.appId === installed[0].bundleIdentifier
  );
  const processes = (await ctl(["info", "processes"])).runningProcesses;
  requireFact(processes?.some((p: { processIdentifier: number }) => p.processIdentifier === launchPid));
  return { osVersion, installedAt, launchedAt, observedAt, launchPid, ...runtime };
}

export async function observeReference(
  round: DeviceRound | ReleaseDeviceRound,
  task: DeviceTask,
  grant: DeviceGrant,
  dir: string,
  fence: Fence,
  run = command
): Promise<DeviceObservation> {
  DeviceGrantSchema.parse(grant);
  const { platform, taskId } = task,
    serial = grant[platform];
  const meta = {
    platform,
    taskId,
    deviceAttemptId: round.deviceAttemptId,
    roundHash: digest(round),
    target: "device" as const,
    deviceHash: sha256(serial),
    startedAt: now(),
  };
  if (
    Date.parse(grant.expiresAt) <= Date.now() ||
    !round.tasks.some((t) => digest(t) === digest(task)) ||
    round.execution.mode !== "physical" ||
    round.execution.targets[platform] !== meta.deviceHash ||
    grant.deviceAttemptId !== round.deviceAttemptId ||
    grant.roundHash !== meta.roundHash ||
    task.appId !== app
  )
    throw Error("设备执行范围不匹配");
  let step: Step = "target";
  const enter = async (next: Step) => {
    step = next;
    await fence();
  };
  await fence();
  try {
    const result = await (platform === "android" ? android : ios)(serial, dir, task, run, enter);
    return { ...meta, ...result, outcome: "observed", endedAt: now() };
  } catch {
    return { ...meta, outcome: "blocked", step, endedAt: now() };
  }
}
