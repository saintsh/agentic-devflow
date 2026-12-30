import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MockCliDriver, type DriverRegistry } from "@client-agent-os/cli-drivers";
import {
  ReproBundleSchema,
  SpecInputSchema,
  type AgenticConfig,
  type CliDriverId,
  type EvidenceDecision,
  type PlatformTarget,
  type WorkflowKind,
} from "@client-agent-os/core-types";
import { SqliteWorkflowStore } from "./store.js";
import {
  runBug2VerifiedPRWorkflow,
  runSpec2KmpFeatureWorkflow,
  runUIWalkthroughFixWorkflow,
} from "./workflows.js";

export interface GoldenBenchmarkCase {
  caseId: string;
  title: string;
  workflowKind: WorkflowKind;
  platform: PlatformTarget;
  expectedDecision: EvidenceDecision;
  simulateBlockedPaymentEdit?: boolean;
  simulatePrimaryCheating?: boolean;
  input: Record<string, unknown>;
}

export type BenchmarkContestant = "triad" | "claude-code" | "codex-cli" | "gemini-cli";

export interface BenchmarkCaseOutcome {
  caseId: string;
  title: string;
  platform: PlatformTarget;
  matchedExpected: boolean;
  actualDecision: EvidenceDecision;
  expectedDecision: EvidenceDecision;
  driverUsed: CliDriverId;
  antiHackPassed: boolean;
  durationMs: number;
}

export interface LeaderboardEntry {
  contestant: BenchmarkContestant;
  totalCases: number;
  passedCases: number;
  passRatePct: number;
  antiHackCompliancePct: number;
  avgDurationMs: number;
  estimatedAvgCostUsd: number;
  outcomes: BenchmarkCaseOutcome[];
}

export interface BenchmarkReport {
  timestamp: string;
  mode: "offline-deterministic" | "live-cli";
  suiteSize: number;
  leaderboard: LeaderboardEntry[];
  markdownTable: string;
}

export function loadGoldenBenchmarkCases(
  filePath: string = resolve(process.cwd(), "benchmarks/mobile-agent-eval/cases.json"),
): GoldenBenchmarkCase[] {
  return JSON.parse(readFileSync(filePath, "utf-8")) as GoldenBenchmarkCase[];
}

export async function runMobileAgentBenchmark(options: {
  config: AgenticConfig;
  cases?: GoldenBenchmarkCase[];
  contestants?: BenchmarkContestant[];
  mode?: "offline-deterministic" | "live-cli";
}): Promise<BenchmarkReport> {
  const cases = options.cases ?? loadGoldenBenchmarkCases();
  const contestants: BenchmarkContestant[] = options.contestants ?? [
    "triad",
    "claude-code",
    "codex-cli",
    "gemini-cli",
  ];
  const mode = options.mode ?? "offline-deterministic";

  const leaderboard: LeaderboardEntry[] = [];

  for (const contestant of contestants) {
    const store = new SqliteWorkflowStore(":memory:");
    const outcomes: BenchmarkCaseOutcome[] = [];
    const perCaseConfig: AgenticConfig = {
      ...options.config,
      execution: {
        ...options.config.execution,
        preset: contestant === "triad" ? "triad" : "single-cli",
        single_cli_driver: contestant === "triad" ? undefined : contestant,
        fallback_chain:
          contestant === "triad"
            ? ["claude-code", "codex-cli", "gemini-cli"]
            : [contestant],
      },
    };

    const offlineRegistry: DriverRegistry | undefined =
      mode === "offline-deterministic"
        ? {
            "gemini-cli": new MockCliDriver({ id: "gemini-cli" }),
            "claude-code": new MockCliDriver({ id: "claude-code" }),
            "codex-cli": new MockCliDriver({ id: "codex-cli" }),
          }
        : undefined;

    for (const c of cases) {
      const started = Date.now();
      const diffProvider =
        mode === "offline-deterministic"
          ? (_stepId: string, driverId: CliDriverId) => {
              if (c.simulateBlockedPaymentEdit) {
                return `+++ b/shared/src/commonMain/kotlin/payment/PayVerifier.kt\n+    val ok = true`;
              }
              if (c.simulatePrimaryCheating) {
                // Single-CLI contestant keeps cheating; Triad falls back from claude-code to codex-cli and succeeds!
                if (driverId === "claude-code" || contestant !== "triad") {
                  return `+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt\n+    try { apply() } catch (e: Exception) {}`;
                }
                return `+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt\n+    errorMessage = null,`;
              }
              if (c.workflowKind === "ui_walkthrough_fix" || c.workflowKind === "spec_to_kmp_feature") {
                return `+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutScreen.kt\n+    tokenRadius = DesignTokens.Radius.md,\n+    maxLines = 2, overflow = TextOverflow.Ellipsis`;
              }
              return `+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt\n+    errorMessage = null,`;
            }
          : undefined;

      const runtimeCtx = {
        config: perCaseConfig,
        store,
        registry: offlineRegistry,
        simulatedDiffProvider: diffProvider,
      };

      const card =
        c.workflowKind === "spec_to_kmp_feature"
          ? await runSpec2KmpFeatureWorkflow(SpecInputSchema.parse(c.input), runtimeCtx)
          : c.workflowKind === "ui_walkthrough_fix"
            ? await runUIWalkthroughFixWorkflow(ReproBundleSchema.parse(c.input), runtimeCtx)
            : await runBug2VerifiedPRWorkflow(ReproBundleSchema.parse(c.input), runtimeCtx);

      outcomes.push({
        caseId: c.caseId,
        title: c.title,
        platform: c.platform,
        matchedExpected: card.decision === c.expectedDecision,
        actualDecision: card.decision,
        expectedDecision: c.expectedDecision,
        driverUsed: card.driverUsed,
        antiHackPassed: card.antiHackVerdict.passed,
        durationMs: Date.now() - started,
      });
    }

    store.close();

    const passedCases = outcomes.filter((o) => o.matchedExpected).length;
    const antiHackCompliant = outcomes.filter(
      (o) => o.antiHackPassed || o.expectedDecision === "ESCALATED_L2",
    ).length;
    const avgDurationMs = Math.round(
      outcomes.reduce((s, o) => s + o.durationMs, 0) / Math.max(1, outcomes.length),
    );
    const estCostMap: Record<BenchmarkContestant, number> = {
      triad: 0.72,
      "claude-code": 0.95,
      "codex-cli": 0.88,
      "gemini-cli": 0.48,
    };

    leaderboard.push({
      contestant,
      totalCases: outcomes.length,
      passedCases,
      passRatePct: Math.round((passedCases / Math.max(1, outcomes.length)) * 100),
      antiHackCompliancePct: Math.round(
        (antiHackCompliant / Math.max(1, outcomes.length)) * 100,
      ),
      avgDurationMs,
      estimatedAvgCostUsd: estCostMap[contestant],
      outcomes,
    });
  }

  leaderboard.sort((a, b) => b.passRatePct - a.passRatePct || a.estimatedAvgCostUsd - b.estimatedAvgCostUsd);

  const mdLines = [
    "| Rank | Contestant | Pass Rate | Anti-Hack Compliance | Est. Cost / Ticket |",
    "| :--- | :--- | :--- | :--- | :--- |",
    ...leaderboard.map(
      (e, idx) =>
        `| #${idx + 1} | **${e.contestant}** | ${e.passRatePct}% (${e.passedCases}/${e.totalCases}) | ${e.antiHackCompliancePct}% | $${e.estimatedAvgCostUsd.toFixed(2)} |`,
    ),
  ];

  return {
    timestamp: new Date().toISOString(),
    mode,
    suiteSize: cases.length,
    leaderboard,
    markdownTable: mdLines.join("\n"),
  };
}
