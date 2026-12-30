import type { RequirementView, RoleInboxItem, TaskView } from "../types";
import { priority } from "./workbench";

export const taskLabels: Record<TaskView["status"], string> = {
  queued: "排队中",
  running: "执行中",
  cancelling: "等待退出",
  cancelled: "已取消",
  failed: "执行失败",
  completed: "已完成",
  blocked: "待核对",
  superseded: "已过期",
};

export function jobGroup(job: TaskView, revision: number, tasks: TaskView[]): "history" | "blocked" | "active" {
  if (job.revision !== revision || job.status === "superseded") return "history";
  if (job.status === "failed" || job.status === "blocked") {
    // A later retry may have succeeded or still be running. Check before search filtering.
    const retried =
      job.inputHash &&
      tasks.some(
        (next) =>
          next.revision === revision &&
          next.node === job.node &&
          next.candidateId === job.candidateId &&
          next.baseAttempt === job.baseAttempt &&
          next.inputHash === job.inputHash &&
          next.attempt > job.attempt,
      );
    return retried ? "history" : "blocked";
  }
  if (job.status === "completed" || job.status === "cancelled") return "history";
  return "active";
}

// Manual work is already scoped by the session. Never reconstruct it from all issues.
export function taskQueue(requirements: RequirementView[], inbox: RoleInboxItem[], query: string) {
  const q = query.trim().toLowerCase();
  const match = (...fields: (string | undefined)[]) => fields.join(" ").toLowerCase().includes(q);
  const byId = new Map(requirements.map((r) => [r.reqId, r]));
  const manual = inbox
    .filter((i) => byId.has(i.reqId) && match(i.reqId, i.reqTitle, i.title, i.itemRefId, i.subtitle, i.badge))
    .map((item) => ({ item, order: priority(item, byId.get(item.reqId)) }))
    .sort((a, b) => a.order - b.order || b.item.createdAt.localeCompare(a.item.createdAt));
  const jobs = requirements
    .flatMap((req) =>
      (req.cockpit?.tasks ?? [])
        .filter((j) =>
          match(
            req.title,
            req.reqId,
            j.label,
            j.jobId,
            j.owner,
            j.error,
            j.summary,
            j.executor,
            j.candidateId,
            j.outputCandidate,
          ),
        )
        .map((job) => ({ req, job, group: jobGroup(job, req.revision, req.cockpit?.tasks ?? []) })),
    )
    .sort((a, b) => b.job.createdAt.localeCompare(a.job.createdAt));
  return { manual, jobs };
}
