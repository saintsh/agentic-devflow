import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PlatformTarget } from "@client-agent-os/core-types";

export const CANARY_STAGES = [1, 5, 20, 100] as const;

export interface CanarySloThresholds {
  minCrashFreeRatePct: number;
  maxAnrRatePct: number;
  maxOomRatePct: number;
  maxColdStartP90Ms: number;
}

export interface CanaryTelemetrySample {
  crashFreeRatePct: number;
  anrRatePct: number;
  oomRatePct: number;
  coldStartP90Ms: number;
  offendingFeatureFlag?: string;
}

export type RolloutStatus =
  | "ROLLING"
  | "AWAITING_PROD_APPROVAL"
  | "COMPLETED"
  | "HALTED_AUTONOMOUSLY";

export interface CanaryRolloutRecord {
  rolloutId: string;
  version: string;
  platforms: PlatformTarget[];
  stagePct: number;
  status: RolloutStatus;
  activeFeatureFlags: Record<string, boolean>;
  lastTelemetry?: CanaryTelemetrySample;
  actionsLog: Array<{
    timestamp: string;
    autonomy: "L3_AUTO" | "L2_APPROVAL";
    action: string;
    reason: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

export const DEFAULT_CANARY_SLO: CanarySloThresholds = {
  minCrashFreeRatePct: 99.6,
  maxAnrRatePct: 0.35,
  maxOomRatePct: 0.25,
  maxColdStartP90Ms: 1100,
};

export class CanaryRolloutController {
  private readonly db: DatabaseSync;

  constructor(sqlitePath: string) {
    if (sqlitePath !== ":memory:") {
      mkdirSync(dirname(sqlitePath), { recursive: true });
    }
    this.db = new DatabaseSync(sqlitePath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS canary_rollouts (
        rollout_id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        record_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  startRollout(options: {
    version: string;
    platforms?: PlatformTarget[];
    featureFlags?: Record<string, boolean>;
  }): CanaryRolloutRecord {
    const now = new Date().toISOString();
    const record: CanaryRolloutRecord = {
      rolloutId: `rel-${randomUUID().slice(0, 8)}`,
      version: options.version,
      platforms: options.platforms ?? ["android", "ios", "harmonyos"],
      stagePct: 1,
      status: "ROLLING",
      activeFeatureFlags: options.featureFlags ?? {
        checkout_coupon_stacking: true,
        ohos_skiko_fast_surface: true,
      },
      actionsLog: [
        {
          timestamp: now,
          autonomy: "L3_AUTO",
          action: "START_CANARY_1PCT",
          reason: `Initiated staged canary rollout for ${options.version} at 1% across Android / iOS / HarmonyOS.`,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
    this.save(record);
    return record;
  }

  evaluateTelemetryAndAct(
    rolloutId: string,
    sample: CanaryTelemetrySample,
    slo: CanarySloThresholds = DEFAULT_CANARY_SLO,
  ): {
    record: CanaryRolloutRecord;
    breached: boolean;
    breachReasons: string[];
    actionTaken: string;
  } {
    const record = this.getRollout(rolloutId);
    if (!record) {
      throw new Error(`Canary rollout not found: ${rolloutId}`);
    }

    const breachReasons: string[] = [];
    if (sample.crashFreeRatePct < slo.minCrashFreeRatePct) {
      breachReasons.push(
        `Crash-Free Rate dropped to ${sample.crashFreeRatePct}% (< ${slo.minCrashFreeRatePct}%)`,
      );
    }
    if (sample.anrRatePct > slo.maxAnrRatePct) {
      breachReasons.push(
        `ANR Rate spiked to ${sample.anrRatePct}% (> ${slo.maxAnrRatePct}%)`,
      );
    }
    if (sample.oomRatePct > slo.maxOomRatePct) {
      breachReasons.push(
        `OOM Rate spiked to ${sample.oomRatePct}% (> ${slo.maxOomRatePct}%)`,
      );
    }
    if (sample.coldStartP90Ms > slo.maxColdStartP90Ms) {
      breachReasons.push(
        `Cold-start P90 regressed to ${sample.coldStartP90Ms}ms (> ${slo.maxColdStartP90Ms}ms)`,
      );
    }

    const now = new Date().toISOString();
    record.lastTelemetry = sample;
    record.updatedAt = now;

    if (breachReasons.length > 0) {
      // L3 Autonomous Defensive Circuit Breaker: stop damage immediately without waiting for human wake-up!
      record.status = "HALTED_AUTONOMOUSLY";
      const killedFlag =
        sample.offendingFeatureFlag ?? Object.keys(record.activeFeatureFlags)[0];
      if (killedFlag && killedFlag in record.activeFeatureFlags) {
        record.activeFeatureFlags[killedFlag] = false;
      }
      const action = killedFlag
        ? `HALT_CANARY_AND_KILL_FLAG(${killedFlag})`
        : "HALT_CANARY_IMMEDIATELY";
      record.actionsLog.push({
        timestamp: now,
        autonomy: "L3_AUTO",
        action,
        reason: `P0 SLO breach detected: ${breachReasons.join("; ")}. Autonomous circuit breaker halted rollout at ${record.stagePct}% and disabled offending flag.`,
      });
      this.save(record);
      return { record, breached: true, breachReasons, actionTaken: action };
    }

    // SLO Healthy -> promote through safe canary stages; gate 100% full exposure for L2 sign-off
    if (record.status === "HALTED_AUTONOMOUSLY" || record.status === "COMPLETED") {
      this.save(record);
      return {
        record,
        breached: false,
        breachReasons: [],
        actionTaken: `NOOP(${record.status})`,
      };
    }

    const idx = CANARY_STAGES.indexOf(
      record.stagePct as (typeof CANARY_STAGES)[number],
    );
    const nextStage = idx >= 0 ? CANARY_STAGES[idx + 1] : undefined;

    if (nextStage === 100) {
      record.status = "AWAITING_PROD_APPROVAL";
      const action = "READY_FOR_100PCT_HUMAN_APPROVAL";
      record.actionsLog.push({
        timestamp: now,
        autonomy: "L2_APPROVAL",
        action,
        reason: `Canary ${record.stagePct}% passed all SLO guardrails (crash-free ${sample.crashFreeRatePct}%). Awaiting 1-click Release Manager approval for 100% production exposure.`,
      });
      this.save(record);
      return { record, breached: false, breachReasons: [], actionTaken: action };
    }

    if (nextStage !== undefined) {
      record.stagePct = nextStage;
      const action = `PROMOTE_CANARY_${nextStage}PCT`;
      record.actionsLog.push({
        timestamp: now,
        autonomy: "L3_AUTO",
        action,
        reason: `SLO healthy (crash-free ${sample.crashFreeRatePct}%, ANR ${sample.anrRatePct}%); autonomously promoted canary to ${nextStage}%.`,
      });
      this.save(record);
      return { record, breached: false, breachReasons: [], actionTaken: action };
    }

    this.save(record);
    return { record, breached: false, breachReasons: [], actionTaken: "STEADY" };
  }

  approveFullProductionExposure(rolloutId: string, approver: string): CanaryRolloutRecord {
    const record = this.getRollout(rolloutId);
    if (!record) throw new Error(`Canary rollout not found: ${rolloutId}`);
    if (record.status === "HALTED_AUTONOMOUSLY") {
      throw new Error("Cannot promote a halted rollout without a verified hotfix.");
    }
    const now = new Date().toISOString();
    record.stagePct = 100;
    record.status = "COMPLETED";
    record.updatedAt = now;
    record.actionsLog.push({
      timestamp: now,
      autonomy: "L2_APPROVAL",
      action: "PROMOTE_100PCT_PROD",
      reason: `Approved by ${approver} after passing all canary SLO guardrails.`,
    });
    this.save(record);
    return record;
  }

  getRollout(rolloutId: string): CanaryRolloutRecord | null {
    const row = this.db
      .prepare(`SELECT record_json FROM canary_rollouts WHERE rollout_id = ?`)
      .get(rolloutId) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as CanaryRolloutRecord) : null;
  }

  listRollouts(limit = 15): CanaryRolloutRecord[] {
    const rows = this.db
      .prepare(`SELECT record_json FROM canary_rollouts ORDER BY updated_at DESC LIMIT ?`)
      .all(limit) as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as CanaryRolloutRecord);
  }

  private save(record: CanaryRolloutRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO canary_rollouts (rollout_id, version, record_json, updated_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(record.rolloutId, record.version, JSON.stringify(record), record.updatedAt);
  }

  close(): void {
    this.db.close();
  }
}
