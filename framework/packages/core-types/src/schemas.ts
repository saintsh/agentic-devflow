import { z } from "zod";

export const PlatformTargetSchema = z.enum(["android", "ios", "harmonyos"]);
export type PlatformTarget = z.infer<typeof PlatformTargetSchema>;

export const CliDriverIdSchema = z.enum([
  "agy-cli",
  "gemini-cli",
  "codex-cli",
  "claude-code",
  "cursor-agent",
  "mock",
]);
export type CliDriverId = z.infer<typeof CliDriverIdSchema>;

export const ExecutionRoleSchema = z.enum([
  "spec_and_visual",
  "coding_and_fix",
  "repro_and_audit",
]);
export type ExecutionRole = z.infer<typeof ExecutionRoleSchema>;

export const AutonomyLevelSchema = z.enum(["L1", "L2", "L3", "L4"]);
export type AutonomyLevel = z.infer<typeof AutonomyLevelSchema>;

export const WorkflowKindSchema = z.enum([
  "spec_to_kmp_feature",
  "ui_walkthrough_fix",
  "bug_to_verified_pr",
]);
export type WorkflowKind = z.infer<typeof WorkflowKindSchema>;

export const HarEntrySchema = z.object({
  method: z.string(),
  url: z.string(),
  status: z.number().int(),
  durationMs: z.number().nonnegative(),
  requestBody: z.string().optional(),
  responseBody: z.string().optional(),
});
export type HarEntry = z.infer<typeof HarEntrySchema>;

export const UiNodeRefSchema = z.object({
  testTag: z.string(),
  composableName: z.string().optional(),
  sourceFile: z.string().optional(),
  sourceLine: z.number().int().positive().optional(),
  tokensUsed: z.array(z.string()).default([]),
  boundsPx: z
    .object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    })
    .optional(),
});
export type UiNodeRef = z.infer<typeof UiNodeRefSchema>;

export const ReproBundleSchema = z.object({
  schemaVersion: z.literal("1.0").default("1.0"),
  bundleId: z.string().min(1),
  kind: z.enum(["bug", "ui_walkthrough"]),
  title: z.string().min(1),
  description: z.string().min(1),
  platform: PlatformTargetSchema,
  osVersion: z.string(),
  deviceModel: z.string(),
  theme: z.enum(["light", "dark"]).default("light"),
  fontScale: z.number().positive().default(1.0),
  route: z.string(),
  moduleHint: z.string().optional(),
  stateSnapshot: z.record(z.unknown()).default({}),
  recentIntents: z
    .array(
      z.object({
        name: z.string(),
        payload: z.record(z.unknown()).optional(),
        offsetMs: z.number().int(),
      }),
    )
    .default([]),
  networkHar: z.array(HarEntrySchema).default([]),
  uiNodeRef: UiNodeRefSchema.optional(),
  figmaFrameUrl: z.string().optional(),
  screenshotPath: z.string().optional(),
  logs: z.array(z.string()).default([]),
  crashTrace: z.string().optional(),
});
export type ReproBundle = z.infer<typeof ReproBundleSchema>;

// Kept deliberately small. Raw snapshots, headers, bodies, query strings and logs never enter a repair job.
export const ReplaySchema = ReproBundleSchema.pick({
  bundleId: true, route: true, deviceModel: true, osVersion: true, theme: true, fontScale: true,
}).extend({
  sequence: z.array(z.object({ name: z.string().regex(/^[\w.]{1,80}$/), offsetMs: z.number().int() })).max(40),
  requests: z.array(z.object({ method: z.string().regex(/^[A-Z]{1,12}$/), status: z.number().int(), durationMs: z.number().nonnegative() })).max(20),
  flags: z.record(z.boolean()),
}).strict();
export type Replay = z.infer<typeof ReplaySchema>;

export const SpecInputSchema = z.object({
  specId: z.string().min(1),
  title: z.string().min(1),
  prdMarkdown: z.string().min(1),
  decisions: z.array(z.object({ category: z.string(), question: z.string(), answer: z.string() })).optional(),
  changeScope: z.enum(["tests", "shared", "standard"]).optional(),
  figmaFileKey: z.string().optional(),
  figmaNodeId: z.string().optional(),
  designTokensPath: z.string().optional(),
  targetModule: z.string().min(1),
  platforms: z
    .array(PlatformTargetSchema)
    .default(["android", "ios", "harmonyos"]),
});
export type SpecInput = z.infer<typeof SpecInputSchema>;

export const AcceptanceContractSchema = z.object({
  contractId: z.string(),
  specId: z.string(),
  edgeCaseGaps: z.array(z.string()),
  mviStateFields: z.array(z.string()),
  mviIntents: z.array(z.string()),
  goldenScreenshots: z.array(
    z.object({
      platform: PlatformTargetSchema.optional(),
      slotId: z.string(),
      theme: z.enum(["light", "dark"]),
      fontScale: z.number(),
      stateVariant: z.string(),
    }),
  ),
  analyticsEvents: z.array(z.string()),
  reproTestScenarios: z.array(z.string()),
  /** One-based scenario numbers refer to the exact ordered list above. Hints are never signed evidence. */
  methodHints: z.array(z.object({
    scenario: z.number().int().positive(),
    method: z.string().trim().regex(/^[\w$.]+#[\w$]+(?:\[jvm\])?$/),
  }).strict()).optional(),
});
export type AcceptanceContract = z.infer<typeof AcceptanceContractSchema>;

export const FlightRecorderEventSchema = z.object({
  timestamp: z.string(),
  runId: z.string(),
  stepId: z.string(),
  driver: CliDriverIdSchema.or(z.literal("system")),
  type: z.enum([
    "thought",
    "tool_call",
    "tool_result",
    "file_edit",
    "session",
    "usage",
    "verifier",
    "error",
    "final",
  ]),
  summary: z.string(),
  payload: z.record(z.unknown()).optional(),
});
export type FlightRecorderEvent = z.infer<typeof FlightRecorderEventSchema>;

export const AntiHackViolationSchema = z.object({
  rule: z.string(),
  severity: z.enum(["error", "warning"]),
  file: z.string(),
  detail: z.string(),
});
export type AntiHackViolation = z.infer<typeof AntiHackViolationSchema>;

export const AntiHackVerdictSchema = z.object({
  passed: z.boolean(),
  violations: z.array(AntiHackViolationSchema),
  changedFiles: z.array(z.string()),
  blockedPathHits: z.array(z.string()).default([]),
});
export type AntiHackVerdict = z.infer<typeof AntiHackVerdictSchema>;

export const VisualCritiqueResultSchema = z.object({
  passed: z.boolean(),
  score: z.number().min(0).max(1),
  tokenViolations: z.array(z.string()),
  layoutFindings: z.array(z.string()),
  diffSummary: z.string(),
});
export type VisualCritiqueResult = z.infer<typeof VisualCritiqueResultSchema>;

export const EvidenceDecisionSchema = z.enum([
  "AUTO_DELIVERED",
  "READY_FOR_QA_DESIGNER",
  "READY_FOR_RND_REVIEW",
  "ESCALATED_L2",
]);
export type EvidenceDecision = z.infer<typeof EvidenceDecisionSchema>;

export const EvidenceCardSchema = z.object({
  runId: z.string(),
  workflowKind: WorkflowKindSchema,
  autonomyLevel: AutonomyLevelSchema,
  decision: EvidenceDecisionSchema,
  summary: z.string(),
  driverUsed: CliDriverIdSchema,
  fallbackDriversAttempted: z.array(CliDriverIdSchema).default([]),
  reproTransition: z
    .enum(["NONE", "RED_TO_GREEN", "FAILED_TO_REPRO", "STILL_RED"])
    .default("NONE"),
  antiHackVerdict: AntiHackVerdictSchema,
  visualCritique: VisualCritiqueResultSchema.optional(),
  acceptanceContract: AcceptanceContractSchema.optional(),
  simulated: z.boolean().optional(),
  baseRevision: z.string().optional(),
  treeHash: z.string().optional(),
  /** Git patch relative to baseRevision including prior rounds, for the next isolated run. */
  candidatePatch: z.string().optional(),
  regressionTests: z.array(z.string()).optional(),
  reproduction: z.object({
    testPatchSha256: z.string(),
    methods: z.array(z.object({ method: z.string(), red: z.string(), green: z.string().optional() })),
  }).optional(),
  changedFiles: z.array(z.string()).default([]),
  unifiedDiff: z.string().optional(),
  tier0Verification: z
    .object({
      executed: z.boolean(),
      passed: z.boolean(),
      durationMs: z.number(),
      command: z.string(),
      snapshotArtifacts: z.array(z.string()).default([]),
      outputTail: z.string().optional(),
    })
    .optional(),
  artifacts: z.array(z.string()).default([]),
  escalationDossier: z
    .object({
      reason: z.string(),
      failedAttempts: z.array(z.string()),
      suspectedFiles: z.array(z.string()),
      handoffCommand: z.string(),
    })
    .optional(),
  createdAt: z.string(),
});
export type EvidenceCard = z.infer<typeof EvidenceCardSchema>;

// Legacy v1 shape retained for read-only migration. Never grants acceptance.
export const PlatformReportSchema = z.object({
  candidateId: z.string().min(1),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  platform: PlatformTargetSchema,
  buildId: z.string().trim().min(1),
  artifactSha256: z.string().regex(/^[a-f0-9]{64}$/),
  visual: z.enum(["passed", "failed"]),
  tests: z.array(z.object({
    caseId: z.string().min(1),
    status: z.enum(["passed", "failed"]),
    durationMs: z.number().nonnegative(),
  })).nonempty(),
});
export type PlatformReport = z.infer<typeof PlatformReportSchema>;

export const DriverEntryConfigSchema = z.object({
  command: z.string(),
  auth_mode: z
    .enum(["local-login", "api-key", "vertex", "bedrock", "azure"])
    .default("local-login"),
  model: z.string().optional(),
  timeout_sec: z.number().int().positive().default(900),
  max_budget_usd: z.number().positive().optional(),
  bare_in_api_mode: z.boolean().optional(),
  strict_mcp_config: z.boolean().optional(),
  sandbox: z.string().optional(),
});
export type DriverEntryConfig = z.infer<typeof DriverEntryConfigSchema>;

export const AgenticConfigSchema = z.object({
  project: z.object({
    name: z.string().default("client-app"),
    repo_root: z.string().default("."),
    stack_pack: z.string().default("kmp-ohos"),
    targets: z
      .array(PlatformTargetSchema)
      .default(["android", "ios", "harmonyos"]),
    tier0_fast_verifier: z.string().default("jvm-skiko"),
  }),
  execution: z.object({
    preset: z.enum(["triad", "single-cli"]).default("triad"),
    single_cli_driver: CliDriverIdSchema.optional(),
    role_routing: z
      .object({
        spec_and_visual: CliDriverIdSchema.default("gemini-cli"),
        coding_and_fix: CliDriverIdSchema.default("claude-code"),
        repro_and_audit: CliDriverIdSchema.default("codex-cli"),
      })
      .default({}),
    fallback_chain: z
      .array(CliDriverIdSchema)
      .default(["claude-code", "codex-cli", "gemini-cli"]),
    drivers: z
      .record(DriverEntryConfigSchema)
      .default({
        "agy-cli": { command: "agy", auth_mode: "local-login", timeout_sec: 900 },
        "gemini-cli": { command: "gemini", auth_mode: "local-login", timeout_sec: 900 },
        "claude-code": {
          command: "claude",
          auth_mode: "local-login",
          timeout_sec: 900,
          max_budget_usd: 2.0,
          bare_in_api_mode: true,
          strict_mcp_config: true,
        },
        "codex-cli": {
          command: "codex",
          auth_mode: "local-login",
          timeout_sec: 900,
          sandbox: "workspace-write",
        },
        "cursor-agent": {
          command: "cursor-agent",
          auth_mode: "local-login",
          timeout_sec: 900,
          sandbox: "enabled",
        },
      }),
    lightweight_tasks: z
      .object({
        mode: z.enum(["reuse-cli", "direct-api"]).default("reuse-cli"),
      })
      .default({}),
  }),
  verification: z
    .object({
      max_inner_iterations: z.number().int().positive().default(3),
      repro_first_required: z.boolean().default(true),
      anti_reward_hacking: z
        .object({
          forbid_test_deletion: z.boolean().default(true),
          forbid_ignore_annotations: z.boolean().default(true),
          forbid_empty_catch: z.boolean().default(true),
          forbid_raw_hex_colors: z.boolean().default(true),
          forbid_magic_dp_in_ui: z.boolean().default(true),
          max_changed_files_for_auto_tier: z.number().int().positive().default(8),
        })
        .default({}),
    })
    .default({}),
  autonomy: z
    .object({
      default_level: AutonomyLevelSchema.default("L2"),
      rules: z
        .array(
          z.object({
            match_kind: z.string(),
            level: AutonomyLevelSchema,
            require_visual_pass: z.boolean().optional(),
            require_repro_red_to_green: z.boolean().optional(),
            require_pre_walkthrough: z.boolean().optional(),
            blocked_paths: z.array(z.string()).default([]),
          }),
        )
        .default([]),
    })
    .default({}),
  storage: z
    .object({
      driver: z.enum(["sqlite", "temporal"]).default("sqlite"),
      sqlite_path: z.string().default(".agentic-os/state.sqlite"),
      artifacts_dir: z.string().default(".agentic-os/artifacts"),
    })
    .default({}),
});
export type AgenticConfig = z.infer<typeof AgenticConfigSchema>;
