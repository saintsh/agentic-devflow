import { compareRuns, type PriorRun } from "./verification-review.js";
import type { DatabaseSync } from "node:sqlite";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { extension, inspectArtifact, kindLabel, sha256, verifyManifest, type DeviceReview, type PlatformReview, type VerificationResult } from "@client-agent-os/verifier-engine";
import { DeliveryManifestSchema, type CandidateManifest, type DeliveryManifest } from "@client-agent-os/core-types";
import { DeliveryError, readiness, type DeliveryCandidate, type PlatformCheck } from "./delivery.js";
import type { RequirementRecord } from "./requirement-lifecycle.js";

export type HistoryKind = "created" | "changed" | "candidate" | "plan" | "verification" | "review" | "platform-opened" | "platform-reviewed" | "native-feedback" | "device-opened" | "device-reviewed" |
  "ui-signoff" | "qa-signoff" | "legacy-creation" | "legacy-comparison" | "legacy-demo" | "legacy-draft";

interface LegacyComparison {
  previousStage: string;
  previousApproved: boolean;
  previousReadyForRelease: boolean;
  originalSha256: string;
  checks: PlatformCheck[];
  files: Record<string, string>;
}

function compareLegacy(r: RequirementRecord, original: string, artifacts?: string): LegacyComparison {
  const rc = r.candidate!;
  const files: Record<string, string> = {};
  const read = (name: string) => {
    if (!artifacts || !/^[\w-]+$/.test(rc.id)) return;
    const dir = join(artifacts, "verification", rc.id);
    const file = join(dir, name);
    try {
      if (!lstatSync(dir).isDirectory() || !lstatSync(file).isFile()) return;
      const bytes = readFileSync(file);
      files[name] = sha256(bytes);
      return bytes;
    } catch { return; }
  };
  let slots: Record<string, { referenceSource?: string }> = {};
  try { slots = JSON.parse(read("visual-diff.json")?.toString() ?? "{}").slots ?? {}; } catch { /* No formal evidence. */ }
  const checks = (r.platforms ?? []).map((platform): PlatformCheck => {
    const old = rc.checks?.find(c => c.platform === platform);
    const bytes = read(platform + "." + extension[platform]);
    const artifactKind = bytes ? inspectArtifact(bytes) : "unknown";
    const artifactSha256 = bytes && sha256(bytes);
    read(platform + ".json");
    const diagnostics = Object.entries(slots).filter(([key]) => key.startsWith(platform + "-"));
    const sources = [...new Set(diagnostics.map(([, v]) => v?.referenceSource || "来源不明"))];
    const matrix = r.techDesign?.goldenMatrix?.filter(s => s.platform === platform) ?? [];
    const tests = (r.testCases ?? []).map(t => ({ caseId: t.caseId, version: r.revision, methods: [],
      status: "uncovered" as const, reason: "旧报告缺少方法映射与原始执行记录" }));
    const visuals = matrix.map(s => ({ ...s, screen: r.targetModule, locale: "未知", deviceProfile: "未知",
      status: "blocked" as const, reason: "无正式基线及该状态的端侧截图" }));
    const blockers = [
      "旧报告缺少独立签名、源码树与分渠道验收清单",
      artifactSha256 && artifactSha256 === old?.build?.sha256 ? "摘要一致，未验证目标签名和真机冒烟" : "原产物缺失或摘要不符",
      tests.length + " 项缺少方法映射",
      diagnostics.length + " 张诊断图（" + (sources.join(", ") || "无来源") + "），" + matrix.length + " 个契约状态均缺正式证据",
    ];
    const detail = kindLabel[artifactKind] + " · 原 " + (old?.status ?? "未知") + " · " + blockers[3];
    return { platform, status: "BLOCKED", detail, blockers, artifactKind, artifactSha256, tests, visuals, qaReady: false };
  });
  // Re-evaluate the old rule against the unmodified record, before isolating it.
  const previousReadyForRelease = !!(r.techDesign && r.clarifications?.length && r.clarifications.every(c => c.status === "confirmed") &&
    rc.revision === r.revision && !rc.simulated && !r.activeJob && r.execution === "PASSED" &&
    (!rc.needsReview || rc.reviewedAt) && r.codeReview?.passed && r.codeReview.tier0GradlePassed &&
    checks.length && r.platforms.every(p => {
      const c = rc.checks?.find(item => item.platform === p);
      return c?.build && c.status === "PASSED" && c.visualPassed;
    }) && r.testCases?.length && r.testCases.every(t => t.status === "passed") &&
    (r.uiIssues ?? []).every(t => t.status === "accepted" && t.acceptedOn === rc.id) &&
    (r.qaBugs ?? []).every(t => t.status === "closed" && t.acceptedOn === rc.id));
  return { previousReadyForRelease, previousStage: r.currentStage, previousApproved: !!rc.reviewedAt, originalSha256: sha256(original), files, checks };
}

// Only append to these tables. The requirements table remains a replaceable projection;
// each event carries the exact gate decision at the time, not a recomputation on read.
export class AcceptanceHistory {
  constructor(private db: DatabaseSync, artifacts?: string) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS acceptance_manifests (
        candidate_id TEXT PRIMARY KEY, req_id TEXT NOT NULL, manifest_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS acceptance_events (
        seq INTEGER PRIMARY KEY, req_id TEXT NOT NULL, candidate_id TEXT, kind TEXT NOT NULL, at TEXT NOT NULL,
        attempt_id TEXT, snapshot_json TEXT NOT NULL, decision_json TEXT, evidence_json TEXT,
        UNIQUE(candidate_id, attempt_id)
      );
      CREATE INDEX IF NOT EXISTS acceptance_by_req ON acceptance_events(req_id, seq);
      CREATE TABLE IF NOT EXISTS acceptance_migrations (version TEXT PRIMARY KEY);
    `);
    for (const table of ["acceptance_manifests", "acceptance_events"]) {
      for (const operation of ["UPDATE", "DELETE"]) db.exec(`
        CREATE TRIGGER IF NOT EXISTS ${table}_no_${operation} BEFORE ${operation} ON ${table}
        BEGIN SELECT RAISE(ABORT, 'append-only acceptance history'); END;`);
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      if (db.prepare("INSERT OR IGNORE INTO acceptance_migrations VALUES ('m0.1')").run().changes) {
        for (const row of db.prepare("SELECT * FROM delivery_candidates ORDER BY created_at,candidate_id").all()) {
          this.insert(String(row.req_id), String(row.candidate_id), "legacy-creation", String(row.created_at),
            String(row.record_json), null, { patchSha256: sha256(String(row.patch)), originalSha256: sha256(String(row.record_json)) });
        }
        for (const row of db.prepare("SELECT * FROM requirements ORDER BY updated_at,req_id").all()) {
          const original = String(row.record_json);
          const r = JSON.parse(original) as RequirementRecord;
          const rc = r.candidate;
          const kind = rc?.simulated || !r.revision ? "legacy-demo" : rc ? "legacy-comparison" : "legacy-draft";
          const comparison = kind === "legacy-comparison" ? compareLegacy(r, original, artifacts) : undefined;
          const decision = comparison ? readiness(this.isolate(r, comparison)) : null;
          this.insert(String(row.req_id), rc?.id, kind, String(row.updated_at), original, decision, comparison);
        }
      }
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }

  isolate(r: RequirementRecord, comparison?: LegacyComparison) {
    const rc = r.candidate;
    if (!rc || rc.simulated || rc.manifestHash) return r;
    if (!comparison) {
      const row = this.db.prepare("SELECT evidence_json FROM acceptance_events WHERE candidate_id=? AND kind='legacy-comparison'").get(rc.id);
      if (row?.evidence_json) comparison = JSON.parse(String(row.evidence_json));
    }
    rc.legacy = true;
    rc.reviewedAt = undefined;
    rc.checks = comparison?.checks ?? r.platforms.map(platform => ({ platform, status: "BLOCKED", detail: "缺少旧版来源" }));
    r.execution = "BLOCKED";
    r.detail = "隔离历史 · 原阶段 " + (comparison?.previousStage ?? "未知") + "，请重新生成候选并独立验收";
    for (const t of r.testCases) { t.status = "uncovered"; t.lastRunMs = undefined; }
    for (const t of r.uiIssues) if (t.status === "accepted") { t.status = "ready_for_designer"; t.acceptedOn = undefined; }
    for (const t of r.qaBugs) if (t.status === "closed") { t.status = "ready_for_qa"; t.acceptedOn = undefined; }
    for (const t of r.techDesign?.subtasks ?? []) t.status = "pending";
    return r;
  }

  saveManifest(m: DeliveryManifest) {
    this.db.prepare("INSERT INTO acceptance_manifests VALUES (?, ?, ?)").run(m.candidateId, m.reqId, JSON.stringify(m));
  }

  deliveryManifest(id: string, candidateId: string): DeliveryManifest {
    const row = this.db.prepare("SELECT manifest_json FROM acceptance_manifests WHERE req_id=? AND candidate_id=?").get(id, candidateId);
    if (!row) throw new DeliveryError("没有该候选的冻结清单", 404);
    const m = DeliveryManifestSchema.parse(JSON.parse(String(row.manifest_json)));
    if (m.reqId !== id || m.candidateId !== candidateId) throw new DeliveryError("归档清单错绑");
    return m;
  }

  archivedManifest(id: string, candidateId: string): CandidateManifest {
    const m = this.deliveryManifest(id, candidateId);
    if (m.schemaVersion !== "m0.1") throw new DeliveryError("RN 候选不支持 KMP 验收");
    return m;
  }

  manifest(id: string, rc: DeliveryCandidate) {
    const manifest = verifyManifest(this.archivedManifest(id, rc.id));
    if (manifest.manifestHash !== rc.manifestHash || manifest.sourceHash !== rc.sourceHash) throw new DeliveryError("冻结清单已变化");
    return manifest;
  }

  comparison(m: CandidateManifest, result: VerificationResult) {
    const prior = (approved: boolean): PriorRun | undefined => {
      const row = approved ? this.db.prepare(`
        SELECT e.candidate_id, e.evidence_json FROM acceptance_events a JOIN acceptance_events e
          ON e.candidate_id=a.candidate_id AND e.attempt_id=json_extract(a.snapshot_json,'$.candidate.attemptId')
        WHERE a.req_id=? AND json_extract(a.decision_json,'$.readyForIntegration')=1
          AND json_extract(e.evidence_json,'$.origin')='signed-ci' ORDER BY a.seq DESC LIMIT 1`).get(m.reqId) :
        this.db.prepare(`SELECT candidate_id,evidence_json FROM acceptance_events WHERE req_id=?
          AND candidate_id IN (?,?) AND kind='verification' AND json_extract(evidence_json,'$.origin')=?
          ORDER BY seq DESC LIMIT 1`).get(m.reqId, m.candidateId, m.parentId ?? "", result.origin);
      if (!row) return;
      return { manifest: this.archivedManifest(m.reqId, String(row.candidate_id)),
        result: JSON.parse(String(row.evidence_json)) as VerificationResult };
    };
    return compareRuns({ manifest: m, result }, prior(false), result.origin === "signed-ci" ? prior(true) : undefined);
  }

  private insert(reqId: string, candidateId: string | undefined, kind: HistoryKind, at: string, snapshot: string,
    decision: unknown, evidence?: unknown, attemptId?: string) {
    this.db.prepare(`INSERT INTO acceptance_events
      (req_id,candidate_id,kind,at,attempt_id,snapshot_json,decision_json,evidence_json) VALUES (?,?,?,?,?,?,?,?)`)
      .run(reqId, candidateId ?? null, kind, at, attemptId ?? null, snapshot,
        decision ? JSON.stringify(decision) : null, evidence ? JSON.stringify(evidence) : null);
  }

  platform(id: string, rc: DeliveryCandidate) {
    const row = this.db.prepare(`SELECT kind,snapshot_json,evidence_json FROM acceptance_events
      WHERE req_id=? AND candidate_id=? AND kind IN ('platform-opened','platform-reviewed','verification')
      ORDER BY seq DESC LIMIT 1`).get(id, rc.id);
    if (!row || row.kind === "verification") return;
    const candidate = (JSON.parse(String(row.snapshot_json)) as RequirementRecord).candidate!;
    if (candidate.attemptId !== rc.attemptId || candidate.origin !== rc.origin || !candidate.platformReview)
      throw new DeliveryError("代码轮次与验收历史不匹配");
    return { round: candidate.platformReview.round,
      review: row.evidence_json ? JSON.parse(String(row.evidence_json)) as PlatformReview : undefined };
  }

  // Signed run identity is recomputed separately. Never accept manual verdicts injected
  // into the mutable requirement projection.
  nativeAcceptance(id: string, candidate: string) {
    const row = this.db.prepare(`SELECT kind,snapshot_json FROM acceptance_events WHERE req_id=? AND candidate_id=?
      AND kind IN ('candidate','ui-signoff','qa-signoff','native-feedback','device-opened','platform-opened')
      ORDER BY seq DESC LIMIT 1`).get(id, candidate);
    if (!row) throw new DeliveryError("缺少 RN 候选验收历史");
    const state = JSON.parse(String(row.snapshot_json)) as RequirementRecord;
    return {
      nativeReviews: row.kind === "ui-signoff" || row.kind === "qa-signoff" ? state.nativeReviews : [],
      nativeRepair: row.kind === "native-feedback" ? state.nativeRepair : undefined,
      uiIssues: state.uiIssues, qaBugs: state.qaBugs,
    };
  }

  device(id: string, rc: DeliveryCandidate, parent: string) {
    const row = this.db.prepare(`SELECT snapshot_json,evidence_json FROM acceptance_events
      WHERE req_id=? AND candidate_id=? AND kind IN ('device-opened','device-reviewed')
      AND json_extract(snapshot_json,'$.candidate.platformReview.round.attemptId')=?
      ORDER BY seq DESC LIMIT 1`).get(id,rc.id,parent);
    if (!row) return;
    const frozen = (JSON.parse(String(row.snapshot_json)) as RequirementRecord).candidate!;
    const round = frozen.platformReview?.device?.round;
    if (!round || round.attemptId !== parent || frozen.attemptId !== rc.attemptId) throw new DeliveryError("设备轮次与构建历史不符");
    return { round, review: row.evidence_json ? JSON.parse(String(row.evidence_json)) as DeviceReview : undefined };
  }

  append(r: RequirementRecord, kind: HistoryKind, evidence?: VerificationResult | PlatformReview | DeviceReview) {
    if (evidence && this.db.prepare("SELECT 1 FROM acceptance_events WHERE candidate_id=? AND attempt_id=?")
        .get(r.candidate!.id, evidence.attemptId)) throw new DeliveryError("该验收轮次已归档，请使用新的轮次编号");
    this.insert(r.reqId, r.candidate?.id, kind, r.updatedAt, JSON.stringify(r), readiness(r), evidence, evidence?.attemptId);
  }

  list(id: string) {
    return this.db.prepare("SELECT * FROM acceptance_events WHERE req_id=? ORDER BY seq DESC").all(id).map(row => ({
      seq: Number(row.seq), kind: String(row.kind), at: String(row.at), candidateId: row.candidate_id,
      snapshot: JSON.parse(String(row.snapshot_json)), decision: row.decision_json && JSON.parse(String(row.decision_json)),
      evidence: row.evidence_json && JSON.parse(String(row.evidence_json)),
    }));
  }
}
