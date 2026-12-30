import { deliveryVerdict, TeamCycleSchema, type TeamCycleView } from "@client-agent-os/core-types";
import { digest } from "@client-agent-os/verifier-engine";
import { readReplayFile } from "./quality-replay.js";

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("交付批次与冻结登记、回执或观察窗口不一致");
}
function total(items: number[]) {
  const n = items.reduce((a, b) => a + b, 0);
  check(Number.isSafeInteger(n));
  return n;
}
function percentile(items: number[], q: number) {
  return [...items].sort((a, b) => a - b)[Math.ceil(items.length * q) - 1]!;
}
export function measureTeamCycle(value: unknown): TeamCycleView {
  const c = TeamCycleSchema.parse(value),
    { plan } = c;
  check(c.planPin === digest(plan));
  const start = Date.parse(c.started),
    end = Date.parse(c.cutoff),
    close = Date.parse(c.observedThrough);
  check(Date.parse(plan.frozenAt) <= start && start <= end && end <= close);
  check(c.results.length === plan.members.length && c.reviews.length === plan.members.length);
  for (const list of [
    plan.members.map((m) => m.id),
    plan.members.map((m) => m.registration),
    c.results.map((o) => o.reqId),
    c.results.map((o) => o.receipt),
  ])
    check(new Set(list).size === list.length);
  const defects = new Set<string>();
  const rows: TeamCycleView["rows"] = plan.members.map((member, i) => {
    const o = c.results[i]!,
      r = c.reviews[i]!;
    check(o.id === member.id && r.id === o.id && o.registration === member.registration && r.receipt === o.receipt);
    const a = Date.parse(o.started),
      b = Date.parse(o.finished),
      time = Date.parse(r.at);
    const received = o.received ? Date.parse(o.received) : null;
    const delivered = o.status === "delivered";
    check(start <= a && a <= b && b <= end && end <= time && time <= close);
    check(received === null || (delivered && b <= received && received <= time));
    check(!delivered || (o.stage === "receipt" && o.jobs > 0 && o.calls > 0));
    check(!delivered || received !== null || r.verdict === "unknown");
    check((r.verdict === "defect") === r.defects.length > 0);
    for (const id of r.defects) {
      check(!defects.has(id));
      defects.add(id);
    }
    const interventions = total([o.approvals, o.takeovers, o.manualEdits]);
    const first =
      delivered && o.jobs === 1 && o.calls === 1 && o.recovered && !o.retried && !o.calibrated && interventions === 0;
    check(!o.usage || o.usage.cached <= o.usage.input);
    const tokens = o.usage ? total([o.usage.input, o.usage.output]) : null;
    const review = r.verdict === "defect" ? (delivered ? "escaped" : "blocked") : r.verdict;
    return {
      id: o.id,
      title: member.title,
      module: member.module,
      status: o.status,
      stage: o.stage,
      first,
      interventions,
      jobMs: b - a,
      receiptMs: received === null ? null : received - a,
      tokens,
      review,
      defects: r.defects.length,
    };
  });
  const first = rows.filter((r) => r.first).length,
    delivered = rows.filter((r) => r.status === "delivered").length;
  const complete = rows.filter((r) => r.status === "delivered" && r.review !== "unknown");
  const escaped = total(complete.map((r) => r.defects)),
    affected = complete.filter((r) => r.defects > 0).length;
  const unknown = rows.filter((r) => r.review === "unknown").length;
  const tokens = rows.some((r) => r.tokens === null) ? null : total(rows.map((r) => r.tokens!));
  const jobs = rows.map((r) => r.jobMs),
    receipts = rows.flatMap((r) => (r.receiptMs === null ? [] : [r.receiptMs]));
  return {
    id: plan.id,
    ...(plan.goal ? { verdict: deliveryVerdict(plan.goal, rows.length, first, end - start, tokens) } : {}),
    identity: plan.identity,
    window: plan.window,
    planPin: c.planPin,
    cutoff: c.cutoff,
    observedThrough: c.observedThrough,
    elapsedMs: end - start,
    planned: rows.length,
    first,
    delivered,
    received: receipts.length,
    interventions: total(rows.map((r) => r.interventions)),
    completedReviews: complete.length,
    unknown,
    escaped,
    escapedDeliveries: affected,
    before: defects.size - escaped,
    defectEscapeRate: !unknown && defects.size ? escaped / defects.size : null,
    affectedDeliveryRate: complete.length === delivered && delivered ? affected / delivered : null,
    tokens,
    tokensPerFirst: tokens !== null && first ? tokens / first : null,
    medianJobMs: percentile(jobs, 0.5),
    p90JobMs: percentile(jobs, 0.9),
    medianReceiptMs: receipts.length ? percentile(receipts, 0.5) : null,
    rows,
  };
}

// Inputs are local operator exports, never uploaded by a browser. Recalculate
// every counter and expose only the redacted projection, not the journal.
export function loadTeamCycle(file?: string) {
  if (!file) return;
  try {
    const raw = readReplayFile(file) as Record<string, unknown>;
    const { hash, ...data } = raw;
    check(hash === digest(data));
    return measureTeamCycle(data);
  } catch {
    throw Error("团队交付归档无效，请核对冻结登记、回执和观察证据");
  }
}
