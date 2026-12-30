import { HandoffCommandSchema } from "@client-agent-os/core-types";
import { DeliveryError, type Task, type TaskQueue } from "@client-agent-os/durable-engine";
import { digest } from "@client-agent-os/verifier-engine";
import type { Checkpoint, QualityState } from "./enterprise-client.js";
import type { EnterpriseDirectory } from "./enterprise-directory.js";

type Log = Pick<TaskQueue, "actor" | "record" | "events">;
type Directory = Pick<EnterpriseDirectory, "state" | "require">;
type Draft = NonNullable<QualityState["draft"]>;
export const holdEvent = "native_runtime_hold";
const open = "native_revision_open",
  closed = "native_revision_closed",
  claimed = "native_manual_takeover";
export function checkQuality(ok: unknown): asserts ok {
  if (!ok) throw new DeliveryError("本次质量操作与当前任务、回执或修订需求不一致", 409);
}
export function qualityView(tasks: Log, job: Task, receipt: string) {
  const state: QualityState = {};
  for (const e of tasks.events(0, job.reqId, -1)) {
    if (e.jobId !== job.jobId || e.revision !== job.revision || ![open, closed, claimed].includes(e.kind)) continue;
    const item = JSON.parse(e.detail);
    checkQuality(item.receipt === receipt);
    if (e.kind === open) {
      checkQuality(!state.draft && item.source.parent === job.reqId && item.source.receipt === receipt);
      state.draft = { ...item, reportedBy: e.actor, at: e.at };
    } else if (e.kind === closed) {
      checkQuality(state.draft && !state.draft.resolved && state.draft.source.id === item.id);
      state.draft.resolved = { child: item.child, receipt: item.replacement, patch: item.patch, at: e.at };
    } else {
      checkQuality(!state.takeover);
      state.takeover = { actor: e.actor, at: e.at, reason: item.reason };
    }
  }
  return state;
}

// Append both records within the caller's receipt transaction. Only the
// digest of a finding can cross into an agent prompt, never free-form notes.
export function recordFinding(
  tasks: Log,
  job: Task,
  receipt: string,
  patch: string,
  evidence: string,
  origin: Draft["origin"],
  actual: string,
  expected: string
) {
  const id = "REV-" + digest([job.reqId, job.revision, receipt, patch, evidence]).slice(0, 20).toUpperCase();
  const source = { id, parent: job.reqId, receipt, patch, evidence };
  const title = "修订 " + job.reqId + " · " + (origin === "team" ? "交付后缺陷" : "目标环境兼容性");
  const prdMarkdown = [
    "观察到 " + actual,
    "验收要求 " + expected,
    "须复现缺陷、保留既有验收并重新通过双端工程复建。",
  ].join("\n");
  tasks.record(job, holdEvent, JSON.stringify({ receipt, patch, evidence }), job);
  tasks.record(job, open, JSON.stringify({ receipt, source, title, prdMarkdown, actual, expected, origin }), job);
}

function note(v: unknown) {
  const parsed = HandoffCommandSchema.shape.reason.safeParse(v);
  if (!parsed.success) throw new DeliveryError("请填写脱敏说明，每项不超过 120 字", 400);
  return parsed.data;
}
export function handleQuality(tasks: Log, directory: Directory, job: Task, cp: Checkpoint, raw: unknown) {
  const { receipt, decision: d, patch } = cp;
  checkQuality(receipt && raw && typeof raw === "object" && !Array.isArray(raw));
  const item = raw as Record<string, unknown>;
  const actor =
    item.action === "defect"
      ? directory.require(d.module, "qa", "designer", "rd")
      : directory.require(d.module, "rd", "owner");
  if (tasks.actor !== actor.id || directory.state(d.module).suspended)
    throw new DeliveryError("当前身份或模块不可操作", 403);
  checkQuality(item.receipt === receipt && item.jobId === job.jobId && item.revision === job.revision);
  const { draft, takeover } = qualityView(tasks, job, receipt);
  if (item.action === "defect") {
    const actual = note(item.actual),
      expected = note(item.expected);
    checkQuality(Object.keys(item).length === 7 && actual !== expected);
    if (draft) {
      checkQuality(
        draft.source.patch === item.patch &&
          draft.origin === "team" &&
          draft.actual === actual &&
          draft.expected === expected &&
          draft.reportedBy === actor.id
      );
      return;
    }
    checkQuality(
      cp.handoff?.phase === "received" &&
        cp.bound &&
        cp.verified &&
        d.engineeringAccepted &&
        patch &&
        item.patch === patch &&
        job.body.target
    );
    recordFinding(tasks, job, receipt, patch, digest([actual, expected]), "team", actual, expected);
    return;
  }
  checkQuality(
    item.action === "takeover" &&
      Object.keys(item).length === 5 &&
      !cp.verified &&
      !draft?.resolved &&
      (d.status === "blocked" || job.status === "failed" || !!draft)
  );
  const reason = note(item.reason);
  if (takeover) checkQuality(takeover.actor === actor.id && takeover.reason === reason);
  else tasks.record(job, claimed, JSON.stringify({ receipt, reason }), job);
}

export function resolveFinding(tasks: Log, job: Task, receipt: string, id: string, cp: Checkpoint) {
  const { draft } = qualityView(tasks, job, receipt);
  checkQuality(
    draft &&
      draft.source.id === id &&
      cp.verified &&
      cp.bound &&
      cp.decision.engineeringAccepted &&
      cp.progress?.runtime?.status === "pass" &&
      cp.handoff?.phase === "received" &&
      cp.receipt &&
      cp.receipt !== receipt &&
      cp.patch &&
      cp.patch !== draft.source.patch &&
      cp.reqId !== job.reqId
  );
  if (draft.resolved) {
    checkQuality(
      cp.reqId === draft.resolved.child && cp.receipt === draft.resolved.receipt && cp.patch === draft.resolved.patch
    );
    return false;
  }
  tasks.record(
    job,
    closed,
    JSON.stringify({ receipt, id, child: cp.reqId, replacement: cp.receipt, patch: cp.patch }),
    job
  );
  return true;
}
