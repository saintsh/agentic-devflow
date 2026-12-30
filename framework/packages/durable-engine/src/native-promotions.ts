import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { RebuildTicketSchema, type NativeManifest, type NativeSubject, type RebuildTicket,
  type SignedCodeReceipt, type CodeProof } from "@client-agent-os/core-types";
import { checkSignature, createNativeManifest, digest, nativeKeyId, verifyCodeReceipt } from "@client-agent-os/verifier-engine";
import type { RequirementRecord } from "./requirement-lifecycle.js";
import type { Task, TaskQueue } from "./task-queue.js";
import { DeliveryError } from "./delivery.js";

export interface NativeInput {
  subject: NativeSubject; patch: string; proposal: unknown; repair?: unknown;
  check: (proof: CodeProof) => void;
}
type Authority = { publicKey: string; previousKeys?: string[]; reviewer: string; hash: string };
type Phase = "queued" | "running" | "failed" | "verified" | "approved";
type Step = {
  phase: Phase; ticket: RebuildTicket; receipt?: SignedCodeReceipt;
  approval?: { requestId: string; reviewer: string; candidateId: string; manifestHash: string };
};
const phaseLabels = { queued: "等待独立复建", running: "独立复建中", failed: "复建失败，待研发核对",
  verified: "代码回执已核验，待研发批准", approved: "研发批准创建正式候选" };

export class NativePromotions {
  authority?: (module: string) => Authority;
  input?: (task: Task, r: RequirementRecord, authority: string) => NativeInput;

  constructor(private db: DatabaseSync, private tasks: TaskQueue, private load: (id: string) => RequirementRecord,
      private publish: (r: RequirementRecord, manifest: NativeManifest) => void) {
    db.exec(`CREATE TABLE IF NOT EXISTS native_promotions(
      seq INTEGER PRIMARY KEY, job TEXT NOT NULL, attempt TEXT NOT NULL, phase TEXT NOT NULL, request TEXT UNIQUE,
      data TEXT NOT NULL, UNIQUE(attempt,phase));
      CREATE INDEX IF NOT EXISTS native_by_job ON native_promotions(job,seq);
      CREATE TRIGGER IF NOT EXISTS native_no_update BEFORE UPDATE ON native_promotions
        BEGIN SELECT RAISE(ABORT,'immutable native promotion'); END;
      CREATE TRIGGER IF NOT EXISTS native_no_delete BEFORE DELETE ON native_promotions
        BEGIN SELECT RAISE(ABORT,'immutable native promotion'); END;`);
  }

  latest(id: string): Step | undefined {
    const row = this.db.prepare("SELECT data FROM native_promotions WHERE job=? ORDER BY seq DESC LIMIT 1").get(id);
    if (row) return JSON.parse(String(row.data));
  }

  // Discovery is read-only. A runner still needs a signed, single-use claim.
  nextDelegated(module: string, profile: string, keyId: string) {
    const pending = this.db.prepare(`SELECT p.job FROM native_promotions p
      WHERE p.phase='queued' AND json_extract(p.data,'$.ticket.subject.module')=?
      AND json_extract(p.data,'$.ticket.subject.profile')=? AND json_extract(p.data,'$.ticket.keyId')=?
      AND json_extract(p.data,'$.ticket.expiresAt')>?
      AND NOT EXISTS (SELECT 1 FROM native_promotions n WHERE n.job=p.job AND n.seq>p.seq)
      ORDER BY p.seq`).all(module, profile, keyId, new Date().toISOString());
    for (const row of pending) {
      const j = this.tasks.get(String(row.job)), r = this.load(j.reqId);
      if (this.tasks.governance.managed(r.targetModule) || !r.nativeDelivery || !this.tasks.delivery?.current(r) ||
          (j.automatic && r.automation?.state !== "running") || !this.tasks.nativeCurrent(j,r)) continue;
      return j.jobId;
    }
  }

  private write(job: Task, data: Step) {
    const { phase, ticket, approval } = data;
    this.db.prepare("INSERT INTO native_promotions(job,attempt,phase,request,data) VALUES(?,?,?,?,?)")
      .run(job.jobId, ticket.attemptId, phase, approval?.requestId ?? null, JSON.stringify(data));
    this.tasks.record(job, "native_" + phase, phaseLabels[phase] + " · " + ticket.attemptId, job, approval?.candidateId);
    return data;
  }

  private auth(job: Task) {
    if (!this.authority || !this.input) throw new DeliveryError("未启用 RN 候选权限", 403);
    return this.authority(this.load(job.reqId).targetModule);
  }

  private resolve(job: Task, auth: Authority, ticket?: RebuildTicket) {
    const r = this.load(job.reqId);
    if (this.tasks.governance.managed(r.targetModule))
      throw new DeliveryError("受管草稿只允许工程复核，不能直接晋级候选", 403);
    const fixing = job.action==="native-repairs";
    if (job.status !== "completed" || !this.tasks.nativeCurrent(job, r) || !r.techDesign ||
        (fixing ? !r.candidate?.native || r.execution!=="PASSED" : !!r.candidate || r.execution!=="NOT_RUN") ||
        r.activeJob || (job.automatic && r.automation?.state !== "running"))
      throw new DeliveryError("草稿已失效或需求并非待晋级状态");
    if (r.nativeDelivery && !this.tasks.nativeDeliveryReceipt(job))
      throw new DeliveryError("缺少本轮封存的交付回执");
    const input = this.input!(job, r, auth.hash);
    const s=input.subject;
    if (fixing ? !s.repair || s.parentId!==r.candidate?.id || s.parentAttempt!==r.candidate?.attemptId ||
        s.repair.parentManifest!==r.candidate?.manifestHash || s.repair.feedback!==r.nativeRepair?.feedback :
        s.parentId!==null || s.parentAttempt!==null || s.repair) throw new DeliveryError("原候选或修复反馈错绑");
    if (ticket && (digest(input.subject) !== digest(ticket.subject) || Date.now() >= Date.parse(ticket.expiresAt) ||
        nativeKeyId(auth.publicKey) !== ticket.keyId)) throw new DeliveryError("授权、基线或复建任务已失效");
    return { r, input };
  }

  request(id: string, revision: number, draft: string) {
    return this.tasks.transaction(() => {
      const job = this.tasks.get(id), auth = this.auth(job), old = this.latest(id);
      const { input } = this.resolve(job, auth);
      if (revision !== job.revision || draft !== input.subject.draft) throw new DeliveryError("选择的草稿已变化");
      if (old && old.phase !== "failed" && Date.now() < Date.parse(old.ticket.expiresAt) &&
          digest(old.ticket.subject) === digest(input.subject)) return old.ticket;
      const ticket = RebuildTicketSchema.parse({ schemaVersion: "m2.rn.rebuild.v1", attemptId: "rn-" + randomUUID(),
        subject: input.subject, keyId: nativeKeyId(auth.publicKey), issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString() });
      this.write(job, { phase: "queued", ticket });
      return ticket;
    });
  }

  // A claim can be redeemed once. The runner never receives a signing key from the service.
  runner(id: string, action: "claim" | "fail", signature: string) {
    return this.tasks.transaction(() => {
      const job = this.tasks.get(id), auth = this.auth(job), step = this.latest(id);
      if (step?.phase !== (action === "claim" ? "queued" : "running")) throw new DeliveryError("当前轮次不可领取或已结束");
      checkSignature(auth.publicKey, { action, ticket: step.ticket }, signature);
      if (action === "fail") {
        this.write(job, { ...step, phase: "failed" });
        return { failed: true };
      }
      const { input } = this.resolve(job, auth, step.ticket);
      this.write(job, { ...step, phase: "running" });
      return { ticket: step.ticket, proposal: input.proposal, patch: input.patch, ...(input.repair ? {repair:input.repair} : {}) };
    });
  }

  receive(id: string, raw: unknown) {
    return this.tasks.transaction(() => {
      const job = this.tasks.get(id), auth = this.auth(job), step = this.latest(id);
      if (!step || (step.phase !== "running" && step.phase !== "verified")) throw new DeliveryError("当前任务不接受代码回执");
      const receipt = verifyCodeReceipt(raw, step.ticket, auth.publicKey);
      const { input } = this.resolve(job, auth, step.ticket);
      input.check(receipt.proof);
      if (step.phase === "verified") {
        if (digest(step.receipt) !== digest(receipt)) throw new DeliveryError("该轮次已有其他回执");
      } else {
        this.write(job, { ...step, phase: "verified", receipt });
        const r = this.load(job.reqId);
        if (r.nativeDelivery) {
          const shadow = this.tasks.delivery?.view(r)?.shadow;
          if (shadow) this.tasks.record(job,"native_review_simulation",
            "仅模拟 · " + shadow + " · 实际仍需研发审批 · " + digest(receipt),job);
        }
      }
      return { receiptHash: digest(receipt), status: "verified" };
    });
  }

  approve(id: string, request: { revision: number; draft: string; receiptHash: string; requestId: string }) {
    const approval = this.tasks.transaction(() => {
      const job = this.tasks.get(id), auth = this.auth(job), step = this.latest(id);
      if (!step?.receipt || !["verified","approved"].includes(step.phase) || auth.reviewer !== this.tasks.actor ||
          auth.reviewer === job.actor || request.revision !== job.revision || step.ticket.subject.draft !== request.draft ||
          step.ticket.subject.authority !== auth.hash || digest(step.receipt) !== request.receiptHash ||
          !/^[\w-]{8,100}$/.test(request.requestId)) throw new DeliveryError("审批人、草稿或回执不匹配");
      if (step.approval) {
        const r = this.load(job.reqId);
        if (step.approval.requestId === request.requestId && r.revision === request.revision &&
            r.candidate?.manifestHash === step.approval.manifestHash) return step.approval;
        throw new DeliveryError("该候选已批准或版本已变化");
      }
      if (this.db.prepare("SELECT 1 FROM native_promotions WHERE request=?").get(request.requestId))
        throw new DeliveryError("批准请求编号已用于其他任务");
      const { r, input } = this.resolve(job, auth, step.ticket);
      const receipt = verifyCodeReceipt(step.receipt, step.ticket, auth.publicKey);
      input.check(receipt.proof);
      const candidateId = r.reqId + "-rn-" + randomUUID();
      const approval = { reviewer: auth.reviewer, requestId: request.requestId };
      const manifest = createNativeManifest(candidateId, receipt, input.patch, { ...approval,
        at: new Date().toISOString(), draft: request.draft, receiptHash: request.receiptHash });
      const accepted = { ...approval, candidateId, manifestHash: manifest.manifestHash };
      this.publish(r, manifest);
      this.write(job, { ...step, phase: "approved", approval: accepted });
      return accepted;
    });
    this.tasks.delivery?.advance(this.tasks.get(id).reqId);
    return approval;
  }
}
