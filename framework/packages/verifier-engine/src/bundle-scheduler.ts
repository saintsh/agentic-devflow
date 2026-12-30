import { engineeringPressure } from "./engineering-command.js";

type Sample = { cores: number; load: number; load5?: number; freeMiB: number; diskMiB: number };
export type BundlePolicy = "single" | "adaptive";
// A second isolated checkout is optional. The first pair and legacy
// (unkeyed) callers retain the original exclusive, all-settled behavior.
function capacity(sample: Sample | null) {
  if (
    !sample ||
    ![sample.freeMiB, sample.diskMiB, sample.cores, sample.load, sample.load5 ?? sample.load].every((n) => Number.isFinite(n) && n >= 0) ||
    !Number.isInteger(sample.cores)
  )
    return "unknown";
  if (sample.diskMiB < 30 * 1024) return "disk";
  if (sample.cores < 12) return "cores";
  if (sample.freeMiB < 4096) return "memory";
  if (Math.max(sample.load, sample.load5 ?? sample.load) > sample.cores * 1.2) return "load";
  return "available";
}
export type BundleAdmission = { policy: BundlePolicy; sample: Sample | null; reason: string; active: number; ceiling: number };
type Entry = { root?: string; admit: (ticket: BundleAdmission) => void };

// One process-wide FIFO. Reserve both platforms together, never schedule two
// writers on one checkout. Reconsider pressure only for new admissions.
export class BundleQueue {
  private readonly pending: Entry[] = [];
  private readonly active = new Set<string | undefined>();
  private timer?: NodeJS.Timeout;
  constructor(readonly policy: BundlePolicy = "single", private sample: (root: string) => Sample = engineeringPressure) {
    if (policy !== "single" && policy !== "adaptive") throw Error("Unknown bundle policy");
  }
  get waiting() {
    return this.pending.length;
  }
  private drain() {
    clearTimeout(this.timer);
    while (this.pending.length && this.active.size < 2) {
      const head = this.pending[0]!,
        key = head.root;
      if (this.active.size && (!key || this.active.has(undefined) || this.active.has(key))) return;
      let sample: Sample | null = null;
      if (this.policy === "adaptive" && key) {
        try {
          sample = this.sample(key);
        } catch {
          sample = null;
        }
      }
      const reason = this.policy === "single" ? "single" : !key ? "exclusive" : capacity(sample);
      const ceiling = reason === "available" ? 2 : 1;
      if (this.active.size >= ceiling) {
        if (this.policy === "adaptive") this.timer = setTimeout(() => this.drain(), 2000).unref();
        return;
      }
      this.pending.shift();
      this.active.add(key);
      head.admit({ policy: this.policy, active: this.active.size, ceiling, sample, reason });
    }
  }
  async run(check: () => void, build: (platform: "ios" | "android") => Promise<unknown>, root?: string) {
    const key = root || undefined;
    const waiting = performance.now();
    const admission = await new Promise<BundleAdmission>((admit) => {
      this.pending.push({ root: key, admit });
      this.drain();
    });
    try {
      const acquired = performance.now();
      check();
      const started = performance.now();
      const measure = async (platform: "ios" | "android") => {
        const at = performance.now();
        await build(platform);
        return Math.round(performance.now() - at);
      };
      const [ios, android] = await Promise.allSettled([measure("ios"), measure("android")]);
      if (ios.status === "rejected") throw ios.reason;
      if (android.status === "rejected") throw android.reason;
      return {
        bundleQueueMs: Math.round(acquired - waiting),
        bundleMs: Math.round(performance.now() - started),
        iosMs: ios.value,
        androidMs: android.value,
        parallelPairs: admission.active,
        ...(key ? { bundleAdmission: admission } : {}),
      };
    } finally {
      this.active.delete(key);
      this.drain();
    }
  }
}
export const bundleQueue = new BundleQueue((process.env.AOS_RN_BUNDLE_POLICY ?? "single") as BundlePolicy);
export const pendingBundlePairs = () => bundleQueue.waiting;
