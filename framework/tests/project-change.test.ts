import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { dirname, join } from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { CodexCliDriver } from "@client-agent-os/cli-drivers";
import { ChangePlanSchema, type ChangePlan, type ReplayReport } from "@client-agent-os/core-types";
import { applyProjectChange, auditProjectChange, checkChangeWorkspace, checkPredecessor, proposeProjectChange, reviewProjectChange,
  sha256, verifyProjectChange } from "@client-agent-os/verifier-engine";
import { startControlPlane } from "@client-agent-os/control-plane";
import { digest } from "../packages/verifier-engine/src/manifest.js";
import { applyBodyEdits } from "../packages/verifier-engine/src/project-change.js";
import { checkProbes } from "../packages/verifier-engine/src/entry-cases.js";
import { checkRegression } from "../packages/verifier-engine/src/change-evidence.js";
import * as adapter from "../packages/verifier-engine/src/jest-replay.js";
import * as reference from "../packages/verifier-engine/src/reference-checks.js";

const clean: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (clean.length) await clean.pop()!();
});

const text = "export function match(value: string) {\n  return value === 'ok';\n}";
const plan: ChangePlan = {
  appDir: "apps/reference", testRoot: "RN", head: "a".repeat(40), project: "Demo",
  reqId: "REQ-1", title: "Matches after trimming", scenario: "Ignore surrounding whitespace",
  source: "RN/match.ts", requirement: "docs/spec.md", symbol: "match", pnpmHoisted: false,
  test: "RN/__tests__/new.test.js", testSha256: sha256("locked"), suites: ["RN/match.test.ts"],
  probes: [{ title: "with spaces", method: "spaces", before: "failed", expected: true },
    { title: "original", method: "exact", before: "passed" }],
};
const edit = { find: "return value", replace: "return value.trim()" };
const usage = { durationMs: 1 };
const pass = (method: string, suite = plan.test) => ({ method, suite, status: "passed" as const });
const report = (...tests: ReplayReport["tests"]): ReplayReport => ({ ...usage, tests });
const failed = { ...pass("spaces"), status: "failed" as const, matcher: "toBe", actual: false, expected: true };
const red = report(failed, pass("exact"));
const green = report(pass("spaces"), pass("exact"));
const regression = report(pass("existing", plan.suites[0]));

it("requires a unique path set, failing behavior and a control", () => {
  for (const change of [{ source: "RN/../other.ts" }, { source: "RN/match.test.ts" }, { suites: [plan.test] },
    { probes: [plan.probes[0]] }, { probes: [...plan.probes, plan.probes[1]] }, { command: "arbitrary" }])
    expect(ChangePlanSchema.safeParse({ ...plan, ...change }).success).toBe(false);
});

it("isolates text generation from workspace editing and previous sessions", () => {
  const driver = new CodexCliDriver();
  const request = { runId: "run", stepId: "step", role: "coding_and_fix" as const, cwd: tmpdir(),
    prompt: "generate", textOnly: true, isolatedSandbox: false };
  expect(driver.buildCommand(request).args).toEqual(expect.arrayContaining([
    "--ephemeral", "--ignore-user-config", "shell_tool", "apps", "read-only",
  ]));
  expect(() => driver.buildCommand({ ...request, isolatedSandbox: true })).toThrow();
  expect(() => driver.buildCommand({ ...request, resumeSessionId: "old" })).toThrow();
});

it("rejects signature changes, ambiguous edits, side effects, broken syntax and extra top-level statements", () => {
  expect(applyBodyEdits(text, { edits: [edit] })).toBe(text.replace(edit.find, edit.replace));
  for (const edits of [[{ find: "match", replace: "other" }], [edit, edit], [{ find: "value", replace: "a" }],
    [{ ...edit, replace: "return fetch(value)" }], [{ ...edit, replace: "return (" }],
    [{ ...edit, replace: "return true; } sideEffect(); { value" }]])
    expect(() => applyBodyEdits(text, { edits })).toThrow();
});

it("requires the expected boolean failure and an identical regression method set", () => {
  for (const bad of [green, report(failed), report(failed, failed), report({ ...failed, actual: true }, pass("exact")),
    report({ ...failed, matcher: "toEqual" }, pass("exact"))])
    expect(() => checkProbes(plan, bad, "red")).toThrow();
  expect(() => checkProbes(plan, red, "green")).toThrow();
  expect(() => checkRegression(plan, report(pass("other", plan.suites[0])), regression)).toThrow();
});

function keys() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { privateKey, pem: publicKey.export({ type: "spki", format: "pem" }).toString() };
}

function fixture(caller?: ChangePlan["caller"]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "project-change-")));
  clean.push(() => rmSync(root, { recursive: true, force: true }));
  const repoRoot = join(root, "repo");
  const app = join(repoRoot, plan.appDir);
  const write = (path: string, data: string) => {
    const file = join(app, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  };
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", ...args], { cwd: repoRoot }).toString().trim();
  const files = {
    ...(caller && { [caller.source]: "import { match } from './match';\nconst query = ' ok ';\nconst term = query.trim();\nmatch(term);\n" }),
    [plan.source]: text + "\nexport const unchanged = true;\n", [plan.requirement]: "spec", [plan.suites[0]!]: "test",
    "package.json": JSON.stringify({ scripts: { "bundle:android": "bash scripts/bundle-js.sh android",
      "bundle:ios": "bash scripts/bundle-js.sh ios" } }),
    ...Object.fromEntries(reference.bundlePaths.map(path => [path, "old"])),
  };
  for (const [path, value] of Object.entries(files)) write(path, value);
  git("init", "-q");
  git("add", "--", ...Object.keys(files).map(f => join(plan.appDir, f)));
  git("commit", "-qm", "base");
  write(plan.test, "locked");
  const developer = keys(), verifier = keys(), reviewer = keys();
  const workspace = { repoRoot, artifactsDir: join(root, "artifacts") };
  const generate = vi.fn(async () => ({ edits: { edits: [edit] }, generation: usage }));
  const tests = vi.spyOn(adapter, "runChangeTests").mockImplementation((_repo, _p, suites) =>
    suites[0] === plan.test ? (readFileSync(join(app, plan.source), "utf8").includes(".trim()") ? green : red) : regression);
  vi.spyOn(reference, "verifyReferenceQuality").mockResolvedValue({ lintMs: 1, typecheckMs: 1, integrityMs: 1 });
  const bundles = vi.spyOn(reference, "generateReferenceBundles").mockImplementation(async (_root, _p, fingerprint) => {
    for (const file of reference.bundlePaths) write(file, file.endsWith(".hash") ? fingerprint : "new");
    const bundle = { ...usage, size: 3, sha256: sha256("new") };
    return { fingerprint, android: bundle, ios: bundle };
  });
  const propose = () => proposeProjectChange({ ...workspace, plan: { ...plan, caller, head: git("rev-parse", "HEAD") },
    generate, privateKey: developer.privateKey });
  const prepare = async () => {
    const proposal = await propose();
    return { ...workspace, run: proposal.id, developerKey: developer.pem, candidateSha256: proposal.candidateSha256 };
  };
  return { root, app, write, developer, verifier, reviewer, generate, tests, bundles, propose, prepare };
}

it("stops before execution when the frozen suite exceeds the review budget", async () => {
  const f = fixture();
  f.write(plan.test, "x".repeat(24 * 1024 + 1));
  await expect(f.prepare()).rejects.toThrow(/大小/);
  expect(f.tests).not.toHaveBeenCalled();
});

it("does not call the model when the requirement already passes or sign when the workspace drifts", async () => {
  const f = fixture();
  f.tests.mockReturnValueOnce(green);
  await expect(f.propose()).rejects.toThrow(/断言/);
  expect(f.generate).not.toHaveBeenCalled();
  f.generate.mockImplementationOnce(async () => {
    f.write(plan.test, "changed");
    return { edits: { edits: [edit] }, generation: usage };
  });
  await expect(f.propose()).rejects.toThrow(/变化/);
});

it("leaves the source untouched on digest mismatch, test tampering or other local edits", async () => {
  const f = fixture();
  const opts = await f.prepare();
  expect(() => applyProjectChange({ ...opts, candidateSha256: sha256("wrong") })).toThrow(/摘要/);
  f.write(plan.test, "changed");
  expect(() => applyProjectChange(opts)).toThrow(/变化/);
  f.write(plan.test, "locked");
  f.write("other.md", "user");
  expect(() => applyProjectChange(opts)).toThrow(/范围/);
  expect(readFileSync(join(f.app, plan.source), "utf8")).toContain(text);
});

it("binds the direct call argument to the candidate and detects caller drift", async () => {
  const caller = { source: "RN/caller.tsx", argument: 0, from: "term", to: "query" };
  const f = fixture(caller);
  const opts = await f.prepare();
  applyProjectChange(opts);
  const file = join(f.app, caller.source);
  expect(readFileSync(file, "utf8")).toContain("match(query)");
  const review = await verifyProjectChange({ ...opts, privateKey: f.verifier.privateKey });
  expect(review.proposal.caller).toMatchObject({ original: "match(term)", replacement: "match(query)" });
  f.write(caller.source, "unrelated change");
  expect(() => checkChangeWorkspace(opts.repoRoot, review)).toThrow(/调用/);
});

it("rejects an unexpected caller before executing any tests", async () => {
  const f = fixture({ source: "RN/caller.tsx", argument: 1, from: "term", to: "query" });
  await expect(f.prepare()).rejects.toThrow(/调用点/);
  expect(f.tests).not.toHaveBeenCalled();
});

it("requires independent keys, never bundles a failed regression and detects changed outputs", async () => {
  const f = fixture();
  const opts = await f.prepare();
  applyProjectChange(opts);
  expect(() => applyProjectChange(opts)).toThrow();
  await expect(verifyProjectChange({ ...opts, privateKey: f.developer.privateKey })).rejects.toThrow(/复核/);
  f.tests.mockReturnValueOnce(green).mockReturnValueOnce(report(pass("renamed", plan.suites[0])));
  const verify = () => verifyProjectChange({ ...opts, privateKey: f.verifier.privateKey });
  await expect(verify()).rejects.toThrow(/集合/);
  expect(f.bundles).not.toHaveBeenCalled();
  const review = await verify();
  expect(review.result).toEqual({ passed: false, qaReady: false, integrationReady: false });
  expect(() => checkChangeWorkspace(opts.repoRoot, review)).not.toThrow();
  f.write(reference.bundlePaths[0]!, "corrupt");
  expect(() => checkChangeWorkspace(opts.repoRoot, review)).toThrow(/内置包/);
});

it.each(["pass", "changes_requested"])("binds the %s audit to the verified result and rechecks it on every read", async verdict => {
  const f = fixture();
  const opts = await f.prepare();
  applyProjectChange(opts);
  await verifyProjectChange({ ...opts, privateKey: f.verifier.privateKey });
  const audit = vi.fn(async () => ({ decision: { verdict, summary: "Reviewed", risks: [] }, usage }));
  const args = { ...opts, audit, publicKey: f.verifier.pem };
  await expect(auditProjectChange({ ...args, privateKey: f.verifier.privateKey })).rejects.toThrow(/审查/);
  expect(audit).not.toHaveBeenCalled();
  const reviewed = await auditProjectChange({ ...args, privateKey: f.reviewer.privateKey });
  expect(reviewed.result).toEqual({ passed: verdict === "pass", qaReady: false, integrationReady: false });
  const { artifactsDir, run, developerKey } = opts;
  const previous = {
    run, receiptSha256: digest(reviewed.receipt), fingerprint: reviewed.receipt.fingerprint,
    sources: [{ path: plan.source, sha256: reviewed.receipt.candidateSha256 }],
    test: { path: plan.test, sha256: reviewed.receipt.testSha256 },
    ios: reviewed.receipt.ios.sha256, android: reviewed.receipt.android.sha256,
  };
  const next: ChangePlan = { ...reviewed.proposal.plan, source: "RN/other.ts", test: "RN/__tests__/other.test.js",
    suites: [plan.test], entry: { previous, generation: usage, trace: { routes: [], hosts: [] },
      harnessSha256: sha256("adapter"), samplesSha256: sha256("cases") } };
  expect(() => checkPredecessor(next)).toThrow();
  if (verdict === "pass") {
    expect(() => checkPredecessor(next, reviewed)).not.toThrow();
    const ancestor = { ...previous, run: "22222222-1111-4777-8888-111111111111",
      sources: [{ path: "RN/first.ts", sha256: sha256("first") }],
      test: { path: "RN/__tests__/first.test.js", sha256: sha256("fixture") } };
    const prior = structuredClone(reviewed);
    prior.proposal.plan.entry = { ...next.entry!, previous: ancestor };
    expect(() => checkPredecessor(next, prior)).toThrow(/前序/);
    const chain: ChangePlan = structuredClone(next);
    chain.suites.push(ancestor.test.path);
    chain.entry!.previous!.ancestors = [ancestor];
    chain.entry!.trace.routes.push({ event: "onPress", component: "Foo", control: "Button", source: "RN/Foo.tsx",
      sha256: sha256("button"), line: 4, eventLine: 10, handler: "press" });
    chain.probes = chain.probes.map(c => ({ ...c, method: "onPress " + c.method }));
    expect(() => checkPredecessor(chain, prior)).not.toThrow();
    expect(() => checkPredecessor(chain, reviewed)).toThrow(/前序/);
    ChangePlanSchema.parse(chain);
    expect(() => ChangePlanSchema.parse({ ...chain, suites: [previous.test.path] })).toThrow(/回归/);
    expect(() => ChangePlanSchema.parse({ ...chain, source: ancestor.sources[0]!.path })).toThrow(/重叠/);
  } else expect(() => checkPredecessor(next, reviewed)).toThrow();
  previous.ios = sha256("forged");
  expect(() => checkPredecessor(next, reviewed)).toThrow();
  expect(() => reviewProjectChange(artifactsDir, run, developerKey, f.verifier.pem)).toThrow(/公钥/);
  expect(() => reviewProjectChange(artifactsDir, run, developerKey, f.verifier.pem, keys().pem)).toThrow(/签名/);
  const cp = await startControlPlane({ configPath: "agentic.config.example.yaml", port: 0, seedDemo: false,
    sqlitePath: join(f.root, "db"), artifactsDir, projectReplays: [
      { run, developerKey, publicKey: f.verifier.pem, auditorKey: f.reviewer.pem, label: "trial" },
    ] });
  clean.push(cp.close);
  const index = cp.url + "/api/project-replays";
  expect(await (await fetch(index)).json()).toEqual({ runs: [run], labels: { [run]: "trial" } });
  const url = index + "/" + run;
  expect(await (await fetch(url)).json()).toMatchObject({ result: reviewed.result });
  expect((await fetch(url + "/" + sha256("other") + ".png")).status).toBe(404);
  for (const name of ["test.txt", "record.json", "verified/record.json", "audit/record.json", "audit/record.sig"]) {
    const path = join(artifactsDir, "project-changes", run, name);
    const saved = readFileSync(path);
    writeFileSync(path, "altered");
    expect((await fetch(url)).status).toBe(409);
    writeFileSync(path, saved);
  }
});
