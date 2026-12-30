import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  CrossHarnessExecutor,
  MockCliDriver,
  TriadRouter,
  createDriverRegistry,
  type DriverRegistry,
} from "@client-agent-os/cli-drivers";
import type { ContextMemoryStore } from "@client-agent-os/context-memory";
import {
  type AcceptanceContract,
  type AgenticConfig,
  type AntiHackVerdict,
  type CliDriverId,
  type EvidenceCard,
  type FlightRecorderEvent,
  type ReproBundle,
  type SpecInput,
  type VisualCritiqueResult,
} from "@client-agent-os/core-types";
import { KmpOhosStackPack } from "@client-agent-os/stack-pack-kmp-ohos";
import {
  createIsolatedSandbox, archiveJUnit, sha256,
  evaluateAntiRewardHacking,
  evaluateAutonomyDecision,
  parseUnifiedDiff,
  runDualEngineVisualCritique,
  runKmpTier0Verification,
  type KmpTier0Result,
  type CandidateSource,
  type SandboxWorkspace,
} from "@client-agent-os/verifier-engine";
import { draftContract, parsePlannerOutput } from "./acceptance.js";
import { runDurableStep, type WorkflowStore } from "./store.js";

export interface WorkflowRuntimeContext {
  config: AgenticConfig;
  parent?: CandidateSource;
  store: WorkflowStore;
  memoryStore?: ContextMemoryStore;
  registry?: DriverRegistry;
  overrideDriver?: CliDriverId;
  /** When true, executes real `./gradlew :shared:jvmTest` inside the sandbox worktree */
  runLiveTier0Gradle?: boolean;
  beforeAttempt?: (runId: string, driver: CliDriverId) => void;
  beforeBuild?: (patch: string) => void;
  /** Optional simulated unified diff for offline/mock testing */
  simulatedDiffProvider?: (stepId: string, driverId: CliDriverId) => string;
  onEvent?: (event: FlightRecorderEvent) => void;
}

export function isSimulated(ctx: WorkflowRuntimeContext): boolean {
  return !!ctx.simulatedDiffProvider || ctx.overrideDriver === "mock" ||
    ctx.config.execution.fallback_chain.includes("mock") ||
    (!ctx.overrideDriver && ctx.config.execution.preset === "single-cli" && ctx.config.execution.single_cli_driver === "mock") ||
    Object.values(ctx.registry ?? {}).some(d => d instanceof MockCliDriver) ||
    (!ctx.overrideDriver && Object.values(ctx.config.execution.role_routing).includes("mock"));
}

async function openSandbox(ctx: WorkflowRuntimeContext, runId: string): Promise<SandboxWorkspace> {
  const drivers = Object.values(ctx.registry ?? {});
  const onlyMocks = ctx.overrideDriver === "mock" ||
    (drivers.length > 0 && drivers.every(driver => driver instanceof MockCliDriver));
  if (onlyMocks && !ctx.runLiveTier0Gradle) {
    return {
      cwd: resolve(ctx.config.project.repo_root), runId, isGitWorktree: false,
      async getUnifiedDiff() { return ""; }, async cleanup() {},
    };
  }
  try {
    return await createIsolatedSandbox(ctx.config.project.repo_root, runId, undefined, ctx.parent);
  } catch (error) {
    ctx.store.updateRunStatus(runId, "FAILED");
    throw error;
  }
}

async function verifyTier0(ctx: WorkflowRuntimeContext, sandbox: SandboxWorkspace) {
  if (ctx.beforeBuild) ctx.beforeBuild(await sandbox.getUnifiedDiff(true));
  return runKmpTier0Verification(sandbox.cwd);
}

async function sourceEvidence(ctx: WorkflowRuntimeContext, sandbox: SandboxWorkspace, passed: boolean) {
  const simulated = isSimulated(ctx);
  const candidatePatch = passed && !simulated ? await sandbox.getUnifiedDiff(true) : undefined;
  return {
    simulated, baseRevision: sandbox.baseRevision,
    candidatePatch,
    treeHash: candidatePatch?.trim() ? await sandbox.treeForPatch?.(candidatePatch) : undefined,
  };
}

function prepareScopedMcpConfig(ctx: WorkflowRuntimeContext, runId: string): string | undefined {
  if (isSimulated(ctx)) return undefined;
  const mcpEntry = resolve(process.cwd(), "packages/platform-mcp-server/dist/bin.js");
  if (!existsSync(mcpEntry)) return undefined;
  try {
    const outPath = resolve(ctx.config.storage.artifacts_dir, "runs", runId, "scoped-mcp.json");
    mkdirSync(dirname(outPath), { recursive: true });
    const env: Record<string, string> = {
      AOS_SQLITE_PATH: resolve(ctx.config.storage.sqlite_path),
      AOS_REPO_ROOT: resolve(ctx.config.project.repo_root),
      AOS_SCOPED_RUN_ID: runId,
    };
    if (process.env.FIGMA_ACCESS_TOKEN) {
      env.FIGMA_ACCESS_TOKEN = process.env.FIGMA_ACCESS_TOKEN;
    }
    if (process.env.FIGMA_API_BASE_URL) {
      env.FIGMA_API_BASE_URL = process.env.FIGMA_API_BASE_URL;
    }
    writeFileSync(
      outPath,
      JSON.stringify(
        {
          mcpServers: {
            "client-agent-os": {
              command: process.execPath,
              args: [mcpEntry],
              env,
            },
          },
        },
        null,
        2,
      ),
      "utf-8",
    );
    return outPath;
  } catch {
    return undefined;
  }
}

function makeRunId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

function createEventSink(ctx: WorkflowRuntimeContext) {
  return (ev: FlightRecorderEvent) => {
    ctx.store.appendEvent(ev);
    ctx.onEvent?.(ev);
  };
}

function getBlockedPaths(config: AgenticConfig, matchKind: string): string[] {
  const rule = config.autonomy.rules.find((r) => r.match_kind === matchKind);
  return rule?.blocked_paths ?? [];
}

/**
 * Workflow 1 (v0.1): Spec2KmpFeature
 * PRD + Figma -> Gap & Executable Acceptance Contract (Gemini CLI)
 * -> KMP Three-Platform Codegen (Claude Code / Triad Fallback)
 * -> Tier-0 Skiko Pre-Walkthrough Visual Critique + Anti-Hack Gate -> Evidence Card
 */
export async function runSpec2KmpFeatureWorkflow(
  input: SpecInput,
  ctx: WorkflowRuntimeContext,
): Promise<EvidenceCard> {
  const runId = makeRunId("spec");
  const emit = createEventSink(ctx);
  const registry = ctx.registry ?? createDriverRegistry(ctx.config);
  const router = new TriadRouter(ctx.config);
  const executor = new CrossHarnessExecutor(router, registry, ctx.beforeAttempt);
  const kmpPack = new KmpOhosStackPack();

  ctx.store.createRun(runId, "spec_to_kmp_feature", input);
  if (ctx.memoryStore) {
    ctx.memoryStore.upsertNode({ nodeId: `spec:${input.specId}`, kind: "spec", label: input.title, metadata: { platforms: input.platforms } });
    ctx.memoryStore.upsertNode({ nodeId: `module:${input.targetModule}`, kind: "kmp_module", label: input.targetModule, metadata: {} });
    ctx.memoryStore.upsertNode({ nodeId: `run:${runId}`, kind: "workflow_run", label: input.title, metadata: { kind: "spec_to_kmp_feature" } });
    ctx.memoryStore.linkNodes(`spec:${input.specId}`, `run:${runId}`, "TRIGGERED");
    ctx.memoryStore.linkNodes(`run:${runId}`, `module:${input.targetModule}`, "MODIFIES");
  }
  const sandbox = await openSandbox(ctx, runId);
  const mcpConfigPath = prepareScopedMcpConfig(ctx, runId);

  try {
    // Step 1: PRD + Figma Gap Analysis & Executable Acceptance Contract Synthesis
    const draft = draftContract(input);
    const focused = input.changeScope === "tests" || input.changeScope === "shared";
    const constraints = [
      input.prdMarkdown,
      !focused && input.decisions?.length ? "Confirmed decisions: " + JSON.stringify(input.decisions) : "",
    ].filter(Boolean).join("\n");
    const methods = 'methodHints is an array of {"scenario":1,"method":"fully.qualified.TestClass#testName"}. ' +
      'Use 1-based indexes in reproTestScenarios and exact Kotlin names without [jvm]. A method can test multiple outcomes.';
    const planningPrompt = [
      `Inspect ${input.targetModule} and plan "${input.title}" for ${input.platforms.join(", ")}. Do not modify files.`,
      "Do not commit, install, run builds, use devices, contact external services or delegate work. Return JSON only.",
      focused ? [
        "Read only the relevant Kotlin state, reducer and tests. Plan the smallest change. No UI changes.",
        "Return exactly {mviStateFields: string[], mviIntents: string[], methodHints: array} as JSON.",
        "Map every fixed outcome to at least one concrete shared JVM test. Reuse a method for related assertions.",
        "Fixed reproTestScenarios: " + JSON.stringify(draft.reproTestScenarios),
      ].join("\n") : [
        `Design file ${input.figmaFileKey ?? "not provided"}, node ${input.figmaNodeId ?? "not provided"}.`,
        "Return the complete acceptance contract, covering confirmed behavior and edge cases. Only observable outcomes belong in reproTestScenarios, never file restrictions, steps, checklists or raw questions.",
        "Omit platform for shared visual slots or provide a single platform per slot. Include every target. Add methodHints for shared tests where possible.",
        JSON.stringify(draft),
      ].join("\n"),
      methods, constraints,
    ].join("\n");
    const plan = await runDurableStep(
      ctx.store, runId, "synthesize_acceptance_contract", async () => {
        let contract: AcceptanceContract | undefined;
        const outcome = await executor.runWithFallback({
          role: "spec_and_visual", overrideDriver: ctx.overrideDriver, maxInnerIterations: 2,
          baseRequest: {
            runId, stepId: "synthesize_acceptance_contract", cwd: sandbox.cwd,
            isolatedSandbox: sandbox.isGitWorktree, mcpConfigPath,
            prompt: planningPrompt,
          },
          verify: async (result) => {
            contract = isSimulated(ctx) ? draft : parsePlannerOutput(result.finalText, input);
            return { passed: !!contract, feedbackPrompt: "Invalid contract. Check the scenario numbers, method names and required fields.\n" + planningPrompt };
          },
          onEvent: emit,
        });
        return { contract, outcome };
      },
    );
    if (!plan.outcome.passed || !plan.contract || (!isSimulated(ctx) && await sandbox.getUnifiedDiff())) {
      const card: EvidenceCard = {
        runId, workflowKind: "spec_to_kmp_feature", autonomyLevel: "L1", decision: "ESCALATED_L2",
        simulated: isSimulated(ctx), summary: "验收契约生成失败或规划阶段修改了代码，已停止开发。",
        driverUsed: plan.outcome.driverUsed, fallbackDriversAttempted: plan.outcome.fallbackDriversAttempted,
        reproTransition: "NONE", antiHackVerdict: { passed: false, violations: [], changedFiles: [], blockedPathHits: [] },
        changedFiles: [], artifacts: [], createdAt: new Date().toISOString(),
      };
      ctx.store.saveEvidenceCard(card);
      ctx.store.updateRunStatus(runId, "ESCALATED");
      return card;
    }
    const contract = plan.contract;

    // Step 2: KMP Three-Platform Codegen + Tier-0 Pre-Walkthrough Visual Verification
    let latestAntiHack: AntiHackVerdict = {
      passed: true,
      violations: [],
      changedFiles: [],
      blockedPathHits: [],
    };
    let latestVisual: VisualCritiqueResult | undefined;
    let latestDiff = "";
    let latestTier0: KmpTier0Result | undefined;

    const codegenOutcome = await runDurableStep(
      ctx.store,
      runId,
      "kmp_codegen_and_prewalkthrough",
      async () => {
        const verificationPlan = kmpPack.planVerification(input.platforms);
        emit({
          timestamp: new Date().toISOString(),
          runId,
          stepId: "kmp_codegen_and_prewalkthrough",
          driver: "system",
          type: "verifier",
          summary: `Planned ${verificationPlan.length} verification tiers: ${verificationPlan.map((v) => v.target).join(" -> ")}`,
        });

        return executor.runWithFallback({
          role: "coding_and_fix",
          overrideDriver: ctx.overrideDriver,
          maxInnerIterations: ctx.config.verification.max_inner_iterations,
          baseRequest: {
            runId,
            stepId: "kmp_codegen_and_prewalkthrough",
            cwd: sandbox.cwd,
            isolatedSandbox: sandbox.isGitWorktree,
            mcpConfigPath,
            prompt: [
              `Implement "${input.title}" in ${input.targetModule}. Follow AGENTS.md and the PRD file limits.`,
              "Do not commit, install, use devices, delegate work, call external services or run Gradle. The platform runs verification.",
              "Use the exact shared test class and function names from methodHints to assert every indicated outcome. Preserve existing assertions.",
              ...(focused ? [input.changeScope === "tests" ? "Edit only Kotlin commonTest/jvmTest files." :
                "Change only the necessary commonMain logic and Kotlin commonTest/jvmTest files. No UI changes."] : [
              `1. Pure MVI (@Serializable UiState + sealed UiIntent + pure reduce()) in commonMain.`,
              `2. Use DesignTokens exclusively (zero raw hex colors or magic .dp).`,
              `3. Add semantic Modifier.testTag on interactive elements.`,
              `4. Keep androidMain / iosMain / ohosMain bridges ultra-thin.`,
              `Figma file ${input.figmaFileKey ?? "n/a"}, node ${input.figmaNodeId ?? "n/a"}.`,
              ]),
              constraints,
              `Acceptance Contract:\n${JSON.stringify(contract)}`,
            ].join("\n"),
          },
          verify: async (_res, driverId) => {
            latestDiff =
              ctx.simulatedDiffProvider?.("kmp_codegen_and_prewalkthrough", driverId) ??
              (await sandbox.getUnifiedDiff());
            const chunks = parseUnifiedDiff(latestDiff);
            latestAntiHack = evaluateAntiRewardHacking(
              chunks,
              ctx.config.verification.anti_reward_hacking,
              getBlockedPaths(ctx.config, "spec_to_feature"),
            );
            const tokensPath = input.designTokensPath
              ? resolve(ctx.config.project.repo_root, input.designTokensPath)
              : undefined;
            latestVisual = runDualEngineVisualCritique({
              diffChunks: chunks,
              designTokensPath: tokensPath,
              designerNote: input.title,
            });

            if (ctx.runLiveTier0Gradle) {
              latestTier0 = await verifyTier0(ctx, sandbox);
              emit({
                timestamp: new Date().toISOString(),
                runId,
                stepId: "kmp_codegen_and_prewalkthrough",
                driver: "system",
                type: "verifier",
                summary: `Tier-0 Gradle ${latestTier0.passed ? "PASSED" : "FAILED"} (${latestTier0.durationMs}ms)`,
              });
            }

            const tier0Ok = latestTier0 ? latestTier0.executed && latestTier0.passed : isSimulated(ctx);
            const passed = latestAntiHack.passed && latestVisual.passed && tier0Ok && (isSimulated(ctx) || chunks.length > 0);
            return {
              passed,
              feedbackPrompt: passed
                ? undefined
                : `Pre-walkthrough gate failed.\nAnti-Hack violations: ${JSON.stringify(latestAntiHack.violations)}\nVisual findings: ${JSON.stringify(latestVisual)}\nTier-0 Gradle: ${latestTier0?.outputTail ?? "N/A"}`,
            };
          },
          onEvent: emit,
        });
      },
    );

    const policy = evaluateAutonomyDecision({
      config: ctx.config,
      workflowKind: "spec_to_kmp_feature",
      matchKind: "spec_to_feature",
      executionPassed: codegenOutcome.passed,
      reproTransition: "NONE",
      antiHackVerdict: latestAntiHack,
      visualCritique: latestVisual,
    });

    const card: EvidenceCard = {
      runId,
      workflowKind: "spec_to_kmp_feature",
      autonomyLevel: policy.autonomyLevel,
      decision: policy.decision,
      summary: `${input.title}: ${policy.reason}`,
      ...(await sourceEvidence(ctx, sandbox, codegenOutcome.passed)),
      driverUsed: codegenOutcome.driverUsed,
      fallbackDriversAttempted: codegenOutcome.fallbackDriversAttempted,
      reproTransition: "NONE",
      antiHackVerdict: latestAntiHack,
      visualCritique: latestVisual,
      acceptanceContract: contract,
      changedFiles: latestAntiHack.changedFiles,
      unifiedDiff: latestDiff || undefined,
      tier0Verification: latestTier0
        ? {
            executed: latestTier0.executed,
            passed: latestTier0.passed,
            durationMs: latestTier0.durationMs,
            command: latestTier0.command,
            snapshotArtifacts: latestTier0.snapshotArtifacts,
            outputTail: latestTier0.outputTail,
          }
        : undefined,
      artifacts: latestTier0?.snapshotArtifacts ?? [],
      createdAt: new Date().toISOString(),
    };

    ctx.store.saveEvidenceCard(card);
    ctx.store.updateRunStatus(
      runId,
      card.decision === "ESCALATED_L2" ? "ESCALATED" : "COMPLETED",
    );
    return card;
  } catch (error) {
    ctx.store.updateRunStatus(runId, "FAILED");
    throw error;
  } finally {
    await sandbox.cleanup();
  }
}

/**
 * Workflow 2 (v0.1): UIWalkthroughFix
 * Designer Pin / Inspector SDK Repro Bundle -> Figma Token Audit
 * -> CLI Fix Loop -> Dual-Engine Visual Critique -> Zero-Dev-Touch Preview Delivery
 */
export async function runUIWalkthroughFixWorkflow(
  bundle: ReproBundle,
  ctx: WorkflowRuntimeContext,
): Promise<EvidenceCard> {
  const runId = makeRunId("uifix");
  const emit = createEventSink(ctx);
  const registry = ctx.registry ?? createDriverRegistry(ctx.config);
  const router = new TriadRouter(ctx.config);
  const executor = new CrossHarnessExecutor(router, registry, ctx.beforeAttempt);

  ctx.store.createRun(runId, "ui_walkthrough_fix", bundle);
  const sandbox = await openSandbox(ctx, runId);
  const mcpConfigPath = prepareScopedMcpConfig(ctx, runId);

  try {
    let latestAntiHack: AntiHackVerdict = {
      passed: true,
      violations: [],
      changedFiles: [],
      blockedPathHits: [],
    };
    let latestVisual: VisualCritiqueResult | undefined;
    let latestDiff = "";
    let latestTier0: KmpTier0Result | undefined;

    const outcome = await runDurableStep(
      ctx.store,
      runId,
      "autonomous_ui_fix_loop",
      async () =>
        executor.runWithFallback({
          role: "coding_and_fix",
          overrideDriver: ctx.overrideDriver,
          maxInnerIterations: ctx.config.verification.max_inner_iterations,
          baseRequest: {
            runId,
            stepId: "autonomous_ui_fix_loop",
            cwd: sandbox.cwd,
            isolatedSandbox: sandbox.isGitWorktree,
            mcpConfigPath,
            prompt: [
              `Fix UI walkthrough defect reported on ${bundle.platform} (${bundle.deviceModel}, theme=${bundle.theme}, fontScale=${bundle.fontScale}).`,
              `Title: ${bundle.title}`,
              `Designer annotation: ${bundle.description}`,
              `Candidate and pin (percent): ${JSON.stringify(bundle.stateSnapshot)}`,
              `Source location: ${bundle.uiNodeRef?.sourceFile ?? "locate via route " + bundle.route}:${bundle.uiNodeRef?.sourceLine ?? ""}`,
              `Target testTag: ${bundle.uiNodeRef?.testTag ?? "unknown"}`,
              `Figma Frame: ${bundle.figmaFrameUrl ?? "N/A"}`,
              `Constraint: MUST use DesignTokens (no raw Color(0x...) or magic .dp). Update Skiko screenshot test if needed.`,
            ].join("\n"),
          },
          verify: async (_res, driverId) => {
            latestDiff =
              ctx.simulatedDiffProvider?.("autonomous_ui_fix_loop", driverId) ??
              (await sandbox.getUnifiedDiff());
            const chunks = parseUnifiedDiff(latestDiff);
            latestAntiHack = evaluateAntiRewardHacking(
              chunks,
              ctx.config.verification.anti_reward_hacking,
              getBlockedPaths(ctx.config, "ui_token_fix"),
            );
            const defaultTokensPath = resolve(
              ctx.config.project.repo_root,
              "design-tokens.json",
            );
            latestVisual = runDualEngineVisualCritique({
              diffChunks: chunks,
              designTokensPath: defaultTokensPath,
              designerNote: bundle.description,
            });
            if (ctx.runLiveTier0Gradle) {
              latestTier0 = await verifyTier0(ctx, sandbox);
              emit({
                timestamp: new Date().toISOString(),
                runId,
                stepId: "autonomous_ui_fix_loop",
                driver: "system",
                type: "verifier",
                summary: `Tier-0 Gradle visual snapshot test ${latestTier0.passed ? "PASSED" : "FAILED"} (${latestTier0.durationMs}ms)`,
              });
            }
            const tier0Ok = latestTier0 ? latestTier0.executed && latestTier0.passed : isSimulated(ctx);
            const passed = latestAntiHack.passed && latestVisual.passed && tier0Ok && (isSimulated(ctx) || chunks.length > 0);
            return {
              passed,
              feedbackPrompt: passed
                ? undefined
                : `UI gate rejected patch.\nAntiHack: ${JSON.stringify(latestAntiHack.violations)}\nVisual: ${JSON.stringify(latestVisual)}\nTier-0: ${latestTier0?.outputTail ?? "N/A"}`,
            };
          },
          onEvent: emit,
        }),
    );

    const policy = evaluateAutonomyDecision({
      config: ctx.config,
      workflowKind: "ui_walkthrough_fix",
      matchKind: "ui_token_fix",
      executionPassed: outcome.passed,
      reproTransition: "NONE",
      antiHackVerdict: latestAntiHack,
      visualCritique: latestVisual,
    });

    const card: EvidenceCard = {
      runId,
      workflowKind: "ui_walkthrough_fix",
      autonomyLevel: policy.autonomyLevel,
      decision: policy.decision,
      summary: `${bundle.title}: ${policy.reason}`,
      ...(await sourceEvidence(ctx, sandbox, outcome.passed)),
      driverUsed: outcome.driverUsed,
      fallbackDriversAttempted: outcome.fallbackDriversAttempted,
      reproTransition: "NONE",
      antiHackVerdict: latestAntiHack,
      visualCritique: latestVisual,
      changedFiles: latestAntiHack.changedFiles,
      unifiedDiff: latestDiff || undefined,
      tier0Verification: latestTier0
        ? {
            executed: latestTier0.executed,
            passed: latestTier0.passed,
            durationMs: latestTier0.durationMs,
            command: latestTier0.command,
            snapshotArtifacts: latestTier0.snapshotArtifacts,
            outputTail: latestTier0.outputTail,
          }
        : undefined,
      artifacts: latestTier0?.snapshotArtifacts ?? [],
      escalationDossier:
        policy.decision === "ESCALATED_L2"
          ? {
              reason: policy.reason,
              failedAttempts: outcome.attemptsSummary,
              suspectedFiles: bundle.uiNodeRef?.sourceFile
                ? [bundle.uiNodeRef.sourceFile]
                : [],
              handoffCommand: `aos claim ${runId}`,
            }
          : undefined,
      createdAt: new Date().toISOString(),
    };

    ctx.store.saveEvidenceCard(card);
    ctx.store.updateRunStatus(
      runId,
      card.decision === "ESCALATED_L2" ? "ESCALATED" : "COMPLETED",
    );
    return card;
  } catch (error) {
    ctx.store.updateRunStatus(runId, "FAILED");
    throw error;
  } finally {
    await sandbox.cleanup();
  }
}

/**
 * Workflow 3 (v0.1): Bug2VerifiedPR
 * QA Repro Bundle (kmp-inspector-sdk) -> Repro-First RED Test (Codex CLI)
 * -> Root-Cause Fix + Cross-CLI Fallback (Claude -> Codex -> Gemini)
 * -> RED->GREEN + Anti-Reward-Hacking Audit -> Zero-Dev-Touch QA Preview or L2 Escalation Dossier
 */
export async function runBug2VerifiedPRWorkflow(
  bundle: ReproBundle,
  ctx: WorkflowRuntimeContext,
): Promise<EvidenceCard> {
  const runId = makeRunId("bugfix");
  const emit = createEventSink(ctx);
  const registry = ctx.registry ?? createDriverRegistry(ctx.config);
  const router = new TriadRouter(ctx.config);
  const executor = new CrossHarnessExecutor(router, registry, ctx.beforeAttempt);

  ctx.store.createRun(runId, "bug_to_verified_pr", bundle);
  const bugModule = bundle.moduleHint ?? "shared/checkout";
  if (ctx.memoryStore) {
    ctx.memoryStore.upsertNode({ nodeId: `bug:${bundle.bundleId}`, kind: "bug_bundle", label: bundle.title, metadata: { platform: bundle.platform } });
    ctx.memoryStore.upsertNode({ nodeId: `run:${runId}`, kind: "workflow_run", label: bundle.title, metadata: { kind: "bug_to_verified_pr" } });
    ctx.memoryStore.linkNodes(`bug:${bundle.bundleId}`, `run:${runId}`, "TRIGGERED");
    ctx.memoryStore.linkNodes(`run:${runId}`, `module:${bugModule}`, "TARGETS");
  }
  const sandbox = await openSandbox(ctx, runId);
  const mcpConfigPath = prepareScopedMcpConfig(ctx, runId);

  try {
    // Step 1: Repro-First Gate (Synthesize deterministic failing RED test via Codex CLI)
    let redTests: string[] = [];
    let protectedTests = "";
    let reproduction: EvidenceCard["reproduction"];
    const proofDir = resolve(ctx.config.storage.artifacts_dir, "reproduction", runId);
    const reproOutcome = await runDurableStep(
      ctx.store,
      runId,
      "repro_first_gate",
      async () =>
        executor.runWithFallback({
          role: "repro_and_audit",
          overrideDriver: ctx.overrideDriver,
          maxInnerIterations: 2,
          baseRequest: {
            runId,
            stepId: "repro_first_gate",
            cwd: sandbox.cwd,
            isolatedSandbox: sandbox.isGitWorktree,
            mcpConfigPath,
            prompt: [
              `Create a deterministic failing KMP commonTest reproducing bug "${bundle.title}" (platform=${bundle.platform}).`,
              `Route: ${bundle.route}`,
              `MVI State Snapshot: ${JSON.stringify(bundle.stateSnapshot)}`,
              `Recent Intents: ${JSON.stringify(bundle.recentIntents)}`,
              `Sanitized Network HAR entries: ${bundle.networkHar.length}`,
              `Crash/Error: ${bundle.crashTrace ?? bundle.description}`,
              `Only add a new failing @Test method under shared/src/commonTest/kotlin. Do not edit existing assertions, production code, configuration or resources. The host runs Gradle after you finish. Do not run builds, devices, git add or commit.`,
            ].join("\n"),
          },
          verify: async (res) => {
            if (!res.success) return { passed: false };
            if (!ctx.runLiveTier0Gradle) return { passed: isSimulated(ctx) };
            const testPatch = await sandbox.getUnifiedDiff();
            const reproChanges = parseUnifiedDiff(testPatch);
            if (!reproChanges.length || !reproChanges.every(c => /\/(?:common|jvm)Test\/.*\.kt$/.test(c.file)) ||
                testPatch.split("\n").some(line => line.startsWith("diff --git ") &&
                  !/^diff --git a\/(shared\/src\/(?:common|jvm)Test\/kotlin\/\S+\.kt) b\/\1$/.test(line)) ||
                reproChanges.some(c => c.removedLines.some(line => line.trim()))) {
              return { passed: false, feedbackPrompt: "Change only regression test files before reproduction." };
            }
            protectedTests = testPatch;
            const redCheck = await verifyTier0(ctx, sandbox);
            redTests = redCheck.failedTests;
            const confirmedRed = redCheck.executed && !redCheck.passed && redCheck.exitCode !== 0 &&
              !redCheck.reportErrors.length && redTests.length > 0 &&
              redTests.every(id => reproChanges.some(c => c.addedLines.some(line => line.includes("fun " + id.split("#")[1]!.replace(/\[jvm\]$/, "") + "("))));
            if (confirmedRed) {
              archiveJUnit(sandbox.cwd, resolve(proofDir, "red"), redCheck);
              writeFileSync(resolve(proofDir, "tests.patch"), testPatch, { mode: 0o600, flag: "wx" });
              reproduction = { testPatchSha256: sha256(testPatch), methods: redCheck.executions
                .filter(t => t.status === "failed").map(t => ({ method: t.method, red: t.reportSha256 })) };
            }
            emit({
              timestamp: new Date().toISOString(),
              runId,
              stepId: "repro_first_gate",
              driver: "system",
              type: "verifier",
              summary: confirmedRed
                ? `Repro-First confirmed RED via real Gradle (${redCheck.durationMs}ms).`
                : `Repro-First rejected: missing failing regression assertion (exit=${redCheck.exitCode}); test does not reproduce the bug.`,
            });
            return {
              passed: confirmedRed,
              feedbackPrompt: confirmedRed
                ? undefined
                : "No failing assertion from the new test was detected. Check compilation and test discovery. Write a test that deterministically FAILS (RED) before fixing production code.",
            };
          },
          onEvent: emit,
        }),
    );

    if (!reproOutcome.passed) {
      const emptyAntiHack: AntiHackVerdict = {
        passed: true,
        violations: [],
        changedFiles: [],
        blockedPathHits: [],
      };
      const card: EvidenceCard = {
        runId,
        workflowKind: "bug_to_verified_pr",
        autonomyLevel: "L1",
        decision: "ESCALATED_L2",
        summary: `${bundle.title}: Could not deterministically reproduce bug; escalated to L2 with Repro Bundle.`,
        simulated: isSimulated(ctx),
        driverUsed: reproOutcome.driverUsed,
        fallbackDriversAttempted: reproOutcome.fallbackDriversAttempted,
        reproTransition: "FAILED_TO_REPRO",
        antiHackVerdict: emptyAntiHack,
        changedFiles: [],
        artifacts: [],
        escalationDossier: {
          reason: "Repro-First gate could not construct a deterministic failing test.",
          failedAttempts: reproOutcome.attemptsSummary,
          suspectedFiles: bundle.uiNodeRef?.sourceFile
            ? [bundle.uiNodeRef.sourceFile]
            : [],
          handoffCommand: `aos claim ${runId}`,
        },
        createdAt: new Date().toISOString(),
      };
      ctx.store.saveEvidenceCard(card);
      ctx.store.updateRunStatus(runId, "ESCALATED");
      return card;
    }

    // Step 2: Autonomous Root-Cause Fix + Anti-Reward-Hacking Audit + Cross-CLI Fallback
    let latestAntiHack: AntiHackVerdict = {
      passed: true,
      violations: [],
      changedFiles: [],
      blockedPathHits: [],
    };
    let latestDiff = "";
    let latestTier0: KmpTier0Result | undefined;
    const blockedPaths = getBlockedPaths(ctx.config, "qa_bug_fix");

    const fixOutcome = await runDurableStep(
      ctx.store,
      runId,
      "autonomous_bug_fix_loop",
      async () =>
        executor.runWithFallback({
          role: "coding_and_fix",
          overrideDriver: ctx.overrideDriver,
          maxInnerIterations: ctx.config.verification.max_inner_iterations,
          baseRequest: {
            runId,
            stepId: "autonomous_bug_fix_loop",
            cwd: sandbox.cwd,
            isolatedSandbox: sandbox.isGitWorktree,
            mcpConfigPath,
            prompt: [
              `Fix the root cause of bug "${bundle.title}" so the newly added Repro-First test transitions RED -> GREEN.`,
              `Description: ${bundle.description}`,
              `Target platforms affected: ${bundle.platform} (prefer fixing in KMP commonMain so Android/iOS/HarmonyOS stay unified).`,
              `Only edit production logic in shared/src/commonMain/kotlin. Preserve the exact tests and all other changes. Do not run builds, devices, git add or commit. The host runs Gradle. Do not swallow exceptions or skip assertions.`,
            ].join("\n"),
          },
          verify: async (_res, driverId) => {
            latestDiff =
              ctx.simulatedDiffProvider?.("autonomous_bug_fix_loop", driverId) ??
              (await sandbox.getUnifiedDiff());
            latestAntiHack = evaluateAntiRewardHacking(
              latestDiff,
              ctx.config.verification.anti_reward_hacking,
              blockedPaths,
            );
            if (!latestAntiHack.passed) {
              return {
                passed: false,
                feedbackPrompt: `Anti-Reward-Hacking verifier rejected patch: ${JSON.stringify(latestAntiHack.violations)}. Fix root cause cleanly.`,
              };
            }
            if (ctx.runLiveTier0Gradle) {
              const changes = parseUnifiedDiff(latestDiff);
              const tests = changes.filter(c => /\/(?:common|jvm)Test\//.test(c.file));
              const testPatch = latestDiff.split(/(?=^diff --git )/m)
                .filter(chunk => /^diff --git [^\n]*\/(?:common|jvm)Test\//.test(chunk)).join("");
              if (testPatch !== protectedTests || changes.length === tests.length) {
                return { passed: false, feedbackPrompt: "Keep reproduction tests unchanged and fix the production code." };
              }
              latestTier0 = await verifyTier0(ctx, sandbox);
              emit({
                timestamp: new Date().toISOString(),
                runId,
                stepId: "autonomous_bug_fix_loop",
                driver: "system",
                type: "verifier",
                summary: latestTier0.passed && redTests.every(id => latestTier0!.passedTests.includes(id))
                  ? `Tier-0 Gradle confirmed RED -> GREEN (${latestTier0.durationMs}ms)!`
                  : `Tier-0 Gradle STILL RED (${latestTier0.durationMs}ms).`,
              });
              if (!latestTier0.passed || !redTests.every(id => latestTier0!.passedTests.includes(id))) {
                return {
                  passed: false,
                  feedbackPrompt: `KMP Tier-0 Gradle test still failing:\n${latestTier0.outputTail}`,
                };
              }
            }
            return { passed: true };
          },
          onEvent: emit,
        }),
    );

    if (fixOutcome.passed && reproduction && latestTier0) {
      archiveJUnit(sandbox.cwd, resolve(proofDir, "green"), latestTier0);
      for (const item of reproduction.methods)
        item.green = latestTier0.executions.find(t => t.method === item.method && t.status === "passed")?.reportSha256;
    }
    const reproTransition = fixOutcome.passed ? "RED_TO_GREEN" : "STILL_RED";
    const policy = evaluateAutonomyDecision({
      config: ctx.config,
      workflowKind: "bug_to_verified_pr",
      matchKind: "qa_bug_fix",
      executionPassed: fixOutcome.passed,
      reproTransition,
      antiHackVerdict: latestAntiHack,
    });

    const card: EvidenceCard = {
      runId,
      workflowKind: "bug_to_verified_pr",
      autonomyLevel: policy.autonomyLevel,
      decision: policy.decision,
      summary: `${bundle.title}: ${policy.reason}`,
      ...(await sourceEvidence(ctx, sandbox, fixOutcome.passed)),
      regressionTests: redTests, reproduction,
      driverUsed: fixOutcome.driverUsed,
      fallbackDriversAttempted: fixOutcome.fallbackDriversAttempted,
      reproTransition,
      antiHackVerdict: latestAntiHack,
      changedFiles: latestAntiHack.changedFiles,
      unifiedDiff: latestDiff || undefined,
      tier0Verification: latestTier0
        ? {
            executed: latestTier0.executed,
            passed: latestTier0.passed,
            durationMs: latestTier0.durationMs,
            command: latestTier0.command,
            snapshotArtifacts: latestTier0.snapshotArtifacts,
            outputTail: latestTier0.outputTail,
          }
        : undefined,
      artifacts: latestTier0?.snapshotArtifacts ?? [],
      escalationDossier:
        policy.decision === "ESCALATED_L2"
          ? {
              reason: policy.reason,
              failedAttempts: fixOutcome.attemptsSummary,
              suspectedFiles:
                latestAntiHack.changedFiles.length > 0
                  ? latestAntiHack.changedFiles
                  : bundle.uiNodeRef?.sourceFile
                    ? [bundle.uiNodeRef.sourceFile]
                    : [],
              handoffCommand: `aos claim ${runId}`,
            }
          : undefined,
      createdAt: new Date().toISOString(),
    };

    ctx.store.saveEvidenceCard(card);
    ctx.store.updateRunStatus(
      runId,
      card.decision === "ESCALATED_L2" ? "ESCALATED" : "COMPLETED",
    );
    return card;
  } catch (error) {
    ctx.store.updateRunStatus(runId, "FAILED");
    throw error;
  } finally {
    await sandbox.cleanup();
  }
}
