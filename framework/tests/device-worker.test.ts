import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { digest, executeReferenceDevices, preflightReferenceDevices } from "@client-agent-os/verifier-engine";
import { checkGrant } from "../packages/verifier-engine/src/device-worker.js";
import { mappedHermesFile, observeReference, parseReferenceRuntime } from "../packages/verifier-engine/src/reference-device.js";
import { fixtureMachO } from "./acceptance-fixture.js";
import { grant, keys, serial, setup, trust } from "./device-fixture.js";

// No device utility, debugger, OS package verifier or real HTTP request is permitted in these tests.
const tools = vi.hoisted(() => ({ run: vi.fn(), inspectApk: vi.fn(), extractSignedIpa: vi.fn() }));
vi.mock("node:timers/promises", async (orig) => ({ ...(await orig<object>()), setTimeout: async () => {} }));
vi.mock("../packages/verifier-engine/src/reference-signing.js", () => ({
  ...tools,
  buildTools: () => "/fixture/build-tools/version",
}));
vi.mock("../packages/verifier-engine/src/reference-device.js", async (original) => {
  const real = await original<typeof import("../packages/verifier-engine/src/reference-device.js")>();
  return {
    ...real,
    observeReference: (...args: Parameters<typeof real.observeReference>) =>
      real.observeReference(args[0], args[1], args[2], args[3], args[4], tools.run),
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const dir = "/data/user/0/org.example.reference";
const cache = "code_cache/reference-hermes-debug/index.android.bundle";
const map = "010-020 r--p 0000 00:01 42 " + dir + "/" + cache;
function worker(physical = true) {
  const f = setup(physical ? undefined : null);
  const { reqId, store, config, scope, parent, current, ready } = f;
  const round = f.open(),
    { deviceAttemptId } = round;
  const selection = { ...scope, deviceAttemptId };
  const job = { base: new URL("http://127.0.0.1"), reqId, selection, config };
  const root = join(config.artifactsDir, "verification", scope.candidateId, "runs", deviceAttemptId);
  const target = grant(round);
  const remote = vi.fn(async (url: URL, opts: RequestInit) => {
    if (url.pathname.endsWith("/candidate")) return Response.json(store.deliveryManifest(reqId));
    if (url.pathname.endsWith("/device-review")) store.reviewDeviceRound(reqId, JSON.parse(String(opts.body)));
    const c = current().candidate!;
    return Response.json({
      ...c.platformReview,
      roundHash: digest(parent),
      codeAttemptId: c.attemptId,
      readiness: ready(),
    });
  });
  vi.stubGlobal("fetch", remote);
  const [android, ios] = [round.tasks[0]!, round.tasks[1]!];
  const { appId, buildId, channel, signingIdentity } = android;
  const facts = { appId, buildId, channel, signingIdentity, version: "2.2.3" };
  tools.inspectApk.mockReturnValue(facts);
  tools.extractSignedIpa.mockImplementation((_path: string, dir: string) => {
    const sig = join(dir, "Payload/Reference.app/_CodeSignature");
    mkdirSync(sig, { recursive: true });
    writeFileSync(join(sig, "CodeResources"), "fixture-resources");
    writeFileSync(join(sig, "../Reference"), fixtureMachO("ios"));
    return facts;
  });
  const flags = { hasAndroid: false, hasIos: false, metro: false, emulator: false };
  const appPath = "/data/app/pkg/base.apk";
  let installed = false;
  tools.run.mockImplementation(async (bin: string, args: string[]) => {
    if (bin === "/fixture/platform-tools/adb" && args[0] === "-s" && args[1] === serial.android) {
      const op = args.slice(2).join(" ");
      if (op.startsWith("install -R ") && op.endsWith("/android.apk")) return "Success";
      const commands: Record<string, string> = {
        "get-devpath": "usb:1-1",
        "get-serialno": serial.android,
        "shell getprop ro.boot.qemu": flags.emulator ? "1" : "0",
        "shell getprop ro.kernel.qemu": "",
        "shell getprop ro.build.version.release": "15",
        "shell getprop ro.product.cpu.abilist": "arm64-v8a",
        ["shell pm list packages -u " + appId]: flags.hasAndroid ? "package:" + appId : "",
        ["shell pm path " + appId]: "package:" + appPath,
        ["shell sha256sum " + appPath]: android.installedSha256,
        ["shell dumpsys package " + appId]: "Package [" + appId + "] versionCode=" + buildId,
        ["shell am start -W -n " + appId + "/org.example.reference.MainActivity"]: "Status: ok\nLaunchState: COLD",
        ["shell pidof " + appId]: "88",
        ["shell run-as " + appId + " cat /proc/88/stat"]: "88 (app) " + Array(20).fill("1").join(" "),
        ["shell run-as " + appId + " pwd"]: dir,
        ["shell run-as " + appId + " stat -c %i " + cache]: "42",
        ["shell run-as " + appId + " cat /proc/88/maps"]: map,
        ["shell run-as " + appId + " sha256sum " + cache]: android.embeddedSha256,
        "shell dumpsys activity activities": "topResumedActivity=" + appId + "/org.example.reference.MainActivity",
      };
      if (!(op in commands)) throw Error("unexpected command");
      return commands[op];
    }
    if (bin !== "/usr/bin/xcrun") throw Error("unexpected executable");
    if (
      args[0] === "lldb" &&
      args.includes("device select " + serial.ios) &&
      args.includes("device process attach -p 91")
    )
      return [
        "AOS_RUN",
        appId,
        buildId,
        91,
        1,
        ios.installedSha256,
        ios.executableSha256,
        flags.metro ? "remote" : ios.embeddedSha256,
      ].join("|");
    if (args[0] !== "devicectl" || args[args.indexOf("--device") + 1] !== serial.ios) throw Error("unknown device");
    const op = args.slice(2, 4).join(" ");
    if (op === "install app") installed = true;
    const scenarios: Record<string, unknown> = {
      "info details": {
        hardwareProperties: { platform: "iOS", reality: "physical", udid: serial.ios },
        deviceProperties: { developerModeStatus: "enabled", osVersionNumber: "18.5" },
      },
      "info apps": {
        apps:
          installed || flags.hasIos
            ? [{ bundleIdentifier: appId, builtByDeveloper: true, bundleVersion: buildId }]
            : [],
      },
      "install app": { installedApplications: [{ bundleID: appId }] },
      "process launch": { process: { processIdentifier: 91 } },
      "info processes": { runningProcesses: [{ processIdentifier: 91 }] },
    };
    writeFileSync(
      args[args.indexOf("--json-output") + 1]!,
      JSON.stringify({ info: { outcome: "success" }, result: scenarios[op] })
    );
    return "";
  });
  return { ...f, root, round, job, target, remote, flags, run: () => executeReferenceDevices(job, target, keys.privateKey) };
}

describe("Device worker with isolated command transcripts", () => {
  const developer = process.env.DEVELOPER_DIR ?? "/Applications/Xcode.app/Contents/Developer";
  const sdk = join(developer, "Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS.sdk");
  const clang = join(developer, "Toolchains/XcodeDefault.xctoolchain/usr/bin/clang");
  it.skipIf(process.platform !== "darwin" || !existsSync(sdk) || !existsSync(clang))(
    "type-checks the actual observation expression against the iPhoneOS SDK without attaching or linking",
    async () => {
      const { run, config } = worker();
      await run();
      const args: string[] = tools.run.mock.calls.find(([, args]) => args[0] === "lldb")![1];
      const expr = (prefix: string) => args.find((s) => s.startsWith(prefix))!.slice(prefix.length);
      const imports = expr("expression -l objc++ -- ");
      const body = expr("expression -l objc++ -O -- ").replace(
        '[NSString stringWithFormat:@"AOS_RUN|',
        'return [NSString stringWithFormat:@"AOS_RUN|'
      );
      execFileSync(
        clang,
        [
          "-fsyntax-only",
          "-fobjc-arc",
          "-fblocks",
          "-fmodules",
          "-fcxx-modules",
          "-fmodules-cache-path=" + join(config.artifactsDir, "modules"),
          "-isysroot",
          sdk,
          "-target",
          "arm64-apple-ios16.0",
          "-std=c++17",
          "-Werror",
          "-x",
          "objective-c++",
          "-",
        ],
        { input: imports + "\nNSString *ObserveReference(void) { " + body + "; }\n" }
      );
    }
  );
  it("preflights without commands, signatures, persisted observations or review and cannot upgrade offline", async () => {
    const { job, root, remote, run } = worker(false);
    expect(await preflightReferenceDevices(job)).toMatchObject({
      deviceActions: 0,
      readyForQa: false,
      runEvidence: "missing",
    });
    await expect(run()).rejects.toThrow(/授权/);
    expect(remote.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
    expect(tools.run).not.toHaveBeenCalled();
    expect(existsSync(root)).toBe(false);
  });
  it("requires a matching short local grant, private device key and unchanged parent before any command", async () => {
    const { round, job, target, ci, parent, run } = worker();
    for (const patch of [
      { ...target, android: "emulator-5554" },
      { ios: serial.ios.toLowerCase() },
      { roundHash: digest("previous") },
      { expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
      { expiresAt: new Date(0).toISOString() },
      { action: "replace" },
    ])
      expect(() => checkGrant(round, { ...target, ...patch }, keys.privateKey)).toThrow();
    expect(() => checkGrant(round, target, generateKeyPairSync("ed25519").privateKey)).toThrow();
    await expect(preflightReferenceDevices({ ...job, base: new URL("https://example.invalid") })).rejects.toThrow(/本机/);
    writeFileSync(join(ci.path(parent), "ios.ipa"), "tampered");
    await expect(run()).rejects.toThrow();
    expect(tools.run).not.toHaveBeenCalled();
  });
  it("checks both native packages before touching a device and respects existing locks", async () => {
    const { run, root, config } = worker();
    const lock = join(config.artifactsDir, ".device-" + trust.targets.ios + ".lock");
    mkdirSync(lock);
    await expect(run()).rejects.toThrow();
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(root)).toBe(false);
    expect(tools.run).not.toHaveBeenCalled();
    const next = worker();
    tools.extractSignedIpa.mockImplementationOnce(() => {
      throw Error("not provisioned");
    });
    await expect(next.run()).rejects.toThrow(/provisioned/);
    expect(tools.run).not.toHaveBeenCalled();
    expect(existsSync(next.root)).toBe(false);
    expect(readdirSync(next.config.artifactsDir).every((name) => !name.endsWith(".lock"))).toBe(true);
  });
  it("executes both adapters against transcripts, signs, publishes atomically and refuses repeat execution", async () => {
    const { run, ready, root, current } = worker();
    const state = await run();
    expect(state.device?.receiptHash).toBeTruthy();
    expect(ready()).toMatchObject({ readyForQa: true, readyForIntegration: false });
    expect(current().candidate!.platformReview!.device!.evidence?.map((p) => p.observation.outcome)).toEqual([
      "observed",
      "observed",
    ]);
    expect(readdirSync(root).sort()).toEqual([
      "android.json",
      "android.xml",
      "device.json",
      "device.sig",
      "ios.json",
      "ios.xml",
    ]);
    for (const file of ["android.json", "ios.json", "device.json"])
      for (const id of Object.values(serial)) expect(readFileSync(join(root, file), "utf8")).not.toContain(id);
    tools.run.mockClear();
    await expect(run()).rejects.toThrow();
    expect(tools.run).not.toHaveBeenCalled();
  });
  it("withholds installs on existing apps and captures only a blocked step", async () => {
    const { flags, run, root, ready } = worker();
    flags.hasAndroid = flags.hasIos = true;
    await run();
    expect(tools.run.mock.calls.every(([, args]) => !args.includes("install") && !args.includes("launch"))).toBe(true);
    expect(ready().readyForQa).toBe(false);
    for (const p of ["android", "ios"]) {
      expect(JSON.parse(readFileSync(join(root, p + ".json"), "utf8"))).toMatchObject({
        outcome: "blocked",
        step: "install",
      });
      expect(existsSync(join(root, p + ".xml"))).toBe(false);
    }
  });
  it("blocks emulator, remote bundle, ambiguous runtime markers and stale file mappings", async () => {
    const { flags, run, ready, root } = worker();
    flags.emulator = flags.metro = true;
    await run();
    expect(ready().readyForQa).toBe(false);
    expect(JSON.parse(readFileSync(join(root, "android.json"), "utf8")).step).toBe("target");
    expect(JSON.parse(readFileSync(join(root, "ios.json"), "utf8")).step).toBe("runtime");
    const marker = "AOS_RUN|test|1|1|1|" + digest(1) + "|" + digest(2) + "|" + digest(3);
    expect(() => parseReferenceRuntime(marker + "\n" + marker)).toThrow();
    for (const bad of [map + " (deleted)", map.replace("42", "43"), map.replace(cache, "other/index.android.bundle")])
      expect(mappedHermesFile(bad, dir, "42")).toBe(false);
  });
  it("does not start a stale task or publish after a concurrent round change", async () => {
    const { job, round, target, root, open, run } = worker();
    const changed = { ...round.tasks[0]!, buildId: "different" };
    await expect(observeReference(round, changed, target, job.config.artifactsDir, async () => {})).rejects.toThrow();
    expect(tools.run).not.toHaveBeenCalled();
    tools.run.mockImplementationOnce(async () => {
      open(round.deviceAttemptId);
      return "usb:1-1";
    });
    await expect(run()).rejects.toThrow();
    expect(existsSync(root)).toBe(false);
    expect(tools.run.mock.calls.every(([, args]) => !args.includes("install"))).toBe(true);
  });
});
