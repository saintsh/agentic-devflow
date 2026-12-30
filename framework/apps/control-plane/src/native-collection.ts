import { setTimeout as pause } from "node:timers/promises";
import { digest } from "@client-agent-os/verifier-engine";
import type { Task } from "@client-agent-os/durable-engine";

export type ReadFault = { path: string; attempt: number; cause: string };
type Options = { request?: typeof fetch; signal?: AbortSignal; onRetry?: (fault: ReadFault) => void };
const transient = new Set([408, 429, 502, 503, 504]);

// A lost read is safe to repeat. Do not expose a method or body option here.
export async function readNativeResource<T>(origin: string, path: string, opts: Options = {}): Promise<T> {
  if (!/^(requirements|jobs\/[\w-]+(?:\/proposals)?)$/.test(path)) throw Error("不支持的采集路径");
  const url = new URL(origin);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.protocol !== "http:" || url.origin !== origin)
    throw Error("仅支持本机工作台");
  for (let n = 1; n <= 3; n++) {
    opts.signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(30000);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    let cause = "transport",
      response: Response | undefined,
      text: string | undefined;
    try {
      response = await (opts.request ?? fetch)(origin + "/api/" + path, {
        method: "GET",
        redirect: "error",
        signal,
        headers: { origin, connection: "close", "cache-control": "no-store" },
      });
      cause = "body";
      text = await response.text();
    } catch (error) {
      opts.signal?.throwIfAborted();
      const code = (error as { cause?: { code?: string } })?.cause?.code;
      if (timeout.aborted) cause = "timeout";
      else if (typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code)) cause += "/" + code;
    }
    if (response && !response.ok) {
      if (!transient.has(response.status)) throw Error(path + " HTTP " + response.status);
      cause = "HTTP " + response.status;
    } else if (text !== undefined) {
      // A fully received invalid document or bad receipt is a protocol error.
      return JSON.parse(text) as T;
    }
    if (n === 3) throw Error(path + " 采集重试已耗尽 " + cause);
    opts.onRetry?.({ path, attempt: n, cause });
    await pause(75 * n, undefined, { signal: opts.signal });
  }
  throw Error("采集失败");
}

type Expected = { jobId: string; reqId: string; revision: number; policy: string };
type Job = Omit<Task, "key" | "lease" | "body"> & {
  result?: unknown;
  receipt?: unknown;
  nativeReceipt?: Record<string, unknown>;
};

export function validateNativeJob(value: Job, expected: Expected) {
  const { result, receipt, nativeReceipt, ...job } = value;
  if (
    job.jobId !== expected.jobId ||
    job.reqId !== expected.reqId ||
    job.revision !== expected.revision ||
    job.action !== "dev" ||
    job.executor !== "ai/native-codex" ||
    receipt !== undefined
  )
    throw Error("交付任务标识不一致");
  if (["queued", "running", "cancelling"].includes(job.status)) {
    if (nativeReceipt || result !== undefined || job.finishedAt) throw Error("未结束的任务存在终态证据");
    return;
  }
  if (
    !nativeReceipt ||
    !job.finishedAt ||
    !Number.isFinite(Date.parse(job.finishedAt)) ||
    !["completed", "failed", "blocked", "superseded", "cancelled"].includes(job.status) ||
    (job.status === "completed" && !result)
  )
    throw Error("缺少交付回执或任务结论");
  const { steps } = nativeReceipt;
  const fields = {
    version: "native.delivery.v1",
    jobId: job.jobId,
    reqId: job.reqId,
    revision: job.revision,
    recovery: job.recoveries ?? 0,
    policy: expected.policy,
    status: job.status,
    calls: job.calls ?? 0,
    finishedAt: job.finishedAt,
    jobHash: digest(job),
    steps,
    resultHash: digest(result ?? null),
  };
  if (
    typeof steps !== "string" ||
    !/^[a-f0-9]{64}$/.test(steps) ||
    digest(nativeReceipt) !== digest({ ...fields, hash: digest(fields) })
  )
    throw Error("交付回执校验失败");
}
export async function readNativeJob(origin: string, expected: Expected, opts: Options = {}) {
  const job = await readNativeResource<Job>(origin, "jobs/" + expected.jobId, opts);
  validateNativeJob(job, expected);
  return job;
}
