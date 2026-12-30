import { teamObservation } from "./team-observation.js";
import { handleQuality, qualityView } from "./delivery-quality.js";
import { runtimeHeld, type RuntimeDecision } from "./target-acceptance.js";
import { deliveryProgress } from "./delivery-progress.js";
import { teamHandoff } from "./team-handoff.js";
import type { Checkpoint } from "./enterprise-client.js";
import type { IncomingMessage } from "node:http";
import type { NativeFlow } from "@client-agent-os/core-types";
import { DeliveryError, type RequirementLifecycleStore } from "@client-agent-os/durable-engine";
import { digest } from "@client-agent-os/verifier-engine";
import { localQualityRequest } from "./quality-replay.js";
import type { EnterpriseDirectory } from "./enterprise-directory.js";

function access(ok: unknown): asserts ok {
  if (!ok) throw new DeliveryError("企业身份或模块范围不允许此操作", 403);
}
export function requireEnterprisePath(
  req: IncomingMessage,
  url: URL,
  store: RequirementLifecycleStore,
  module: string
) {
  const path = url.pathname;
  access(
    localQualityRequest(req) &&
      !url.search &&
      (req.method === "GET" ||
        (req.method === "POST" && /^application\/json\b/i.test(req.headers["content-type"] ?? "")))
  );
  if (path === "/api/integration") return;
  if (path === "/api/identity" || path === "/api/requirements") return;
  if (req.method === "POST" && path === "/api/registration") return;
  const flow = /^\/api\/requirements\/([\w-]+)\/(governance|receipt|dev|clarify|handoff|quality)$/.exec(path);
  if (flow) {
    access(
      (req.method === "GET" ? ["governance", "receipt"] : ["governance", "clarify", "dev", "handoff", "quality"]).includes(
        flow[2]!
      )
    );
    access(store.getRequirement(flow[1]!)?.targetModule === module);
    return;
  }
  const job = /^\/api\/jobs\/([\w-]+)(?:\/proposals)?$/.exec(path);
  access(req.method === "GET" && job && store.getRequirement(store.tasks.get(job[1]!).reqId)?.targetModule === module);
}
export function requireEnterpriseBody(
  directory: EnterpriseDirectory,
  p: NativeFlow,
  op: string,
  body: Record<string, unknown>
) {
  directory.require(p.module, "requester");
  const fields =
    op === "dev"
      ? ["revision", "driverMode", "requestId"]
      : op === "clarify"
      ? ["revision"]
      : ["title", "prdMarkdown", "targetModule", "platforms"];
  access(Object.keys(body).every((k) => fields.includes(k)));
  if (!op) {
    access(
      body.targetModule === p.module &&
        Array.isArray(body.platforms) &&
        body.platforms.slice().sort().join(",") === "android,ios" &&
        typeof body.title === "string" &&
        typeof body.prdMarkdown === "string" &&
        digest([body.title, body.prdMarkdown, [body.prdMarkdown]]) === p.requirement
    );
  } else if (op === "dev") access(body.driverMode === "native-codex");
}

// One read transaction returns a stable checkpoint. No submit, retry, role
// action or synthetic receipt is issued while recovering an interrupted read.
export function enterpriseReceipt(
  store: RequirementLifecycleStore,
  module: string,
  id: string,
  directory?: EnterpriseDirectory,
  command?: unknown,
  quality?: unknown
): Checkpoint {
  const tasks = store.tasks;
  return tasks.transaction(() => {
    const r = store.getRequirement(id);
    access(r && r.targetModule === module);
    const decision = tasks.governance.view(r);
    const jobs = tasks.list(id).filter((j) => j.revision === r.revision && j.body.nativeSpec);
    access(jobs.length <= 1);
    const j = jobs[0];
    if (quality !== undefined) access(directory && command === undefined && j);
    if (command !== undefined && !j) throw new DeliveryError("尚无可交接任务");
    const base = { version: "enterprise.receipt.v1", reqId: id, revision: r.revision, decision } as const;
    if (!j) return { ...base, job: null };
    const receipt = tasks.nativeDeliveryReceipt(j);
    const progress = deliveryProgress(tasks, j);
    const request = tasks.dispatchRequest(j.jobId);
    access(request === undefined || typeof request === "string");
    const job = {
      id: j.jobId,
      request,
      status: j.status,
      calls: j.calls ?? 0,
      recoveries: j.recoveries ?? 0,
    };
    if (!receipt) {
      access(["running", "queued", "cancelling"].includes(j.status));
      if (command !== undefined || quality !== undefined) throw new DeliveryError("任务尚未完成");
      return { ...base, job, progress };
    }
    access(
      typeof receipt.policy === "string" &&
        receipt.policy === j.body.nativeSpec &&
        receipt.reqId === id &&
        receipt.revision === r.revision
    );
    const outcome = tasks.nativeRead<{ status: string; hash: string; correction?: string }>(j.jobId, "outcome");
    const proof = tasks.nativeRead<{ draft: string; tests: number; patch: string }>(j.jobId, "physical");
    const independent = tasks.nativeRead<{ status: string }>(j.jobId, "independent");
    const bound = tasks.nativeCurrent(j, r);
    const originalVerified =
      bound &&
      outcome?.status === "review" &&
      !!proof &&
      proof.draft === outcome.hash &&
      proof.tests > 0 &&
      independent?.status === "pass" &&
      j.status === "completed";
    if (decision.engineeringAccepted || decision.status === "sample" || decision.status === "review")
      access(originalVerified);
    const runtime = tasks.nativeRead<RuntimeDecision>(j.jobId, "runtime");
    const target = j.body.target as { fingerprint: string; parent?: string } | undefined;
    let compatible = !tasks.nativeTarget && !target;
    if (tasks.nativeTarget && target && runtime?.status === "pass" && proof) {
      try {
        compatible =
          digest(tasks.nativeTarget()) === digest(target) &&
          runtime.environment.fingerprint === target.fingerprint &&
          runtime.draft === proof.draft &&
          runtime.patch === proof.patch &&
          runtime.tests === proof.tests &&
          progress.parentReceipt === target.parent &&
          (!target.parent || !!progress.originBlocked);
      } catch {
        compatible = false;
      }
    }
    // Keep the original receipt immutable. Re-evaluate eligibility against the
    // live installation on every read and inside the handoff transaction.
    const held = !!target && runtimeHeld(tasks, j, receipt.hash);
    const verified = originalVerified && compatible && !held;
    if (originalVerified && !verified) {
      progress.stage = "target";
      progress.reason = held
        ? "签收后补充检查发现兼容性问题，已暂停使用本回执。请核对修订需求。"
        : "缺少与当前工程匹配的目标环境证据，交接已阻断。";
    }
    const checkpoint: Checkpoint = {
      ...base,
      ...(!verified && originalVerified
        ? { decision: { ...decision, status: "blocked" as const, engineeringAccepted: false } }
        : {}),
      job,
      progress,
      receipt: receipt.hash,
      policy: receipt.policy,
      bound,
      verified,
      tests: proof?.tests ?? 0,
      patch: verified ? proof?.patch : undefined,
      outcome: outcome?.status ?? null,
      correction: outcome?.correction ?? null,
    };
    if (directory) checkpoint.handoff = teamHandoff(tasks, directory, checkpoint, command);
    const observing = quality!==null && typeof quality==="object" && (quality as {action?:unknown}).action==="observe";
    if (quality !== undefined && !observing) handleQuality(tasks,directory!,j,checkpoint,quality);
    const state = qualityView(tasks,j,receipt.hash);
    if (state.takeover || state.draft) checkpoint.quality = state;
    if (state.draft) {
      checkpoint.verified = false;
      delete checkpoint.patch;
      delete checkpoint.handoff;
      checkpoint.decision = {...decision,status:"blocked",engineeringAccepted:false};
      progress.reason = state.draft.resolved ? "修订已交接，原回执保持停用。" : "交付后发现缺陷，原回执暂停使用。";
    }
    if (directory) {
      const observation = teamObservation(tasks,directory,j,checkpoint,observing?quality:undefined);
      if(observation) checkpoint.observation=observation;
    }
    return checkpoint;
  });
}
