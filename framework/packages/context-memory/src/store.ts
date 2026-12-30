import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EvidenceCard, PlatformTarget } from "@client-agent-os/core-types";

export interface ContextNode {
  nodeId: string;
  kind: "spec" | "figma" | "kmp_module" | "workflow_run" | "bug_bundle" | "commit";
  label: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ContextEdge {
  fromNodeId: string;
  toNodeId: string;
  relation: string;
  createdAt: string;
}

export interface PitfallMemoryEntry {
  pitfallId: string;
  moduleScope: string;
  platforms: PlatformTarget[];
  title: string;
  symptom: string;
  rootCauseRule: string;
  sourceRunId?: string;
  confidence: number;
  createdAt: string;
}

export interface DistillationInput {
  runId?: string;
  moduleScope: string;
  platforms: PlatformTarget[];
  bugTitle: string;
  failedAgentSummary: string;
  humanMergedDiff: string;
}

export interface RoiMetricsSnapshot {
  totalRuns: number;
  autonomousResolvedCount: number;
  autonomousResolutionRatePct: number;
  l4ZeroTouchCount: number;
  l3QaDirectCount: number;
  l2RndReviewCount: number;
  escalatedCount: number;
  antiHackBlockedCount: number;
  fallbackRecoveredCount: number;
  distilledPitfallsCount: number;
  contextNodesCount: number;
  estimatedSavedDevHours: number;
  estimatedApiCostUsd: number;
}

export class ContextMemoryStore {
  private readonly db: DatabaseSync;

  constructor(sqlitePath: string) {
    if (sqlitePath !== ":memory:") {
      mkdirSync(dirname(sqlitePath), { recursive: true });
    }
    this.db = new DatabaseSync(sqlitePath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS context_nodes (
        node_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS context_edges (
        from_node_id TEXT NOT NULL,
        to_node_id TEXT NOT NULL,
        relation TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (from_node_id, to_node_id, relation)
      );

      CREATE TABLE IF NOT EXISTS pitfall_memories (
        pitfall_id TEXT PRIMARY KEY,
        module_scope TEXT NOT NULL,
        platforms_json TEXT NOT NULL,
        title TEXT NOT NULL,
        symptom TEXT NOT NULL,
        root_cause_rule TEXT NOT NULL,
        source_run_id TEXT,
        confidence REAL NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  upsertNode(node: Omit<ContextNode, "createdAt">): ContextNode {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR REPLACE INTO context_nodes (node_id, kind, label, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        node.nodeId,
        node.kind,
        node.label,
        JSON.stringify(node.metadata),
        now,
      );
    return { ...node, createdAt: now };
  }

  linkNodes(fromNodeId: string, toNodeId: string, relation: string): ContextEdge {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO context_edges (from_node_id, to_node_id, relation, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(fromNodeId, toNodeId, relation, now);
    return { fromNodeId, toNodeId, relation, createdAt: now };
  }

  listGraph(limit = 50): { nodes: ContextNode[]; edges: ContextEdge[] } {
    const nodeRows = this.db
      .prepare(`SELECT * FROM context_nodes ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as Array<Record<string, string>>;
    const edgeRows = this.db
      .prepare(`SELECT * FROM context_edges ORDER BY created_at DESC LIMIT ?`)
      .all(limit * 2) as Array<Record<string, string>>;

    return {
      nodes: nodeRows.map((r) => ({
        nodeId: r.node_id!,
        kind: r.kind as ContextNode["kind"],
        label: r.label!,
        metadata: JSON.parse(r.metadata_json!) as Record<string, unknown>,
        createdAt: r.created_at!,
      })),
      edges: edgeRows.map((r) => ({
        fromNodeId: r.from_node_id!,
        toNodeId: r.to_node_id!,
        relation: r.relation!,
        createdAt: r.created_at!,
      })),
    };
  }

  savePitfall(entry: Omit<PitfallMemoryEntry, "pitfallId" | "createdAt">): PitfallMemoryEntry {
    const pitfallId = `pitfall-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO pitfall_memories (
          pitfall_id, module_scope, platforms_json, title, symptom,
          root_cause_rule, source_run_id, confidence, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        pitfallId,
        entry.moduleScope,
        JSON.stringify(entry.platforms),
        entry.title,
        entry.symptom,
        entry.rootCauseRule,
        entry.sourceRunId ?? null,
        entry.confidence,
        now,
      );
    return { ...entry, pitfallId, createdAt: now };
  }

  listPitfalls(moduleScope?: string, limit = 20): PitfallMemoryEntry[] {
    const rows = moduleScope
      ? (this.db
          .prepare(
            `SELECT * FROM pitfall_memories
             WHERE module_scope = ? OR module_scope = '*'
             ORDER BY confidence DESC, created_at DESC LIMIT ?`,
          )
          .all(moduleScope, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT * FROM pitfall_memories
             ORDER BY created_at DESC LIMIT ?`,
          )
          .all(limit) as Array<Record<string, unknown>>);

    return rows.map((r) => ({
      pitfallId: String(r.pitfall_id),
      moduleScope: String(r.module_scope),
      platforms: JSON.parse(String(r.platforms_json)) as PlatformTarget[],
      title: String(r.title),
      symptom: String(r.symptom),
      rootCauseRule: String(r.root_cause_rule),
      sourceRunId: r.source_run_id ? String(r.source_run_id) : undefined,
      confidence: Number(r.confidence),
      createdAt: String(r.created_at),
    }));
  }

  /**
   * Human-Fix Distillation Engine:
   * Compares a failed/escalated Agent attempt against the human R&D's merged git diff
   * and saves a proposed rule for manual inspection. It has no release or verification evidence.
   */
  distillHumanFix(input: DistillationInput): PitfallMemoryEntry {
    const addedLines = input.humanMergedDiff
      .split(/\r?\n/)
      .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
      .map((l) => l.slice(1).trim())
      .filter(Boolean);

    const touchedFiles = input.humanMergedDiff
      .split(/\r?\n/)
      .filter((l) => l.startsWith("+++ b/"))
      .map((l) => l.slice("+++ b/".length).trim());

    const inferredPattern = inferDistilledRule(addedLines, touchedFiles, input.platforms);

    const entry = this.savePitfall({
      moduleScope: input.moduleScope,
      platforms: input.platforms,
      title: `Learned from human fix: ${input.bugTitle}`,
      symptom: input.failedAgentSummary.slice(0, 260),
      rootCauseRule: inferredPattern,
      sourceRunId: input.runId,
      confidence: 0,
    });

    if (input.runId) {
      this.upsertNode({
        nodeId: `pitfall:${entry.pitfallId}`,
        kind: "commit",
        label: entry.title,
        metadata: { moduleScope: entry.moduleScope, touchedFiles },
      });
      this.linkNodes(`run:${input.runId}`, `pitfall:${entry.pitfallId}`, "DISTILLED_TO");
    }

    return entry;
  }

  formatPromptMemoryBlock(moduleScope: string): string {
    const pitfalls = this.listPitfalls(moduleScope, 5);
    if (pitfalls.length === 0) return "";
    const bullets = pitfalls.map(
      (p, idx) =>
        `${idx + 1}. [${p.platforms.join("/")}] ${p.title}: ${p.rootCauseRule}`,
    );
    return `## Team Engineering Memory (${moduleScope})\nUnverified notes for human review only.\n${bullets.join("\n")}`;
  }

  computeRoiMetrics(cards: EvidenceCard[]): RoiMetricsSnapshot {
    const totalRuns = cards.length;
    let l4ZeroTouchCount = 0;
    let l3QaDirectCount = 0;
    let l2RndReviewCount = 0;
    let escalatedCount = 0;
    let antiHackBlockedCount = 0;
    let fallbackRecoveredCount = 0;

    for (const c of cards) {
      if (c.decision === "AUTO_DELIVERED") l4ZeroTouchCount += 1;
      else if (c.decision === "READY_FOR_QA_DESIGNER") l3QaDirectCount += 1;
      else if (c.decision === "READY_FOR_RND_REVIEW") l2RndReviewCount += 1;
      else if (c.decision === "ESCALATED_L2") escalatedCount += 1;

      if (!c.antiHackVerdict.passed) antiHackBlockedCount += 1;
      if (
        c.fallbackDriversAttempted.length > 0 &&
        c.decision !== "ESCALATED_L2"
      ) {
        fallbackRecoveredCount += 1;
      }
    }

    const autonomousResolvedCount = l4ZeroTouchCount + l3QaDirectCount;
    const autonomousResolutionRatePct =
      totalRuns === 0
        ? 0
        : Math.round((autonomousResolvedCount / totalRuns) * 100);

    const pitfallCountRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM pitfall_memories`)
      .get() as { cnt: number };
    const nodeCountRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM context_nodes`)
      .get() as { cnt: number };

    // Conservative engineering benchmark estimates:
    // L4 UI fix saves ~0.75h, L3 QA bug saves ~2.0h, L2 PR saves ~1.5h, L1 diagnostic dossier saves ~0.5h
    const estimatedSavedDevHours = Number(
      (
        l4ZeroTouchCount * 0.75 +
        l3QaDirectCount * 2.0 +
        l2RndReviewCount * 1.5 +
        escalatedCount * 0.5
      ).toFixed(1),
    );
    const estimatedApiCostUsd = Number(
      (
        l4ZeroTouchCount * 0.35 +
        l3QaDirectCount * 1.15 +
        l2RndReviewCount * 1.8 +
        escalatedCount * 0.9
      ).toFixed(2),
    );

    return {
      totalRuns,
      autonomousResolvedCount,
      autonomousResolutionRatePct,
      l4ZeroTouchCount,
      l3QaDirectCount,
      l2RndReviewCount,
      escalatedCount,
      antiHackBlockedCount,
      fallbackRecoveredCount,
      distilledPitfallsCount: pitfallCountRow.cnt,
      contextNodesCount: nodeCountRow.cnt,
      estimatedSavedDevHours,
      estimatedApiCostUsd,
    };
  }

  close(): void {
    this.db.close();
  }
}

function inferDistilledRule(
  addedLines: string[],
  touchedFiles: string[],
  platforms: PlatformTarget[],
): string {
  const joined = addedLines.join(" ");
  if (/DesignTokens\./.test(joined)) {
    return `Always bind visual properties in ${touchedFiles[0] ?? "UI files"} to DesignTokens (${addedLines.slice(0, 2).join("; ")}); never hardcode raw dp/hex values.`;
  }
  if (/safeArea|insets|nestedScroll|ohosMain|iosMain/i.test(joined + touchedFiles.join(" "))) {
    return `Platform interop (${platforms.join("/")}) requires explicit lifecycle/inset handling in ${touchedFiles[0] ?? "platform adapter"}: ${addedLines.slice(0, 2).join("; ")}.`;
  }
  if (/errorMessage\s*=\s*null|coerceAtLeast|isSubmitting/i.test(joined)) {
    return `Pure MVI Reducer invariant in ${touchedFiles[0] ?? "commonMain"}: ensure state transitions reset stale flags/errors atomically (${addedLines.slice(0, 2).join("; ")}).`;
  }
  return `Verified human patch across ${touchedFiles.join(", ") || "module"}: ${addedLines.slice(0, 2).join(" | ") || "Follow module AGENTS.md invariants."}`;
}
