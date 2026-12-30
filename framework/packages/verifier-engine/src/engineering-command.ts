import { statfsSync } from "node:fs";
import { availableParallelism, freemem, loadavg } from "node:os";

export type EngineeringStage =
  | "checkout"
  | "store"
  | "install"
  | "postinstall"
  | "jest-version"
  | "jest"
  | "lint"
  | "types"
  | "integrity"
  | "bundle-ios"
  | "bundle-android"
  | "pnpm-version";
export function engineeringPressure(root: string) {
  const fs = statfsSync(root);
  const [recent, sustained] = loadavg();
  return {
    cores: availableParallelism(),
    load: recent!,
    load5: sustained!,
    freeMiB: Math.floor(freemem() / 2 ** 20),
    diskMiB: Math.floor((fs.bavail * fs.bsize) / 2 ** 20),
  };
}
type Pressure = ReturnType<typeof engineeringPressure>;
export type EngineeringRecord = {
  stage: EngineeringStage;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  status: "pass" | "signal" | "exit" | "timeout" | "resource" | "error";
  exitCode: number | null;
  signal: string | null;
  samples: number;
  missed: number;
  resources: { cores: number; peakLoad: number; peakLoad5: number; minFreeMiB: number; minDiskMiB: number } | null;
};

export class EngineeringFailure extends Error {
  constructor(readonly record: EngineeringRecord, readonly history: readonly EngineeringRecord[]) {
    super("隔离工程命令未通过 " + record.stage + " " + record.status);
  }
}
class LowDisk extends Error {}

// Collect aggregate host pressure, never child argv, output, environment or error text.
// One shared history per checkout includes siblings that finish after the first failure.
export async function runEngineeringCommand<T>(
  stage: EngineeringStage,
  root: string,
  history: EngineeringRecord[],
  execute: () => Promise<T>,
  probe: (path: string) => Pressure = engineeringPressure
) {
  const start = performance.now(),
    startedAt = new Date().toISOString();
  let resources: EngineeringRecord["resources"] = null,
    samples = 0,
    missed = 0;
  const sample = () => {
    try {
      const p = probe(root);
      if (![p.cores, p.load, p.load5, p.freeMiB, p.diskMiB].every((n) => Number.isFinite(n) && n >= 0) || !p.cores)
        throw Error();
      resources = {
        cores: p.cores,
        peakLoad: Math.max(resources?.peakLoad ?? 0, p.load),
        peakLoad5: Math.max(resources?.peakLoad5 ?? 0, p.load5),
        minDiskMiB: Math.min(resources?.minDiskMiB ?? Infinity, p.diskMiB),
        minFreeMiB: Math.min(resources?.minFreeMiB ?? Infinity, p.freeMiB),
      };
      samples++;
      return p;
    } catch {
      missed++;
      return undefined;
    }
  };
  const initial = sample();
  const timer = setInterval(sample, 1000).unref();
  const finish = (status: EngineeringRecord["status"], exitCode: number | null, signal: string | null) => {
    clearInterval(timer);
    sample();
    const record = {
      stage,
      status,
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - start),
      exitCode,
      signal,
      samples,
      missed,
      resources,
    };
    history.push(record);
    return record;
  };
  try {
    if (
      ["checkout", "install", "bundle-ios", "bundle-android"].includes(stage) &&
      (!initial || initial.diskMiB < 10 * 1024)
    )
      throw new LowDisk();
    const result = await execute();
    finish("pass", 0, null);
    return result;
  } catch (error) {
    const e = error as { code?: unknown; signal?: unknown; killed?: boolean } | null;
    const code = typeof e?.code === "number" && Number.isSafeInteger(e.code) ? e.code : null;
    const signal = typeof e?.signal === "string" && /^SIG[A-Z0-9]{1,12}$/.test(e.signal) ? e.signal : null;
    const status =
      error instanceof LowDisk
        ? "resource"
        : e?.code === "ETIMEDOUT" || (e?.killed && signal === "SIGTERM")
        ? "timeout"
        : signal
        ? "signal"
        : code !== null
        ? "exit"
        : "error";
    throw new EngineeringFailure(finish(status, code, signal), history);
  }
}
