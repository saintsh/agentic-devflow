import { HandoffCommandSchema, type Handoff, type HandoffEvent } from "@client-agent-os/core-types";
import { DeliveryError, type TaskQueue } from "@client-agent-os/durable-engine";
import { digest } from "@client-agent-os/verifier-engine";
import type { Checkpoint } from "./enterprise-client.js";
import type { EnterpriseDirectory } from "./enterprise-directory.js";

type Directory = Pick<EnterpriseDirectory, "active" | "supportsHandoff" | "require" | "state">;
type Log = Pick<TaskQueue, "get" | "events" | "record" | "actor">;

export function handoffState(events: HandoffEvent[]): Handoff {
  const cursor = events.at(-1)?.seq ?? 0;
  const start = events.findLastIndex((e) => e.action === "submit");
  if (start < 0 || !events[start]!.active) return { phase: "development", pending: ["rd"], events, cursor };
  const current = events.slice(start + 1);
  // A recorded request for changes can only be cleared by a new engineering handoff.
  if (current.some((e) => e.action === "return")) return { phase: "returned", pending: ["rd"], events, cursor };
  const pending = (["designer", "qa"] as const).filter(
    (role) => !current.some((e) => e.role === role && e.active && e.action === "receive")
  );
  return { phase: pending.length ? "waiting" : "received", pending, events, cursor };
}

const kind = "native_team_handoff";
// Invoked within the same SQLite transaction as the receipt read. Only the
// authenticated principal may append. A different binding gets a fresh history.
export function teamHandoff(tasks: Log, directory: Directory, cp: Checkpoint, input?: unknown): Handoff | undefined {
  const { decision: d, revision, receipt, patch, job } = cp;
  const writing = input !== undefined;
  const module = d.module;
  if (
    !cp.bound ||
    !cp.verified ||
    !receipt ||
    !patch ||
    !job ||
    job.status !== "completed" ||
    !["accepted", "review"].includes(d.status) ||
    !directory.supportsHandoff(module)
  ) {
    if (writing) throw new DeliveryError("本版尚无可交接的已核验候选");
    return;
  }
  const binding = digest([module, cp.reqId, revision, d.binding, receipt, patch, job.id]);
  const events: HandoffEvent[] = [];
  for (const event of tasks.events(0, cp.reqId, -1)) {
    if (event.kind !== kind || event.jobId !== job.id || event.revision !== revision) continue;
    const record = JSON.parse(event.detail);
    if (record.binding !== binding) continue;
    const { role, epoch, action, reason } = record;
    events.push({
      seq: event.seq,
      actor: event.actor,
      role,
      action,
      reason,
      at: event.at,
      active: directory.active(module, event.actor, role, epoch),
    });
  }
  const state = handoffState(events);
  if (!writing) return state;
  const parsed = HandoffCommandSchema.safeParse(input);
  if (!parsed.success) throw new DeliveryError("请填写交接说明并核对交接请求", 400);
  const cmd = parsed.data;
  const actor = cmd.action === "submit" ? directory.require(module, "rd") : directory.require(module, "designer", "qa");
  if (actor.id !== tasks.actor || directory.state(module).suspended)
    throw new DeliveryError("当前身份或模块不可交接", 403);
  if (
    cmd.cursor !== state.cursor ||
    cmd.revision !== revision ||
    cmd.receipt !== receipt ||
    cmd.patch !== patch ||
    !state.pending.some((role) => role === actor.role)
  )
    throw new DeliveryError("交接记录或任务已变化，请刷新");
  const detail = JSON.stringify({
    binding,
    role: actor.role,
    epoch: actor.epoch,
    action: cmd.action,
    reason: cmd.reason,
  });
  tasks.record(cp, kind, detail, tasks.get(job.id));
  return teamHandoff(tasks, directory, cp);
}
