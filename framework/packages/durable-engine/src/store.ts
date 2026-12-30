import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  EvidenceCard,
  FlightRecorderEvent,
  WorkflowKind,
} from "@client-agent-os/core-types";

export type RunStatus =
  | "PENDING"
  | "RUNNING"
  | "COMPLETED"
  | "ESCALATED"
  | "FAILED";

export type StepStatus = "RUNNING" | "COMPLETED" | "FAILED";

export interface WorkflowRunRecord {
  runId: string;
  kind: WorkflowKind;
  status: RunStatus;
  inputJson: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowStepRecord {
  runId: string;
  stepId: string;
  status: StepStatus;
  outputJson?: string;
  errorText?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface WorkflowStore {
  createRun(runId: string, kind: WorkflowKind, input: unknown): void;
  updateRunStatus(runId: string, status: RunStatus): void;
  getRun(runId: string): WorkflowRunRecord | null;
  listRuns(limit?: number): WorkflowRunRecord[];

  getStep(runId: string, stepId: string): WorkflowStepRecord | null;
  listSteps(runId: string): WorkflowStepRecord[];
  startStep(runId: string, stepId: string): void;
  completeStep(runId: string, stepId: string, output: unknown): void;
  failStep(runId: string, stepId: string, errorText: string): void;

  appendEvent(event: FlightRecorderEvent): void;
  listEvents(runId: string): FlightRecorderEvent[];

  saveEvidenceCard(card: EvidenceCard): void;
  getEvidenceCard(runId: string): EvidenceCard | null;

  close(): void;
}

export class SqliteWorkflowStore implements WorkflowStore {
  private readonly db: DatabaseSync;

  constructor(sqlitePath: string) {
    if (sqlitePath !== ":memory:") {
      mkdirSync(dirname(sqlitePath), { recursive: true });
    }
    this.db = new DatabaseSync(sqlitePath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS workflow_runs (
        run_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        input_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflow_steps (
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        status TEXT NOT NULL,
        output_json TEXT,
        error_text TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        PRIMARY KEY (run_id, step_id)
      );

      CREATE TABLE IF NOT EXISTS flight_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        step_id TEXT NOT NULL,
        driver TEXT NOT NULL,
        type TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS evidence_cards (
        run_id TEXT PRIMARY KEY,
        card_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  createRun(runId: string, kind: WorkflowKind, input: unknown): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO workflow_runs (run_id, kind, status, input_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(runId, kind, "RUNNING", JSON.stringify(input), now, now);
  }

  updateRunStatus(runId: string, status: RunStatus): void {
    this.db
      .prepare(`UPDATE workflow_runs SET status = ?, updated_at = ? WHERE run_id = ?`)
      .run(status, new Date().toISOString(), runId);
  }

  getRun(runId: string): WorkflowRunRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM workflow_runs WHERE run_id = ?`)
      .get(runId) as Record<string, string> | undefined;
    if (!row) return null;
    return {
      runId: row.run_id!,
      kind: row.kind as WorkflowKind,
      status: row.status as RunStatus,
      inputJson: row.input_json!,
      createdAt: row.created_at!,
      updatedAt: row.updated_at!,
    };
  }

  listRuns(limit = 20): WorkflowRunRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM workflow_runs ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as Array<Record<string, string>>;
    return rows.map((row) => ({
      runId: row.run_id!,
      kind: row.kind as WorkflowKind,
      status: row.status as RunStatus,
      inputJson: row.input_json!,
      createdAt: row.created_at!,
      updatedAt: row.updated_at!,
    }));
  }

  getStep(runId: string, stepId: string): WorkflowStepRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM workflow_steps WHERE run_id = ? AND step_id = ?`)
      .get(runId, stepId) as Record<string, string | null> | undefined;
    if (!row) return null;
    return {
      runId: row.run_id!,
      stepId: row.step_id!,
      status: row.status as StepStatus,
      outputJson: row.output_json ?? undefined,
      errorText: row.error_text ?? undefined,
      startedAt: row.started_at!,
      finishedAt: row.finished_at ?? undefined,
    };
  }

  listSteps(runId: string): WorkflowStepRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM workflow_steps WHERE run_id = ? ORDER BY started_at ASC`)
      .all(runId) as Array<Record<string, string | null>>;
    return rows.map((row) => ({
      runId: row.run_id!,
      stepId: row.step_id!,
      status: row.status as StepStatus,
      outputJson: row.output_json ?? undefined,
      errorText: row.error_text ?? undefined,
      startedAt: row.started_at!,
      finishedAt: row.finished_at ?? undefined,
    }));
  }

  startStep(runId: string, stepId: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO workflow_steps (run_id, step_id, status, started_at)
         VALUES (?, ?, 'RUNNING', ?)`,
      )
      .run(runId, stepId, now);
  }

  completeStep(runId: string, stepId: string, output: unknown): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE workflow_steps SET status = 'COMPLETED', output_json = ?, finished_at = ?
         WHERE run_id = ? AND step_id = ?`,
      )
      .run(JSON.stringify(output), now, runId, stepId);
  }

  failStep(runId: string, stepId: string, errorText: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE workflow_steps SET status = 'FAILED', error_text = ?, finished_at = ?
         WHERE run_id = ? AND step_id = ?`,
      )
      .run(errorText, now, runId, stepId);
  }

  appendEvent(event: FlightRecorderEvent): void {
    this.db
      .prepare(
        `INSERT INTO flight_events (run_id, step_id, driver, type, summary, payload_json, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.runId,
        event.stepId,
        event.driver,
        event.type,
        event.summary,
        event.payload ? JSON.stringify(event.payload) : null,
        event.timestamp,
      );
  }

  listEvents(runId: string): FlightRecorderEvent[] {
    const rows = this.db
      .prepare(`SELECT * FROM flight_events WHERE run_id = ? ORDER BY id ASC`)
      .all(runId) as Array<Record<string, string | null>>;
    return rows.map((row) => ({
      runId: row.run_id!,
      stepId: row.step_id!,
      driver: row.driver as FlightRecorderEvent["driver"],
      type: row.type as FlightRecorderEvent["type"],
      summary: row.summary!,
      payload: row.payload_json
        ? (JSON.parse(row.payload_json) as Record<string, unknown>)
        : undefined,
      timestamp: row.timestamp!,
    }));
  }

  saveEvidenceCard(card: EvidenceCard): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO evidence_cards (run_id, card_json, created_at)
         VALUES (?, ?, ?)`,
      )
      .run(card.runId, JSON.stringify(card), card.createdAt);
  }

  getEvidenceCard(runId: string): EvidenceCard | null {
    const row = this.db
      .prepare(`SELECT card_json FROM evidence_cards WHERE run_id = ?`)
      .get(runId) as { card_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.card_json) as EvidenceCard;
  }

  close(): void {
    this.db.close();
  }
}

export async function runDurableStep<T>(
  store: WorkflowStore,
  runId: string,
  stepId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const existing = store.getStep(runId, stepId);
  if (existing?.status === "COMPLETED" && existing.outputJson) {
    return JSON.parse(existing.outputJson) as T;
  }
  store.startStep(runId, stepId);
  try {
    const result = await fn();
    store.completeStep(runId, stepId, result);
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    store.failStep(runId, stepId, message);
    throw err;
  }
}
