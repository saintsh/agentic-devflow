import { TeamObservationSchema as command } from "@client-agent-os/core-types";
import { DeliveryError, type Task, type TaskQueue } from "@client-agent-os/durable-engine";
import { digest } from "@client-agent-os/verifier-engine";
import type { EnterpriseDirectory } from "./enterprise-directory.js";
import type { Checkpoint } from "./enterprise-client.js";

const kind = "native_team_observation";

// Receipt review is distinct from a device test or a release approval. Revocation,
// a new round of handoff or a later defect invalidates the current projection.
export function teamObservation(
  tasks: Pick<TaskQueue, "events" | "actor" | "record">,
  directory: Pick<EnterpriseDirectory, "active" | "require" | "state">,
  job: Task,
  cp: Checkpoint,
  input?: unknown
): Checkpoint["observation"] {
  const { reqId, revision, decision, receipt, patch, handoff } = cp;
  const module = decision.module;
  const writing = input !== undefined;
  if (
    !cp.verified ||
    !cp.bound ||
    !decision.engineeringAccepted ||
    !receipt ||
    !patch ||
    cp.quality?.draft ||
    !job.body.target ||
    job.status !== "completed" ||
    cp.job?.id !== job.jobId ||
    job.reqId !== reqId ||
    job.revision !== revision ||
    handoff?.phase !== "received" ||
    directory.state(module).suspended
  ) {
    if (writing) throw new DeliveryError("请先核对当前交付回执和双角色签收", 409);
    return;
  }
  const cursor = handoff.cursor;
  const binding = digest([module, reqId, revision, decision.binding, job.jobId, receipt, patch, cursor]);
  const previous = tasks
    .events(0, reqId, -1)
    .filter((e) => e.kind === kind && e.jobId === job.jobId && e.revision === revision)
    .findLast((e) => JSON.parse(e.detail).binding === binding);
  const existing = previous && JSON.parse(previous.detail);
  const active = previous && directory.active(module, previous.actor, "qa", existing.epoch);
  if (!writing)
    return active
      ? {
          actor: previous.actor,
          at: previous.at,
          cursor,
          note: existing.note,
          evidence: digest([binding, previous.seq, previous.actor, previous.at, existing]),
        }
      : undefined;

  const actor = directory.require(module, "qa");
  if (actor.id !== tasks.actor || !directory.active(module, actor.id, "qa", actor.epoch))
    throw new DeliveryError("仅当前模块的有效 QA 可登记复核", 403);
  const parsed = command.safeParse(input);
  if (!parsed.success) throw new DeliveryError("请核对回执并填写脱敏的复核说明", 400);
  const cmd = parsed.data;
  if (
    cmd.cursor !== cursor ||
    cmd.revision !== revision ||
    cmd.receipt !== receipt ||
    cmd.patch !== patch ||
    cmd.jobId !== job.jobId ||
    (active && (previous.actor !== actor.id || existing.note !== cmd.note))
  )
    throw new DeliveryError("签收或复核记录已变化，请刷新", 409);
  if (!active) tasks.record(job, kind, JSON.stringify({ binding, epoch: actor.epoch, note: cmd.note }), job);
  return teamObservation(tasks, directory, job, cp);
}
