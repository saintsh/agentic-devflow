import {
  BenefitArchiveSchema,
  BenefitBatchSchema,
  type BenefitArchive,
  type BenefitBatch,
  type BenefitPair,
  type BenefitRun,
  type BenefitIssue,
  type BenefitReport,
} from "@client-agent-os/core-types";
import { knowledgeHash } from "./engineering.js";

function ensure(value: unknown): asserts value {
  if (!value) throw Error("交付对照批次缺失、重复或证据不一致");
}
const arms = ["off", "on"] as const;
const elapsed = (run: BenefitRun) => Date.parse(run.finished) - Date.parse(run.started);
export const firstDelivery = (run: BenefitRun) => run.result === "review" && !run.calibration && !run.interventions;

function validate(b: BenefitBatch) {
  ensure(b.size === b.pairs.length && new Set(b.pairs.map((p) => p.module)).size === b.size);
  ensure(Date.parse(b.frozenAt) <= Date.parse(b.started) && Date.parse(b.started) < Date.parse(b.finished));
  const receipts = new Set<string>();
  const firstOff = b.pairs.filter((p) => p.first === "off").length;
  ensure(Math.abs(2 * firstOff - b.size) <= 1);
  const firstEnd: number[] = [],
    secondStart: number[] = [];
  for (const p of b.pairs) {
    const hit = !!p.citations.length;
    ensure((p.on.prompt !== p.off.prompt) === hit);
    ensure(new Set(p.citations.map((c) => c.id)).size === p.citations.length);
    for (const arm of arms) {
      const r = p[arm];
      ensure(!receipts.has(r.receipt));
      receipts.add(r.receipt);
      ensure(
        Date.parse(r.started) >= Date.parse(b.started) &&
          Date.parse(r.finished) <= Date.parse(b.finished) &&
          elapsed(r) > 0
      );
      if (arm === p.first) firstEnd.push(Date.parse(r.finished));
      else secondStart.push(Date.parse(r.started));
      if (r.usage) ensure(r.usage.cached <= r.usage.input && r.agentMs !== null);
      if (r.agentMs !== null) ensure(r.calls === 1 && r.agentMs <= elapsed(r));
      if (r.scopeRejected) ensure(r.result !== "review" && r.tests === "unknown" && !r.originalRuntimeErrors);
      if (r.originalRuntimeErrors) ensure(r.tests === "fail");
      if (!r.calls || r.agentMs === null)
        ensure(
          r.result === "execution" &&
            r.historical === "unknown" &&
            r.source === "unknown" &&
            r.tests === "unknown" &&
            !r.calibration
        );
      if (r.result === "review") {
        ensure(
          r.calls === 1 && r.source === "pass" && r.historical === "pass" && r.testsRebuilt > 0 && r.bundles === 2
        );
        ensure(r.calibration || r.tests === "pass");
      } else ensure(!r.bundles && !r.testsRebuilt);
      if (r.source === "pass") ensure(r.historical === "pass");
    }
  }
  ensure(Math.max(...firstEnd) <= Math.min(...secondStart));
}

export function sealBenefitBatch(raw: unknown): BenefitArchive {
  const batch = BenefitBatchSchema.parse(raw);
  validate(batch);
  return { batch, digest: knowledgeHash(batch) };
}
const sum = (xs: number[]) => xs.reduce((s, n) => s + n, 0);
const fraction = (n: number, d: number) => (d ? n / d : null);
const difference = (a: number | null, b: number | null) => (a === null || b === null ? null : b - a);
function median(values: number[]) {
  if (!values.length) return null;
  const a = values.toSorted((a, b) => a - b);
  return (a[Math.floor((a.length - 1) / 2)]! + a[Math.floor(a.length / 2)]!) / 2;
}
function cost(rows: BenefitRun[]) {
  const known = rows.flatMap((r) => (r.usage ? [r.usage] : []));
  const input = sum(known.map((t) => t.input)),
    output = sum(known.map((t) => t.output)),
    cached = sum(known.map((t) => t.cached));
  const times = rows.map(elapsed);
  return {
    count: rows.length,
    metered: known.length,
    input,
    cached,
    output,
    // A partial sum is never comparable to a fully observed total.
    total: rows.length && rows.length === known.length ? input + output : null,
    uncached: rows.length && rows.length === known.length ? input - cached + output : null,
    agentMs: rows.length && rows.every((r) => r.agentMs !== null) ? sum(rows.map((r) => r.agentMs!)) : null,
    elapsedMs: sum(times),
    meanMs: fraction(sum(times), times.length),
    medianMs: median(times),
  };
}
function aggregate(rows: BenefitRun[]) {
  const first = rows.filter(firstDelivery).length;
  const graded = rows.filter((r) => r.historical !== "unknown");
  const repeated = graded.filter((r) => r.historical === "assertion").length;
  return {
    ...cost(rows),
    first,
    rate: fraction(first, rows.length),
    review: rows.filter((r) => r.result === "review").length,
    adjusted: rows.filter((r) => r.calibration).length,
    executions: rows.filter((r) => r.result === "execution").length,
    calls: sum(rows.map((r) => r.calls)),
    interventions: sum(rows.map((r) => r.interventions)),
    graded: graded.length,
    repeated,
    recurrence: fraction(repeated, graded.length),
    recurrenceBounds: [
      fraction(repeated, rows.length),
      fraction(repeated + rows.length - graded.length, rows.length),
    ] as const,
    evidenceGaps: rows.filter((r) => r.result === "inconclusive").length,
    // Candidates for test review only. A passed source cannot establish a false positive.
    testReview: rows.filter((r) => r.source === "pass" && r.tests === "fail").length,
    sourcePassed: rows.filter((r) => r.source === "pass").length,
    testsPassed: rows.filter((r) => r.tests === "pass").length,
    rebuilt: sum(rows.map((r) => r.testsRebuilt)),
    bundles: sum(rows.map((r) => r.bundles)),
  };
}

function comparison(pairs: BenefitPair[]) {
  const off = aggregate(pairs.map((p) => p.off)),
    on = aggregate(pairs.map((p) => p.on));
  const both = pairs.filter((p) => firstDelivery(p.on) && firstDelivery(p.off));
  const comparable = pairs.filter((p) => p.off.historical !== "unknown" && p.on.historical !== "unknown");
  const recurrences = (arm: "on" | "off") => comparable.filter((p) => p[arm].historical === "assertion").length;
  return {
    off,
    on,
    offFirst: pairs.filter((p) => p.first === "off").length,
    both: both.length,
    gained: on.first - both.length,
    lost: off.first - both.length,
    neither: pairs.length - on.first - off.first + both.length,
    commonDelivery: { off: cost(both.map((p) => p.off)), on: cost(both.map((p) => p.on)) },
    delta: {
      rate: difference(off.rate, on.rate),
      total: difference(off.total, on.total),
      meanMs: difference(off.meanMs, on.meanMs),
      recurrence: fraction(recurrences("on") - recurrences("off"), comparable.length),
      comparable: comparable.length,
      interventions: on.interventions - off.interventions,
    },
  };
}
function review(p: BenefitPair) {
  const issues = new Set<BenefitIssue>();
  for (const arm of arms) {
    const r = p[arm];
    if (r.historical === "assertion") issues.add("recurrence");
    if (r.scopeRejected) issues.add("scope");
    if (r.originalRuntimeErrors) issues.add("runtime");
    if (r.source === "fail") issues.add("source");
    if (r.tests === "fail" || r.calibration) issues.add("tests");
    if (r.interventions) issues.add("manual");
    if (r.historical === "unknown" || !r.usage || r.result === "execution" || r.result === "inconclusive")
      issues.add("evidence");
    if (r.result === "blocked" && r.source === "pass" && r.tests === "pass") issues.add("gate");
  }
  return { module: p.module, issues: [...issues] };
}
function summarize(batch: BenefitBatch) {
  const hits = batch.pairs.filter((p) => p.citations.length);
  return {
    all: comparison(batch.pairs),
    hits: comparison(hits),
    misses: comparison(batch.pairs.filter((p) => !p.citations.length)),
    wallMs: Date.parse(batch.finished) - Date.parse(batch.started),
    reviews: batch.pairs.map(review).filter((i) => i.issues.length),
  };
}
export function readBenefitArchive(raw: unknown): BenefitReport {
  const { batch, digest } = BenefitArchiveSchema.parse(raw);
  ensure(knowledgeHash(batch) === digest);
  validate(batch);
  return { batch, digest, ...summarize(batch) };
}

// Multiple immutable snapshots can be viewed together. Never pool the
// denominators of reruns, different workspaces or different exposure rates.
export function readBenefitHistory(raw: unknown): BenefitReport[] {
  const entries = Array.isArray(raw) ? raw : [raw];
  ensure(entries.length > 0 && entries.length <= 24);
  const reports = entries.map(readBenefitArchive);
  const unique = (keys: string[]) => ensure(new Set(keys).size === keys.length);
  unique(reports.map(({ batch }) => batch.frozen));
  unique(reports.map(({ batch }) => batch.seal));
  unique(reports.flatMap(({ batch }) => batch.pairs.flatMap((p) => [p.on.receipt, p.off.receipt])));
  return reports.toSorted((a, b) => Date.parse(b.batch.finished) - Date.parse(a.batch.finished));
}
