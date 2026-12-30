import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { discoverPage } from "../packages/verifier-engine/src/page-context.js";
import { tryDirectReuse } from "../packages/verifier-engine/src/page-reuse.js";
import { ChangePlanSchema, EntrySamplesSchema, type ChangeReview, type ReplayReport } from "@client-agent-os/core-types";
import { prepareEntryChange, sha256 } from "@client-agent-os/verifier-engine";
import { checkAdapterProof, checkPageWorkspace } from "../packages/verifier-engine/src/page-adapter.js";
import * as jest from "../packages/verifier-engine/src/jest-replay.js";
import { teamReview } from "../apps/control-plane/src/review-files.js";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const source = "export function combine(old: Row[], page: Row[]): Row[] { return old.concat(page.filter(v => !old.some(x => x.key === v.key))); }";
const hook = `import {combine} from "./merge";
import {findRows} from "./api";
export function useRows() {
  const more = useCallback(async () => {
    const response = await findRows({cursor: nextCursor});
    update(old => combine(old, response.items));
  }, []);
  return { state: { rows, nextCursor, loadingMore }, actions: { more } };
}`;
const test = `import {useRows} from "../useRows";
import {findRows, getList, type Row, type List} from "../api";
jest.mock("../api", () => ({findRows: jest.fn(), getList: jest.fn()}));
function make(key: string): Row { return {key, text: key, stars: 1, tags: []}; }
const initial: List = {name: "list"};
function Harness() { latest = useRows({initial, name:"list"}); return null; }
beforeEach(() => jest.mocked(getList).mockResolvedValue(initial));
beforeAll(() => arbitraryFixtureCode());`;
const design = { hook: "useRows", action: "more", collection: "rows", list: "findRows", loadOwner: "getList",
  owner: "initial", factory: "make", identity: "key", payload: "text" };
const samples = [
  { id: "repeat", title: "Duplicate", before: "failed", data: { incoming: ["b", "b"], current: ["a"] } },
  { id: "old", title: "Already seen", before: "passed", data: { current: ["a"], incoming: ["a"] } },
  { id: "new", title: "Fresh", before: "passed", data: { current: ["a"], incoming: ["b"] } },
];
const usage = { durationMs: 2 };
const reference = "RN/__tests__/useRows.test.tsx";

function fixture(template = test, query = hook) {
  const repoRoot = realpathSync(mkdtempSync(join(tmpdir(), "page-adapter-")));
  roots.push(repoRoot);
  const appDir = "apps/reference", app = join(repoRoot, appDir);
  const write = (f: string, text: string) => {
    const path = join(app, f);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  };
  const files = { "req.md": "Merge unique rows", "RN/merge.ts": source, "RN/useRows.ts": query,
    "RN/api.ts": "export const findRows = () => []; export const getList = () => null;",
    "RN/Screen.tsx": "import {useRows} from './useRows'; export function Screen() { useRows(); }",
    [reference]: template, ".gitignore": "node_modules/\n" };
  for (const [f, bytes] of Object.entries(files)) write(f, bytes);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org",
    "-c", "commit.gpgsign=false", ...args], { cwd: repoRoot }).toString().trim();
  git("init", "-q");
  git("add", "--", ...Object.keys(files).map(f => join(appDir, f)));
  git("commit", "-qm", "fixture");
  chmodSync(write("node_modules/.bin/prettier", "#!/bin/sh\ncat\n"), 0o755);
  const mission = { appDir, project: "Example", reqId: "rows", title: "Rows", scenario: "Append unique rows",
    source: "RN/merge.ts", symbol: "combine", head: git("rev-parse", "HEAD"), testRoot: "RN", pnpmHoisted: false,
    requirement: "req.md", test: "RN/__tests__/new.test.tsx", suites: [reference] };
  const adapter = { design: vi.fn(async () => ({ json: design, usage })),
    review: vi.fn(async () => ({ json: { verdict: "pass", summary: "Reviewed", risks: [] }, usage })) };
  const generate = vi.fn(async () => ({ json: { samples }, usage }));
  return { app, target: join(app, mission.test), write, input: { mission, repoRoot, adapter, generate } };
}

function replay(mutant: string): ReplayReport {
  const drop = mutant.includes("return old;"), append = mutant.includes("return [...old, ...page]");
  return { durationMs: 2, tests: samples.map(({ id }) => {
    const failed = id === "repeat" || drop && id === "new" || append && id === "old";
    return { suite: reference, method: "actionMore " + id, ...(failed ?
      { status: "failed" as const, matcher: "toBe", expected: true, actual: false } : { status: "passed" as const }) };
  }) };
}

it("compiles a second domain from tracked symbols, reviews and tests it before creating any file", async () => {
  const f = fixture();
  const runner = vi.spyOn(jest, "runChangeTests").mockImplementation((_, p, paths, overlay) => {
    expect(f.input.adapter.review).toHaveBeenCalledOnce();
    expect(existsSync(f.target)).toBe(false);
    expect([p.test, ...paths]).toEqual([reference, reference]);
    expect(overlay?.suite?.expected).toBe(sha256(test));
    expect(overlay?.baseSha256).toBe(sha256(source));
    return replay(overlay!.source);
  });
  const plan = await prepareEntryChange(f.input);
  expect(runner).toHaveBeenCalledTimes(3);
  expect(plan.entry?.trace.hosts[0]?.source).toBe("RN/Screen.tsx");
  const bytes = readFileSync(f.target);
  expect(sha256(bytes)).toEqual(plan.entry?.adapter?.reviewedSha256);
  expect(bytes.toString()).toContain("latest.actions.more()");
  expect(bytes.toString()).not.toMatch(/arbitraryFixtureCode|combine/);
  expect(bytes.toString()).toContain('"data":{"current":["a"],"incoming":["b","b"]}');
  checkPageWorkspace(f.input.repoRoot, plan, bytes);
  const visible = teamReview({ proposal: { plan } } as ChangeReview);
  expect(visible.proposal.plan.entry?.adapter).not.toHaveProperty("design");
  expect(visible.proposal.plan.entry?.learning).not.toHaveProperty("samples");
  const bad = structuredClone(plan);
  bad.entry!.adapter!.appendAll.report = bad.entry!.adapter!.original;
  expect(() => checkAdapterProof(bad, sha256(source))).toThrow(/布尔/);
  expect(() => checkAdapterProof(plan, sha256("drift"))).toThrow(/源码/);
  expect(() => checkPageWorkspace(f.input.repoRoot, plan, Buffer.from("changed"))).toThrow(/变化/);
  delete bad.entry!.adapter;
  expect(ChangePlanSchema.safeParse(bad).success).toBe(false);
  f.write(reference, test + "\n// drift");
  expect(() => checkPageWorkspace(f.input.repoRoot, plan, bytes)).toThrow(/HEAD/);
});

it("refuses arbitrary fixture code, wrong imports and generated field names before executing Jest", async () => {
  const runner = vi.spyOn(jest, "runChangeTests");
  const bad = fixture(test.replace("stars: 1", "stars: runCode()"));
  await expect(prepareEntryChange(bad.input)).rejects.toThrow(/表达式/);
  const imported = fixture(test, hook.replace("./merge", "./different"));
  await expect(prepareEntryChange(imported.input)).rejects.toThrow(/Hook/);
  expect(imported.input.adapter.design).not.toHaveBeenCalled();
  const f = fixture();
  for (const field of ["rows);runCode(", "constructor", "wrongField"]) {
    f.input.adapter.design.mockResolvedValueOnce({ usage, json: { ...design, collection: field } });
    await expect(prepareEntryChange(f.input)).rejects.toThrow();
  }
  f.input.adapter.design.mockResolvedValueOnce({ usage, json: { ...design, payload: "stars" } });
  await expect(prepareEntryChange(f.input)).rejects.toThrow(/内容字段/);
  const mismatch = fixture(test.replace("jest.mocked(getList)", "jest.mocked(findRows)"));
  await expect(prepareEntryChange(mismatch.input)).rejects.toThrow(/元数据接口/);
  expect(runner).not.toHaveBeenCalled();
  expect(existsSync(f.target)).toBe(false);
});

it("requires original passing controls that distinguish both mistakes and an independent pass", async () => {
  const f = fixture();
  const runner = vi.spyOn(jest, "runChangeTests");
  f.input.generate.mockResolvedValueOnce({ usage, json: { samples: samples.slice(0, 2) } });
  await expect(prepareEntryChange(f.input)).rejects.toThrow(/对照/);
  f.input.adapter.review.mockResolvedValueOnce({ usage, json: { verdict: "changes_requested", risks: [], summary: "bad" } });
  await expect(prepareEntryChange(f.input)).rejects.toThrow(/审查/);
  expect(runner).not.toHaveBeenCalled();
  expect(existsSync(f.target)).toBe(false);
});

it.each(["survived", "wrong matcher", "missing method", "infrastructure"])("never freezes a broken challenge · %s", async kind => {
  const f = fixture();
  vi.spyOn(jest, "runChangeTests").mockImplementation((_, __, ___, overlay) => {
    const text = overlay!.source;
    const report = replay(text);
    if (text === source) return report;
    if (kind === "survived") return replay(source);
    if (kind === "wrong matcher") report.tests[0]!.matcher = "toEqual";
    if (kind === "missing method") report.tests.pop();
    if (kind === "infrastructure") throw Error("Jest failed");
    return report;
  });
  await expect(prepareEntryChange(f.input)).rejects.toThrow();
  expect(existsSync(f.target)).toBe(false);
  expect(readFileSync(join(f.app, reference), "utf8")).toBe(test);
  expect(readFileSync(join(f.app, f.input.mission.source), "utf8")).toBe(source);
});

it("reuses supported hooks without writing a suite and stops before model calls for other policies or ambiguous hooks", async () => {
  const { input: { repoRoot, mission, adapter }, app, target } = fixture();
  const { base, dropPage, appendAll } = discoverPage(repoRoot, mission);
  const versions = { base, dropPage, appendAll, withinPage: undefined };
  const inputs = EntrySamplesSchema.parse({ samples });
  const { title, scenario, source: path, symbol, requirement } = mission;
  const subject = { title, scenario, source: path, symbol, requirement, reference, policy: "first" as const, interventions: [] };
  const run = vi.spyOn(jest, "runChangeTests").mockImplementation((_, __, ___, overlay) => {
    expect(overlay?.suite?.expected).toBe(sha256(test));
    expect(overlay?.suite?.bytes.toString()).toContain("latest.actions.more()");
    const report = replay(overlay!.source);
    if (overlay!.source === base) report.tests = report.tests.map(({ suite, method }) => ({ suite, method, status: "passed" }));
    return report;
  });
  const ambiguous = fixture(test, hook.replace("update(old", "combine([], []); update(old"));
  expect(await tryDirectReuse(ambiguous.input.repoRoot, ambiguous.input.mission, subject, adapter, inputs, versions))
    .toMatchObject({ stage: "discovery" });
  expect(await tryDirectReuse(repoRoot, mission, { ...subject, policy: "replace" }, adapter, inputs, versions))
    .toEqual({ stage: "policy" });
  expect(adapter.design).not.toHaveBeenCalled();
  adapter.review.mockResolvedValueOnce({ usage, json: { verdict: "changes_requested", risks: [], summary: "bad" } });
  const measure = () => tryDirectReuse(repoRoot, mission, subject, adapter, inputs, versions);
  expect(await measure()).toMatchObject({ stage: "review" });
  expect(run).not.toHaveBeenCalled();
  expect(await measure()).toMatchObject({ stage: "executed", event: "actionMore" });
  expect(run).toHaveBeenCalledTimes(3);
  expect(existsSync(target)).toBe(false);
  expect(readFileSync(join(app, reference), "utf8")).toBe(test);
  expect(readFileSync(join(app, mission.source), "utf8")).toBe(source);
});
