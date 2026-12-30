import type { DatabaseSync } from "node:sqlite";
import { createHash, timingSafeEqual } from "node:crypto";
import {
  GovernanceActionSchema,
  type EnterpriseAuthority,
  type Grant,
  type GrantRule,
  type Budget,
  type GovernanceView,
  type ReviewerRole,
} from "@client-agent-os/core-types";
import { digest } from "@client-agent-os/verifier-engine";
import { resolveAutonomy, sampleIncluded } from "./autonomy.js";
import { contractKey, escalation } from "./automation.js";
import { DeliveryError } from "./delivery.js";
import type { RequirementRecord } from "./requirement-lifecycle.js";
import type { Task } from "./task-queue.js";

export type GovernanceHost = {
  identity?: EnterpriseAuthority;
  policy: Grant;
  rule: GrantRule;
  budget: Budget;
  spec: string;
  validate: (r: RequirementRecord) => boolean;
  verifyPlan: (plan: unknown) => boolean;
};
type Entry = {
  action:
    | "policy"
    | "approve"
    | "reject"
    | "suspend"
    | "restore"
    | "sample-pass"
    | "sample-fail"
    | "queued"
    | "consume"
    | "passed"
    | "failed";
  actor: string;
  role: ReviewerRole | "system" | "requester";
  epoch?: number;
  credential?: string;
  authority?: string;
  reason: string;
  reviewSeconds?: number;
  at: string;
  binding: string;
  module: string;
  reqId: string;
  revision: number;
  policy: string;
  generation: number;
  job?: string;
  receipt?: string;
  previous: string;
  hash: string;
};
function allowed(ok: unknown, why: string): asserts ok {
  if (!ok) throw new DeliveryError(why, 403);
}
const system = { actor: "system", role: "system" } as const;

// Uses the queue connection and its BEGIN IMMEDIATE. A grant, reservation,
// call debit or terminal outcome cannot commit separately from its job.
export class GovernanceJournal {
  private host?: GovernanceHost;
  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS delivery_governance (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,module TEXT NOT NULL, entry TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS governed_module ON delivery_governance(module,seq);
      CREATE TRIGGER IF NOT EXISTS grant_no_delete BEFORE DELETE ON delivery_governance
        BEGIN SELECT RAISE(ABORT,'immutable permission history'); END;
      CREATE TRIGGER IF NOT EXISTS grant_no_update BEFORE UPDATE ON delivery_governance
        BEGIN SELECT RAISE(ABORT,'immutable permission history'); END;
    `);
  }
  enterpriseEnrolled() {
    return !!this.db
      .prepare("SELECT 1 FROM delivery_governance WHERE json_extract(entry,'$.authority') IS NOT NULL LIMIT 1")
      .get();
  }
  managed(module: string) {
    return !!this.db.prepare("SELECT 1 FROM delivery_governance WHERE module=? LIMIT 1").get(module);
  }
  private history(module: string) {
    const rows = this.db.prepare("SELECT entry FROM delivery_governance WHERE module=? ORDER BY seq").all(module);
    let previous = "";
    return rows.map((row) => {
      const e = JSON.parse(String(row.entry)) as Entry;
      const { hash, ...data } = e;
      allowed(e.module === module && data.previous === previous && digest(data) === hash, "授权审计链损坏");
      previous = hash;
      return e;
    });
  }
  private write(data: Omit<Entry, "at" | "hash" | "previous">) {
    const previous = this.history(data.module).at(-1)?.hash ?? "";
    const entry = { ...data, at: new Date().toISOString(), previous };
    this.db
      .prepare("INSERT INTO delivery_governance(module,entry) VALUES(?,?)")
      .run(data.module, JSON.stringify({ ...entry, hash: digest(entry) }));
  }
  install(host: GovernanceHost) {
    const { policy, rule } = host;
    allowed(
      policy.identity === host.identity?.pin && (!this.enterpriseEnrolled() || !!host.identity),
      "企业身份目录与授权不符或试图降级"
    );
    if (host.identity) {
      const installed = this.db
        .prepare(
          "SELECT module, json_extract(entry,'$.authority') AS pin FROM delivery_governance WHERE json_extract(entry,'$.action')='policy'"
        )
        .all();
      allowed(
        installed.every((x) => x.module === rule.module && x.pin === host.identity!.pin),
        "企业工作台须使用同一身份目录与模块"
      );
    }
    const current = this.history(rule.module)
      .filter((e) => e.action === "policy")
      .at(-1);
    const pin = digest(policy);
    allowed(!current || current.generation < policy.revision || current.policy === pin, "授权版本回退或同版本替换");
    if (current?.policy !== pin)
      this.write({
        ...system,
        module: rule.module,
        policy: pin,
        generation: policy.revision,
        action: "policy",
        ...(host.identity ? { authority: host.identity.pin } : {}),
        binding: pin,
        reason: "登记宿主授权",
        reqId: "",
        revision: 0,
      });
    this.host = host;
  }
  private active(module: string) {
    allowed(this.host?.rule.module === module, "受管模块缺少宿主授权");
    return this.host;
  }
  view(r: RequirementRecord, now = Date.now()): GovernanceView {
    const host = this.active(r.targetModule),
      { policy, rule, budget } = host,
      pin = digest(policy);
    const log = this.history(rule.module);
    const active = log.filter((e) => e.action === "policy").at(-1);
    allowed(active?.policy === pin, "宿主授权已替换");
    const epoch = log.filter((e) => e.action === "restore").at(-1)?.hash ?? "";
    const central = host.identity?.state(rule.module);
    const binding = digest([
      pin,
      host.spec,
      rule.module,
      budget,
      contractKey(r),
      r.plan?.owner,
      r.plan?.dependsOn,
      epoch,
      ...(central ? [central.epoch] : []),
    ]);
    const recent = log.slice(epoch ? log.findIndex((e) => e.hash === epoch) + 1 : 0);
    const stopped = central?.suspended || recent.some((e) => e.action === "suspend" || e.action === "sample-fail");
    let failures = 0;
    for (const e of recent) {
      if (e.action === "passed") failures = 0;
      if (e.action === "failed") failures++;
    }
    const isSensitive = !!escalation(r, [rule.module]);
    const risk = isSensitive ? "sensitive" : rule.risk;
    const projectMax = policy.projectMax < policy.organizationMax ? policy.projectMax : policy.organizationMax;
    const plan = resolveAutonomy({
      organizationMax: projectMax,
      moduleMax: rule.max,
      taskRisk: risk,
      evidence: rule.capability,
      consecutiveFailures: failures,
      wrongRelease: stopped,
    });
    const sampled = sampleIncluded(digest([rule.scope, rule.module]), rule.sampleRate);
    const required: ReviewerRole[] =
      risk === "high" ? ["rd", "owner"] : risk === "standard" || failures >= 2 || plan.level === "L2" ? ["rd"] : [];
    const history = log.filter((e) => e.binding === binding);
    // Changing owner, restoring a module or rotating a grant invalidates
    // approvals. None of these actions clears a rejection or replenishes a
    // generation that was already reserved for this requirement revision.
    const sameRevision = log.filter((e) => e.reqId === r.reqId && e.revision === r.revision);
    const usedBefore = sameRevision.some((e) => e.action === "queued" && e.binding !== binding);
    const currentMember = (e: Entry) =>
      !host.identity ||
      (e.role !== "system" && e.epoch !== undefined && host.identity.active(rule.module, e.actor, e.role, e.epoch));
    const authorizations = history.filter((e) => e.action === "queued" || e.action === "sample-pass");
    const lostActor = authorizations.some((e) => !currentMember(e));
    const approved = history.filter(
      (e) => e.action === "approve" && currentMember(e) && Date.parse(e.at) + policy.reviewMinutes * 60000 > now
    );
    const roles = [...new Set(approved.map((e) => e.role as ReviewerRole))];
    const expiration = Math.min(
      Date.parse(policy.expiresAt),
      ...approved.map((e) => Date.parse(e.at) + policy.reviewMinutes * 60000)
    );
    const reasons = [...plan.tightenedBy];
    if (risk === "sensitive") reasons.push("敏感需求禁止自动开发");
    if (expiration <= now) reasons.push("授权已到期");
    const valid = host.validate(r);
    if (usedBefore) reasons.push("该版本已有派发记录，请修订需求后再试");
    if (!valid) reasons.push("需求、证据或宿主策略已变化");
    const terminal = history.find((e) => ["failed", "passed"].includes(e.action));
    const lostApproval =
      !!host.identity &&
      history.some((e) => e.action === "queued") &&
      required.some((role) => !history.some((e) => e.action === "approve" && e.role === role && currentMember(e)));
    if (lostActor || lostApproval) reasons.push("执行或审批身份已失效，请重新评估需求");
    const canAccept = risk === "low" && rule.capability === "complete" && plan.level >= "L4" && failures === 0;
    let status: GovernanceView["status"];
    if (stopped) status = "suspended";
    else if (plan.level === "L1" || expiration <= now || !valid || usedBefore || lostActor || lostApproval)
      status = "denied";
    else if (sameRevision.some((e) => e.action === "reject")) status = "rejected";
    else if (terminal?.action === "failed") status = "blocked";
    else if (terminal)
      status =
        sampled && !history.some((e) => e.action === "sample-pass") ? "sample" : canAccept ? "accepted" : "review";
    else if (required.some((role) => !roles.includes(role))) status = "pending";
    else if (history.some((e) => e.action === "consume")) status = "running";
    else if (history.some((e) => e.action === "queued")) status = "queued";
    else status = "ready";
    // Only project the current binding. Do not start a new timer on a GET,
    // or attach the previous revision's decisions to a replacement policy.
    const decisions = history.filter(e => e.action === "approve" || e.action === "reject")
      .map(e => ({ hash: e.hash, at: e.at, seconds: e.reviewSeconds ?? null }));
    const stamps = r.clarifications.map(c => c.status === "confirmed" && c.updatedAt ? Date.parse(c.updatedAt) : NaN);
    const confirmedAt = stamps.length && stamps.every(Number.isFinite)
      ? new Date(Math.max(...stamps,Date.parse(active.at),Date.parse(log.filter(e=>e.action==="restore").at(-1)?.at ?? active.at))).toISOString() : null;
    const resolvedAt = history.find(e => e.action==="reject")?.at ??
      (required.length && required.every(role => roles.includes(role)) ? decisions.at(-1)?.at : null) ?? null;
    return {
      ...(required.length ? {approval:{confirmedAt, resolvedAt, decisions}} : {}),
      reqId: r.reqId,
      revision: r.revision,
      module: rule.module,
      project: policy.project,
      binding,
      policy: pin,
      risk,
      level: plan.level,
      budget,
      capability: rule.capability,
      required,
      approved: roles,
      status,
      reasons,
      failures,
      sampled,
      expiresAt: new Date(expiration).toISOString(),
      engineeringAccepted: status === "accepted",
      readyForQa: false,
      release: "human",
      events: log
        .filter(
          (e) =>
            e.binding === binding ||
            !e.reqId ||
            ["restore", "suspend", "sample-fail"].includes(e.action) ||
            e.reqId === r.reqId
        )
        .map(({ action, actor, at, reason, hash }) => ({ action, actor, at, reason, hash })),
    };
  }
  private base(r: RequirementRecord, v: GovernanceView) {
    return {
      binding: v.binding,
      module: r.targetModule,
      policy: v.policy,
      generation: this.active(r.targetModule).policy.revision,
      reqId: r.reqId,
      revision: r.revision,
    };
  }
  review(r: RequirementRecord, raw: unknown, auth?: string) {
    const input = GovernanceActionSchema.parse(raw);
    const { policy, identity } = this.active(r.targetModule);
    let reviewer: { id: string; role: ReviewerRole; epoch?: number; credential?: string };
    if (identity) {
      const user = identity.principal();
      allowed(
        user &&
          user.expires > Date.now() &&
          (user.role === "rd" || user.role === "owner" || user.role === "auditor") &&
          identity.active(r.targetModule, user.id, user.role, user.epoch),
        "需要当前模块的独立企业审批身份"
      );
      reviewer = { id: user.id, role: user.role, epoch: user.epoch, credential: user.credential };
    } else {
      const token = auth?.match(/^Bearer ([a-zA-Z0-9_-]{32,256})$/)?.[1];
      allowed(token && !input.reason.includes(token), "请提供审批身份凭据");
      const sha = createHash("sha256").update(token).digest();
      const match = policy.reviewers.find((k) => timingSafeEqual(Buffer.from(k.tokenSha256, "hex"), sha));
      allowed(match, "审批人未获授权");
      reviewer = { id: match.id, role: match.role };
    }
    allowed(reviewer.id.toLowerCase() !== r.plan?.owner?.trim().toLowerCase(), "审批人缺少独立性");
    const v = this.view(r);
    allowed(input.revision === r.revision && input.binding === v.binding, "审批对象已变化");
    const { action, reason } = input;
    if (action === "suspend" || action === "restore") {
      if (identity)
        allowed(action === "restore" && !identity.state(r.targetModule).suspended, "模块全局暂停或恢复请使用企业目录");
      allowed(
        reviewer.role === "owner" &&
          Date.parse(policy.expiresAt) > Date.now() &&
          this.active(r.targetModule).validate(r),
        "只有有效的项目负责人可调整授权"
      );
      allowed(
        action === "restore" ? v.status === "suspended" || v.failures >= 2 : v.status !== "suspended",
        "授权状态不支持该操作"
      );
    } else if (action === "sample-pass" || action === "sample-fail") {
      allowed(v.status === "sample" && reviewer.role === "auditor", "需要独立抽检人及可抽检的交付");
    } else {
      allowed(
        v.status === "pending" && v.required.includes(reviewer.role) && !v.approved.includes(reviewer.role),
        "非本轮审批人或审批已关闭"
      );
    }
    this.write({
      ...this.base(r, v),
      action,
      actor: reviewer.id,
      role: reviewer.role,
      reason,
      ...(input.reviewSeconds === undefined ? {} : { reviewSeconds: input.reviewSeconds }),
      ...(identity ? { epoch: reviewer.epoch, credential: reviewer.credential } : {}),
    });
    return this.view(r);
  }
  reserve(r: RequirementRecord, j: Task) {
    if (!this.managed(r.targetModule)) return;
    const v = this.view(r);
    allowed(
      j.action === "dev" && j.body.nativeSpec === this.active(r.targetModule).spec && v.status === "ready",
      "自主开发未获授权，请核对审批和证据"
    );
    const identity = this.active(r.targetModule).identity;
    const user = identity?.principal();
    if (identity)
      allowed(
        user &&
          user.role === "requester" &&
          user.id === j.actor &&
          user.expires > Date.now() &&
          identity.active(r.targetModule, user.id, user.role, user.epoch),
        "仅允许已认证的交付发起人"
      );
    this.write({
      ...this.base(r, v),
      ...(user
        ? { role: "requester" as const, actor: user.id, epoch: user.epoch, credential: user.credential }
        : system),
      action: "queued",
      job: j.jobId,
      reason: "冻结调度 " + v.budget + " · " + v.level,
    });
  }
  current(r: RequirementRecord, j: Task) {
    if (!this.managed(r.targetModule)) return true;
    const v = this.view(r);
    return (
      j.body.nativeSpec === this.active(r.targetModule).spec &&
      (v.status === "running" || v.status === "queued") &&
      this.history(r.targetModule).some((e) => e.binding === v.binding && e.job === j.jobId && e.action === "queued")
    );
  }
  // A completed job may still be inspected. A matching, independently
  // recomputed receipt is required. This does not reopen the execution gate.
  reviewable(r: RequirementRecord, j: Task, receipt?: string) {
    if (!receipt || j.status !== "completed" || j.body.nativeSpec !== this.active(r.targetModule).spec) return false;
    const v = this.view(r);
    return (
      ["review", "sample", "accepted", "blocked"].includes(v.status) &&
      this.history(r.targetModule).some(
        (e) =>
          e.binding === v.binding &&
          e.job === j.jobId &&
          e.receipt === receipt &&
          (e.action === "passed" || e.action === "failed")
      )
    );
  }
  consume(r: RequirementRecord, j: Task, plan: unknown) {
    if (!this.managed(r.targetModule)) return;
    const v = this.view(r);
    allowed(
      v.status === "queued" && this.current(r, j) && this.active(r.targetModule).verifyPlan(plan),
      "授权已使用或验收证据不一致"
    );
    this.write({ ...this.base(r, v), ...system, action: "consume", job: j.jobId, reason: "使用一次原生生成额度" });
  }
  finish(r: RequirementRecord, j: Task, receipt: string, passed: boolean) {
    if (!this.managed(r.targetModule)) return;
    const h = this.history(r.targetModule),
      start = h.find((e) => e.job === j.jobId && e.action === "queued");
    if (!start || h.some((e) => e.job === j.jobId && e.receipt)) return;
    const ok = passed && h.some((e) => e.action === "consume" && e.job === j.jobId);
    const { policy, binding, reqId, revision, generation, module } = start;
    this.write({
      ...system,
      policy,
      binding,
      reqId,
      revision,
      generation,
      module,
      job: j.jobId,
      receipt,
      action: ok ? "passed" : "failed",
      reason: ok ? "工程证据完整" : "交付未通过或授权已失效",
    });
  }
}
