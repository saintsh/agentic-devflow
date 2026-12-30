import {
  BudgetSchema,
  complexity,
  modelBudgets,
  RoutingArchiveSchema,
  RoutingBatchSchema,
  tiers,
  type Budget,
  type RoutingAttempt,
  type RoutingBatch,
  type RoutingReport,
  type RoutingTotals,
  type Tier,
  type TierDecision,
  type RoutingRisk,
  type PairedDecision,
} from "@client-agent-os/core-types";
import { knowledgeHash } from "./engineering.js";

const reference: Budget = "astra-high";
const minimum = 10,
  quality = 80;
const elapsed = (r: RoutingAttempt) => Date.parse(r.finished) - Date.parse(r.started);
const firstDelivery = (r: RoutingAttempt) =>
  r.result === "review" && r.calls === 1 && !r.calibration && !r.interventions;
function requireProof(ok: unknown): asserts ok {
  if (!ok) throw Error("模型调度对照证据缺失或不一致");
}
function validate(batch: RoutingBatch) {
  const seen = new Set<string>();
  const distinct = (value: string) => {
    requireProof(!seen.has(value));
    seen.add(value);
  };
  const start = Date.parse(batch.started),
    end = Date.parse(batch.finished);
  requireProof(Date.parse(batch.frozenAt) <= start && start < end);
  const times = BudgetSchema.options.map(() => ({ first: end, last: start }));
  for (const m of batch.members) {
    distinct(m.module);
    distinct(m.prompt);
    distinct(m.contract);
    const arms = new Set<Budget>(),
      periods = new Set<number>();
    for (const a of m.attempts) {
      distinct(a.receipt);
      distinct(a.policy);
      arms.add(a.arm);
      periods.add(a.period);
      const t = times[a.period - 1]!;
      t.first = Math.min(t.first, Date.parse(a.started));
      t.last = Math.max(t.last, Date.parse(a.finished));
      requireProof(
        a.prompt === m.prompt && Date.parse(a.started) >= start && Date.parse(a.finished) <= end && elapsed(a) > 0
      );
      if (a.agentMs === null) requireProof(a.result === "execution" && !a.observed && !a.usage);
      else requireProof(a.calls === 1 && a.agentMs > 0 && a.agentMs <= elapsed(a));
      if (a.usage) requireProof(a.usage.cached <= a.usage.input && a.usage.input > 0 && a.usage.output > 0);
      if (a.result === "review") requireProof(a.calls === 1 && a.testsRebuilt > 0 && a.bundles === 2);
      if (a.calibration) requireProof(a.calls === 1);
    }
    requireProof(arms.size === 4 && periods.size === 4);
  }
  for (let i = 1; i < times.length; i++) requireProof(times[i - 1]!.last <= times[i]!.first);
  for (const t of tiers) requireProof(batch.members.some((m) => complexity(m.risk) === t));
}
export function sealRoutingBatch(raw: unknown) {
  const batch = RoutingBatchSchema.parse(raw);
  validate(batch);
  return { batch, digest: knowledgeHash(batch) };
}
type Members = RoutingBatch["members"];
const attempt = (m: Members[number], arm: Budget) => m.attempts.find((r) => r.arm === arm)!;
function totals(members: Members): RoutingTotals[] {
  if (!members.length) return [];
  return BudgetSchema.options.map((arm) => {
    const runs = members.map((m) => attempt(m, arm)),
      n = runs.length;
    const times = runs.map(elapsed).sort((a, b) => a - b);
    const sum = (fn: (r: RoutingAttempt) => number) => runs.reduce((t, r) => t + fn(r), 0);
    const metered = runs.filter((r) => r.usage).length;
    const input = sum((r) => r.usage?.input ?? 0),
      cached = sum((r) => r.usage?.cached ?? 0),
      output = sum((r) => r.usage?.output ?? 0);
    return {
      arm,
      ...modelBudgets[arm],
      count: n,
      passed: runs.filter(firstDelivery).length,
      metered,
      observed: runs.filter((r) => r.observed).length,
      input,
      cached,
      output,
      total: metered === n ? input + output : null,
      uncached: metered === n ? input - cached + output : null,
      elapsedMs: sum(elapsed),
      medianMs: (times[Math.floor((n - 1) / 2)]! + times[Math.floor(n / 2)]!) / 2,
      agentMs: runs.every((r) => r.agentMs !== null) ? sum((r) => r.agentMs!) : null,
      interventions: sum((r) => r.interventions),
      calibrated: runs.filter((r) => r.calibration).length,
      errors: runs.filter((r) => r.result === "execution" || r.result === "inconclusive").length,
    };
  });
}
function decide(tier: Tier, members: Members): TierDecision {
  const rows = totals(members);
  const keep = (reason: TierDecision["reason"], candidate: Budget | null = null) => ({
    tier,
    rows,
    candidate,
    selected: reference,
    reason,
  });
  if (rows.some((r) => r.total === null || r.interventions || r.errors)) return keep("incomplete");
  const base = rows.find((r) => r.arm === reference)!;
  // Never sacrifice a success of the reference arm for a lower token count.
  const eligible = rows.filter(
    (r) =>
      r.passed * 100 >= quality * r.count &&
      members.every((m) => !firstDelivery(attempt(m, reference)) || firstDelivery(attempt(m, r.arm)))
  );
  const best = eligible.sort(
    (a, b) => b.passed - a.passed || a.uncached! - b.uncached! || a.total! - b.total! || a.elapsedMs - b.elapsedMs
  )[0];
  if (!best) return keep("quality");
  if (members.length < minimum) return keep("too-few", best.arm);
  if (
    best.arm === reference ||
    (best.passed === base.passed && (best.uncached! >= base.uncached! || best.elapsedMs > base.elapsedMs))
  )
    return keep("reference", best.arm);
  return { tier, rows, candidate: best.arm, selected: best.arm, reason: "qualified" };
}
export function routingReport(raw: unknown): RoutingReport {
  const { batch, digest } = RoutingArchiveSchema.parse(raw);
  requireProof(digest === knowledgeHash(batch));
  validate(batch);
  return {
    batch,
    digest,
    reference,
    minimum,
    quality,
    totals: totals(batch.members),
    matched: totals(batch.members.filter((m) => m.attempts.every(firstDelivery))),
    decisions: tiers.map((t) =>
      decide(
        t,
        batch.members.filter((m) => complexity(m.risk) === t)
      )
    ),
  };
}
export function scheduleModel(risk: RoutingRisk, report: RoutingReport) {
  const arm = report.decisions.find((d) => d.tier === complexity(risk))!.selected;
  return { version: "routing-v1", mode: "adaptive", evidence: report.digest, risk, arm } as const;
}

// Trial only. Keep normal scheduling and its minimum sample size independent.
// Compare the two effort levels on identical historical prompts. A lower total
// cannot offset a lost first delivery on a previously successful task.
export function pairedDecision(risk: RoutingRisk, report: RoutingReport): PairedDecision {
  const tier = complexity(risk);
  const members = report.batch.members.filter((m) => complexity(m.risk) === tier);
  const decide = (reason: PairedDecision["reason"]): PairedDecision => ({
    tier,
    evidence: report.digest,
    historicalPairs: members.length,
    reason,
    selected: reason === "saves" ? "astra-low" : "astra-high",
    comparison: reason === "saves" ? "astra-high" : "astra-low",
  });
  const rows = totals(members);
  const low = rows.find((r) => r.arm === "astra-low"),
    high = rows.find((r) => r.arm === "astra-high");
  if (
    members.length < 2 ||
    !low ||
    !high ||
    [low, high].some(
      (r) => r.interventions || r.errors || r.total === null || r.uncached === null || r.agentMs === null
    )
  )
    return decide("unreliable");
  if (
    low.passed * 100 < quality * members.length ||
    members.some((m) => firstDelivery(attempt(m, "astra-high")) && !firstDelivery(attempt(m, "astra-low")))
  )
    return decide("quality");
  if (low.total! >= high.total! || low.uncached! >= high.uncached! || low.elapsedMs > high.elapsedMs)
    return decide("cost");
  return decide("saves");
}
