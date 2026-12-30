import { generateKeyPairSync, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectReplayProfileSchema, type ReplayReport } from "@client-agent-os/core-types";
import { encodePng, evaluateReplay, reviewProjectReplay, runProjectReplay, sha256 } from "@client-agent-os/verifier-engine";
import { startControlPlane } from "@client-agent-os/control-plane";
import * as adapter from "../packages/verifier-engine/src/jest-replay.js";

const clean: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (clean.length) await clean.pop()!();
});

const image = encodePng(2, 2, Buffer.alloc(16, 255));
const probe = "test input";
const suite = "src/widget.test.ts";
const host = { appId: "org.example.demo", project: "build.gradle", bundle: "android.bundle", marker: ".android.hash" };
const failure = { matcher: "toEqual", expected: [true], actual: [true, false] };
const profile = ProjectReplayProfileSchema.parse({
  project: "Example", reqId: "T01", title: "Change selection", scenario: "Ignore stale completions",
  head: "a".repeat(40), fix: "b".repeat(40), appDir: "app", source: "src/widget.ts", testRoot: "src",
  android: { ...host, outputMetadata: "output.json" },
  ios: { ...host, project: "project.pbxproj", bundle: "ios.bundle", marker: ".ios.hash" },
  environment: "test", environmentFile: "env.ts", lockfile: "lock.yaml",
  design: { source: "src/widget.ts", node: "11:12", frame: "11:10", fileKey: "exampleFile", width: 2, height: 2, sha256: sha256(image) },
  suites: [suite], checks: [{ title: "selection", suite, method: "applies latest" }], probeSha256: sha256(probe),
  probes: [{ title: "stale", method: "stale", before: "failed", failure }, { title: "latest", method: "latest", before: "passed" }],
});

const test = (method: string, file = "probe.test.js") => ({ method, suite: file, status: "passed" as const });
const report = (...tests: ReplayReport["tests"]): ReplayReport => ({ durationMs: 20, tests });
const results = {
  before: report({ ...test("stale"), status: "failed", ...failure }, test("latest")),
  after: report(test("stale"), test("latest")),
  regression: report(test("applies latest", suite)),
};

it("rejects root escapes, duplicate mappings, undeclared suites and missing controls", () => {
  for (const bad of [{ source: "src/../other.ts" }, { appDir: "/tmp/app" }, { appDir: "." },
    { probes: [profile.probes[0]] }, { probes: [...profile.probes, profile.probes[1]] },
    { suites: [suite, "src/other.test.ts"] }, { script: "unapproved" }])
    expect(ProjectReplayProfileSchema.safeParse({ ...profile, ...bad }).success).toBe(false);
});

it("requires the exact failure, the same control group and a fully green regression", () => {
  expect(evaluateReplay(profile, results)).toMatchObject({ passed: true, qaReady: false, integrationReady: false });
  const wrong = { ...results.before.tests[0]!, actual: [false] };
  for (const bad of [{ before: report(wrong, test("latest")) }, { before: results.after },
    { after: results.before }, { regression: report(test("applies latest", suite), { ...wrong, suite }) }])
    expect(evaluateReplay(profile, { ...results, ...bad }).passed).toBe(false);
  for (const invalid of [{ before: report(test("latest")) }, { after: report(test("stale"), test("stale")) },
    { regression: report(test("applies latest", "src/unrelated.test.ts")) }, { regression: report(test("renamed", suite)) }])
    expect(() => evaluateReplay(profile, { ...results, ...invalid })).toThrow();
});

it("distinguishes Jest matcher failures from missing, skipped and crashed tests and drops raw data", () => {
  const files = new Map([["/test", suite]]);
  const assertion = { fullName: "test", status: "failed", failureDetails: [{ matcherResult: { name: "toBe", pass: false,
    actual: "private", expected: "private" } }] };
  const result = { name: "/test", assertionResults: [assertion], status: "failed" };
  const data = { testResults: [result], numRuntimeErrorTestSuites: 0, numPendingTests: 0, numTodoTests: 0,
    numTotalTests: 1, numFailedTests: 1, numPassedTests: 0, success: false };
  expect(JSON.stringify(adapter.normalizeJest(data, 1, files, 50))).not.toContain("private");
  expect(() => adapter.normalizeJest(data, 0, files, 50)).toThrow();
  for (const bad of [{ numPendingTests: 1 }, { numTodoTests: 1 }, { numRuntimeErrorTestSuites: 1 },
    { testResults: [] }, { testResults: [{ ...result, assertionResults: [{ ...assertion, failureDetails: [{}] }] }] }])
    expect(() => adapter.normalizeJest({ ...data, ...bad }, 1, files, 0)).toThrow();
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "project-replay-")));
  clean.push(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const put = (file: string, content: string | Buffer) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  };
  const source = put("repo/app/src/widget.ts", "old");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", ...args], { cwd: repo }).toString().trim();
  git("init", "-q");
  git("add", "--", "app/src/widget.ts");
  git("commit", "-qm", "before");
  const parent = git("rev-parse", "HEAD");
  const files: Record<string, string> = {
    "lock.yaml": "lock", "app/package.json": JSON.stringify({ dependencies: { "react-native": "0.85" } }),
    "app/src/widget.ts": "// Figma 11:12", ["app/" + suite]: "test", "app/env.ts": "test",
    "app/build.gradle": 'applicationId = "org.example.demo"', "app/project.pbxproj": "PRODUCT_BUNDLE_IDENTIFIER = org.example.demo;",
    "app/android.bundle": "android", "app/ios.bundle": "ios", "app/.android.hash": sha256("a"), "app/.ios.hash": sha256("b"),
    "app/output.json": JSON.stringify({ applicationId: "wrong" }),
  };
  for (const [path, text] of Object.entries(files)) put("repo/" + path, text);
  git("add", "--", ...Object.keys(files));
  git("commit", "-qm", "after");
  const head = git("rev-parse", "HEAD");
  const keys = generateKeyPairSync("ed25519");
  const key = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
  const opts = {
    profile: { ...profile, head, fix: head }, repoRoot: repo, artifactsDir: join(root, "evidence"),
    privateKey: keys.privateKey, design: put("reference.png", image), probe: put("probe.js", probe),
  };
  const execute = vi.spyOn(adapter, "runJestReplay").mockImplementation((_repo, _profile, _probe, before, after) => {
    expect(before.toString()).toBe("old");
    expect(after.toString()).toBe("// Figma 11:12");
    return { jestVersion: "29.7", ...results };
  });
  return { root, key, opts, head, parent, source, execute };
}

it("pins both Git inputs and the project boundary before signing", () => {
  const { opts, execute, source, parent } = fixture();
  expect(() => runProjectReplay({ ...opts, artifactsDir: opts.repoRoot })).toThrow(/目录/);
  expect(() => runProjectReplay({ ...opts, profile: { ...opts.profile, head: parent } })).toThrow(/版本/);
  expect(() => runProjectReplay({ ...opts, profile: { ...opts.profile, android: { ...host, appId: "wrong.id" } } })).toThrow(/宿主/);
  expect(execute).not.toHaveBeenCalled();
  execute.mockImplementationOnce(() => {
    writeFileSync(source, "drift");
    return { jestVersion: "29.7", ...results };
  });
  expect(() => runProjectReplay(opts)).toThrow(/改动|变化/);
  expect(readFileSync(source, "utf8")).toBe("drift");
});

it("revalidates the signature, run ID, reports, probe and design before each read", async () => {
  const { root, key, opts, parent } = fixture();
  const run = runProjectReplay(opts);
  expect(run.receipt.parent).toBe(parent);
  expect(run.receipt.android.localOutput).toBe("id-mismatch");
  const id = run.receipt.id;
  expect(() => reviewProjectReplay(opts.artifactsDir, id, generateKeyPairSync("ed25519").publicKey
    .export({ type: "spki", format: "pem" }).toString())).toThrow(/签名/);
  const cp = await startControlPlane({ configPath: "agentic.config.example.yaml", seedDemo: false, port: 0,
    sqlitePath: join(root, "db"), artifactsDir: opts.artifactsDir, projectReplays: [{ run: id, publicKey: key }] });
  clean.push(cp.close);
  const base = cp.url + "/api/project-replays/";
  const url = base + id;
  const design = url + "/" + profile.design.sha256 + ".png";
  expect((await fetch(base + randomUUID())).status).toBe(404);
  expect((await fetch(url, { method: "POST" })).status).toBe(403);
  expect((await fetch(url, { headers: { Origin: "https://example.org" } })).status).toBe(403);
  const response = await fetch(url);
  expect(response.headers.get("access-control-allow-origin")).toBeNull();
  expect(await response.json()).toMatchObject({ result: { passed: true, qaReady: false, integrationReady: false } });
  expect(Buffer.from(await (await fetch(design)).arrayBuffer())).toEqual(image);
  expect((await fetch(url + "/" + sha256("other") + ".png")).status).toBe(404);
  const dir = join(opts.artifactsDir, "project-replays", id);
  for (const file of ["probe.test.js", "before.json", "after.json", "regression.json", "receipt.json", "design.png"]) {
    const path = join(dir, file);
    const original = readFileSync(path);
    writeFileSync(path, "changed");
    expect((await fetch(url)).status).toBe(409);
    expect((await fetch(design)).status).toBe(409);
    writeFileSync(path, original);
  }
  rmSync(join(dir, "design.png"));
  symlinkSync(opts.design, join(dir, "design.png"));
  expect((await fetch(design)).status).toBe(409);
});
