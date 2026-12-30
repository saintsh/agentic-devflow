import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { dirname, join } from "node:path";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { ChangePlanSchema, EntrySamplesSchema, type ChangePlan, type ReplayReport } from "@client-agent-os/core-types";
import { type GenerateChange, type GenerateCounterexample, applyProjectChange, prepareEntryChange, proposeProjectChange, sha256, traceEntryRoutes } from "@client-agent-os/verifier-engine";
import { teamReview } from "../apps/control-plane/src/review-files.js";
import { checkAttempts, repairEntryChange } from "../packages/verifier-engine/src/entry-repair.js";
import { renderEntrySuite } from "../packages/verifier-engine/src/entry-cases.js";
import * as adapter from "../packages/verifier-engine/src/jest-replay.js";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const usage = { durationMs: 5 };
const harness = Buffer.from("async function exercise(event, sample) { return sample.valid; }");
const samples = [
  { id: "new", title: "New behavior", before: "failed", data: { valid: true } },
  { id: "control", title: "Original behavior", before: "passed", data: { valid: false } },
];
const mission = {
  project: "Demo", reqId: "T-1", title: "Trim", scenario: "Compare trimmed text", contract: "valid boolean",
  appDir: "apps/reference", testRoot: "RN", pnpmHoisted: false, requirement: "req.md", source: "RN/logic.ts",
  symbol: "match", test: "RN/__tests__/added.test.js", suites: ["RN/__tests__/existing.test.js"], harnessSha256: sha256(harness),
};
const screen = [
  "import { match as check } from './logic';",
  "export function Form() {",
  "  const submit = () => { check('value'); };",
  "  useEffect(() => () => check('saved'), []);",
  "  return <Input testID='title' onBlur={() => submit()} onSubmitEditing={submit}/>;",
  "}",
].join("\n");

function fixture(input = screen, extra: Record<string, string> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "entry-")));
  roots.push(root);
  const repoRoot = join(root, "repo");
  const app = join(repoRoot, mission.appDir);
  const write = (file: string, text: string) => {
    const path = join(app, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", ...args], { cwd: repoRoot }).toString().trim();
  const files = {
    ...extra, ".gitignore": "node_modules/\n", "req.md": "Spec", [mission.suites[0]!]: "old",
    [mission.source]: "export function match(s: string) {\n  return s === 'yes';\n}",
    "RN/Form.tsx": input, "RN/Home.tsx": "import {Form as Local} from './Form'; export function Home(){return <Local/>;}",
    "RN/Other.tsx": "import {match} from './unrelated'; export function Other(){ return match('no'); }",
    "RN/__tests__/Ignored.tsx": "import {match} from '../logic'; match('test');",
  };
  for (const [file, text] of Object.entries(files)) write(file, text);
  git("init", "-q");
  git("add", "--", ...Object.keys(files).map(f => join(mission.appDir, f)));
  git("commit", "-qm", "base");
  chmodSync(write("node_modules/.bin/prettier", "#!/bin/sh\ncat\n"), 0o755);
  const generate = vi.fn(async () => ({ usage, json: { samples } }));
  const options = { repoRoot, mission: { ...mission, head: git("rev-parse", "HEAD") }, harness, generate };
  return { root, app, repoRoot, write, options, generate };
}

it("discovers aliased inputs, JSX callbacks, cleanup and host references from real imports", () => {
  const { repoRoot } = fixture();
  const trace = traceEntryRoutes(repoRoot, mission);
  expect(trace.routes.map(r => r.event).sort()).toEqual(["onBlur", "onSubmitEditing", "unmount"]);
  expect(trace.routes.every(r => r.component === "Form")).toBe(true);
  expect(trace.hosts).toMatchObject([{ component: "Form", source: "RN/Home.tsx", line: 1 }]);
});

it("rejects unbound calls, unsupported handlers and ambiguous events", () => {
  for (const invalid of [screen.replace("./logic", "./different"), screen.replace("onBlur", "other").replace("onSubmitEditing", "also"),
    screen.replace("onBlur", "onSubmitEditing")]) {
    expect(() => traceEntryRoutes(fixture(invalid).repoRoot, mission)).toThrow(/入口/);
  }
});

it("generates the full matrix, preserves prior rows and prevents overwrites", async () => {
  const f = fixture();
  const options = { ...f.options, mission: { ...f.options.mission, preserve: [samples[0]] },
    generate: async () => ({ usage, json: { samples: [samples[1]] } }) };
  const plan = await prepareEntryChange(options);
  expect(plan.probes).toHaveLength(6);
  expect(sha256(readFileSync(join(f.app, plan.test)))).toBe(plan.testSha256);
  expect(ChangePlanSchema.safeParse({ ...plan, probes: plan.probes.slice(1) }).success).toBe(false);
  await expect(prepareEntryChange(options)).rejects.toThrow(/已存在/);
});

it("does not accept arbitrary model code, bad harnesses or workspace drift", async () => {
  const f = fixture();
  const trace = traceEntryRoutes(f.repoRoot, mission);
  expect(() => renderEntrySuite("adapter", trace, { samples, code: "x" })).toThrow();
  expect(EntrySamplesSchema.safeParse({ samples: [samples[0], samples[0]] }).success).toBe(false);
  await expect(prepareEntryChange({ ...f.options, harness: Buffer.from("changed") })).rejects.toThrow();
  expect(f.generate).not.toHaveBeenCalled();
  f.generate.mockImplementationOnce(async () => {
    f.write("RN/progress.ts", "user");
    return { usage, json: { samples } };
  });
  await expect(prepareEntryChange(f.options)).rejects.toThrow(/改动/);
  expect(readFileSync(join(f.app, "RN/progress.ts"), "utf8")).toBe("user");
});

function results(plan: ChangePlan) {
  const tests: ReplayReport = { ...usage, tests: plan.probes.map(c => ({ method: c.method, status: "passed", suite: plan.test })) };
  const red: ReplayReport = { ...usage, tests: tests.tests.map(t => t.method.endsWith(" new")
    ? { ...t, status: "failed", matcher: "toBe", expected: true, actual: false } : t) };
  const regression: ReplayReport = { ...usage, tests: [{ suite: plan.suites[0]!, method: "old", status: "passed" }] };
  return { tests, red, regression };
}
const decision = (verdict: string) => ({ usage, decision: { verdict, summary: "Check exact equality", risks: [] } });

it("replays tests and independent reviews on repaired candidates, applying only the accepted revision", async () => {
  const f = fixture();
  const plan = await prepareEntryChange(f.options);
  const { tests, red, regression } = results(plan);
  const keys = generateKeyPairSync("ed25519");
  const workspace = { repoRoot: f.repoRoot, artifactsDir: join(f.root, "artifacts") };
  const exec = vi.spyOn(adapter, "runChangeTests").mockImplementation((repo, p, files, overlay) => {
    expect(readFileSync(join(f.app, plan.source), "utf8")).not.toContain("trim");
    if (files[0] !== plan.test) return regression;
    return overlay && !overlay.source.includes("trimStart") ? tests : red;
  });
  const audit = vi.fn().mockResolvedValueOnce(decision("changes_requested")).mockResolvedValueOnce(decision("pass"));
  const generate = vi.fn().mockImplementation(async () => {
    const expr = ["s.trimStart()", "s.trim().toLowerCase()", "s.trim()"][generate.mock.calls.length - 1];
    return { generation: usage, edits: { edits: [{ find: "return s", replace: "return " + expr }] } };
  });
  const p = await proposeProjectChange({ ...workspace, plan, generate, audit, privateKey: keys.privateKey });
  expect(p.attempts).toHaveLength(3);
  expect(exec).toHaveBeenCalledTimes(7);
  expect(audit).toHaveBeenCalledTimes(2);
  expect(generate.mock.calls[1]![0].feedback.failing).toHaveLength(3);
  expect(generate.mock.calls[2]![0].feedback.review.decision.verdict).toBe("changes_requested");
  expect(() => checkAttempts({ ...p, candidateSha256: sha256("unverified") })).toThrow();
  expect(() => checkAttempts({ ...p, attempts: p.attempts!.slice(0, 2) })).toThrow();
  const apply = () => applyProjectChange({ ...workspace, run: p.id, candidateSha256: p.candidateSha256,
    developerKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString() });
  f.write("RN/Form.tsx", screen.replace("onBlur", "onFocus"));
  expect(apply).toThrow(/调用链/);
  f.write("RN/Form.tsx", screen);
  apply();
  expect(readFileSync(join(f.app, plan.source), "utf8")).toContain("return s.trim() ===");
});

it("stops repeated candidates, exhausted retries and missing regression methods", async () => {
  const f = fixture();
  const plan = await prepareEntryChange(f.options);
  const { tests, regression } = results(plan);
  const candidate = (n: number) => ({ generation: usage, candidateSha256: sha256(String(n)), replacement: String(n) });
  const audit = vi.fn(async () => decision("changes_requested"));
  const options = { plan, baseline: regression, check: vi.fn(), generate: async () => candidate(1),
    preview: () => ({ tests, regression }), audit };
  await expect(repairEntryChange(options)).rejects.toThrow(/重复/);
  let count = 0;
  await expect(repairEntryChange({ ...options, generate: async () => candidate(++count) })).rejects.toThrow(/三次/);
  expect(count).toBe(3);
  await expect(repairEntryChange({ ...options, preview: () => ({ tests }) })).rejects.toThrow(/缺少/);
  await expect(repairEntryChange({ ...options, preview: () => { throw Error("infra"); } })).rejects.toThrow(/infra/);
  expect(audit).toHaveBeenCalledTimes(4);
});

it("distinguishes repeated names only for complete literal Jest tables with matching source locations", () => {
  const source = "test.each([1, 2])('row', () => {});";
  const column = source.indexOf("('row'") + 1;
  const row = () => ({ location: { line: 1, column }, fullName: "row", status: "passed", failureDetails: [] });
  const rows = [row(), row()];
  adapter.identifyTableRows(rows, source);
  expect(rows[0]!.fullName).toContain("row 1");
  expect(rows[0]!.fullName).not.toBe(rows[1]!.fullName);
  const invalid = [row(), row(), row()];
  adapter.identifyTableRows(invalid, source);
  expect(invalid.every(r => r.fullName === "row")).toBe(true);
});

it("keeps multiline parameterized names distinct without leaking the expanded object", () => {
  const assertions = ["secret-1", "secret-2"].map(value => ({
    fullName: "expanded {\n value: " + value + "\n}", status: "passed", failureDetails: [],
  }));
  const report = adapter.normalizeJest({
    success: true, numTotalTests: 2, numFailedTests: 0, numPassedTests: 2, numTodoTests: 0,
    numPendingTests: 0, numRuntimeErrorTestSuites: 0,
    testResults: [{ name: "/fixture", status: "passed", assertionResults: assertions }],
  }, 0, new Map([["/fixture", "RN/example.test.ts"]]), 1);
  expect(JSON.stringify(report)).not.toContain("secret");
  expect(new Set(report.tests.map(t => t.method)).size).toBe(2);
});

it("links a memoized prop to the selected view through direct and one-hop factories", () => {
  const factory = (name: string, file: string, method: string) => [
    "import { " + method + " as resolve } from './" + file + "';",
    "import View from './Sheet';",
    "export function " + name + "(){",
    "  const result = useMemo(() => resolve('value'), []);",
    "  return <View options={result}/>;",
    "}",
  ].join("\n");
  const f = fixture(factory("Solo", "logic", "match"), {
    "RN/Group.tsx": factory("Group", "wrapper", "wrap"),
    "RN/wrapper.ts": "import { match } from './logic'; export function wrap(text:string) { return [match(text)]; }",
    "RN/Sheet.tsx": "export default function Sheet(){return null;}",
  });
  const binding = { component: "RN/Sheet.tsx", prop: "options", via: { source: "RN/wrapper.ts", symbol: "wrap" } };
  const trace = traceEntryRoutes(f.repoRoot, mission, binding);
  expect(trace.routes.map(r => r.event)).toEqual(["renderSolo", "renderGroup"]);
  expect(trace.hosts.map(h => h.component)).toEqual(["Sheet", "wrap"]);
  expect(() => traceEntryRoutes(f.repoRoot, mission, { ...binding, prop: "other" })).toThrow(/属性/);
  f.write(binding.via.source, "export function wrap() { return []; }");
  expect(() => traceEntryRoutes(f.repoRoot, mission, binding)).toThrow(/中间函数/);
});

const inputRows = [
  { id: "new", title: "Strip padding", before: "failed", data: { value: " yes " } },
  { id: "control", title: "Unchanged", before: "passed", data: { value: "yes" } },
];
const caseInput = { id: "case-sensitive", title: "Reject uppercase", data: { value: "YES" } };
const otherInput = { id: "other-space", title: "Strip tab", data: { value: "\tyes" } };
const control = { edits: [{ find: "return s", replace: "return s.trim().toLowerCase()" }] };

async function learningFixture(reviewBaseline = false) {
  const f = fixture();
  const plan = await prepareEntryChange({
    ...f.options, generate: async () => ({ usage, json: { samples: inputRows } }),
    mission: { ...f.options.mission, learning: { contract: "value: string", reviewBaseline } },
  });
  const testPath = join(f.app, plan.test);
  const original = readFileSync(testPath);
  const { regression } = results(plan);
  const keys = generateKeyPairSync("ed25519");
  const workspace = { repoRoot: f.repoRoot, artifactsDir: join(f.root, "artifacts") };
  const generate = vi.fn<GenerateChange>(async () => ({
    generation: usage, edits: { edits: [{ find: "return s", replace: "return s.trim()" }] },
  }));
  const counterexample = vi.fn<GenerateCounterexample>(async ({ samples }) => ({
    usage, json: reviewBaseline && samples.length === 2 ? otherInput : caseInput,
  }));
  const audit = vi.fn(async ({ baseline, proposal }: Parameters<import("@client-agent-os/verifier-engine").AuditChange>[0]) =>
    decision(baseline || proposal.replacement.includes("toLowerCase") ? "changes_requested" : "pass"));
  const execute = vi.spyOn(adapter, "runChangeTests").mockImplementation((_repo, _plan, files, overlay) => {
    expect(readFileSync(testPath)).toEqual(original);
    if (files[0] !== plan.test) return regression;
    const appended = overlay?.suite?.bytes.subarray(original.length).toString() ?? "";
    const inputs = [...inputRows, ...[otherInput, caseInput].filter(r => appended.includes(" " + r.id + "'"))];
    const source = overlay?.source ?? "";
    return { ...usage, tests: plan.entry!.trace.routes.flatMap(r => inputs.map(({ id, data }) => {
      const value = source.includes("trim") ? data.value.trim() : data.value;
      const actual = (source.includes("toLowerCase") ? value.toLowerCase() : value) === "yes";
      const ok = actual === (data.value.trim() === "yes");
      return { method: r.event + " " + id, suite: plan.test, ...ok ? { status: "passed" as const }
        : { status: "failed" as const, matcher: "toBe", actual: false, expected: true } };
    })) };
  });
  const options = { ...workspace, plan, generate, audit, counterexample, negativeControl: control, privateKey: keys.privateKey };
  const apply = (p: { id: string; candidateSha256: string }) => applyProjectChange({
    ...workspace, run: p.id, candidateSha256: p.candidateSha256,
    developerKey: keys.publicKey.export({ type: "spki", format: "pem" }).toString(),
  });
  return { options, generate, counterexample, audit, execute, apply, plan, f, testPath, original };
}

it("learns from baseline and rejected candidate independently, then appends only the signed cases on apply", async () => {
  const { options, generate, apply, testPath, original, plan } = await learningFixture(true);
  const p = await proposeProjectChange(options);
  expect(p.baselineReview!.red.tests).toHaveLength(6);
  expect(p.baselineReview!.promotion!.sample.before).toBe("failed");
  const [bad, good] = p.attempts!;
  expect(bad!.negativeControl).toBe(true);
  expect(bad!.tests.tests).toHaveLength(9);
  expect(bad!.promotion!.sample.before).toBe("passed");
  expect(bad!.promotion!.replay.tests.filter(t => t.status === "failed")).toHaveLength(3);
  expect(generate.mock.calls[0]![0].feedback?.counterexample?.data).toEqual(caseInput.data);
  expect(good!.tests.tests).toHaveLength(12);
  expect(p.red.tests.filter(t => t.status === "failed")).toHaveLength(6);
  expect(readFileSync(testPath)).toEqual(original);
  expect(() => apply({ id: p.id, candidateSha256: bad!.candidateSha256 })).toThrow(/摘要/);
  apply(p);
  const final = readFileSync(testPath);
  expect(final.subarray(0, original.length)).toEqual(original);
  expect(sha256(final)).toBe(p.plan.testSha256);
  expect(p.plan.testSha256).not.toBe(plan.testSha256);
  checkAttempts(p, final);
  const shared = teamReview({ proposal: p } as Parameters<typeof teamReview>[0]).proposal;
  expect(shared).not.toHaveProperty("original");
  expect(shared.plan.entry?.learning).not.toHaveProperty("contract");
  expect(shared.plan.entry?.learning).not.toHaveProperty("samples");
  expect(shared.baselineReview!.promotion!.sample).not.toHaveProperty("data");
  expect(shared.attempts![0]!.promotion!.sample).not.toHaveProperty("data");
  expect(bad!.promotion!.sample.data).toEqual(caseInput.data);
  const changed = Buffer.from(final);
  changed[0] = 42;
  expect(() => checkAttempts(p, changed)).toThrow(/冻结/);
  const altered = structuredClone(p);
  altered.attempts![0]!.review!.decision.summary = "Unrelated";
  expect(() => checkAttempts(altered, final)).toThrow(/不一致/);
  const missing = structuredClone(p);
  delete missing.attempts![0]!.promotion;
  expect(() => checkAttempts(missing, final)).toThrow(/不一致/);
  const loose = structuredClone(p);
  loose.attempts![0]!.promotion!.replay.tests.find(t => t.status === "failed")!.matcher = "toEqual";
  expect(() => checkAttempts(loose, final)).toThrow(/断言/);
  expect(() => checkAttempts({ ...p, plan }, final)).toThrow();
});

it("turns an unseeded model rejection into a new test without a manual retry", async () => {
  const { options, generate, counterexample } = await learningFixture();
  generate.mockResolvedValueOnce({ generation: usage, edits: control });
  const p = await proposeProjectChange({ ...options, negativeControl: undefined });
  expect(counterexample).toHaveBeenCalledOnce();
  expect(generate).toHaveBeenCalledTimes(2);
  expect(p.attempts![0]!.negativeControl).toBeUndefined();
  expect(p.attempts![0]!.promotion!.targetSha256).toBe(p.attempts![0]!.candidateSha256);
  expect(p.attempts![1]!.tests.tests).toHaveLength(9);
});

it("rejects duplicates, schema changes, invented outcomes, and non-reproducing review suggestions", async () => {
  const { options, counterexample, generate, testPath, original } = await learningFixture();
  for (const json of [
    { ...caseInput, id: "control" }, { ...caseInput, data: inputRows[0]!.data },
    { ...caseInput, data: { value: false } }, { ...caseInput, before: "failed" },
    { ...caseInput, code: "throw Error()" }, otherInput,
  ]) {
    counterexample.mockResolvedValueOnce({ usage, json });
    await expect(proposeProjectChange(options)).rejects.toThrow();
    expect(readFileSync(testPath)).toEqual(original);
  }
  expect(generate).not.toHaveBeenCalled();
});

it("blocks even a green negative control if review misses it and rejects a modified seed", async () => {
  const { options, audit, testPath, generate, original } = await learningFixture();
  audit.mockResolvedValueOnce(decision("pass"));
  await expect(proposeProjectChange(options)).rejects.toThrow(/对照候选/);
  expect(generate).not.toHaveBeenCalled();
  writeFileSync(testPath, Buffer.concat([original, Buffer.from("// user edit")]));
  await expect(proposeProjectChange(options)).rejects.toThrow(/变化/);
  expect(readFileSync(testPath, "utf8")).toContain("user edit");
});
