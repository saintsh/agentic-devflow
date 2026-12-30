import { z } from "zod";

// The ledger stores self-reported time only. Queue time includes unattended
// intervals. Overlapping queues share wall time, never reviewer effort.
export const reviewSeconds = z.number().int().min(1).max(86400);
const time = z.string().datetime();
const item = z
  .object({
    binding: z.string().min(1).max(128),
    pendingAt: time,
    // Last observed time is fixed even if a report is opened much later.
    observedThrough: time,
    resolvedAt: time.nullable(),
    decisions: z
      .array(z.object({ hash: z.string().min(1), at: time, seconds: reviewSeconds.nullable() }).strict())
      .max(1000),
  })
  .strict();
const rate = z
  .object({ currency: z.string().regex(/^[A-Z]{3}$/), minorUnitsPerHour: z.number().int().positive().safe() })
  .strict();
export type ApprovalInterval = z.infer<typeof item>;
export function approvalCosts(input: ApprovalInterval[], pricing?: z.infer<typeof rate>) {
  const rows = z.array(item).min(1).max(5000).parse(input);
  const tariff = pricing === undefined ? null : rate.parse(pricing);
  const seen = new Set<string>();
  const events = new Set<string>();
  const timed: number[] = [];
  const waits: number[] = [];
  const spans = rows
    .map((r) => {
      const start = Date.parse(r.pendingAt),
        observed = Date.parse(r.observedThrough),
        end = Date.parse(r.resolvedAt ?? r.observedThrough);
      if (seen.has(r.binding) || start > end || end > observed) throw Error("审批记录重复或时间顺序无效");
      seen.add(r.binding);
      let last = start;
      for (const d of r.decisions) {
        const at = Date.parse(d.at);
        if (events.has(d.hash) || at < last || at > end) throw Error("审批事件重复或不在观察范围");
        events.add(d.hash);
        last = at;
        if (d.seconds !== null) timed.push(d.seconds);
      }
      if (r.resolvedAt !== null) {
        if (!r.decisions.length || last !== end) throw Error("缺少结束审批的决策事件");
        waits.push(end - start);
      }
      return { start, end };
    })
    .sort((a, b) => a.start - b.start);
  let wallMs = 0,
    through = -Infinity,
    sum = 0;
  for (const { start, end } of spans) {
    wallMs += Math.max(0, end - Math.max(start, through));
    through = Math.max(through, end);
    sum += end - start;
  }
  if (!Number.isSafeInteger(sum)) throw Error("等待时间溢出");
  const knownSeconds = timed.reduce((a, b) => a + b, 0);
  const activeSeconds = waits.length === rows.length && timed.length === events.size ? knownSeconds : null;
  const product = tariff && activeSeconds !== null ? tariff.minorUnitsPerHour * activeSeconds : null;
  if (product !== null && !Number.isSafeInteger(product)) throw Error("费用超出可精确计算的范围");
  return {
    requested: rows.length,
    closed: waits.length,
    pending: rows.length - waits.length,
    decisions: events.size,
    timedDecisions: timed.length,
    knownSeconds,
    activeSeconds,
    meanClosedMs: waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : null,
    meanWaitLowerBoundMs: sum / rows.length,
    observedWallMs: wallMs,
    labor: product === null ? null : { currency: tariff!.currency, minorUnits: Math.round(product / 3600) },
  };
}
