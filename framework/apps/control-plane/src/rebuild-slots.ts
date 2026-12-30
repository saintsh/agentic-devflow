import { availableParallelism, freemem, loadavg } from "node:os";
import { pendingBundlePairs } from "@client-agent-os/verifier-engine";

type Pressure = { cores: number; load: number; load5?: number; freeMiB: number; bundleBacklog: number };
type Policy = "adaptive" | "fixed";
const pressure = (): Pressure => ({
  cores: availableParallelism(),
  load: Number(loadavg()[0]!.toFixed(3)),
  load5: Number(loadavg()[1]!.toFixed(3)),
  freeMiB: Math.floor(freemem() / 2 ** 20),
  bundleBacklog: pendingBundlePairs(),
});

function capacity(p: Pressure | null) {
  if (
    !p ||
    ![p.load, p.load5 ?? p.load, p.freeMiB, p.bundleBacklog].every((n) => Number.isFinite(n) && n >= 0) ||
    !Number.isInteger(p.cores) ||
    p.cores <= 0
  )
    return { ceiling: 1, reason: "unknown" };
  const load = p.load / p.cores;
  const sustained = (p.load5 ?? p.load) / p.cores;
  if (p.freeMiB < 2048) return { ceiling: 1, reason: "memory" };
  if (load >= 1.5) return { ceiling: 1, reason: "load" };
  if (p.bundleBacklog >= 2) return { ceiling: 1, reason: "bundles" };
  if (sustained >= 1.2) return { ceiling: 1, reason: "sustained-load" };
  if (p.freeMiB < 4096) return { ceiling: 2, reason: "memory" };
  if (Math.max(load,sustained) >= 0.95) return { ceiling: 2, reason: "load" };
  if (p.bundleBacklog) return { ceiling: 2, reason: "bundles" };
  return { ceiling: 3, reason: "available" };
}

export type Admission = {
  policy: Policy;
  sample: Pressure | null;
  reason: string;
  ceiling: number;
  active: number;
  waiting: number;
};

// One FIFO per stage across tenants. Re-evaluate queued work when load falls,
// never cancel an active checkout. Bundle admission has its own stricter resource checks.
export class RebuildSlots {
  private active = 0;
  private readonly waiters: Array<(decision: Admission) => void> = [];
  private timer?: NodeJS.Timeout;
  constructor(
    readonly limit: number,
    readonly policy: Policy = "fixed",
    private readonly sample: () => Pressure = pressure
  ) {
    if (![1, 2, 3].includes(limit)) throw Error("工程并发范围为 1 至 3");
    if (!["adaptive", "fixed"].includes(policy)) throw Error("未知工程调度策略");
  }
  private drain() {
    clearTimeout(this.timer);
    if (!this.waiters.length || this.active >= this.limit) return;
    let sample: Pressure | null;
    try {
      sample = this.sample();
    } catch {
      sample = null;
    }
    const plan = this.policy === "adaptive" ? capacity(sample) : { ceiling: this.limit, reason: "fixed" };
    const ceiling = Math.min(this.limit, plan.ceiling);
    while (this.waiters.length && this.active < ceiling) {
      const admit = this.waiters.shift()!;
      admit({
        policy: this.policy,
        sample,
        reason: plan.reason,
        ceiling,
        active: ++this.active,
        waiting: this.waiters.length,
      });
    }
    if (this.waiters.length && ceiling < this.limit) this.timer = setTimeout(() => this.drain(), 2000).unref();
  }
  async run<T>(current: () => void, work: (waitMs: number, decision: Admission) => Promise<T>) {
    current();
    const queued = performance.now();
    const decision = await new Promise<Admission>((resolve) => {
      this.waiters.push(resolve);
      this.drain();
    });
    try {
      current();
      return await work(Math.round(performance.now() - queued), decision);
    } finally {
      this.active--;
      this.drain();
    }
  }
}
export const rebuildSlots = new RebuildSlots(
  Number(process.env.AOS_RN_REBUILD_CONCURRENCY ?? "2"),
  (process.env.AOS_RN_REBUILD_POLICY ?? "adaptive") as Policy
);
// A model slot ends at the sealed turn. Tests and builds never hold one.
export const generationSlots = new RebuildSlots(3);
