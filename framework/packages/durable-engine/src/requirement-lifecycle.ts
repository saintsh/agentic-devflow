import { NativeDelivery, prepareNativeContract, type DeliveryGrant } from "./native-delivery.js";
import { NativeReleases } from "./native-releases.js";
import { applyManualReviews, manualReview, registerRepair, promoteRepair, type NativeBatch, type ManualReview } from "./native-acceptance.js";
import { contractKey, planning, templates, withinScope, type Automation, type IterationPlan } from "./automation.js";
import { TaskQueue, publicTask, type Task } from "./task-queue.js";
import { NativePromotions } from "./native-promotions.js";
import { digest, nativeKeyId, verifyNativeManifest, freezePlatformRound, readPlatformReceipt, PlatformHistoryVerifier,
  freezeDeviceRound, readDeviceReceipt, type DeviceReview, type PlatformReview } from "@client-agent-os/verifier-engine";
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyContract, changeScope, clarify, specFor } from "./acceptance.js";
import { draftPlan } from "./verification-review.js";
import { NativeReviewSubmissionSchema, OpenDeviceRoundSchema, ReviewDeviceRoundSchema, type DeviceRound, type DeviceTrust,
  OpenPlatformRoundSchema, ReviewPlatformRoundSchema, VerificationPlanSchema,
  type PlatformRound, type VerificationProfile } from "@client-agent-os/core-types";
import { evaluatePlatform, readVerification, readJvmReceipt, type CiVerifyResult, type VerificationResult } from "@client-agent-os/verifier-engine";
import { AcceptanceHistory, type HistoryKind } from "./acceptance-history.js";
import { newCandidate, resultState, freezeCandidate, applyVerification, applyPlatformRound, applyDeviceRound, readiness, DeliveryError,
  type VerificationState, type DeliveryCandidate } from "./delivery.js";
import { workspaceOverview } from "./inbox.js";
export { readiness as computeReleaseReadiness } from "./delivery.js";
import type {
  CliDriverId,
  EvidenceCard,
  PlatformTarget,
  ReproBundle, Replay,
  SpecInput,
} from "@client-agent-os/core-types";
import {
  isSimulated,
  runBug2VerifiedPRWorkflow,
  runSpec2KmpFeatureWorkflow,
  runUIWalkthroughFixWorkflow,
  type WorkflowRuntimeContext,
} from "./workflows.js";

export type PreReleaseStage =
  | "intake_clarify"
  | "design_contract"
  | "kmp_dev_cr"
  | "ui_walkthrough"
  | "qa_test_bugfix"
  | "integration_ready";

export const PRE_RELEASE_STAGE_ORDER: PreReleaseStage[] = [
  "intake_clarify",
  "design_contract",
  "kmp_dev_cr",
  "ui_walkthrough",
  "qa_test_bugfix",
  "integration_ready",
];

export type CollaborationRole = "all" | "pm" | "designer" | "qa" | "rd";

export interface ThreadComment {
  id: string;
  authorRole: "pm" | "designer" | "qa" | "rd" | "ai";
  authorName: string;
  content: string;
  timestamp: string;
  metaBadge?: string;
}

export interface RequirementClarification {
  id: string;
  category: "edge_state" | "figma_token" | "platform_diff" | "analytics" | "assertions";
  question: string;
  aiRecommendation: string;
  status: "pending" | "confirmed";
  answer?: string;
  updatedAt?: string;
}

export interface RequirementTechDesign {
  changeScope?: SpecInput["changeScope"];
  summary: string;
  mviStateFields: string[];
  mviIntents: string[];
  sharedFiles: string[];
  platformBridges: Partial<Record<PlatformTarget, string>>;
  analyticsEvents: Array<{ name: string; trigger: string; params: string[] }>;
  subtasks: Array<{
    id: string;
    title: string;
    target: "commonMain" | PlatformTarget;
    status: "pending" | "done";
  }>;
  goldenMatrix: Array<{
    slotId: string;
    platform: PlatformTarget;
    theme: "light" | "dark";
    fontScale: number;
    stateVariant: string;
    autoHealed: boolean;
    visualScore?: number;
  }>;
}

export interface RequirementCodeReview {
  linkedRunId: string;
  driverUsed: CliDriverId;
  passed: boolean;
  antiHackPassed: boolean;
  kmpContractScore?: number;
  tier0GradlePassed: boolean;
  tier0DurationMs?: number;
  changedFiles: string[];
  unifiedDiff: string;
  comments: Array<{
    file: string;
    severity: "info" | "warning" | "blocker";
    rule: string;
    comment: string;
    autoFixed: boolean;
  }>;
}

interface Incident {
  replay?: Replay;
  reportedOn?: { candidateId: string; attemptId?: string; buildId?: string; artifactSha256?: string; screenshot?: string };
  signedBy?: string;
}

export interface RequirementUiIssue extends Incident {
  slotId?: string;
  issueId: string;
  reqId?: string;
  reqTitle?: string;
  platform: PlatformTarget;
  theme: "light" | "dark";
  fontScale: number;
  pinX: number;
  pinY: number;
  note: string;
  humanSummary: string;
  status: "open" | "ready_for_designer" | "accepted" | "escalated_l2";
  iterations: number;
  linkedRunId?: string;
  driverUsed?: CliDriverId;
  visualScore?: number;
  unifiedDiff?: string;
  comments: ThreadComment[];
  acceptedOn?: string;
  acceptedAttempt?: string;
  humanAssisted?: boolean;
  createdAt: string;
}

export interface RequirementTestCase {
  caseId: string;
  suggestedMethods?: string[];
  title: string;
  layer: "commonTest" | "rn_jest" | "skiko_visual" | "maestro_e2e" | "ohos_hypium";
  platform: "shared" | PlatformTarget;
  status: "pending" | "passed" | "failed" | "uncovered" | "blocked";
  lastRunMs?: number;
}

export interface RequirementQaBug extends Incident {
  reproduction?: EvidenceCard["reproduction"];
  retest?: { attemptId: string; passed: boolean; missing: string[] };
  bugId: string;
  reqId?: string;
  reqTitle?: string;
  title: string;
  description: string;
  humanSummary: string;
  platform: PlatformTarget;
  severity: "P0" | "P1" | "P2";
  status: "open" | "ready_for_qa" | "closed" | "escalated_l2";
  iterations: number;
  reproTransition: "NONE" | "RED_TO_GREEN" | "FAILED_TO_REPRO" | "STILL_RED";
  linkedRunId?: string;
  driverUsed?: CliDriverId;
  fallbackFrom?: CliDriverId[];
  unifiedDiff?: string;
  escalationCommand?: string;
  comments: ThreadComment[];
  acceptedOn?: string;
  acceptedAttempt?: string;
  humanAssisted?: boolean;
  createdAt: string;
}

export interface ReleaseReadinessSummary {
  codeVerified: boolean;
  readyForQa: boolean;
  readyForIntegration: boolean;
  readyForRelease: boolean;
  released: boolean;
  gates: Array<{
    stage: PreReleaseStage;
    label: string;
    passed: boolean;
    detail: string;
  }>;
  zeroDevTouchUiRatePct: number | null;
  autoResolvedBugRatePct: number | null;
}

export interface RequirementRecord {
  nativeDelivery?: DeliveryGrant;
  nativeRepair?: NativeBatch;
  nativeReviews?: ManualReview[];
  revision: number;
  plan?: IterationPlan;
  automation?: Automation;
  liveStarted?: boolean;
  sequence: number;
  execution: VerificationState;
  detail: string;
  candidate?: DeliveryCandidate;
  activeJob?: { id: string; startedAt: string; owner: number };
  interventions: Array<{ type: "review" | "handoff"; at: string; ref: string }>;
  reqId: string;
  title: string;
  targetModule: string;
  platforms: PlatformTarget[];
  prdMarkdown: string;
  figmaUrl: string;
  figmaFrameName: string;
  currentStage: PreReleaseStage;
  clarifications: RequirementClarification[];
  techDesign: RequirementTechDesign | null;
  codeReview: RequirementCodeReview | null;
  uiIssues: RequirementUiIssue[];
  testCases: RequirementTestCase[];
  qaBugs: RequirementQaBug[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateRequirementInput {
  title: string;
  prdMarkdown: string;
  figmaUrl?: string;
  figmaFrameName?: string;
  targetModule?: string;
  platforms?: PlatformTarget[];
  plan?: IterationPlan;
}

export interface RoleInboxItem {
  id: string;
  targetRole: "pm" | "designer" | "qa" | "rd";
  kind:
    | "clarification_needed"
    | "ui_verify_ready"
    | "bug_verify_ready"
    | "rd_l2_escalation"
    | "rd_ui_escalation"
    | "rd_pr_review"
    | "dev_needed"
    | "visual_review"
    | "qa_review";
  reqId: string;
  reqTitle: string;
  itemRefId: string;
  title: string;
  subtitle: string;
  badge: string;
  priority: "high" | "normal";
  createdAt: string;
}

export interface PreviewBuildArtifact {
  buildId: string;
  version: string;
  platform: PlatformTarget;
  format: "APK" | "IPA" | "HAP";
  reqId: string;
  reqTitle: string;
  sizeMb: number;
  sha256: string;
  channel: string;
  attemptId: string;
  createdAt: string;
}

type UiInput = Pick<RequirementUiIssue, "platform" | "theme" | "fontScale" | "pinX" | "pinY" | "note" | "slotId" | "replay">;
type BugInput = Pick<RequirementQaBug, "title" | "description" | "platform" | "replay"> & { severity?: RequirementQaBug["severity"] };
type Ticket = RequirementUiIssue | RequirementQaBug;
const now = () => new Date().toISOString();

function comment(role: ThreadComment["authorRole"], content: string): ThreadComment {
  const names = { ai: "ClientAgentOS AI", pm: "产品经理", designer: "UI 设计师", qa: "QA 工程师", rd: "客户端研发" };
  return { id: randomUUID(), authorRole: role, authorName: names[role], content, timestamp: now() };
}

export class RequirementLifecycleStore {
  private readonly db: DatabaseSync;
  private readonly tails = new Map<string, Promise<void>>();

  private readonly history: AcceptanceHistory;
  private readonly platformHistory = new PlatformHistoryVerifier();
  readonly delivery: NativeDelivery;
  readonly promotions: NativePromotions;
  readonly releases: NativeReleases;
  readonly tasks: TaskQueue;
  constructor(sqlitePath: string, private readonly verification: { artifactsDir?: string; deviceTrust?: DeviceTrust; ciPublicKey?: string; jvmPublicKey?: string; profiles?: VerificationProfile[]; approvedModules?: string[]; nativeFlowModule?: string } = {}) {
    if (sqlitePath !== ":memory:") mkdirSync(dirname(sqlitePath), { recursive: true });
    this.db = new DatabaseSync(sqlitePath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS requirements (
        req_id TEXT PRIMARY KEY, title TEXT NOT NULL, stage TEXT NOT NULL,
        record_json TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS delivery_requests (
        request_id TEXT PRIMARY KEY, digest TEXT NOT NULL, response TEXT
      );
      CREATE TABLE IF NOT EXISTS inspector_triage (
        id TEXT PRIMARY KEY, summary TEXT NOT NULL, created TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS delivery_candidates (
        candidate_id TEXT PRIMARY KEY, req_id TEXT NOT NULL, record_json TEXT NOT NULL,
        patch TEXT NOT NULL, created_at TEXT NOT NULL
      );
    `);
    this.history = new AcceptanceHistory(this.db, verification.artifactsDir ??
      (sqlitePath === ":memory:" ? undefined : join(dirname(sqlitePath), "artifacts")));
    this.tasks = new TaskQueue(this.db, id => this.require(id), (j, reason) => {
      const r = this.require(j.reqId);
      if (r.activeJob?.id !== j.jobId) return;
      block(r, reason);
      this.storeSnapshot(r, "changed");
    }, verification.approvedModules ?? [], r => {
      if (!r.candidate?.manifestHash || r.testCases.some(c => c.status === "uncovered")) return false;
      const { plan, visualMatrix } = this.history.manifest(r.reqId, r.candidate);
      return plan.apiVersion !== "unspecified" && plan.targets.length === r.platforms.length &&
        plan.baselines.length === visualMatrix.length;
    }, !!verification.jvmPublicKey);
    this.delivery = new NativeDelivery(this, (id, fn) => this.mutate(id, fn), verification.approvedModules ?? []);
    this.tasks.delivery = this.delivery;
    this.tasks.onNativeStart = r => {
      if (r.liveStarted) return;
      r.liveStarted = true;
      this.storeSnapshot(r, "changed");
    };
    this.releases = new NativeReleases(this.db, this.tasks);
    this.tasks.onRepair=(r,job,input)=>{
      registerRepair(r,job,input);
      this.storeSnapshot(r,"native-feedback");
    };
    this.promotions = new NativePromotions(this.db, this.tasks, id => this.require(id), (r, manifest) => {
      const { proof } = manifest.receipt;
      const { ticket } = proof;
      const { subject } = ticket;
      const at = manifest.approval.at;
      r.candidate = {
        id: manifest.candidateId, ...(subject.parentId ? {parentId:subject.parentId} : {}), revision: r.revision, runId: subject.jobId, createdAt: at, baseRevision: subject.head,
        manifestHash: manifest.manifestHash, treeHash: proof.treeHash, sourceHash: manifest.sourceHash,
        attemptId: ticket.attemptId, origin: "signed-rn", runner: ticket.keyId, requestedBy: this.tasks.get(subject.jobId).actor,
        native: { jobId: subject.jobId, draft: subject.draft, receiptHash: manifest.receiptHash, reviewer: manifest.approval.reviewer },
        simulated: false, needsReview: true, reviewedAt: at, reviewedAttempt: ticket.attemptId,
        checks: r.platforms.map(platform => ({ platform, status: "NOT_RUN", qaReady: false, detail: "待独立安装包、设备冒烟和视觉验收" })),
      };
      r.codeReview = { linkedRunId: subject.jobId, driverUsed: "codex-cli", passed: true, antiHackPassed: true,
        tier0GradlePassed: false, changedFiles: [proof.files, ...proof.files.additional ?? []].flatMap(f => [f.source, f.test]), comments: [], unifiedDiff: manifest.patch };
      r.interventions.push({ type: "review", at, ref: manifest.candidateId });
      r.execution = "PASSED";
      r.detail = "研发已批准 RN 正式候选，尚无端侧和 QA 验收";
      r.automation = undefined;
      if (subject.repair) {
        promoteRepair(r,ticket.attemptId);
        applyManualReviews(r);
      }
      this.history.saveManifest(manifest);
      this.insertCandidate(r, manifest.patch);
      this.storeSnapshot(r, "candidate");
    });
  }

  resumeDeliveries() {
    const rows = this.db.prepare(`SELECT req_id FROM requirements
      WHERE json_extract(record_json,'$.nativeDelivery.planHash') IS NOT NULL
      AND json_extract(record_json,'$.nativeDelivery.stopped') IS NOT 1`).all();
    for (const row of rows) this.delivery.advance(String(row.req_id));
  }

  triageIncident(bundle: ReproBundle) {
    const id = createHash("sha256").update(bundle.bundleId).digest("hex");
    const summary = { id, platform: bundle.platform, kind: bundle.kind, reason: "请核对需求、候选、构建和轮次，再按原编号重新提交" };
    this.db.prepare("INSERT OR IGNORE INTO inspector_triage VALUES (?,?,?)").run(id, JSON.stringify(summary), now());
    return summary;
  }

  pendingIncidents() {
    return this.db.prepare("SELECT summary, created FROM inspector_triage ORDER BY created DESC LIMIT 100")
      .all().map(row => ({ ...JSON.parse(String(row.summary)), created: row.created }));
  }

  nativeSignoff(id:string,raw:unknown,reviewer:string) {
    return this.tasks.transaction(()=>{
      const r=this.require(id);
      const data = NativeReviewSubmissionSchema.parse(raw);
      const entries = "reviews" in data
        ? data.reviews.map(entry => ({ ...entry, role:data.role, scope:data.scope, revision:data.revision,
            candidateId:data.candidateId, manifestHash:data.manifestHash, attemptId:data.attemptId }))
        : [data];
      for (const entry of entries) {
        manualReview(r,entry,reviewer);
        this.storeSnapshot(r,entry.role === "designer" ? "ui-signoff" : "qa-signoff");
      }
      this.wakeDependents(r);
      return readiness(r);
    });
  }

  private codeKey(id: string, module: string) {
    const auth=this.promotions.authority?.(module);
    const key=auth && [auth.publicKey,...auth.previousKeys??[]].find(key=>nativeKeyId(key)===id);
    if (!key) throw new DeliveryError("缺少已登记的 RN 签名公钥");
    return key;
  }

  archivedManifest(id: string, candidateId: string) {
    const m = this.history.deliveryManifest(id, candidateId);
    if (m.schemaVersion === "m0.1") return m;
    const auth = this.promotions.authority?.(m.receipt.proof.ticket.subject.module);
    if (!auth) throw new DeliveryError("缺少 RN 历史签名公钥");
    const approved = this.promotions.latest(m.receipt.proof.ticket.subject.jobId);
    if (approved?.phase !== "approved" || approved.approval?.candidateId !== m.candidateId ||
        approved.approval.manifestHash !== m.manifestHash || approved.approval.requestId !== m.approval.requestId ||
        approved.approval.reviewer !== m.approval.reviewer || digest(approved.receipt) !== m.receiptHash)
      throw new DeliveryError("清单未绑定已归档的研发审批");
    const verified = verifyNativeManifest(m, this.codeKey(m.receipt.proof.ticket.keyId, m.receipt.proof.ticket.subject.module));
    const s = verified.receipt.proof.ticket.subject;
    if (s.parentId && s.repair) {
      const parent = this.history.deliveryManifest(id, s.parentId);
      if (parent.schemaVersion !== "m2.rn.v1" || parent.manifestHash !== s.repair.parentManifest ||
          parent.receipt.proof.ticket.attemptId !== s.parentAttempt ||
          parent.receipt.proof.ticket.subject.proposal !== s.repair.parentProposal || parent.revision !== s.revision)
        throw new DeliveryError("修复候选与父清单不一致");
      verifyNativeManifest(parent, this.codeKey(parent.receipt.proof.ticket.keyId, s.module));
    }
    return verified;
  }

  deliveryManifest(id: string) {
    const r = this.require(id);
    if (!r.candidate?.native) return this.exportCandidate(id);
    const m = this.archivedManifest(id, r.candidate.id);
    if (!readiness(r).codeVerified || m.schemaVersion !== "m2.rn.v1" || m.manifestHash !== r.candidate.manifestHash ||
        m.revision !== r.revision || m.receipt.proof.ticket.subject.contract !== contractKey(r))
      throw new DeliveryError("RN 清单与当前需求不匹配");
    return m;
  }

  acceptanceHistory(id: string) {
    this.require(id);
    return this.history.list(id);
  }

  private platformKey() {
    const key = this.verification.ciPublicKey ?? process.env.AOS_CI_PUBLIC_KEY;
    if (!key) throw new DeliveryError("未配置独立端侧 CI 公钥");
    return key;
  }

  private platformPlan(r: RequirementRecord, input: Pick<PlatformRound, "previousAttemptId" | "attemptId" | "issuedAt">) {
    const rc = r.candidate!;
    const m = this.archivedManifest(r.reqId, rc.id);
    const profiles = this.verification.profiles?.filter(p => p.module === r.targetModule) ?? [];
    if (m.schemaVersion === "m2.rn.v1" && profiles.length !== 1)
      throw new DeliveryError("需要为本模块登记唯一一份端侧应用、签名和渠道配置");
    if (m.manifestHash !== rc.manifestHash || m.revision !== r.revision || m.sourceHash !== rc.sourceHash ||
        m.treeHash !== rc.treeHash || m.reqId !== r.reqId) throw new DeliveryError("当前候选与验收清单不一致");
    if (m.schemaVersion === "m0.1") {
      const { artifactsDir, jvmPublicKey } = this.verification;
      if (!artifactsDir || !jvmPublicKey || !rc.attemptId) throw new DeliveryError("缺少 JVM 代码轮次或复核配置");
      const prior = this.db.prepare("SELECT evidence_json FROM acceptance_events WHERE candidate_id=? AND attempt_id=? AND kind='verification'")
        .get(rc.id, rc.attemptId);
      try {
        const code = readJvmReceipt(artifactsDir, m, rc.attemptId, jvmPublicKey);
        if (!code.jvmPassed || !prior?.evidence_json || digest(JSON.parse(String(prior.evidence_json))) !== digest(code)) throw Error();
      } catch { throw new DeliveryError("JVM 代码回执与独立验收历史不匹配"); }
    }
    try {
      const round = freezePlatformRound(m, { ...input, publicKey: this.platformKey(), profile: profiles[0],
        codeKey: m.schemaVersion==="m2.rn.v1" ? this.codeKey(m.receipt.proof.ticket.keyId, m.receipt.proof.ticket.subject.module) : undefined });
      if (digest(round.tasks.map(t => t.platform).sort()) !== digest([...r.platforms].sort())) throw Error("目标平台已变化");
      return round;
    } catch (e) { throw new DeliveryError(e instanceof Error ? e.message : "无法冻结验收计划"); }
  }

  private platformSubject(id: string, selection: { revision: number; candidateId: string; manifestHash: string }) {
    const r = this.require(id), rc = r.candidate;
    if (this.tasks.actor === "native-delivery" && (!this.delivery.current(r) || this.tasks.dependencies(r).length))
      throw new DeliveryError("委托或依赖已变化，暂停后续登记");
    if (r.nativeRepair || !rc || r.revision !== selection.revision || rc.id !== selection.candidateId || rc.manifestHash !== selection.manifestHash ||
        !readiness(r).codeVerified || !rc.attemptId || (rc.origin !== "signed-rn" && rc.origin !== "signed-jvm") ||
        r.automation?.state === "running") throw new DeliveryError("请选择当前已独立验证且没有在途任务的代码候选");
    return r;
  }

  openPlatformRound(id: string, raw: unknown) {
    const input = OpenPlatformRoundSchema.parse(raw);
    return this.tasks.transaction(() => {
      const r = this.platformSubject(id, input);
      const prior = r.candidate!.platformReview?.round;
      if (prior && prior.previousAttemptId === input.previousAttemptId) {
        if (r.candidate!.platformReview?.problem) throw new DeliveryError("已登记的端侧轮次需要重新复核");
        return prior;
      }
      if ((prior?.attemptId ?? null) !== input.previousAttemptId) throw new DeliveryError("端侧验收轮次已更新，请刷新");
      const round = this.platformPlan(r, { attemptId: "platform-" + randomUUID(),
        previousAttemptId: input.previousAttemptId, issuedAt: now() });
      if (prior && digest(prior.tasks.map(({ buildTaskId, ...t }) => t)) !== digest(round.tasks.map(({ buildTaskId, ...t }) => t)))
        throw new DeliveryError("构建目标已变化，请重新冻结候选");
      applyPlatformRound(r, round);
      if (r.nativeReviews?.length) applyManualReviews(r);
      this.storeSnapshot(r, "platform-opened");
      return round;
    });
  }

  private platformEvidence(round: PlatformRound) {
    if (!this.verification.artifactsDir) throw new DeliveryError("未配置验收归档目录");
    try { return readPlatformReceipt(this.verification.artifactsDir, round, this.platformKey()); }
    catch (e) {
      if (e instanceof Error && e.name !== "ZodError" && !(e instanceof SyntaxError) && !("code" in e))
        throw new DeliveryError(e.message);
      throw new DeliveryError("端侧回执格式无效或不可读取");
    }
  }

  reviewPlatformRound(id: string, raw: unknown) {
    const input = ReviewPlatformRoundSchema.parse(raw);
    const current = () => {
      const r = this.platformSubject(id, input);
      const state = r.candidate!.platformReview;
      if (!state || state.round.attemptId !== input.attemptId) throw new DeliveryError("请指定当前端侧验收轮次");
      if (state.problem) throw new DeliveryError(state.problem);
      return { r, state };
    };
    const { round } = current().state;
    // Never hold a write lock while opening an incoming APK or IPA.
    const review = this.platformEvidence(round);
    const reviewed = this.tasks.transaction(() => {
      const { r, state } = current();
      if (digest(state.round) !== digest(round)) throw new DeliveryError("端侧验收计划已更新");
      if (state.receiptHash) {
        if (state.receiptHash !== review.receiptHash) throw new DeliveryError("本轮已封存其他回执");
        return state;
      }
      applyPlatformRound(r, round, review);
      this.storeSnapshot(r, "platform-reviewed", review);
      return r.candidate!.platformReview!;
    });
    this.delivery.advance(id);
    return reviewed;
  }

  private deviceParent(id: string, input: Pick<DeviceRound,"revision"|"candidateId"|"manifestHash"|"attemptId"|"buildReceiptHash">) {
    const r = this.platformSubject(id,input);
    const state = r.candidate!.platformReview;
    if (!state || state.problem || state.round.attemptId !== input.attemptId || state.receiptHash !== input.buildReceiptHash ||
        state.runner !== "reference-local-build-v1" || r.candidate!.checks.some(c => !c.packageVerified))
      throw new DeliveryError("请选择当前已核验的双端构建回执");
    return { r, state };
  }

  private requireCodeKey(parent: PlatformRound) {
    const m=this.archivedManifest(parent.reqId,parent.candidateId);
    if(m.schemaVersion!=="m2.rn.v1") throw new DeliveryError("缺少 RN 审批");
    return this.codeKey(m.receipt.proof.ticket.keyId, m.receipt.proof.ticket.subject.module);
  }

  private devicePlan(parent: PlatformRound, review: PlatformReview,
      child: Pick<DeviceRound,"issuedAt"|"deviceAttemptId"|"previousDeviceAttemptId">, trust?: DeviceTrust) {
    const codeKey = this.requireCodeKey(parent);
    if (!codeKey || !this.verification.artifactsDir) throw new DeliveryError("缺少代码信任或安装包归档");
    try { return freezeDeviceRound(this.verification.artifactsDir,parent,review,codeKey,child,trust); }
    catch (e) { throw new DeliveryError(e instanceof Error && e.name === "Error" && !("code" in e) ?
      e.message : "构建证据或设备信任配置不可用"); }
  }

  openDeviceRound(id: string, raw: unknown) {
    const input = OpenDeviceRoundSchema.parse(raw);
    return this.tasks.transaction(() => {
      const {r,state} = this.deviceParent(id,input);
      const prior = state.device?.round;
      if (prior && prior.previousDeviceAttemptId === input.previousDeviceAttemptId) return prior;
      if ((prior?.deviceAttemptId ?? null) !== input.previousDeviceAttemptId) throw new DeliveryError("设备轮次已变化，请刷新");
      const build = this.history.platform(id,r.candidate!)!.review!;
      const round = this.devicePlan(state.round,build,{issuedAt:now(),deviceAttemptId:"device-"+randomUUID(),
        previousDeviceAttemptId:input.previousDeviceAttemptId},this.verification.deviceTrust);
      applyPlatformRound(r,state.round,build);
      applyDeviceRound(r,round);
      if (r.nativeReviews?.length) applyManualReviews(r);
      this.storeSnapshot(r,"device-opened");
      return round;
    });
  }

  reviewDeviceRound(id: string, raw: unknown) {
    const input = ReviewDeviceRoundSchema.parse(raw);
    const current = () => {
      const {r,state} = this.deviceParent(id,input);
      const device = state.device;
      if (!device || device.problem || device.round.deviceAttemptId !== input.deviceAttemptId)
        throw new DeliveryError("设备轮次无效或已变化");
      if (device.round.execution.mode !== "physical" || !this.verification.deviceTrust)
        throw new DeliveryError("仅预检轮次不能签收真机证据");
      return {r,device};
    };
    const {round} = current().device;
    let review: DeviceReview;
    try { review = readDeviceReceipt(this.verification.artifactsDir!,round,this.verification.deviceTrust!.publicKey); }
    catch { throw new DeliveryError("设备回执、观测文件或冒烟报告缺失、错绑或验签失败"); }
    return this.tasks.transaction(() => {
      const {r,device} = current();
      if (digest(device.round)!==digest(round)) throw new DeliveryError("设备任务已变化");
      if (device.receiptHash) {
        if (device.receiptHash!==review.receiptHash) throw new DeliveryError("设备轮次已签收其他证据");
        return device;
      }
      applyDeviceRound(r,round,review);
      this.storeSnapshot(r,"device-reviewed",review);
      return r.candidate!.platformReview!.device!;
    });
  }

  /** A repeated transport request cannot start a second CLI run, even after a server restart. */
  async once<T>(key: unknown, payload: unknown, perform: () => Promise<T>): Promise<T> {
    if (key == null) return perform();
    if (typeof key !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(key)) throw new DeliveryError("无效的请求编号", 400);
    const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    const inserted = this.db.prepare("INSERT OR IGNORE INTO delivery_requests (request_id, digest) VALUES (?, ?)").run(key, digest);
    if (!inserted.changes) {
      const entry = this.db.prepare("SELECT * FROM delivery_requests WHERE request_id = ?").get(key)!;
      if (entry.digest !== digest) throw new DeliveryError("不能复用其他操作的请求编号");
      if (!entry.response) throw new DeliveryError("该操作已提交，请刷新查看最新状态");
      return JSON.parse(String(entry.response)) as T;
    }
    try {
      const result = await perform();
      this.db.prepare("UPDATE delivery_requests SET response = ? WHERE request_id = ?").run(JSON.stringify(result), key);
      return result;
    } catch (error) {
      if (error instanceof DeliveryError && error.status < 500) {
        this.db.prepare("DELETE FROM delivery_requests WHERE request_id = ?").run(key);
      }
      throw error;
    }
  }

  createRequirement(input: CreateRequirementInput, id = "REQ-" + randomUUID().slice(0, 8).toUpperCase()): RequirementRecord {
    if (!input.title.trim() || !input.prdMarkdown.trim()) throw new DeliveryError("请填写需求标题和 PRD", 400);
    const platforms = [...new Set<PlatformTarget>(input.platforms ?? ["android", "ios", "harmonyos"])];
    if (!platforms.length) throw new DeliveryError("请选择至少一个目标平台", 400);
    const rec: RequirementRecord = {
      reqId: id, revision: 1, sequence: 0, plan: input.plan, execution: "NOT_RUN", detail: "等待需求确认", interventions: [],
      platforms, targetModule: input.targetModule?.trim() || "shared", prdMarkdown: input.prdMarkdown,
      title: input.title, figmaUrl: input.figmaUrl ?? "", figmaFrameName: input.figmaFrameName ?? "",
      currentStage: "intake_clarify", clarifications: intakeQuestions(input, this.verification.nativeFlowModule),
      techDesign: null, codeReview: null, uiIssues: [], testCases: [], qaBugs: [],
      createdAt: now(), updatedAt: now(),
    };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT INTO requirements VALUES (?, ?, ?, ?, ?)")
        .run(id, rec.title, rec.currentStage, JSON.stringify(rec), rec.updatedAt);
      this.history.append(rec, "created");
      this.tasks.record(rec, "created", "创建需求");
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
    return rec;
  }

  seedCollaborativeWorkspaceIfEmpty(
    defaultPlatforms: PlatformTarget[] = ["android", "ios", "harmonyos"],
  ): void {
    if (this.listRequirements(1).length) return;
    const platforms: PlatformTarget[] = defaultPlatforms.length
      ? [...new Set(defaultPlatforms)]
      : ["android", "ios", "harmonyos"];
    const hasOhos = platforms.includes("harmonyos");
    const primaryVisualPlatform: PlatformTarget = hasOhos
      ? "harmonyos"
      : platforms.includes("ios")
        ? "ios"
        : platforms[0]!;
    const primaryBugPlatform: PlatformTarget = platforms.includes("android")
      ? "android"
      : platforms[0]!;
    const secondaryBugPlatform: PlatformTarget = hasOhos
      ? "harmonyos"
      : platforms.includes("ios")
        ? "ios"
        : platforms[0]!;
    const id = "REQ-CHECKOUT";
    this.createRequirement({
      title: hasOhos ? "三端结算页优惠券叠加与防重提交" : "双端结算页优惠券叠加与防重提交（Android / iOS）",
      targetModule: "shared/checkout",
      platforms,
      prdMarkdown: "抵扣不能超过商品金额，切换优惠券清除历史错误，重复点击仅提交一次。适配深色和大字体。",
    }, id);
    this.confirmClarifications(id);
    this.mutate(id, rec => {
      rec.execution = "SIMULATED";
      rec.detail = "示例数据，未执行真实构建";
      rec.codeReview = {
        linkedRunId: "demo-checkout", driverUsed: "mock", passed: false,
        antiHackPassed: false, tier0GradlePassed: false, changedFiles: [], unifiedDiff: "", comments: [],
      };
      rec.candidate = {
        id: id + "-v1-rc1", revision: 1, runId: "demo-checkout", sourceHash: "", simulated: true,
        needsReview: false, createdAt: now(),
        checks: rec.platforms.map(platform => ({ platform, status: "SIMULATED", detail: rec.detail })),
      };
      rec.sequence = 1;
      const note = hasOhos
        ? "鸿蒙大字体下标题超出两行，卡片圆角偏小。"
        : "iOS 1.3x 大字体下标题超出两行，卡片圆角偏小。";
      rec.uiIssues.push({
        issueId: "UI-101", platform: primaryVisualPlatform, theme: "light", fontScale: 1.3, pinX: 48, pinY: 34,
        note, humanSummary: rec.detail, status: "ready_for_designer", iterations: 1,
        comments: [comment("designer", note), comment("ai", rec.detail)], createdAt: now(),
      });
      for (const [bugId, title, platform] of [
        ["BUG-201", "切换优惠券后旧提示仍然显示", primaryBugPlatform],
        ["BUG-202", "支付鉴权回调超时，需研发排查", secondaryBugPlatform],
      ] as const) {
        const blocked = bugId === "BUG-202";
        rec.qaBugs.push({
          bugId, title, description: title, platform, severity: blocked ? "P0" : "P1", iterations: 1,
          status: blocked ? "escalated_l2" : "ready_for_qa", reproTransition: "NONE",
          humanSummary: rec.detail, comments: [comment("qa", title), comment("ai", rec.detail)], createdAt: now(),
        });
      }
    });
    this.createRequirement({
      title: hasOhos ? "会员中心积分抵扣与三端账单明细" : "会员中心积分抵扣与双端账单明细",
      targetModule: "shared/member",
      platforms,
      prdMarkdown: "展示积分余额，切换积分抵扣。账单列表支持弱网重试与空状态。",
    });
  }

  private invalidate(r: RequirementRecord) {
    r.nativeDelivery=undefined;
    r.nativeRepair=undefined;
    r.nativeReviews=undefined;
    r.revision++;
    r.activeJob = r.candidate = r.automation = undefined;
    r.codeReview = r.techDesign = null;
    r.execution = "NOT_RUN";
    r.testCases = [];
    for (const ticket of [...r.qaBugs, ...r.uiIssues]) {
      if (ticket.status !== "escalated_l2") ticket.status = "open";
      ticket.acceptedOn = ticket.acceptedAttempt = undefined;
    }
  }

  revise(id: string, revision: number, input: { prdMarkdown: string; figmaUrl: string; figmaFrameName: string }) {
    return this.mutate(id, r => {
      if (revision !== r.revision) throw new DeliveryError("请刷新后再改稿");
      if (!input.prdMarkdown.trim()) throw new DeliveryError("请填写 PRD", 400);
      const changes = [
        input.prdMarkdown !== r.prdMarkdown && "PRD",
        (input.figmaUrl !== r.figmaUrl || input.figmaFrameName !== r.figmaFrameName) && "设计稿",
      ].filter(Boolean);
      if (!changes.length) throw new DeliveryError("需求内容未变化", 400);
      this.invalidate(r);
      Object.assign(r, input);
      r.clarifications = intakeQuestions(r, this.verification.nativeFlowModule);
      r.detail = changes.join("、") + "已变更，请重新确认。旧证据与签收已失效";
      this.tasks.record(r, "revised", r.detail);
    });
  }

  planIteration(id: string, input: Record<string, unknown>) {
    const plan = planning(input);
    return this.mutate(id, r => {
      const seen = new Set<string>();
      const visit = (dep: string) => {
        if (dep === id) throw new DeliveryError("需求不能循环依赖", 400);
        if (seen.has(dep)) return;
        seen.add(dep);
        this.require(dep).plan?.dependsOn.forEach(visit);
      };
      plan.dependsOn.forEach(visit);
      if (JSON.stringify(r.plan?.dependsOn ?? []) !== JSON.stringify(plan.dependsOn) &&
          (r.activeJob || r.candidate || r.nativeDelivery || this.tasks.list(id).some(t => t.status === "running")))
        throw new DeliveryError("已委托、任务执行中或已有候选，请先更新需求版本再变更依赖");
      if (!r.plan || digest(r.plan) !== digest(plan)) {
        for (const version of new Set([r.plan?.version, plan.version]))
          if (version) this.releases.runtime.planChanged(version, r.reqId);
      }
      r.plan = plan;
      this.tasks.record(r, "planned", [plan.version || "未排期", plan.owner || "未指定", plan.priority, plan.due].filter(Boolean).join(" · "));
    });
  }

  private pinPlan(r: RequirementRecord, auto: Automation, preset: unknown) {
    const parsed = VerificationPlanSchema.safeParse(preset);
    if (!parsed.success || parsed.data.apiVersion === "unspecified" || !r.techDesign || r.candidate)
      throw new DeliveryError("请在澄清后、编码前提供有效的验收计划", 400);
    auto.preset = { inputHash: contractKey(r), plan: parsed.data };
  }

  automation(id: string, revision: number, command: string, auto?: Automation, preset?: unknown) {
    return this.mutate(id, r => {
      if (r.revision !== revision) throw new DeliveryError("需求版本已变化");
      const a = r.automation;
      if (r.nativeDelivery?.stopped || (r.nativeDelivery && (command === "start" || command === "cancel")))
        throw new DeliveryError("请通过本版交付委托管理自动推进");
      if (command === "start" && auto && !a && templates.includes(auto.template)) {
        if (r.candidate && r.candidate.simulated !== auto.driverMode.startsWith("mock"))
          throw new DeliveryError("执行模式与候选不一致");
        if (preset) this.pinPlan(r, auto, preset);
        r.automation = auto;
      } else if (a && command === "pause" && a.state === "running") a.state = "paused";
      else if (a && command === "resume" && a.state !== "running") {
        if (this.tasks.list(id).some(t => t.status === "cancelling")) throw new DeliveryError("请先等待执行器退出");
        a.state = "running";
      }
      else if (a && command === "cancel" && a.state !== "cancelled") a.state = "cancelled";
      else throw new DeliveryError("自动推进状态已变化");
      this.tasks.record(r, "automation", command + " · " + r.automation!.template + " · m1.1");
    });
  }

  cockpit(r: RequirementRecord) {
    const tasks = this.tasks.list(r.reqId);
    const latest = tasks.filter((t, i) => t.revision === r.revision &&
      tasks.findIndex(other => other.key === t.key) === i);
    const stopped = latest.find(t => (t.status === "failed" || t.status === "blocked" || t.status === "cancelled") &&
      (t.kind === "preparation" || t.candidateId === r.candidate?.id));
    const waiting = latest.find(t => t.node === "verify" && t.status === "queued" && t.candidateId === r.candidate?.id);
    const delivery = r.nativeDelivery && this.delivery.view(r);
    const blocked = r.activeJob ? undefined : (delivery?.stage === "blocked" ? delivery.detail : undefined) ?? this.tasks.blocker(r) ?? stopped?.error ??
      (waiting && waiting.action !== "verify-shared" && !this.verification.ciPublicKey && !process.env.AOS_CI_PUBLIC_KEY ? "请配置独立 CI 公钥" : undefined);
    const role = !r.techDesign ? (r.clarifications.some(c => c.status === "pending" && c.category !== "figma_token") ? "pm" : "designer") :
      blocked || r.nativeRepair || r.targetModule.startsWith("reference/") && !readiness(r).readyForQa || r.candidate?.needsReview && !r.candidate.reviewedAt ? "rd" :
      r.candidate?.native && r.candidate.checks.some(c=>!c.visualPassed) || r.uiIssues.some(i => i.status !== "accepted") ? "designer" : "qa";
    return {
      blocked, role, pendingDependencies: this.tasks.dependencies(r),
      tasks: tasks.slice(0, 30).map(publicTask),
      ready: readiness(r).readyForQa,
    };
  }

  updateClarification(reqId: string, clarId: string, answer: string, confirm = true, auto?: Automation) {
    return this.changeAnswers(reqId, { [clarId]: answer }, false, confirm, auto);
  }

  confirmClarifications(reqId: string, answers: Record<string, string> = {}, auto?: Automation, preset?: unknown) {
    return this.changeAnswers(reqId, answers, true, true, auto, preset);
  }

  private changeAnswers(id: string, answers: Record<string, string>, all: boolean, confirm: boolean, auto?: Automation, preset?: unknown) {
    return this.mutate(id, rec => {
      if (Object.keys(answers).some(key => !rec.clarifications.some(c => c.id === key))) {
        throw new DeliveryError("未找到澄清项", 404);
      }
      let changed = false;
      for (const item of rec.clarifications) {
        if (!all && !Object.hasOwn(answers, item.id)) continue;
        const answer = answers[item.id]?.trim() || item.answer || item.aiRecommendation;
        const status = confirm ? "confirmed" : "pending";
        if (item.answer === answer && item.status === status) continue;
        Object.assign(item, { status, answer, updatedAt: now() });
        changed = true;
      }
      if (!changed) return;
      if (rec.techDesign) this.invalidate(rec);
      if (auto && !rec.automation && rec.clarifications.every(c => c.status === "confirmed")) rec.automation = auto;
      rec.execution = "NOT_RUN";
      const native = rec.targetModule.startsWith("reference/");
      if (rec.clarifications.every(c => c.status === "confirmed")) {
        if (native) prepareNativeContract(rec);
        else applyContract(rec);
      }
      if (preset && auto && rec.automation) this.pinPlan(rec, auto, preset);
      rec.detail = !rec.techDesign ? "等待需求确认" : native ? "原生草稿不创建正式候选" : "等待运行开发任务";
    });
  }

  async executeKmpDevAndReview(reqId: string, ctx: WorkflowRuntimeContext) {
    const requested = this.require(reqId);
    if (requested.targetModule.startsWith("reference/")) throw new DeliveryError("原生草稿必须经任务队列执行");
    return this.enqueue(reqId, async () => {
      const rec = this.start(reqId, r => {
        if (r.revision !== requested.revision || r.candidate?.id !== requested.candidate?.id) throw new DeliveryError("需求已更新，请刷新后重试");
        if (!isSimulated(ctx)) r.liveStarted = true;
        if (r.candidate?.legacy && isSimulated(ctx)) throw new DeliveryError("请在独立需求中执行演示");
        if (r.candidate?.legacy) {
          r.candidate = undefined;
          r.codeReview = null;
          r.interventions = [];
        }
        if (r.candidate && r.candidate.simulated !== isSimulated(ctx)) {
          throw new DeliveryError("当前候选的执行模式不同，请创建独立需求以隔离演示与真实记录");
        }
        if (!r.techDesign || r.clarifications.some(c => c.status !== "confirmed")) {
          throw new DeliveryError("请先完成需求澄清");
        }
      });
      return this.run(rec, async () => {
        const input = specFor(rec);
        const history = [...rec.uiIssues, ...rec.qaBugs].map(t => t.comments.filter(c => c.authorRole !== "ai").map(c => c.content).join("\n"));
        if (history.length) input.prdMarkdown += "\nFeedback:\n" + history.join("\n");
        const card = await runSpec2KmpFeatureWorkflow(input, this.context(rec, ctx));
        const requirement = this.finish(rec, card, current => {
          if (card.acceptanceContract) applyContract(current, card.acceptanceContract);
          const passed = resultState(card) === "PASSED";
          current.codeReview = {
            linkedRunId: card.runId, driverUsed: card.driverUsed, passed,
            tier0GradlePassed: passed && !!card.tier0Verification?.executed && !!card.tier0Verification.passed,
            tier0DurationMs: card.tier0Verification?.durationMs, antiHackPassed: card.antiHackVerdict.passed,
            changedFiles: card.changedFiles, unifiedDiff: card.unifiedDiff ?? "",
            comments: card.antiHackVerdict.violations.map(v => ({
              file: v.file, rule: v.rule, severity: v.severity === "error" ? "blocker" : "warning", comment: v.detail, autoFixed: false,
            })),
          };
          if (passed || resultState(card) === "SIMULATED") {
            for (const issue of current.uiIssues) if (issue.status === "open") issue.status = "ready_for_designer";
            for (const bug of current.qaBugs) if (bug.status === "open") bug.status = "ready_for_qa";
          } else current.candidate = undefined;
        });
        return { requirement, card };
      });
    });
  }

  async submitAndAutoFixUiIssue(id: string, input: UiInput, ctx: WorkflowRuntimeContext) {
    const issueId = "UI-" + (this.tasks.current?.key ?? randomUUID()).slice(0, 8).toUpperCase();
    const result = await this.fix(id, issueId, input.note, ctx, input);
    return { ...result, issue: result.requirement.uiIssues.find(i => i.issueId === issueId)! };
  }

  async submitAndAutoFixQaBug(id: string, input: BugInput, ctx: WorkflowRuntimeContext) {
    const bugId = "BUG-" + (this.tasks.current?.key ?? randomUUID()).slice(0, 8).toUpperCase();
    const result = await this.fix(id, bugId, input.description, ctx, input);
    return { ...result, bug: result.requirement.qaBugs.find(b => b.bugId === bugId)! };
  }

  async rejectAndRefixUiIssue(id: string, issueId: string, feedback: string, ctx: WorkflowRuntimeContext, rd = false) {
    const result = await this.fix(id, issueId, feedback, ctx, undefined, rd);
    return { ...result, issue: result.requirement.uiIssues.find(i => i.issueId === issueId)! };
  }

  async rejectAndRefixQaBug(id: string, bugId: string, feedback: string, ctx: WorkflowRuntimeContext, rd = false) {
    const result = await this.fix(id, bugId, feedback, ctx, undefined, rd);
    return { ...result, bug: result.requirement.qaBugs.find(b => b.bugId === bugId)! };
  }

  private async fix(id: string, ref: string, feedback: string, ctx: WorkflowRuntimeContext, input?: UiInput | BugInput, rd = false) {
    if (!feedback.trim()) throw new DeliveryError("请提供具体反馈", 400);
    const initial = this.require(id);
    const ui = ref.startsWith("UI-");
    const ticket = (r: RequirementRecord) => {
      const item = ui ? r.uiIssues.find(i => i.issueId === ref) : r.qaBugs.find(b => b.bugId === ref);
      if (!item) throw new DeliveryError("未找到对应问题", 404);
      return item;
    };
    const iteration = input ? 0 : ticket(initial).iterations;
    return this.enqueue(id, async () => {
      const rec = this.start(id, r => {
        if (!r.candidate || r.candidate.legacy || initial.revision !== r.revision || r.candidate.simulated !== isSimulated(ctx)) {
          throw new DeliveryError("需要同一需求版本、同一执行模式的候选代码");
        }
        if (!r.candidate.simulated && (initial.candidate?.id !== r.candidate.id || initial.candidate.attemptId !== r.candidate.attemptId))
          throw new DeliveryError("问题关联的候选或轮次已变化");
        if (input && !r.platforms.includes(input.platform)) throw new DeliveryError("无效的目标平台", 400);
        const resubmission = input && (this.tasks.current?.attempt ?? 1) > 1 &&
          (ui ? r.uiIssues.some(i => i.issueId === ref) : r.qaBugs.some(b => b.bugId === ref));
        if (resubmission) ticket(r).status = "open";
        else if (input && "note" in input) {
          r.uiIssues.unshift({ ...input, issueId: ref, status: "open", iterations: 0, humanSummary: "",
            comments: [], createdAt: now() });
        } else if (input) {
          r.qaBugs.unshift({ ...input, severity: input.severity ?? "P1", bugId: ref, status: "open",
            iterations: 0, reproTransition: "NONE", humanSummary: "", comments: [], createdAt: now() });
        }
        const t = ticket(r);
        if (!input && (t.iterations !== iteration || t.status !== (rd ? "escalated_l2" : ui ? "ready_for_designer" : "ready_for_qa"))) {
          throw new DeliveryError("问题已更新，请刷新后重试");
        }
        if (input) {
          const check = r.candidate.checks.find(c => c.platform === t.platform);
          const slot = "issueId" in t ? check?.visuals?.find(v => v.slotId === t.slotId &&
            v.theme === t.theme && v.fontScale === t.fontScale) : undefined;
          if ("issueId" in t && !r.candidate.simulated && (t.slotId || r.candidate.origin === "signed-ci") &&
              (!check?.qaReady || !slot?.actualSha256))
            throw new DeliveryError("请在当前构建的实际截图上标注");
          t.reportedOn = { candidateId: r.candidate.id, attemptId: r.candidate.attemptId, buildId: check?.build?.buildId,
            artifactSha256: check?.build?.sha256, screenshot: slot?.actualSha256 };
          if (t.replay) this.db.prepare("DELETE FROM inspector_triage WHERE id=?")
            .run(createHash("sha256").update(t.replay.bundleId).digest("hex"));
        }
        if (rd) {
          t.humanAssisted = true;
          r.interventions.push({ type: "handoff", at: now(), ref });
        }
        t.status = "open";
        t.acceptedOn = t.acceptedAttempt = undefined;
        t.iterations++;
        t.humanSummary = "正在验证修复";
        t.comments.push(comment(rd ? "rd" : ui ? "designer" : "qa", feedback));
      });
      return this.run(rec, async () => {
        const t = ticket(rec);
        if (!rd && t.iterations > (ui ? 3 : 2)) {
          return { requirement: this.interrupt(rec, "已达到自动重试上限，需要研发接管") };
        }
        const bundle: ReproBundle = {
          schemaVersion: "1.0", bundleId: `${id}-${ref}-${t.iterations}`, kind: ui ? "ui_walkthrough" : "bug",
          title: `[${id}] ${"title" in t ? t.title : t.note}`,
          description: t.comments.filter(c => c.authorRole !== "ai").map(c => c.content).join("\n"),
          platform: t.platform, deviceModel: t.replay?.deviceModel ?? "unknown", osVersion: t.replay?.osVersion ?? "unknown",
          theme: "theme" in t ? t.theme : t.replay?.theme ?? "light", fontScale: "fontScale" in t ? t.fontScale : t.replay?.fontScale ?? 1,
          route: t.replay?.route ?? rec.targetModule, moduleHint: rec.targetModule, figmaFrameUrl: rec.figmaUrl || undefined,
          stateSnapshot: { reqId: id, candidateId: rec.candidate!.id, origin: t.reportedOn, ...t.replay?.flags,
            requests: t.replay?.requests, ...("pinX" in t ? { pinX: t.pinX, pinY: t.pinY, slotId: t.slotId } : {}) },
          logs: [], networkHar: [], recentIntents: t.replay?.sequence ?? [],
        };
        const workflow = ui ? runUIWalkthroughFixWorkflow : runBug2VerifiedPRWorkflow;
        const card = await workflow(bundle, this.context(rec, ctx));
        const requirement = this.finish(rec, card, current => {
          const item = ticket(current);
          const state = resultState(card);
          const passed = (state === "PASSED" || state === "SIMULATED") && card.decision !== "READY_FOR_RND_REVIEW";
          item.linkedRunId = card.runId;
          item.driverUsed = card.driverUsed;
          item.unifiedDiff = card.unifiedDiff;
          item.humanSummary = passed ? (state === "SIMULATED" ? "演示修复完成，未执行真实验证" : "修复已通过本地验证，等待平台验收")
            : "需要研发接管 · " + card.summary;
          item.comments.push(comment("ai", item.humanSummary));
          if ("issueId" in item) {
            item.status = passed ? "ready_for_designer" : "escalated_l2";
            item.visualScore = passed ? card.visualCritique?.score : undefined;
          } else {
            item.status = passed ? "ready_for_qa" : "escalated_l2";
            item.reproduction = card.reproduction;
            item.retest = undefined;
            item.reproTransition = card.simulated && card.reproTransition === "RED_TO_GREEN" ? "NONE" : card.reproTransition;
            item.fallbackFrom = card.fallbackDriversAttempted;
            item.escalationCommand = passed ? undefined : "aos claim " + card.runId;
          }
        });
        return { requirement, card };
      });
    });
  }

  acceptUiIssue(id: string, ref: string, candidateId: string, attemptId?: string) {
    return this.mutate(id, r => {
      const candidate = this.signableCandidate(r, candidateId, attemptId);
      const item = r.uiIssues.find(i => i.issueId === ref);
      if (!item || item.status !== "ready_for_designer") throw new DeliveryError("当前走查点不能验收");
      if (!candidate.simulated && !candidate.checks.find(c => c.platform === item.platform)?.visualPassed) {
        throw new DeliveryError("请先核验当前平台的视觉报告");
      }
      if (!candidate.simulated && item.slotId && !candidate.checks.find(c => c.platform === item.platform)?.visuals?.some(v =>
        v.slotId === item.slotId && v.theme === item.theme && v.fontScale === item.fontScale && v.status === "passed"))
        throw new DeliveryError("标注状态未在本轮验证");
      item.signedBy = this.tasks.actor;
      item.status = "accepted";
      item.acceptedOn = candidate.id;
      item.acceptedAttempt = candidate.attemptId;
      item.comments.push(comment("designer", "确认当前走查点 · " + candidate.id));
    }, "ui-signoff");
  }

  verifyAndCloseQaBug(id: string, ref: string, candidateId: string, attemptId?: string) {
    return this.mutate(id, r => {
      const candidate = this.signableCandidate(r, candidateId, attemptId);
      const item = r.qaBugs.find(b => b.bugId === ref);
      if (!item || item.status !== "ready_for_qa") throw new DeliveryError("当前缺陷不能关闭");
      if (!candidate.simulated && !candidate.checks.some(c => c.platform === item.platform && c.status === "PASSED")) {
        throw new DeliveryError("请先核验当前平台的回归报告");
      }
      if (!candidate.simulated && item.reproduction && (!item.retest?.passed || item.retest.attemptId !== attemptId))
        throw new DeliveryError("当前构建未通过原缺陷的复现用例");
      item.signedBy = this.tasks.actor;
      item.status = "closed";
      item.acceptedOn = candidate.id;
      item.acceptedAttempt = candidate.attemptId;
      item.comments.push(comment("qa", "确认复测结果 · " + candidate.id));
    }, "qa-signoff");
  }

  approveCandidate(id: string, candidateId: string, attemptId?: string) {
    return this.mutate(id, r => {
      const candidate = this.signableCandidate(r, candidateId, attemptId);
      if (this.tasks.actor !== "local" && candidate.requestedBy === this.tasks.actor)
        throw new DeliveryError("请由另一位研发成员审查", 403);
      if (!candidate.needsReview || candidate.reviewedAt) throw new DeliveryError("没有待审批的代码");
      candidate.reviewedAt = now();
      candidate.reviewedAttempt = candidate.attemptId;
      r.interventions.push({ type: "review", ref: candidate.id, at: now() });
    }, "review");
  }

  receiveVerification(jobId: string, lease: string, root: string) {
    const job = this.tasks.get(jobId);
    if (job.node !== "verify" || !job.candidateId || !job.lease || job.lease !== lease || job.executor !== this.tasks.actor)
      throw new DeliveryError("没有此验收任务的执行授权", 403);
    const manifest = this.history.archivedManifest(job.reqId, job.candidateId);
    const shared = job.action === "verify-shared";
    let evidence: VerificationResult;
    try {
      evidence = shared ? readJvmReceipt(root, manifest, jobId, this.verification.jvmPublicKey)
        : readVerification(root, manifest, jobId, this.verification.ciPublicKey ?? process.env.AOS_CI_PUBLIC_KEY);
    } catch { throw new DeliveryError("独立验收回执无效，请核对任务、签名和原始报告"); }
    if (manifest.manifestHash !== job.body.manifestHash || evidence.origin !== (shared ? "signed-jvm" : "signed-ci") || !evidence.bundleSha256)
      throw new DeliveryError("回执未通过独立验签或清单校验");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const current = this.tasks.get(jobId);
      const receipt = this.db.prepare("SELECT digest FROM ci_receipts WHERE job=?").get(jobId);
      if (receipt && receipt.digest !== evidence.bundleSha256) throw new DeliveryError("该轮次已收到不同的回执");
      if (!receipt) {
        const r = this.require(job.reqId);
        this.db.prepare("INSERT INTO ci_receipts VALUES (?,?,?)").run(jobId, evidence.bundleSha256, JSON.stringify(evidence));
        if (current.status === "running" && current.leaseUntil! > Date.now() && current.deadline! > Date.now() &&
            r.revision === job.revision && r.candidate?.id === job.candidateId && !r.activeJob &&
            r.candidate.attemptId === job.baseAttempt && !this.tasks.dependencies(r).length) {
          this.tasks.execute(job, () => {
            this.tasks.fence(r);
            applyVerification(r, evidence);
            this.storeSnapshot(r, "verification", evidence);
            this.tasks.applied(current, r);
            this.tasks.reconcile(r);
            this.wakeDependents(r);
          });
        } else {
          this.tasks.archiveReceipt(current, evidence.bundleSha256);
        }
      }
      this.db.exec("COMMIT");
      return { duplicate: !!receipt, status: this.tasks.get(jobId).status, attemptId: jobId };
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  async runQaTestSuite(id: string, artifactsDir: string, attemptId?: string) {
    const rec = this.require(id);
    const candidate = this.checkCandidate(rec, rec.candidate?.id ?? "");
    if (candidate.simulated) return rec;
    if (!attemptId || !/^[\w-]{1,160}$/.test(attemptId)) throw new DeliveryError("请指定独立验收轮次编号", 400);
    if (rec.automation || attemptId.startsWith("job-"))
      throw new DeliveryError("自动验收必须通过独立任务回执提交");
    const evidence = readVerification(artifactsDir, this.exportCandidate(id), attemptId,
      this.verification.ciPublicKey ?? process.env.AOS_CI_PUBLIC_KEY);
    return this.mutate(id, r => {
      this.checkCandidate(r, candidate.id);
      applyVerification(r, evidence);
    }, "verification", evidence);
  }

  recordDiagnosticFailure(id: string, candidateId: string, attemptId: string) {
    const manifest = this.exportCandidate(id);
    if (manifest.candidateId !== candidateId) throw new DeliveryError("候选已变化");
    const reason = "诊断中断，未能重建源码或保存完整执行证据";
    const evidence: VerificationResult = {
      origin: "diagnostic", attemptId, runner: "local-jvm", executedAt: now(), shared: [],
      diagnostic: { executed: false, passed: false, errors: [reason] },
      platforms: manifest.platforms.map(p => evaluatePlatform(manifest, p, [], reason)),
    };
    return this.mutate(id, r => {
      this.checkCandidate(r, candidateId).codeCheckFailed = true;
      applyVerification(r, evidence);
      r.detail = reason;
    }, "verification", evidence);
  }

  recordDiagnostic(id: string, result: CiVerifyResult) {
    const evidence: VerificationResult = {
      origin: "diagnostic", attemptId: result.attemptId, runner: "local-jvm", executedAt: result.generatedAt,
      toolchain: result.tier0.command, shared: result.tier0.executions, platforms: result.reports,
      diagnostic: {
        executed: result.tier0.executed, passed: result.tier0.passed, durationMs: result.tier0.durationMs,
        errors: [...result.tier0.reportErrors, ...result.errors],
        references: Object.fromEntries(Object.entries(result.visualSlots).map(([k, v]) => [k, v.referenceSource])),
      },
    };
    return this.mutate(id, r => {
      const rc = this.checkCandidate(r, result.candidateId);
      if (rc.manifestHash !== result.manifestHash) throw new DeliveryError("诊断清单已过期");
      rc.codeCheckFailed = !result.tier0.passed;
      applyVerification(r, evidence);
    }, "verification", evidence);
  }

  verificationDraft(id: string) {
    const r = this.require(id);
    const manifest = this.exportCandidate(id);
    return draftPlan(manifest, r.candidate!, this.verification.profiles?.find(p => p.module === r.targetModule));
  }

  freezeVerificationPlan(id: string, candidateId: string, raw: unknown, draftHash?: unknown, draftAttempt?: unknown) {
    const parsed = VerificationPlanSchema.safeParse(raw);
    if (!parsed.success || parsed.data.apiVersion === "unspecified") throw new DeliveryError("验收计划或接口版本无效", 400);
    return this.mutate(id, r => {
      const parent = this.checkCandidate(r, candidateId);
      if (draftHash !== undefined && this.verificationDraft(id).draftHash !== draftHash ||
          draftAttempt !== undefined && (!parent.regression || draftAttempt !== parent.regression.attemptId))
        throw new DeliveryError("验收草案已过期，请重新载入");
      const { patch, visualMatrix } = this.history.manifest(id, parent);
      if (draftHash !== undefined && (parsed.data.targets.length !== r.platforms.length ||
          parsed.data.baselines.length !== visualMatrix.length || r.testCases.some(c => r.platforms.some(p =>
            !parsed.data.mappings.some(m => m.caseId === c.caseId && (m.scope === p || m.scope === "shared"))))))
        throw new DeliveryError("请先补齐草案的端侧目标、正式基线和方法映射", 400);
      if (r.automation) r.automation.preset = undefined;
      r.revision++;
      r.candidate = {
        id: r.reqId + "-v" + r.revision + "-rc" + ++r.sequence, revision: r.revision, parentId: parent.id,
        runId: parent.runId, sourceHash: parent.sourceHash, baseRevision: parent.baseRevision, treeHash: parent.treeHash,
        createdAt: now(), simulated: false, requestedBy: parent.requestedBy, needsReview: true, codeCheckFailed: parent.codeCheckFailed, checks: [],
      };
      for (const ticket of [...r.uiIssues, ...r.qaBugs]) {
        ticket.acceptedOn = ticket.acceptedAttempt = ticket.signedBy = undefined;
        if ("bugId" in ticket) ticket.retest = undefined;
        if (ticket.status === "closed") ticket.status = "ready_for_qa";
        if (ticket.status === "accepted") ticket.status = "ready_for_designer";
      }
      for (const test of r.testCases) test.lastRunMs = undefined;
      for (const task of r.techDesign!.subtasks) if (task.target !== "commonMain") task.status = "pending";
      try { this.history.saveManifest(freezeCandidate(r, patch, parsed.data)); }
      catch (e) { throw new DeliveryError(e instanceof Error ? e.message : "验收契约不匹配", 400); }
      this.insertCandidate(r, patch);
    }, "plan");
  }

  private signableCandidate(r: RequirementRecord, id: string, attempt?: string) {
    const candidate = this.checkCandidate(r, id);
    if (!candidate.simulated && (!readiness(r).codeVerified || !candidate.attemptId || candidate.attemptId !== attempt || candidate.origin !== "signed-ci"))
      throw new DeliveryError("请先核验并刷新本轮独立验收证据");
    if (!candidate.simulated && this.verification.artifactsDir) {
      const proof = readVerification(this.verification.artifactsDir, this.history.manifest(r.reqId, candidate), attempt!,
        this.verification.ciPublicKey ?? process.env.AOS_CI_PUBLIC_KEY);
      const stored = this.db.prepare("SELECT evidence_json FROM acceptance_events WHERE candidate_id=? AND attempt_id=?")
        .get(id, attempt!);
      if (proof.origin !== "signed-ci" || !stored?.evidence_json ||
          JSON.stringify(proof) !== String(stored.evidence_json))
        throw new DeliveryError("签收前复核发现证据已变化，请重新验收");
    }
    return candidate;
  }

  private checkCandidate(rec: RequirementRecord, expected: string) {
    if (rec.activeJob || !rec.candidate || rec.candidate.id !== expected || rec.candidate.revision !== rec.revision) {
      throw new DeliveryError("候选版本已变化或尚未生成，请刷新后重试");
    }
    if (rec.candidate.legacy) throw new DeliveryError("历史候选已隔离，请重新生成候选");
    if (rec.candidate.native) throw new DeliveryError("RN 正式候选不可使用 KMP 验收路径");
    return rec.candidate;
  }

  // Queue long-running agent calls per requirement, without holding a SQLite lock while awaiting them.
  private async enqueue<T>(id: string, task: () => Promise<T>): Promise<T> {
    const result = (this.tails.get(id) ?? Promise.resolve()).then(task);
    const tail = result.then(() => {}, () => {});
    this.tails.set(id, tail);
    try { return await result; } finally {
      if (this.tails.get(id) === tail) this.tails.delete(id);
    }
  }

  private start(id: string, change: (r: RequirementRecord) => void) {
    return this.mutate(id, rec => {
      if (rec.activeJob) throw new DeliveryError("另一实例正在处理当前需求");
      change(rec);
      rec.activeJob = { id: this.tasks.current?.jobId ?? randomUUID(), startedAt: now(), owner: process.pid };
      rec.execution = "RUNNING";
      rec.detail = "正在执行";
    });
  }

  private context(rec: RequirementRecord, ctx: WorkflowRuntimeContext): WorkflowRuntimeContext {
    if (isSimulated(ctx) || !rec.candidate || rec.candidate.simulated) return { ...ctx, parent: undefined };
    const row = this.db.prepare("SELECT patch FROM delivery_candidates WHERE candidate_id = ?")
      .get(rec.candidate.id) as { patch: string } | undefined;
    if (!row?.patch || !rec.candidate.baseRevision) throw new DeliveryError("候选代码缺失，无法继续修复");
    return { ...ctx, parent: { patch: row.patch, baseRevision: rec.candidate.baseRevision } };
  }

  private async run<T>(rec: RequirementRecord, work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error) {
      if (this.require(rec.reqId).activeJob?.id === rec.activeJob?.id) {
        this.interrupt(rec, "任务中断，请检查执行环境并重试");
      }
      throw error;
    }
  }

  private interrupt(rec: RequirementRecord, message: string) {
    return this.mutate(rec.reqId, current => {
      this.guardJob(rec, current);
      block(current, message);
    });
  }

  private guardJob(rec: RequirementRecord, current: RequirementRecord) {
    if (!rec.activeJob || rec.activeJob.id !== current.activeJob?.id || rec.revision !== current.revision ||
        rec.candidate?.id !== current.candidate?.id) {
      throw new DeliveryError("需求已更新，旧任务的结果已作废");
    }
  }

  private finish(rec: RequirementRecord, card: EvidenceCard, update: (r: RequirementRecord) => void) {
    return this.mutate(rec.reqId, current => {
      this.guardJob(rec, current);
      current.activeJob = undefined;
      current.execution = resultState(card);
      current.detail = current.execution === "SIMULATED" ? "演示执行，未验证交付" :
        current.execution === "BLOCKED" ? "代码差异或验证证据不完整，请检查执行记录" : card.summary;
      update(current);
      if (current.execution !== "PASSED" && current.execution !== "SIMULATED") return;
      if (this.tasks.current?.automatic && current.execution === "PASSED" &&
          card.changedFiles.some(file => !withinScope(file, current))) {
        block(current, "变更涉及高风险路径或超出授权模块，请研发接管");
        return;
      }
      current.candidate = newCandidate(current, card);
      current.candidate.requestedBy = this.tasks.actor;
      if (!current.candidate.simulated && (current.automation || this.tasks.actor !== "local"))
        current.candidate.needsReview = true;
      if (current.codeReview && card.candidatePatch) {
        current.codeReview.unifiedDiff = card.candidatePatch;
        current.codeReview.linkedRunId = card.runId;
      }
      const patch = card.candidatePatch ?? "";
      if (!current.candidate.simulated) {
        const parent = rec.candidate;
        const pinned = current.automation?.preset;
        const plan = parent?.manifestHash && !card.acceptanceContract
          ? this.history.manifest(rec.reqId, parent).plan
          : pinned?.inputHash === contractKey(current) ? pinned.plan : undefined;
        this.history.saveManifest(freezeCandidate(current, patch, plan));
      }
      this.insertCandidate(current, patch);
    }, "candidate");
  }

  private insertCandidate(r: RequirementRecord, patch: string) {
    this.db.prepare("INSERT INTO delivery_candidates VALUES (?, ?, ?, ?, ?)")
      .run(r.candidate!.id, r.reqId, JSON.stringify(r.candidate), patch, now());
  }

  exportCandidate(id: string) {
    const r = this.require(id);
    const rc = this.checkCandidate(r, r.candidate?.id ?? "");
    if (rc.simulated || r.execution !== "PASSED") throw new DeliveryError("当前版本没有可导出的真实代码");
    return this.history.manifest(id, rc);
  }

  buildWorkspaceOverview(role: CollaborationRole = "all") {
    return workspaceOverview(this.listRequirements(-1), role, r => this.cockpit(r).blocked, r => {
      if (r.nativeDelivery) {
        const step = this.delivery.view(r);
        if (!step) return;
        const badge = step.stage === "approval" ? "候选审批" : step.stage === "device" ? "真机授权" :
          step.stage === "blocked" ? "交付待处理" : undefined;
        return badge ? { id:r.nativeRepair?.jobId ?? r.candidate?.native?.jobId ?? r.reqId, badge, detail:step.detail } : undefined;
      }
      if (r.candidate?.native && !r.nativeRepair) return;
      const { tasks, blocked } = this.cockpit(r);
      const job = tasks.find(t => t.revision === r.revision && t.verifier === "native-jest");
      const id = job?.jobId ?? r.reqId;
      const problem = blocked ?? job?.error;
      if (problem) return { id, badge: "原生任务接管", detail: problem };
      if (!job) return r.automation ? undefined : { id, badge: "原生开发", detail: "核对模块授权并启动草稿任务" };
      if (job.status !== "completed") return;
      const promotion = this.promotions.latest(id);
      if (promotion && promotion.phase !== "approved" && Date.parse(promotion.ticket.expiresAt) <= Date.now())
        return { id, badge: "复建已过期", detail: "请核对当前版本后重新申请独立复建" };
      if (promotion?.phase === "verified") return { id, badge: "候选审批", detail: "复建和签名已核验，请审查本版差异及回执" };
      if (promotion?.phase === "failed") return { id, badge: "独立复建失败", detail: "请核对复建记录，再决定是否再次派发" };
      if (promotion) return;
      let result;
      try { result = this.tasks.nativeRead<{ status: string; summary: string }>(id, "outcome"); }
      catch { return { id, badge: "原生任务接管", detail: "草稿记录校验失败，请核对任务证据" }; }
      if (result?.status === "shadow") return;
      if (!result || !this.tasks.nativeCurrent(this.tasks.get(id), r))
        return { id, badge: "原生任务接管", detail: "草稿授权或证据已变化，请核对" };
      return { id, badge: result.status === "review" ? "草稿复核" : "原生任务接管", detail: result.summary };
    });
  }

  getRequirement(id: string): RequirementRecord | null {
    const row = this.db.prepare("SELECT record_json FROM requirements WHERE req_id = ?").get(id);
    return row ? this.readRecord(String(row.record_json)) : null;
  }

  // The mutable projection cannot be the authority for an RN code gate on restart.
  private readRecord(raw: string) {
    const r = decode(raw, this.history);
    if (r.targetModule.startsWith("reference/")) {
      // A stale projection cannot grant authority or undo a stop after restart.
      const row = this.db.prepare(`SELECT json_extract(snapshot_json, '$.nativeDelivery') AS delegation
        FROM acceptance_events WHERE req_id=? ORDER BY seq DESC LIMIT 1`).get(r.reqId);
      r.nativeDelivery = row?.delegation ? JSON.parse(String(row.delegation)) : undefined;
    }
    const rc = r.candidate;
    if (!rc) return r;
    if (rc.native || rc.origin === "signed-rn" || r.targetModule.startsWith("reference/")) try {
      const m = this.archivedManifest(r.reqId, rc.id);
      if (m.schemaVersion !== "m2.rn.v1" || m.manifestHash !== rc.manifestHash ||
          (m.receipt.proof.ticket.subject.parentId ?? undefined) !== rc.parentId ||
          m.sourceHash !== rc.sourceHash || m.treeHash !== rc.treeHash || m.revision !== r.revision ||
          m.receipt.proof.ticket.subject.contract !== contractKey(r) || m.receipt.proof.ticket.attemptId !== rc.attemptId ||
          m.receiptHash !== rc.native?.receiptHash || m.approval.reviewer !== rc.native.reviewer ||
          m.approval.draft !== rc.native.draft || m.receipt.proof.ticket.subject.jobId !== rc.native.jobId ||
          rc.origin !== "signed-rn" || m.patch !== r.codeReview?.unifiedDiff || m.approval.at !== rc.reviewedAt ||
          m.receipt.proof.ticket.subject.module !== r.targetModule) throw new DeliveryError("RN 记录错绑");
    } catch {
      rc.platformReview = undefined;
      rc.checks = [];
      rc.codeCheckFailed = true;
      r.execution = "BLOCKED";
      r.detail = "RN 候选证据或验证公钥缺失，请研发核对";
      return r;
    }
    // Ignore state injected into the mutable projection. Only the latest frozen round is eligible.
    rc.platformReview = undefined;
    if (rc.origin === "signed-rn" || rc.origin === "signed-jvm") {
      const active = this.history.platform(r.reqId, rc);
      if (active) {
        const { round, review } = active;
        try {
          if (digest(this.platformPlan(r, round)) !== digest(round)) throw Error();
          if (review) this.platformHistory.verify(this.verification.artifactsDir!, round, this.platformKey(), review);
          applyPlatformRound(r, round, review);
          const device = review && this.history.device(r.reqId,rc,round.attemptId);
          if (review && device) {
            try {
              const trust = device.round.execution.mode === "physical" ? this.verification.deviceTrust : undefined;
              if (digest(this.devicePlan(round,review,device.round,trust)) !== digest(device.round)) throw Error();
              if (device.review && (!trust || digest(readDeviceReceipt(this.verification.artifactsDir!,device.round,trust.publicKey)) !==
                  digest(device.review))) throw Error();
              applyDeviceRound(r,device.round,device.review);
            } catch { applyDeviceRound(r,device.round,undefined,"设备信任、回执或原始运行证据已变化，需重新验证"); }
          }
        } catch {
          applyPlatformRound(r, round, undefined, "端侧信任配置、回执或原始证据已变化，请复核");
        }
      }
    }
    if (rc.native) {
      Object.assign(r, this.history.nativeAcceptance(r.reqId, rc.id));
      applyManualReviews(r);
      if (r.nativeRepair) r.detail = "待提交修复候选和独立验证证据";
      else if (readiness(r).readyForIntegration) r.detail = "设计与 QA 已签收，需求可集成";
    }
    r.currentStage = stage(r);
    return r;
  }

  listRequirements(limit = 20): RequirementRecord[] {
    return this.db.prepare("SELECT record_json FROM requirements ORDER BY updated_at DESC LIMIT ?")
      .all(limit).map(row => this.readRecord(String(row.record_json)));
  }

  private require(id: string) {
    const rec = this.getRequirement(id);
    if (!rec) throw new DeliveryError("未找到需求 " + id, 404);
    return rec;
  }

  private storeSnapshot(r: RequirementRecord, kind: HistoryKind, evidence?: VerificationResult | PlatformReview | DeviceReview) {
    r.currentStage = stage(r);
    r.updatedAt = now();
    if (r.candidate && evidence && !("receipt" in evidence) && (evidence.origin === "signed-ci" || evidence.origin === "signed-jvm")) {
      r.candidate.comparison = this.history.comparison(this.history.manifest(r.reqId, r.candidate), evidence);
    }
    this.history.append(r, kind, evidence);
    this.db.prepare("UPDATE requirements SET record_json=?, stage=?, updated_at=? WHERE req_id=?")
      .run(JSON.stringify(r), r.currentStage, r.updatedAt, r.reqId);
    this.tasks.record(r, kind, r.detail, this.tasks.current, r.candidate?.id);
  }

  private wakeDependents(r: RequirementRecord) {
    const rows = this.db.prepare(`SELECT req_id FROM requirements
      WHERE json_extract(record_json,'$.automation.state')='running'
      AND EXISTS (SELECT 1 FROM json_each(record_json,'$.plan.dependsOn') WHERE value=?)`).all(r.reqId);
    for (const row of rows) this.tasks.reconcile(this.require(String(row.req_id)));
  }

  private mutate(id: string, update: (r: RequirementRecord) => void, kind: HistoryKind = "changed", evidence?: VerificationResult) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const r = this.require(id);
      const task = this.tasks.fence(r);
      update(r);
      this.storeSnapshot(r, kind, evidence);
      if (task && (kind === "verification" || kind === "candidate")) this.tasks.applied(task, r);
      this.tasks.reconcile(r);
      this.wakeDependents(r);
      this.db.exec("COMMIT");
      return r;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close() { this.db.close(); }
}

function intakeQuestions(input: CreateRequirementInput, flowModule?: string) {
  if (flowModule && input.targetModule?.trim() === flowModule) return [{
    id: "RN-FLOW-01", category: "edge_state" as const, status: "pending" as const,
    question: "请确认页面入口与返回路径、请求合并规则、过期响应和失败重试行为。",
    aiRecommendation: input.prdMarkdown.trim(),
  }];
  if (input.targetModule?.trim().startsWith("reference/")) return [{
    id: "RN-01", category: "edge_state" as const, status: "pending" as const,
    question: "本次仅改展示或列表规则。请确认成功条件和需要保持的行为。",
    aiRecommendation: input.prdMarkdown.trim(),
  }];
  const text = input.title + "\n" + input.prdMarkdown;
  return clarify(text, changeScope(text, input.targetModule, !!(input.figmaUrl || input.figmaFrameName)));
}

function stage(rec: RequirementRecord): PreReleaseStage {
  if (!rec.techDesign) return "intake_clarify";
  if (rec.candidate?.native) {
    const gates=readiness(rec);
    if(gates.readyForIntegration) return "integration_ready";
    if(rec.nativeRepair || !gates.readyForQa) return "kmp_dev_cr";
    return rec.candidate.checks.every(c=>c.visualPassed)?"qa_test_bugfix":"ui_walkthrough";
  }
  if (rec.activeJob || !rec.candidate && rec.execution !== "NOT_RUN") return "kmp_dev_cr";
  if (!rec.candidate) return "design_contract";
  if (readiness(rec).readyForIntegration) return "integration_ready";
  if (rec.uiIssues.some(i => i.status !== "accepted")) return "ui_walkthrough";
  return rec.qaBugs.length || rec.candidate.checks.some(c => c.tests) ? "qa_test_bugfix" : "ui_walkthrough";
}

function block(rec: RequirementRecord, detail: string) {
  rec.activeJob = undefined;
  rec.execution = "BLOCKED";
  rec.detail = detail;
  for (const ticket of [...rec.uiIssues, ...rec.qaBugs]) {
    if (ticket.status === "open") {
      ticket.status = "escalated_l2";
      ticket.humanSummary = detail;
      ticket.comments.push(comment("ai", detail));
    }
  }
}

function decode(json: string, history: AcceptanceHistory): RequirementRecord {
  const rec = JSON.parse(json) as RequirementRecord;
  rec.uiIssues ??= [];
  rec.qaBugs ??= [];
  rec.interventions ??= [];
  for (const ticket of [...rec.uiIssues, ...rec.qaBugs]) {
    ticket.comments ??= [];
    ticket.iterations ??= 1;
    if (ticket.comments.some(c => c.authorRole === "rd")) ticket.humanAssisted = true;
  }
  if (!rec.revision) {
    rec.revision = 1;
    rec.sequence = 0;
    rec.execution = rec.codeReview ? "SIMULATED" : "NOT_RUN";
    rec.detail = "历史记录缺少可追溯的验收证据，请重新运行";
    if (rec.codeReview) {
      rec.codeReview.passed = rec.codeReview.tier0GradlePassed = false;
      rec.candidate = { id: rec.reqId + "-legacy", revision: 1, createdAt: rec.updatedAt,
        sourceHash: "", runId: rec.codeReview.linkedRunId, simulated: true, needsReview: false, checks: [] };
    }
    for (const test of rec.testCases) { test.status = "pending"; test.lastRunMs = undefined; }
  }
  if (rec.activeJob && !rec.activeJob.id.startsWith("job-") && rec.activeJob.owner !== process.pid) {
    try { process.kill(rec.activeJob.owner, 0); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") block(rec, "上次任务中断，请重新运行");
    }
  }
  history.isolate(rec);
  rec.currentStage = stage(rec);
  return rec;
}
