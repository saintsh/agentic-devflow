import { GovernanceJournal } from "./governance.js";
import { NativeRepairRequestSchema, type NativeRepair } from "@client-agent-os/core-types";
import type { NativeDelivery } from "./native-delivery.js";
import { matchesReview, repairCurrent } from "./native-acceptance.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { digest } from "@client-agent-os/verifier-engine";
import { DeliveryError, readiness } from "./delivery.js";
import { contractKey, escalation, isSharedChange, nodeNames, preparation, withinScope, type Node } from "./automation.js";
import type { RequirementRecord } from "./requirement-lifecycle.js";

type RecordOfWork = Record<string, unknown>;
type Status = "queued" | "running" | "cancelling" | "cancelled" | "completed" | "failed" | "superseded" | "blocked";
type Scope = Pick<RequirementRecord, "reqId" | "revision">;
export interface Task extends Scope {
  jobId: string;
  kind: "requirement_action" | "ci_verify" | "preparation" | "verification";
  node: Node;
  action: string;
  body: RecordOfWork;
  key: string;
  attempt: number;
  candidateId?: string;
  baseAttempt?: string;
  inputHash: string;
  actor: string;
  owner: string;
  executor: string;
  verifier: string;
  approver: string;
  automatic: boolean;
  status: Status;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  lease?: string;
  leaseUntil?: number;
  deadline?: number;
  heartbeatAt?: number;
  error?: string;
  errorStatus?: number;
  summary?: string;
  runId?: string;
  calls?: number;
  recoveries?: number;
  outputCandidate?: string;
}
export interface Activity extends Scope {
  seq: number;
  at: string;
  actor: string;
  kind: string;
  detail: string;
  jobId?: string;
  candidateId?: string;
}
export const leaseMs = 30_000;
const maxAttempts = 3;
export const maxActiveTasks = 4;
const now = () => new Date().toISOString();
const alive = (j: Task) => ["queued", "running", "cancelling"].includes(j.status);
const jobInput = (r: RequirementRecord, action: string, body: RecordOfWork) =>
  digest([contractKey(r), r.plan?.dependsOn, action, body, ...(body.nativeSpec ? [] : [r.automation?.policy, r.automation?.template])]);
const isPrep = (j: Task) => j.kind === "preparation";
const decode = (row: RecordOfWork) => JSON.parse(String(row.data)) as Task;
const parentMatches = (j: Task, r: RequirementRecord) =>
  j.revision === r.revision && (isPrep(j) || (j.candidateId === r.candidate?.id && j.baseAttempt === r.candidate?.attemptId));

export function publicTask(j: Task) {
  const { body, lease, key, ...summary } = j;
  return { ...summary, label: j.action==="native-repairs" ? "原生问题修复与复测" : body.nativeSpec ? "原生出稿与检查" : j.action === "verify-shared" ? "独立 JVM 复核" : nodeNames[j.node] };
}

/** Shares the requirement connection. All state transitions and their outbox events are one SQLite commit. */
export class TaskQueue {
  readonly governance: GovernanceJournal;
  delivery?: NativeDelivery;
  onNativeStart?: (r:RequirementRecord) => void;
  onRepair?: (r:RequirementRecord,job:Task,input:NativeRepair)=>void;
  nativeSpec?: (r: RequirementRecord) => string;
  nativeParentReceipt?: string;
  nativeTarget?: () => {fingerprint:string;parent?:string};
  private context = new AsyncLocalStorage<{ actor: string; task?: Task }>();

  constructor(private db: DatabaseSync, private load: (id: string) => RequirementRecord,
    private detach: (j: Task, reason: string) => void, private modules: readonly string[],
    private hasPlan: (r: RequirementRecord) => boolean, private jvmWorker = false) {
    this.governance = new GovernanceJournal(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS lifecycle_jobs (
        id TEXT PRIMARY KEY, req TEXT NOT NULL, work_key TEXT NOT NULL, attempt INTEGER NOT NULL,
        status TEXT NOT NULL, data TEXT NOT NULL, result TEXT, UNIQUE(work_key,attempt)
      );
      CREATE INDEX IF NOT EXISTS jobs_status ON lifecycle_jobs(status);
      CREATE INDEX IF NOT EXISTS jobs_requirement ON lifecycle_jobs(req);
      CREATE TABLE IF NOT EXISTS job_requests (request TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, job TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS native_steps (
        job TEXT NOT NULL, step TEXT NOT NULL, payload TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(job,step)
      );
      CREATE TABLE IF NOT EXISTS lifecycle_events (
        seq INTEGER PRIMARY KEY, req TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_requirement ON lifecycle_events(req,seq);
      CREATE TABLE IF NOT EXISTS native_delivery_receipts (
        job TEXT NOT NULL, recovery INTEGER NOT NULL, evidence TEXT NOT NULL, PRIMARY KEY(job,recovery)
      );
      CREATE TRIGGER IF NOT EXISTS native_receipts_no_update BEFORE UPDATE ON native_delivery_receipts
        BEGIN SELECT RAISE(ABORT, 'immutable native receipt'); END;
      CREATE TRIGGER IF NOT EXISTS native_receipts_no_delete BEFORE DELETE ON native_delivery_receipts
        BEGIN SELECT RAISE(ABORT, 'immutable native receipt'); END;
      CREATE TABLE IF NOT EXISTS ci_receipts (job TEXT PRIMARY KEY, digest TEXT NOT NULL, evidence TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON lifecycle_events
        BEGIN SELECT RAISE(ABORT, 'append-only lifecycle history'); END;
      CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON lifecycle_events
        BEGIN SELECT RAISE(ABORT, 'append-only lifecycle history'); END;
    `);
  }

  get actor() { return this.context.getStore()?.actor ?? "local"; }
  nativeRead<T>(job: string, step: string): T | undefined {
    const row = this.db.prepare("SELECT payload,hash FROM native_steps WHERE job=? AND step=?").get(job, step);
    if (!row) return;
    if (row.hash !== digest([this.get(job).key, job, step, row.payload])) throw new DeliveryError("草稿记录校验失败");
    return JSON.parse(String(row.payload)) as T;
  }

  /** Commit each immutable checkpoint and its redacted timeline event under the same lease. */
  nativeStep(step: string, value: unknown, detail: string) {
    this.transaction(() => {
      const j = this.fence(this.load(this.current!.reqId))!;
      if (!j.body.nativeSpec) throw new DeliveryError("非原生草稿任务");
      const calls = j.calls ?? 0;
      if (step.startsWith("reserve-")) {
        if (calls >= 2 || step !== "reserve-" + (calls + 1) ||
            !this.nativeRead(j.jobId, calls ? "repair" : "plan") ||
            (calls && !this.nativeRead(j.jobId, "turn-1"))) throw new DeliveryError("原生调用预算或前置证据无效");
        this.governance.consume(this.load(j.reqId), j, this.nativeRead(j.jobId, "plan"));
        j.calls = calls + 1;
        j.runId ??= randomUUID();
        this.db.prepare("UPDATE lifecycle_jobs SET data=? WHERE id=?").run(JSON.stringify(j), j.jobId);
      }
      if (step.startsWith("turn-") && (!calls || step !== "turn-" + calls))
        throw new DeliveryError("草稿没有对应的调用记录");
      const payload = JSON.stringify(value);
      this.db.prepare("INSERT INTO native_steps VALUES (?,?,?,?)").run(j.jobId, step, payload,
        digest([j.key, j.jobId, step, payload]));
      this.record(j, "native_" + step, detail, j);
    });
  }
  get current() { return this.context.getStore()?.task; }
  as<T>(actor: string, fn: () => T) { return this.context.run({ actor }, fn); }
  execute<T>(task: Task, fn: () => T) { return this.context.run({ actor: task.actor, task }, fn); }

  transaction<T>(fn: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  record(scope: Scope, kind: string, detail: string, job?: Task, candidateId?: string) {
    const event: Omit<Activity, "seq"> = {
      reqId: scope.reqId, revision: scope.revision, at: now(), actor: this.actor, kind, detail,
      jobId: job?.jobId, candidateId: candidateId ?? job?.candidateId,
    };
    this.db.prepare("INSERT INTO lifecycle_events(req,data) VALUES (?,?)").run(scope.reqId, JSON.stringify(event));
  }

  events(after: number, id?: string, limit = 100): Activity[] {
    const rows = id
      ? this.db.prepare("SELECT * FROM lifecycle_events WHERE req=? AND seq>? ORDER BY seq LIMIT ?").all(id, after, limit)
      : this.db.prepare("SELECT * FROM lifecycle_events WHERE seq>? ORDER BY seq LIMIT ?").all(after, limit);
    return rows.map(row => ({ ...JSON.parse(String(row.data)), seq: Number(row.seq) }));
  }

  /** Newest events for the global Activity history, returned in ascending seq order. */
  recent(limit = 200, before?: number, id?: string): Activity[] {
    const rows = id
      ? this.db.prepare("SELECT * FROM lifecycle_events WHERE req=? AND seq<? ORDER BY seq DESC LIMIT ?").all(id, before ?? Number.MAX_SAFE_INTEGER, limit)
      : this.db.prepare("SELECT * FROM lifecycle_events WHERE seq<? ORDER BY seq DESC LIMIT ?").all(before ?? Number.MAX_SAFE_INTEGER, limit);
    return rows.map(row => ({ ...JSON.parse(String(row.data)), seq: Number(row.seq) })).reverse();
  }

  get cursor() { return Number(this.db.prepare("SELECT coalesce(max(seq),0) n FROM lifecycle_events").get()!.n); }
  get(id: string): Task {
    const row = this.db.prepare("SELECT data FROM lifecycle_jobs WHERE id=?").get(id);
    if (!row) throw new DeliveryError("任务不存在", 404);
    return decode(row);
  }
  result(id: string) {
    const value = this.db.prepare("SELECT result FROM lifecycle_jobs WHERE id=?").get(id)?.result;
    return value ? JSON.parse(String(value)) as unknown : undefined;
  }
  receipt(id: string) {
    const row = this.db.prepare("SELECT evidence FROM ci_receipts WHERE job=?").get(id);
    return row ? JSON.parse(String(row.evidence)) as unknown : undefined;
  }
  // Keep the receipt small and independent of later edits to the requirement.
  // The ordered hashes bind the source, tests, checks, physical artifacts and outcome.
  private deliveryEvidence(j: Task) {
    const steps = this.db.prepare("SELECT step,payload,hash FROM native_steps WHERE job=? ORDER BY rowid").all(j.jobId);
    const hashes = steps.map(s => {
      if (s.hash !== digest([j.key, j.jobId, s.step, s.payload]))
        throw new DeliveryError("原生交付检查点校验失败");
      return [s.step, s.hash];
    });
    const fields = {
      version: "native.delivery.v1", jobId: j.jobId, reqId: j.reqId, revision: j.revision,
      recovery: j.recoveries ?? 0, policy: j.body.nativeSpec, status: j.status, calls: j.calls ?? 0,
      finishedAt: j.finishedAt, jobHash: digest(publicTask(j)), steps: digest(hashes),
      resultHash: digest(this.result(j.jobId) ?? null),
    };
    return { ...fields, hash: digest(fields) };
  }

  nativeDeliveryReceipt(j: Task) {
    if (!j.body.nativeSpec || alive(j)) return;
    const row = this.db.prepare("SELECT evidence FROM native_delivery_receipts WHERE job=? AND recovery=?")
      .get(j.jobId, j.recoveries ?? 0);
    // Never manufacture evidence for a historical task on read.
    if (!row) return;
    const expected = this.deliveryEvidence(j);
    if (row.evidence !== JSON.stringify(expected)) throw new DeliveryError("原生交付回执与工作台记录不一致", 409);
    return expected;
  }

  list(reqId?: string) {
    return (reqId ? this.db.prepare("SELECT data FROM lifecycle_jobs WHERE req=? ORDER BY rowid DESC").all(reqId)
      : this.db.prepare("SELECT data FROM lifecycle_jobs ORDER BY rowid DESC LIMIT 60").all()).map(decode);
  }
  pendingVerification() {
    return this.active().filter(j => j.status === "queued" && j.node === "verify" &&
      !this.blocker(this.load(j.reqId), false, j.action === "verify-shared"));
  }

  active() {
    return this.db.prepare("SELECT data FROM lifecycle_jobs WHERE status IN ('queued','running','cancelling') ORDER BY rowid").all().map(decode);
  }

  private save(j: Task, status: Status, message?: string, result?: unknown) {
    j.status = status;
    j.error = message;
    if (!alive(j)) j.finishedAt = now();
    this.db.prepare(`INSERT INTO lifecycle_jobs VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET data=excluded.data, status=excluded.status, result=coalesce(excluded.result,lifecycle_jobs.result)`)
      .run(j.jobId, j.reqId, j.key, j.attempt, status, JSON.stringify(j), JSON.stringify(result) ?? null);
    if (j.body.nativeSpec && !alive(j)) {
      const receipt = this.deliveryEvidence(j);
      this.db.prepare("INSERT INTO native_delivery_receipts(job,recovery,evidence) VALUES (?,?,?)")
        .run(j.jobId, j.recoveries ?? 0, JSON.stringify(receipt));
      const requirement = this.load(j.reqId);
      if (this.governance.managed(requirement.targetModule)) {
        const outcome = this.nativeRead<{ status: string; correction?: string; hash: string }>(j.jobId, "outcome");
        const proof = this.nativeRead<{ draft: string; tests: number; patch?:string }>(j.jobId, "physical");
        const independent = this.nativeRead<{ status: string }>(j.jobId, "independent");
        const runtime = this.nativeRead<{status:string; draft:string; patch:string; tests:number; environment:{fingerprint:string}}>(j.jobId,"runtime");
        const target = j.body.target as {fingerprint:string}|undefined;
        const verifiedTarget = !target || (runtime?.status==="pass" && runtime.environment.fingerprint===target.fingerprint &&
          runtime.draft===proof?.draft && runtime.patch===proof?.patch && runtime.tests===proof?.tests);
        const passed = verifiedTarget && status === "completed" && j.calls === 1 && outcome?.status === "review" &&
          !outcome.correction && !!proof && proof.tests > 0 && proof.draft === outcome.hash && independent?.status === "pass";
        this.governance.finish(requirement, j, receipt.hash, passed);
      }
    }
    this.record(j, "job_" + status, nodeNames[j.node] + " · " + (message || j.summary || status), j, j.outputCandidate);
    return j;
  }

  private create(r: RequirementRecord, node: Node, action: string, body: RecordOfWork, automatic: boolean) {
    if (node === "dev" && r.targetModule.startsWith("reference/")) {
      if (!this.nativeSpec || !r.techDesign || r.candidate || this.dependencies(r).length ||
          escalation(r, this.modules) || body.driverMode !== "native-codex")
        throw new DeliveryError("原生开发需要已授权的低风险模块、已确认的需求和就绪的依赖");
      body = { driverMode: "native-codex", nativeSpec: this.nativeSpec(r), ...(this.nativeTarget ? {target:this.nativeTarget()} : {}) };
    }
    const inputHash = jobInput(r, action, body);
    const key = digest([r.reqId, r.revision, node, r.candidate?.id, r.candidate?.attemptId, inputHash]);
    const old = this.db.prepare("SELECT data FROM lifecycle_jobs WHERE work_key=? ORDER BY attempt DESC LIMIT 1").get(key);
    if (old) return decode(old);
    if (body.nativeSpec && node==="dev" && this.list(r.reqId).some(t => t.revision === r.revision && t.body.nativeSpec))
      throw new DeliveryError("此版本已有原生开发记录，输入或策略变更需修订需求");
    const kind = node === "verify" ? "verification" : node === "ci-verify" ? "ci_verify" :
      node === "dev" || node === "fix" ? "requirement_action" : "preparation";
    const actor = automatic ? r.automation!.requestedBy : this.actor;
    const j: Task = {
      jobId: "job-" + randomUUID(), reqId: r.reqId, revision: r.revision, candidateId: r.candidate?.id,
      baseAttempt: r.candidate?.attemptId, key, inputHash, node, action, body, kind, automatic,
      attempt: 1, actor, owner: r.plan?.owner || actor,
      executor: node === "verify" ? "independent-ci" : kind === "requirement_action" ? "ai/" + body.driverMode : "local",
      verifier: body.nativeSpec ? "native-jest" : kind === "requirement_action" ? "independent-ci" : "control-plane",
      approver: node === "design" ? "designer" : node === "tests" ? "qa" : "rd",
      createdAt: now(), status: "queued",
    };
    if (j.body.nativeSpec) this.governance.reserve(r, j);
    return this.save(j, "queued");
  }

  submit(id: string, action: string, payload: RecordOfWork): Task {
    return this.transaction(() => this.enqueue(id, action, payload));
  }

  // All inputs are rechecked inside one SQLite transaction. No partially queued versions.
  submitNativeBatch(members: { reqId: string; revision: number }[], recheck?: () => void) {
    return this.transaction(() => {
      recheck?.();
      return members.map(m => this.enqueue(m.reqId, "dev", {
        revision: m.revision, driverMode: "native-codex",
      }));
    });
  }

  private enqueue(id: string, action: string, payload: RecordOfWork): Task {
    const request = payload.requestId;
    if (request != null && (typeof request !== "string" || !/^[\w-]{1,100}$/.test(request)))
      throw new DeliveryError("请求编号无效", 400);
    const fingerprint = digest([this.actor, id, action, payload]);
    if (request) {
      const old = this.db.prepare("SELECT * FROM job_requests WHERE request=?").get(String(request));
      if (old) {
        if (old.fingerprint !== fingerprint) throw new DeliveryError("请求编号已用于其他操作");
        return this.get(String(old.job));
      }
    }
    const r = this.load(id);
    if (action === "dev" && r.nativeDelivery)
      throw new DeliveryError("已委托本版自动推进，请勿额外派发");
    if (action==="native-repairs") {
      if (r.clarifications[0]?.id === "RN-FLOW-01") throw new DeliveryError("跨模块反馈需修订需求后重新验收");
      const {requestId,...repair}=NativeRepairRequestSchema.parse(payload);
      if (!this.nativeSpec || !this.onRepair || !matchesReview(r,repair) || this.dependencies(r).length ||
          !r.techDesign || r.automation || escalation(r,this.modules) ||
          repair.issues.some(issue=>!r.platforms.includes(issue.platform) ||
            /登录|支付|鉴权|权限|数据库迁移|login|payment|authenticat|permission|migration/i.test(JSON.stringify(issue))))
        throw new DeliveryError("仅可修复当前已签名的低风险候选，请核对轮次、范围和依赖");
      const task=this.create(r,"fix",action,{driverMode:"native-codex",nativeSpec:this.nativeSpec(r),repair},false);
      if (r.nativeRepair?.jobId!==task.jobId) {
        if (r.nativeRepair) throw new DeliveryError("请先处理当前修复批次");
        this.onRepair(r,task,repair);
      }
      this.db.prepare("INSERT INTO job_requests VALUES (?,?,?)").run(requestId,fingerprint,task.jobId);
      return task;
    }
    if (r.targetModule.startsWith("reference/") && (action !== "dev" || payload.revision !== r.revision))
      throw new DeliveryError("原生草稿只允许当前版本的开发任务");
    if (payload.revision !== undefined && payload.revision !== r.revision ||
        payload.candidateId !== undefined && payload.candidateId !== r.candidate?.id)
      throw new DeliveryError("需求或父候选已变化");
    if (r.automation?.state === "paused") throw new DeliveryError("请先恢复需求");
    const fields = ["driverMode", "runLiveTier0Gradle", "simulateCheatingFallback", "platform", "theme", "fontScale",
      "pinX", "pinY", "replay", "attemptId", "slotId", "note", "title", "description", "severity", "rdSummary", "feedback", "figmaFile"];
    const body = Object.fromEntries(fields.filter(k => Object.hasOwn(payload, k)).map(k => [k, payload[k]]));
    body.driverMode ??= "mock-triad";
    const task = this.create(r, action === "dev" || action === "ci-verify" ? action : "fix", action, body, false);
    if (request) this.db.prepare("INSERT INTO job_requests VALUES (?,?,?)").run(String(request), fingerprint, task.jobId);
    return task;
  }

  dispatchRequest(jobId: string) {
    return this.db.prepare("SELECT request FROM job_requests WHERE job=? ORDER BY rowid LIMIT 1").get(jobId)?.request;
  }

  dependencies(r: RequirementRecord) {
    return (r.plan?.dependsOn ?? []).filter(id => !readiness(this.load(id)).readyForIntegration);
  }

  nativeCurrent(j: Task, r: RequirementRecord) {
    if (j.automatic && r.nativeDelivery && !this.delivery?.current(r)) return false;
    if (!j.body.nativeSpec || !parentMatches(j, r) || j.inputHash !== jobInput(r, j.action, j.body)) return false;
    try {
      const valid = j.status === "completed" && this.governance.managed(r.targetModule)
        ? this.governance.reviewable(r, j, this.nativeDeliveryReceipt(j)?.hash)
        : this.governance.current(r, j);
      return valid && repairCurrent(r,j) && this.nativeSpec?.(r) === j.body.nativeSpec && !this.dependencies(r).length && !escalation(r, this.modules);
    } catch { return false; }
  }

  private needsDiagnostic(r: RequirementRecord) {
    return (r.automation?.requestedBy === "local" || this.jvmWorker) && r.candidate && !r.candidate.attemptId &&
      r.testCases.some(t => t.suggestedMethods?.length) && !this.hasPlan(r);
  }

  blocker(r: RequirementRecord, retry = false, diagnostic = false) {
    const a = r.automation;
    if (!a) return;
    if (a.state !== "running") return a.state === "paused" ? "已暂停派发" : "已取消自动推进";
    if (!r.techDesign) return "请确认需求和设计歧义";
    if (r.nativeDelivery && !this.delivery?.current(r)) return "交付委托或验收范围已变化，请研发核对";
    if (r.targetModule.startsWith("reference/")) {
      try {
        if (!this.nativeSpec) return "原生模块未授权";
        const spec = this.nativeSpec(r);
        if (this.list(r.reqId).some(t => t.revision === r.revision && t.body.nativeSpec &&
            (t.body.nativeSpec !== spec || t.inputHash !== jobInput(r, t.action, t.body))))
          return "原生任务输入或策略已变更，请修订需求";
      } catch { return "原生授权或登记已变化，请研发核对"; }
    }
    const risk = escalation(r, this.modules);
    if (risk) return risk;
    const missing = this.dependencies(r);
    if (missing.length) return "等待依赖可集成 · " + missing.join("、");
    if (r.candidate?.simulated) return;
    if (diagnostic) return;
    if (r.candidate?.codeCheckFailed && r.candidate.origin !== "signed-ci") return r.detail;
    if (r.candidate && r.candidate.origin !== "signed-ci" && !this.hasPlan(r) && !this.needsDiagnostic(r)) {
      if (r.candidate.regression && !r.candidate.regression.complete) return "请核对业务断言和未匹配的 JVM 方法";
      if (r.candidate.regression?.complete && r.techDesign?.changeScope === "tests") return "共享回归已验证，请审查测试与方法映射。正式提测仍需冻结验收计划";
      if (r.candidate.regression?.complete) return "请审查 JVM 方法映射草案，补齐并冻结正式验收计划";
      return "请冻结接口版本、用例映射、平台目标和设计基线";
    }
    if (!retry && (r.execution === "BLOCKED" || r.execution === "FAILED")) return r.detail;
  }

  /** Called inside the commit which changed a requirement or finished a prerequisite. */
  reconcile(r: RequirementRecord) {
    const jobs = this.list(r.reqId);
    for (const j of jobs.filter(alive)) {
      const stale = j.status === "queued" && j.automatic && j.inputHash !== jobInput(r, j.action, j.body);
      if (!parentMatches(j, r) || stale) this.save(j, "superseded", "基线已更新，旧任务不得晋级");
      else if (r.automation?.state === "cancelled" && j.automatic && j.status !== "cancelling") this.stop(j);
    }
    const a = r.automation;
    if (a?.state !== "running" || !r.techDesign || r.activeJob) return;
    if (r.targetModule.startsWith("reference/") && jobs.some(t => t.revision === r.revision && t.body.nativeSpec)) return;
    if (!r.candidate && r.execution === "NOT_RUN") {
      const prerequisites = preparation.filter(node => node !== "design" || !isSharedChange(r))
        .map(node => this.create(r, node, node, {}, true));
      if (prerequisites.every(j => j.status === "completed") && !this.blocker(r)) {
        this.create(r, "dev", "dev", { driverMode: a.driverMode, runLiveTier0Gradle: !a.driverMode.startsWith("mock") }, true);
      }
    } else if (r.candidate && !r.candidate.simulated && !this.blocker(r) && r.candidate.origin !== "signed-ci" && readiness(r).codeVerified) {
      const draft = this.needsDiagnostic(r);
      const node = draft && !this.jvmWorker ? "ci-verify" : "verify";
      this.create(r, node, draft && this.jvmWorker ? "verify-shared" : node, { manifestHash: r.candidate.manifestHash }, true);
    }
  }

  /** Both before starting work and just before changing the candidate, within the write transaction. */
  fence(r: RequirementRecord) {
    const scoped = this.current;
    if (!scoped) return;
    const j = this.get(scoped.jobId);
    if (j.status !== "running" || j.lease !== scoped.lease || j.reqId !== r.reqId ||
        (j.leaseUntil ?? 0) <= Date.now() || (j.deadline ?? 0) <= Date.now() || !parentMatches(j, r) ||
        (j.body.nativeSpec && !this.nativeCurrent(j, r)) ||
        (j.automatic && (j.inputHash !== jobInput(r, j.action, j.body) || r.automation?.state === "cancelled" ||
          (!isPrep(j) && this.dependencies(r).length))))
      throw new DeliveryError("租约、输入或父候选已变化，结果已作废");
    return j;
  }

  /** Reserve each driver call, including fallback, before the external process can start. */
  beforeAttempt(runId: string, driver: string) {
    const claim = this.current;
    if (!claim) return;
    this.transaction(() => {
      const j = this.fence(this.load(claim.reqId))!;
      if ((j.calls ?? 0) >= 12) throw new DeliveryError("已达到本轮 CLI 调用预算，请研发核对");
      j.calls = (j.calls ?? 0) + 1;
      j.executor = "ai/" + driver;
      j.runId = runId;
      this.db.prepare("UPDATE lifecycle_jobs SET data=? WHERE id=?").run(JSON.stringify(j), j.jobId);
    });
  }

  beforeBuild(patch: string) {
    const claim = this.current;
    if (!claim) return;
    const r = this.load(claim.reqId);
    const j = this.fence(r)!;
    if (!j.automatic && j.actor === "local" && !r.automation) return;
    // Check both sides of Git headers, including deletions, renames and binary changes.
    const headers = patch.split("\n").filter(line => line.startsWith("diff --git "));
    if (!headers.length || headers.some(line => {
      const paths = /^diff --git a\/(\S+) b\/(\S+)$/.exec(line);
      return !paths || !withinScope(paths[1]!, r) || !withinScope(paths[2]!, r);
    })) throw new DeliveryError("无法确认差异位于授权模块内，已停止自动构建");
  }

  applied(j: Task, r: RequirementRecord) {
    j.outputCandidate = r.candidate?.id;
    j.runId ??= r.candidate?.runId;
    const incomplete = j.node === "verify" && j.action !== "verify-shared" && r.candidate?.checks.find(c => c.status !== "PASSED");
    const failed = incomplete || r.execution === "BLOCKED" || r.execution === "FAILED" ||
      ((j.node === "verify" || j.node === "ci-verify") && r.candidate?.codeCheckFailed);
    this.save(j, failed ? "failed" : "completed", incomplete ? incomplete.detail : failed ? r.detail : undefined,
      { requirement: { ...r, readiness: readiness(r) } });
  }

  private claimOne(j: Task, executor?: string) {
    const r = this.load(j.reqId);
    if (!parentMatches(j, r) || (j.body.nativeSpec && !this.nativeCurrent(j, r))) {
      this.save(j, "superseded", "需求、授权或父候选已更新");
      return;
    }
    if (r.automation?.state === "paused" || (!isPrep(j) && r.activeJob)) return;
    if (j.automatic && !isPrep(j) && this.blocker(r, j.attempt > 1, j.node === "ci-verify" || j.action === "verify-shared")) return;
    if (j.body.nativeSpec) this.onNativeStart?.(r);
    if (executor) j.executor = executor;
    j.lease = randomUUID();
    j.startedAt = now();
    j.heartbeatAt = Date.now();
    j.leaseUntil = Date.now() + leaseMs;
    j.deadline = Date.now() + (isPrep(j) ? 60_000 : 60 * 60_000);
    return this.save(j, "running");
  }

  claim() {
    if (!this.db.prepare("SELECT 1 FROM lifecycle_jobs WHERE status='queued' AND json_extract(data, '$.node')!='verify' LIMIT 1").get()) return;
    return this.transaction(() => {
      const active = this.active().filter(j => j.node !== "verify");
      const running = active.filter(j => j.status !== "queued");
      if (running.length >= maxActiveTasks) return;
      for (const j of active.filter(j => j.status === "queued")) {
        if (!isPrep(j) && running.some(other => !isPrep(other) && other.reqId === j.reqId)) continue;
        const claimed = this.claimOne(j);
        if (claimed) return claimed;
      }
    });
  }

  claimVerification(id: string) {
    return this.transaction(() => {
      const j = this.get(id);
      if (j.node !== "verify" || j.status !== "queued" ||
          this.active().filter(t => t.node === "verify" && t.status !== "queued").length >= maxActiveTasks)
        throw new DeliveryError("独立验收已领取或当前不可用");
      const claimed = this.claimOne(j, this.actor);
      if (!claimed) throw new DeliveryError("验收已暂停或基线已变化");
      return claimed;
    });
  }

  heartbeat(id: string, lease: string) {
    return this.transaction(() => {
      const j = this.get(id);
      if (j.lease !== lease || j.status !== "running" || j.leaseUntil! <= Date.now() || j.deadline! <= Date.now())
        return false;
      j.heartbeatAt = Date.now();
      j.leaseUntil = j.heartbeatAt + leaseMs;
      this.db.prepare("UPDATE lifecycle_jobs SET data=? WHERE id=?").run(JSON.stringify(j), id);
      return true;
    });
  }

  settle(claim: Task, result?: unknown, error?: unknown) {
    this.transaction(() => {
      const j = this.get(claim.jobId);
      if (j.lease !== claim.lease) return;
      if (j.status === "completed") {
        // Candidate and minimum response were already committed atomically. Enrich the compatibility response.
        if (!j.body.nativeSpec && result) this.db.prepare("UPDATE lifecycle_jobs SET result=? WHERE id=?").run(JSON.stringify(result), j.jobId);
        return;
      }
      if (j.status === "cancelling") {
        this.detach(j, "任务已取消，结果未采用");
        this.save(j, "cancelled", "执行器已退出，结果未采用");
      } else if (j.status === "running") {
        if (error || j.leaseUntil! <= Date.now() || j.deadline! <= Date.now()) {
          const reason = error instanceof Error ? error.message : "任务超时";
          j.errorStatus = error instanceof DeliveryError ? error.status : 500;
          this.detach(j, reason);
          this.save(j, "failed", reason);
        } else {
          const r = this.load(j.reqId);
          if (!parentMatches(j, r) || (j.body.nativeSpec && !this.nativeCurrent(j, r)))
            this.save(j, "superseded", "旧任务已归档");
          else if (j.body.nativeSpec && (!result || digest(result) !== digest(this.nativeRead(j.jobId, "outcome") ?? null)))
            this.save(j, "blocked", "草稿缺少与本次执行一致的封存结论");
          else {
            j.summary = (result as { summary?: string })?.summary;
            this.save(j, "completed", undefined, result);
            this.reconcile(r);
          }
        }
      }
    });
    if (claim.body.nativeSpec) this.delivery?.advance(claim.reqId);
  }

  archiveReceipt(j: Task, hash: string) {
    if (j.status === "cancelling") this.save(j, "cancelled", "执行器已退出，回执未采用");
    else if (j.status === "running") this.save(j, "superseded", "回执到达时基线或租约已变化");
    this.record(j, "late_receipt", "旧回执已归档 · " + hash, j);
  }

  private stop(j: Task) {
    return this.save(j, j.status === "queued" ? "cancelled" : "cancelling", "已撤销写入权限");
  }

  cancel(id: string) {
    return this.transaction(() => {
      const j = this.get(id);
      if (j.status !== "running" && j.status !== "queued") throw new DeliveryError("任务已停止");
      return this.stop(j);
    });
  }

  recover() {
    const expired = (j: Task) => j.status !== "queued" && (j.leaseUntil! <= Date.now() || j.deadline! <= Date.now());
    if (!this.active().some(expired)) return;
    this.transaction(() => {
      for (const j of this.active().filter(expired)) {
        const sealed = j.body.nativeSpec && j.calls && this.nativeRead(j.jobId, "turn-" + j.calls);
        if ((isPrep(j) || sealed) && j.status === "running" && j.deadline! > Date.now() && (j.recoveries ?? 0) < 2) {
          j.recoveries = (j.recoveries ?? 0) + 1;
          j.lease = undefined;
          this.save(j, "queued", "只读任务重新排队");
        } else {
          const reason = "租约已过期，请核对进程、产物与回执";
          this.detach(j, reason);
          this.save(j, "blocked", reason);
        }
      }
    });
  }

  retry(id: string, reconciled: boolean) {
    return this.transaction(() => {
      const j = this.get(id);
      const r = this.load(j.reqId);
      if (j.body.nativeSpec) {
        if (!["blocked", "failed", "cancelled"].includes(j.status) || !this.nativeCurrent(j, r) ||
            (j.status === "blocked" && !reconciled) || (j.calls && !this.nativeRead(id, "turn-" + j.calls)) ||
            (j.recoveries ?? 0) >= 2 || (j.automatic && r.automation?.state !== "running"))
          throw new DeliveryError("调用结果未对账、任务已变化或恢复预算已用尽，请研发接管");
        j.recoveries = (j.recoveries ?? 0) + 1;
        j.lease = j.finishedAt = undefined;
        return this.save(j, "queued", "恢复原生任务，保留已用预算");
      }
      // A validated but incomplete receipt has already advanced attemptId on this same source.
      if ((j.node === "verify" || j.node === "ci-verify") && r.candidate?.attemptId === j.jobId)
        j.baseAttempt = j.jobId;
      if (!["failed", "blocked", "cancelled"].includes(j.status) || (j.status === "blocked" && !reconciled) ||
          !parentMatches(j, r) || j.attempt >= maxAttempts ||
          (j.automatic && (r.automation?.state !== "running" || j.inputHash !== jobInput(r, j.action, j.body))) ||
          this.db.prepare("SELECT 1 FROM lifecycle_jobs WHERE work_key=? AND attempt>?").get(j.key, j.attempt))
        throw new DeliveryError("不可重试，请核对基线、回执、任务状态及尝试预算");
      return this.save({ ...j, jobId: "job-" + randomUUID(), actor: this.actor, attempt: j.attempt + 1,
        createdAt: now(), startedAt: undefined, finishedAt: undefined, lease: undefined, heartbeatAt: undefined,
        leaseUntil: undefined, deadline: undefined, errorStatus: undefined, summary: undefined,
        calls: undefined, recoveries: undefined, runId: undefined, outputCandidate: undefined }, "queued");
    });
  }
}
