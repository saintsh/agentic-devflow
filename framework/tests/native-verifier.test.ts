import {physicalJestRows} from "../packages/verifier-engine/native/evidence.js";
import { describe, expect, it } from "vitest";
import {
  addedEvidence, checkNativeDraft, classifyJestFailure, classifyReproduction, compareNativeImpact,
  decideNativeVerification, jestVersion, methodKey, planNativeRegression, preflightNativeInputs, sha256,
  summarizeJest, type EvidenceRow, type VersionEvidence,
} from "../packages/verifier-engine/native/index.js";

const text = (body: string) => "it('works',()=>{" + body + " expect(n).toBe(1);});";
const timers = "beforeEach(()=>jest.useFakeTimers()); afterEach(()=>jest.useRealTimers());";
const setup = timers + "beforeEach(()=>jest.restoreAllMocks()); it('existing',()=>jest.spyOn(cache,'load'));";
const target = { path: "reader.ts", original: "export const n = 0;" };
const source = "export const n = 1;";
const suite = "__tests__/reader.test.ts";
const errors = (body: string, original = setup) =>
  checkNativeDraft(target, { suite, original, tests: text(body) }, source);
const tick = "jest.advanceTimersByTime(15000);";
const publicTest = text(tick + "expect(jest.mocked(read).mock.calls.length).toBe(0);");
const meta = { source: target.path, test: suite, suites: [suite], chain: "entry calls reader" };
const fixed = { target, reference: suite, fixture: setup, independent: "it('private',()=>expect(n).toEqual(1));",
  published: publicTest, locked: { meta, source, tests: publicTest } };

describe("host-owned fixtures", () => {
  it("preflights all fixed inputs before asking for a draft", () => {
    expect(preflightNativeInputs(fixed)).toEqual({ ready: true, issues: [] });
    for (const override of [
      { independent: "" }, { independent: publicTest }, { published: text("fit('bad',fn);") },
      { locked: { ...fixed.locked, tests: text("") } },
      { locked: { ...fixed.locked, source: target.original } },
      { locked: { ...fixed.locked, meta: { ...meta, test: "elsewhere" } } },
      { fixture: "beforeEach(()=>jest.useFakeTimers());" },
      { fixture: "const bad = ;" },
    ]) expect(preflightNativeInputs({ ...fixed, ...override }).ready).toBe(false);
  });

  it("keeps separately pinned caller infrastructure out of the draft policy", () => {
    const tests = text("jest.requireActual('./reader');");
    const caller = { suite, original: setup, tests, digest: sha256(tests) };
    const check = (changes: Partial<typeof caller>) =>
      preflightNativeInputs({ ...fixed, callers: [{ ...caller, ...changes }] }).ready;
    expect(check({})).toBe(true);
    expect(check({ tests: tests + " " })).toBe(false);
    const skipped = tests.replace("it(", "it.skip(");
    expect(check({ tests: skipped, digest: sha256(skipped) })).toBe(false);
    expect(checkNativeDraft(target, caller, source)).toContain("jest-setup");
  });

  it("permits a bounded literal advance only on a fixture clock with cleanup", () => {
    expect(errors(tick)).toEqual([]);
    expect(errors(tick, "beforeEach(()=>jest.useFakeTimers());")).toContain("jest-setup");
    expect(errors(tick, "describe('other',()=>{" + timers + "});")).toContain("jest-setup");
    expect(errors(tick, "beforeEach(()=>{if(false)jest.useFakeTimers();});afterEach(()=>jest.useRealTimers());"))
      .toContain("jest-setup");
    for (const body of ["jest.useFakeTimers();", "jest.useRealTimers();", "jest.runAllTimers();",
      "jest.advanceTimersByTime(n);", "jest.advanceTimersByTime(60001);", "jest.setSystemTime(0);",
      "jest['advanceTimersByTime'](10);", "const j=jest;j.advanceTimersByTime(10);"])
      expect(errors(body)).not.toEqual([]);
  });

  it("allows the original observed operation with cleanup and no indirect uses", () => {
    const observe = "const watched=jest.spyOn(cache,'load');expect(watched).toHaveBeenCalledTimes(1);";
    expect(errors(observe)).toEqual([]);
    expect(errors(observe, setup.replace("restoreAllMocks", "clearAllMocks"))).toContain("jest-setup");
    for (const bad of [observe.replace("load", "other"), observe + "const alias=watched;",
      observe + "watched.mockImplementation(fn);", "jest.mocked(read).mock.calls.length=0;",
      "jest.mocked(read).mock.calls.push([]);", "const alias=jest.mocked(read).mock.calls;"])
      expect(errors(bad)).toContain("jest-setup");
  });

  it("recognizes response fixtures in a literal each callback without allowing setup or mutated mocks", () => {
    const original = "it('existing',()=>{jest.mocked(load).mockResolvedValueOnce(1);});";
    const valid = "it.each([{n:1}])('$n',({n})=>{jest.mocked(load).mockResolvedValueOnce(n).mockResolvedValue(0);expect(n).toBe(1);});";
    const inspect = (tests:string) => checkNativeDraft(target,{suite,original,tests},source);
    expect(inspect(valid)).toEqual([]);
    for(const bad of [valid.replace("load","other"), valid.replace("[{n:1}]","rows"), valid.replace("[{n:1}]","[...rows]"),
      valid.replace("mockResolvedValue(0)","mockImplementation(fn)"), valid.replace("jest.mocked(load)","jest.spyOn(api,'load')"),
      valid.replace("jest.mocked(load)","jest.doMock('x')"), "jest.mocked(load).mockResolvedValue(1);"+valid])
      expect(inspect(bad)).toContain("jest-setup");
  });

  it("does not match case names and comments as executable selectors", () => {
    expect(errors("// fit and it.skip\nconst title='fit';")).toEqual([]);
    for (const body of ["fit('x',fn);", "test.only('x',fn);", "test['sk'+'ip']('x',fn);",
      "test.each(rows)[key](fn);", "const alias=it; alias('x',fn);", "const {only:f}=test;",
      "describe.skip('x',fn);", "process.exit(0);", "expect.extend(x);", "const bad = ;",
      "jest.doMock('x');", "import('module');"]) expect(errors(body)).not.toEqual([]);
    const f = { suite, original: setup, tests: publicTest };
    expect(checkNativeDraft(target, f, "import 'x';" + source)).toContain("imports-changed");
    expect(checkNativeDraft(target, f, source + "require('fs');")).toContain("capability");
  });
});

const fail = (message: string, pass: boolean, raw = message, name?: string) => ({ status: "failed",
  failureDetails: [{ matcherResult: { name, message, pass } }], failureMessages: [raw] });
const negative = "expect(jest.fn()).not.toHaveBeenCalled()\n\nExpected number of calls: 0\nReceived number of calls: 1";
const positive = "expect(jest.fn()).toHaveBeenCalled()\n\nExpected number of calls: >= 1\nReceived number of calls: 0";
const ok = { fullName: "case", status: "passed", failureDetails: [], failureMessages: [] };
const raw = { success: true, numRuntimeErrorTestSuites: 0, numTotalTests: 1, numPassedTests: 1, numFailedTests: 0,
  numPendingTestSuites: 0, numPendingTests: 0, numTodoTests: 0,
  testResults: [{ name: "path", status: "passed", assertionResults: [ok] }] };
function report(data: unknown, exit: number | null = 0, version = jestVersion, file = "") {
  return summarizeJest(data, exit, version, new Map([["path", { suite, source: file }]]));
}

describe("Jest evidence", () => {
  it("checks the call count, negation, pass value and raw failure together", () => {
    for (const r of [fail(negative, true, "Error: " + negative + "\n    at test"), fail(positive, false)])
      expect(classifyJestFailure(r)).toEqual({ kind: "assertion", matcher: "toHaveBeenCalled", via: "jest29-calls" });
    for (const r of [fail(negative, false), fail(positive, true), fail(negative, true, positive),
      fail(negative.replace("calls: 1", "calls: 0"), true), fail(negative, true, negative, "toBe"),
      { status: "failed", failureDetails: [{}], failureMessages: [negative] }])
      expect(classifyJestFailure(r).kind).toBe("missing");
  });

  it("requires the pinned matcher format and withholds strings and exception payloads", () => {
    for (const [matcher, diff] of [["toMatchObject", "- Expected  -  0\n+ Received  + 52"],
      ["toBeInstanceOf", "Expected constructor: Error"], ["toHaveLength", "Expected length: 2\nReceived length: 1"],
      ["toHaveBeenCalledTimes", "Expected number of calls: 1\nReceived number of calls: 0"]]) {
      const subject = matcher === "toHaveBeenCalledTimes" ? "jest.fn()" : "received";
      const msg = "expect(" + subject + ")." + matcher + "(expected)\n\n" + diff + "\nsecret";
      const classified = classifyJestFailure(fail(msg, false));
      expect(classified).toEqual({ kind: "assertion", matcher, via: "jest29-header" });
      expect(JSON.stringify(classified)).not.toContain("secret");
      expect(classifyJestFailure(fail(msg, true)).kind).toBe("missing");
      expect(classifyJestFailure(fail(msg, false, msg, "toBe")).kind).toBe("missing");
    }
    const message = "expect(received).toBe(expected)\n\nReceived: Cannot read properties of undefined";
    expect(classifyJestFailure(fail(message, false, message, "toBe")).kind).toBe("runtime");
  });

  it("rejects partial, skipped, duplicate or inconsistent run evidence", () => {
    expect(report(raw).status).toBe("complete");
    expect(report(raw, 1).status).toBe("missing");
    expect(report(raw, null).status).toBe("environment");
    expect(report(raw, 0, "30.0.0").status).toBe("unsupported");
    expect(report({ ...raw, numPendingTests: 1 }).status).toBe("skipped");
    expect(report({ ...raw, numPendingTests: undefined }).status).toBe("missing");
    expect(report({ ...raw, numRuntimeErrorTestSuites: 1 }).status).toBe("runtime");
    for (const delta of [{ numPassedTests: 0 }, { success: false }, { testResults: [] },
      { testResults: [null] }, { testResults: [...raw.testResults, ...raw.testResults] }])
      expect(report({ ...raw, ...delta }).status).toBe("missing");
    const testResults = [{ name: "path", status: "failed", assertionResults: [
      { fullName: "failed", ...fail(negative, true) },
      { fullName: "broken", ...fail("TypeError: broken", false) }] }];
    const mixed = report({ ...raw, testResults, success: false, numPassedTests: 0, numFailedTests: 2, numTotalTests: 2 }, 1);
    expect(mixed.rows.map(r => r.kind)).toEqual(["assertion", "runtime"]);
    expect(classifyReproduction(mixed)).toBe("inconclusive");
  });

  it("rebases only stack roots in pinned parameter titles and rejects drift in rows, titles or lines", () => {
    const source = "it.each([new Error('a')])('case %s',fn);";
    const location = { line: 1, column: source.indexOf("('case") + 1 };
    const title =
      "case Error: a\n    at /root/apps/reference/RN/" + suite + ":1:10\n    at f (/root/node_modules/jest/a.js:8:3)";
    const data = (fullName: string) => ({
      ...raw,
      testResults: [{ ...raw.testResults[0]!, assertionResults: [{ ...ok, location, fullName }] }],
    });
    const expected = report(data(title), 0, jestVersion, source).rows;
    const moved = title.replaceAll("/root/", "/checkout/");
    const read = (method: string, code = source) =>
      physicalJestRows(data(method), jestVersion, new Map([["path", { suite, source: code }]]), {
        base: "/root",
        root: "/checkout",
        expected,
      });
    expect(read(moved)).toEqual([[suite, title]]);
    const named = title.replace("at /root/", "at Object.<anonymous> (/root/").replace(":1:10", ":1:10)");
    const relocated = named.replaceAll("/root/", "/checkout/");
    const readNamed = (name: string, code = source) =>
      physicalJestRows(data(name), jestVersion, new Map([["path", { suite, source: code }]]), {
        base: "/root",
        root: "/checkout",
        expected: report(data(named), 0, jestVersion, source).rows,
      });
    expect(readNamed(relocated)).toEqual([[suite, named]]);
    expect(() => readNamed(relocated, source.replace("'a'", "'b'"))).toThrow();
    expect(() => readNamed(relocated.replace(":1:10", ":1:11"))).toThrow();
    expect(() => readNamed(relocated.replace("Error: a", "Error: b"))).toThrow();
    expect(() => readNamed(relocated.replace("a.js:8", "a.js:9"))).toThrow();
    expect(readNamed(relocated.replace("Object.<anonymous>", "Other.<anonymous>"))).not.toEqual([[suite, named]]);
    expect(readNamed(relocated.replace("/checkout/", "/foreign/"))).not.toEqual([[suite, named]]);
    expect(readNamed(relocated.replace(suite, "other.test.ts"))).not.toEqual([[suite, named]]);
    const metadata = " {\n  status: 503,\n  headers: undefined\n}";
    const withFields = (method: string) =>
      physicalJestRows(data(method), jestVersion, new Map([["path", { suite, source }]]), {
        base: "/root",
        root: "/checkout",
        expected: report(data(title + metadata), 0, jestVersion, source).rows,
      });
    expect(withFields(moved + metadata)).toEqual([[suite, title + metadata]]);
    expect(() => withFields(moved + metadata.replace("503", "403"))).toThrow();
    expect(() => read(moved.replace(":1:10", ":2:10"))).toThrow();
    expect(() => read(moved.replace("case", "other"))).toThrow();
    expect(() => read(moved, source.replace("'a'", "'b'"))).toThrow();
    expect(read(moved.replaceAll("/checkout/", "/foreign/"))).not.toEqual([[suite, title]]);
    expect(read("case /checkout/")).toEqual([[suite, "case /checkout/"]]);
  });

  it("distinguishes complete static parameter samples and rejects ambiguous names", () => {
    const code = "it.each([1,2])('same', fn);";
    const t = { ...ok, location: { line: 1, column: code.indexOf("('same'") + 1 } };
    const table = {
      ...raw,
      numTotalTests: 2,
      numPassedTests: 2,
      testResults: [{ name: "path", status: "passed", assertionResults: [t, { ...t }] }],
    };
    const complete = report(table, 0, jestVersion, code);
    expect(complete.status).toBe("complete");
    expect(new Set(complete.rows.map(methodKey)).size).toBe(2);
    const physical = (source: string) => physicalJestRows(table, jestVersion, new Map([["path", { suite, source }]]));
    expect(physical(code).map((row) => row[2])).toEqual(complete.rows.map((r) => r.sample));
    const readonly = "it.each([1,2] as const)('same', fn);";
    const site = { line: 1, column: readonly.indexOf("('same'") + 1 };
    const params = {
      ...table,
      testResults: [{ ...table.testResults[0]!, assertionResults: [1, 2].map(() => ({ ...t, location: site })) }],
    };
    const rows = report(params, 0, jestVersion, readonly);
    expect(rows.status).toBe("complete");
    expect(new Set(rows.rows.map(methodKey)).size).toBe(2);
    expect(
      physicalJestRows(params, jestVersion, new Map([["path", { suite, source: readonly }]])).map((row) => row[2])
    ).toEqual(rows.rows.map((r) => r.sample));
    expect(report(params, 0, jestVersion, readonly.replace("[1,2]", "items")).status).toBe("missing");
    expect(() => physical("it.each(items)('same', fn);")).toThrow();
    expect(() => physical("it.each([1,2,3])('same', fn);")).toThrow();
    expect(report(table).status).toBe("missing");
    expect(report(table, 0, jestVersion, "it.each(items)('same', fn);").status).toBe("missing");
  });
});
const original = sha256("before"), candidate = sha256("after"), fixture = sha256("probes");
const row = (method: string, pass = true, sample?: string): EvidenceRow =>
  pass ? { suite, method, sample, kind: "pass" } : { suite, method, sample, kind: "assertion",
    matcher: "toBe", via: "structured" };
const run = (implementation: string, ...rows: EvidenceRow[]): VersionEvidence =>
  ({ implementation, fixture, status: "complete", rows });
const before = run(original, row("send"), row("refresh", false), row("prefetch", false));
const after = run(candidate, row("refresh"), row("prefetch"), row("send"));
const plan = { original, candidate, fixture, methods: before.rows };

describe("paired caller evidence", () => {
  it("unions platform and agent suites and never truncates required callers to the agent budget", () => {
    const s = { required: ["a", "b"], affected: ["b", "c"], selected: ["c", "d"],
      maxSelected: 2, maxSuites: 4, unresolved: [] };
    expect(planNativeRegression(s).suites).toEqual([{ suite: "a", roles: ["module"] },
      { suite: "b", roles: ["module", "caller"] }, { suite: "c", roles: ["caller", "agent"] },
      { suite: "d", roles: ["agent"] }]);
    expect(planNativeRegression(s).ready).toBe(true);
    const blocked = planNativeRegression({ ...s, maxSelected: 1, maxSuites: 3, unresolved: ["other"] });
    expect(blocked.gaps).toEqual(["agent-budget", "suite-budget", "unknown-caller"]);
    expect(blocked.suites).toHaveLength(4);
  });

  it("keeps a proven regression even when more methods improve or another check is missing", () => {
    const candidateRows = run(candidate, row("refresh"), row("prefetch"), row("send", false));
    const impact = compareNativeImpact(plan, before, candidateRows);
    expect(impact.status).toBe("regression");
    expect(impact.fixed).toHaveLength(2);
    expect(impact.lost.map(r => r.method)).toEqual(["send"]);
    const results = new Map([["concurrency", impact]]);
    expect(decideNativeVerification({ ...plan, required: ["concurrency", "other"] }, results)).toEqual({
      status: "blocked", failed: ["concurrency"], missing: ["other"] });
  });

  it("matches by identity rather than order or count and never accepts a still-failing scenario", () => {
    const ok = compareNativeImpact(plan, before, after);
    expect(ok.status).toBe("pass");
    expect(ok.preserved).toHaveLength(1);
    expect(compareNativeImpact(plan, before, { ...before, implementation: candidate }).status).toBe("unresolved");
    const results = new Map([["regression", ok]]);
    expect(decideNativeVerification({ ...plan, required: ["regression"] }, results).status).toBe("pass");
    const stale = { ...plan, required: ["regression"], candidate: sha256("other") };
    expect(decideNativeVerification(stale, results).status).toBe("inconclusive");
    expect(decideNativeVerification({ ...plan, required: ["regression", "caller"] }, results).status).toBe("inconclusive");
    expect(decideNativeVerification({ ...plan, required: ["regression"] }, results, ["unknown-caller"]).status).toBe("inconclusive");
    expect(decideNativeVerification({ ...plan, required: [] }, results).status).toBe("inconclusive");
  });

  it("refuses missing methods on both sides, duplicate rows, mock-only callers and stale bindings", () => {
    const partial = run(original, row("send"));
    expect(compareNativeImpact(plan, partial, run(candidate, row("send"))).status).toBe("inconclusive");
    for (const override of [
      { implementation: null }, { implementation: original }, { fixture: null }, { fixture: sha256("other") },
      { status: "runtime" as const }, { status: "skipped" as const }, { rows: [] },
      { rows: [row("send"), row("send"), row("prefetch")] },
      { rows: [row("new"), row("refresh"), row("prefetch")] },
      { rows: [row("send", true, "other"), row("refresh"), row("prefetch")] },
      { rows: [{ ...row("send"), suite: "other" }, row("refresh"), row("prefetch")] },
    ]) expect(compareNativeImpact(plan, before, { ...after, ...override }).status).toBe("inconclusive");
    expect(compareNativeImpact({ ...plan, methods: [] }, before, after).status).toBe("inconclusive");
    expect(compareNativeImpact({ ...plan, candidate: original }, before, before).status).toBe("inconclusive");
  });

  it("does not credit an existing failure or a lost existing test to the new probe", () => {
    const existing = [row("old")];
    for (const r of [run(original, row("new", false)), run(original, row("old", false), row("new")),
      run(original, row("old")), run(original, row("old"), row("old"), row("new", false))])
      expect(classifyReproduction(addedEvidence(r, existing))).toBe("inconclusive");
    const valid = addedEvidence(run(original, row("new", false), row("old")), existing);
    expect(classifyReproduction(valid)).toBe("reproduced");
    expect(classifyReproduction(addedEvidence(run(candidate, row("old"), row("new")), existing))).toBe("not-reproduced");
  });
});
