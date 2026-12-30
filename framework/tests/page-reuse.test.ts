import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startControlPlane } from "@client-agent-os/control-plane";
import {
  ReplayTrustSchema, ReuseMatrixSchema, ReuseRecordSchema, type ReuseRecord, type ReuseSeries,
} from "@client-agent-os/core-types";
import { storeProof } from "../packages/verifier-engine/src/change-evidence.js";
import { NonAssertionFailure, normalizeJest } from "../packages/verifier-engine/src/jest-replay.js";
import { planPageRepair } from "../packages/verifier-engine/src/page-gap.js";
import { digest, sha256 } from "../packages/verifier-engine/src/manifest.js";
import { evaluateReuse, reviewPageReuse } from "../packages/verifier-engine/src/reuse-evidence.js";
import { mergeVersions, transferSuite } from "../packages/verifier-engine/src/reuse-subject.js";

const versions = { base: sha256("ok"), dropPage: sha256("d"), appendAll: sha256("a"), withinPage: sha256("w") };
const site = { symbol: "combine", first: 1, last: 8, bodySha256: sha256("body"),
  replacements: { dropPage: "{ return old; }", appendAll: "{ return [...old, ...page]; }", withinPage: "{ return old.concat(page); }" } };
const cases = [
  { id: "repeat", dropPage: true, appendAll: true, withinPage: true },
  { id: "new", dropPage: true, appendAll: false, withinPage: false },
  { id: "empty", dropPage: false, appendAll: false, withinPage: false },
];
const event = "actionMore";
const test = "RN/__tests__/base.test.tsx";
function series(suite: string): ReuseSeries {
  const run = (kind?: "dropPage" | "appendAll" | "withinPage") => ({
    durationMs: 1, tests: cases.map(row => ({
      suite, method: event + " " + row.id,
      ...(kind && row[kind] ? { status: "failed" as const, matcher: "toBe", expected: true, actual: false } :
        { status: "passed" as const }),
    })),
  });
  return { base: run(), dropPage: run("dropPage"), appendAll: run("appendAll"), withinPage: run("withinPage") };
}
function example(): ReuseRecord {
  const target = { title: "rows", scenario: "paginate", source: "RN/rows.ts", symbol: "combine",
    reference: "RN/__tests__/rows.test.tsx", requirement: "rows.md", policy: "first", interventions: [] };
  const other = { ...target, source: "RN/gallery.ts", reference: "RN/__tests__/gallery.test.tsx", policy: "replace" };
  const matrix = { baseline: randomUUID(), receiptSha256: sha256("prior"), adapterSha256: sha256("adapter"), targets: [target, other] };
  const testSha256 = sha256("suite");
  const existing = series(target.reference);
  existing.withinPage = existing.base;
  const boundary = series(other.reference);
  delete boundary.withinPage;
  const stamps = { referenceSha256: sha256("test"), requirementSha256: sha256("doc") };
  return ReuseRecordSchema.parse({
    version: "m2.6.reuse", id: randomUUID(), executedAt: new Date().toISOString(), head: "c".repeat(40),
    matrix, matrixSha256: digest(matrix),
    control: { site, previousBodySha256: sha256("previous"), source: "RN/base.ts", test, testSha256, event, versions, cases, reports: series(test) },
    trials: [
      { ...stamps, site, source: target.source, existing, versions, direct: { stage: "discovery", reason: "ambiguous" },
        transfer: { testSha256, reports: series(test) } },
      { ...stamps, site: { ...site, replacements: { ...site.replacements, withinPage: undefined } }, source: other.source, existing: boundary, versions: { ...versions, withinPage: undefined },
        direct: { stage: "policy" } },
    ],
  });
}

it("separates blocked generation, an unexecuted denominator, existing suites, function transfer, and other policies", () => {
  const record = example();
  expect(evaluateReuse(record)).toMatchObject({
    eligible: 1, generated: 0, validated: 0, modelCalls: 0, direct: { detected: 0, total: 0 },
    existing: { detected: 2, total: 3 }, transfer: { detected: 3, total: 3 }, boundary: { detected: 2, total: 2 },
    mutationScore: { before: 2, after: 2, assessed: 3, excluded: 0 },
  });
  const { dropPage } = record.trials[0]!.transfer!.reports;
  dropPage.tests[0] = { ...dropPage.tests[0]!, status: "passed", matcher: undefined, expected: undefined, actual: undefined };
  expect(evaluateReuse(record).transfer).toMatchObject({ detected: 2, total: 3, inconclusive: 0 });
  const mutant = record.trials[1]!.existing.dropPage;
  delete mutant.tests[0]!.matcher;
  expect(() => evaluateReuse(record)).toThrow(/异常状态/);
  mutant.inconclusive = true;
  expect(evaluateReuse(record).boundary).toMatchObject({ detected: 1, total: 2, inconclusive: 1 });
});

it("counts successful generation separately from verified detection and excludes assisted runs", () => {
  const r = example(), trial = r.trials[0]!;
  const generation = { durationMs: 1 };
  const reports = series(r.matrix.targets[0]!.reference);
  trial.direct = { stage: "executed", event, reports, designSha256: sha256("design"), generation, testSha256: sha256("test"),
    review: { decision: { verdict: "pass", risks: [], summary: "ok" }, usage: generation } };
  expect(evaluateReuse(ReuseRecordSchema.parse(r))).toMatchObject({ generated: 1, validated: 1, modelCalls: 2 });
  reports.withinPage = reports.base;
  expect(evaluateReuse(r)).toMatchObject({ generated: 1, validated: 0, direct: { detected: 2, total: 3 } });
  r.matrix.targets[0]!.interventions.push("binding");
  r.matrixSha256 = digest(r.matrix);
  expect(evaluateReuse(r)).toMatchObject({ generated: 0, validated: 0, interventions: 1, direct: { total: 0 } });
});

it("rejects changed calibration, evidence substitution, policy mixing and missing reports", () => {
  const check = (mutate: (r: ReuseRecord) => void) => {
    const r = example();
    mutate(r);
    expect(() => evaluateReuse(r)).toThrow();
  };
  check(r => r.matrix.targets.reverse());
  check(r => r.control.reports.dropPage = r.control.reports.base);
  check(r => r.trials[0]!.existing.base.tests.pop());
  check(r => r.trials[0]!.transfer!.reports.appendAll.tests[0]!.matcher = "toEqual");
  check(r => r.trials[0]!.transfer!.reports.appendAll.tests[0]!.actual = true);
  check(r => r.trials[0]!.transfer!.reports.appendAll.tests[0]!.method = "unexpected");
  check(r => r.trials[0]!.versions.appendAll = versions.base);
  check(r => r.trials[1]!.transfer = r.trials[0]!.transfer);
  check(r => r.trials[0]!.existing.base.tests[0]!.status = "failed");
  check(r => delete r.trials[0]!.existing.withinPage);
});

it("refuses duplicate and untrusted subjects and mixed-purpose trust records", () => {
  const { matrix, id } = example(), target = matrix.targets[0]!;
  for (const targets of [[target, target], [{ ...target, source: "RN/../bad.ts" }], [{ ...target, symbol: "run();" }],
    [{ ...target, fixture: "arbitrary code" }], [matrix.targets[1]]])
    expect(ReuseMatrixSchema.safeParse({ ...matrix, targets }).success).toBe(false);
  const publicKey = "-----BEGIN PUBLIC KEY-----";
  expect(ReplayTrustSchema.safeParse([{ run: id, publicKey, developerKey: publicKey, kind: "reuse" }]).success).toBe(false);
});

it("only substitutes functions sharing an imported row type and ID, preserving the complete seed", () => {
  const name = { source: "RN/a.ts", symbol: "combine" };
  const fn = 'import type {Row} from "./api"; export function combine(item: Row[], page: Row[]): Row[] { return page.filter(x => x.id); }';
  const merged = mergeVersions(name, fn, "id");
  expect(merged.sources.withinPage).toContain("!item.some");
  expect(merged.sources.withinPage).not.toContain("filter(item =>");
  expect(mergeVersions(name, fn, "other").sources.withinPage).toBeUndefined();
  expect(mergeVersions(name, fn.replace("./api", "./diff"), "id", merged.rowType).sources.withinPage).toBeUndefined();
  expect(() => mergeVersions(name, fn.replace("page: Row", "page: Other"), "id")).toThrow(/数组/);
  const seed = Buffer.from("test('a', () => {});\n");
  const result = transferSuite(seed, { ...name, test }, { source: "RN/b.ts", symbol: "joinRows" });
  expect(result.subarray(0, seed.length)).toEqual(seed);
  expect(result.toString()).toContain('jest.requireActual("./../b").joinRows');
});

it("keeps non-assertion failures fatal for delivery, retaining only sanitized complete results", () => {
  const raw = { success: false, numTotalTests: 1, numFailedTests: 1, numPassedTests: 0, numPendingTests: 0, numTodoTests: 0,
    numRuntimeErrorTestSuites: 0, testResults: [{ name: "suite", status: "failed",
      assertionResults: [{ fullName: "load", status: "failed", failureDetails: [{ message: "private stack" }] }] }] };
  const parse = () => normalizeJest(raw, 1, new Map([["suite", test]]), 1);
  expect(parse).toThrow(NonAssertionFailure);
  try { parse(); } catch (err) {
    expect(JSON.stringify((err as NonAssertionFailure).report)).not.toContain("private stack");
  }
  raw.numPendingTests = 1;
  expect(parse).toThrow(/未完整/);
});

it("rechecks the trusted signature on each read without granting delivery privileges", async () => {
  const dir = mkdtempSync(join(tmpdir(), "reuse-"));
  try {
    const key = generateKeyPairSync("ed25519");
    const publicKey = key.publicKey.export({ type: "spki", format: "pem" }).toString();
    const r = example(), run = r.id;
    const root = join(dir, "project-reuse");
    mkdirSync(root);
    storeProof(root, run, r, key.privateKey);
    expect(reviewPageReuse(dir, run, publicKey).metrics).toEqual(evaluateReuse(r));
    const plane = await startControlPlane({ configPath: "agentic.config.example.yaml", port: 0, seedDemo: false,
      sqlitePath: join(dir, "db"), artifactsDir: dir, projectReplays: [{ kind: "reuse", run, publicKey }] });
    try {
      const url = plane.url + "/api/project-replays/" + run;
      expect(await (await fetch(url)).json()).toMatchObject({ metrics: evaluateReuse(r), result: { qaReady: false, integrationReady: false } });
      writeFileSync(join(root, run, "record.json"), "{}");
      expect((await fetch(url)).status).toBe(409);
    } finally { await plane.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("isolates unexecuted or invalid mutations and cannot call a missing result a kill", () => {
  for (const problem of ["environment", "invalid", "timeout"] as const) {
    const record = example();
    record.trials[0]!.existing.dropPage = { problem, tests: [], durationMs: 1 };
    const metrics = evaluateReuse(ReuseRecordSchema.parse(record));
    expect(metrics.existing).toMatchObject({ total: 3, detected: 1, [problem]: 1 });
    expect(metrics.mutationScore).toEqual({ before: 1, after: 1, assessed: 2, excluded: 1 });
    expect(metrics.criticalPassed).toBe(false);
  }
  const record = example();
  record.trials[1]!.existing.appendAll = { problem: "equivalent", tests: [], durationMs: 0 };
  expect(() => evaluateReuse(record)).toThrow(/等价/);
  record.trials[1]!.versions.appendAll = versions.base;
  expect(evaluateReuse(record).boundary).toMatchObject({ equivalent: 1, detected: 1 });
});

it("excludes a survivor with no independent behavioral witness from the mutation score, keeping it in the total", () => {
  const r = example(), trial = r.trials[0]!;
  trial.transfer!.reports.withinPage = trial.transfer!.reports.base;
  expect(evaluateReuse(r)).toMatchObject({ existing: { total: 3, detected: 2 }, criticalPassed: false,
    mutationScore: { assessed: 2, excluded: 1, before: 2, after: 2 } });
});

it("amplifies only an unambiguous page with an existing ID-order assertion and a survived mutation", () => {
  const r = example(), t = r.matrix.targets[0]!, existing = r.trials[0]!.existing;
  const code = `describe("actionMore", () => {
    it("repeat", async () => {
      api.mockResolvedValueOnce({items: [row("old"), row("new")]});
      await act(async () => view.loadMore());
      expect(view.rows.map(item => item.id)).toEqual(["old", "new"]);
    });
  });`;
  const plan = (source: string) => planPageRepair(t, Buffer.from(source), "id", existing, versions.withinPage);
  const extra = plan(code)!;
  expect(extra.stamp.origin).toBe("actionMore repeat");
  expect(extra.bytes.toString()).toContain('row("new"), row("new")');
  expect(extra.bytes.toString()).toContain('JSON.stringify(["old", "new"])');
  expect(plan(code + code)).toBeUndefined();
  expect(plan(code.replace("item.id", "item.label"))).toBeUndefined();
  expect(plan(code.replace('row("new")', "row(payload())"))).toBeUndefined();
  existing.withinPage = existing.dropPage;
  expect(plan(code)).toBeUndefined();
});

it("requires a green expanded baseline, stable old outcomes and the added M2.4 assertion against the exact survivor", () => {
  const r = example(), t = r.trials[0]!, suite = r.matrix.targets[0]!.reference;
  const method = "actionMore m26-duplicate-page-id";
  const reports = structuredClone(t.existing);
  for (const key of ["base", "dropPage", "appendAll", "withinPage"] as const) {
    const prior = structuredClone(t.existing[key]!);
    const row = key === "base" ? { suite, method, status: "passed" as const } :
      { suite, method, status: "failed" as const, matcher: "toBe", expected: true, actual: false };
    reports[key] = { tests: [...prior.tests, row], durationMs: 2 };
  }
  t.repair = { method, reports, targetSha256: versions.withinPage, line: 42,
    testSha256: sha256("expanded"), origin: reports.base.tests[0]!.method };
  expect(evaluateReuse(ReuseRecordSchema.parse(r))).toMatchObject({ repairs: 1, criticalPassed: true,
    existing: { detected: 2 }, strengthened: { detected: 3 }, mutationScore: { before: 2, after: 3, assessed: 3, excluded: 0 } });
  reports.withinPage!.tests.at(-1)!.matcher = "toEqual";
  expect(() => evaluateReuse(r)).toThrow(/布尔/);
  reports.withinPage!.tests.at(-1)!.matcher = "toBe";
  reports.appendAll.tests.pop();
  expect(() => evaluateReuse(r)).toThrow(/集合变化/);
  t.repair.targetSha256 = versions.dropPage;
  expect(() => evaluateReuse(r)).toThrow(/漏检版本/);
});
