export type CollaborationRole = "all" | "pm" | "designer" | "qa" | "rd";

export type NavSection =
  | "inbox"
  | "board"
  | "tasks"
  | "admission"
  | "walkthrough"
  | "qa"
  | "builds"
  | "replays"
  | "release"
  | "quality"
  | "knowledge"
  | "benefit"
  | "cycle"
  | "routing"
  | "governance"
  | "feedback"
  | "incidents"
  | "roi"
  | "diagnostics"
  | "settings";

export type PreReleaseStage =
  | "intake_clarify"
  | "design_contract"
  | "kmp_dev_cr"
  | "ui_walkthrough"
  | "qa_test_bugfix"
  | "integration_ready";

export interface ThreadComment {
  id: string;
  authorRole: "pm" | "designer" | "qa" | "rd" | "ai";
  authorName: string;
  content: string;
  timestamp: string;
  metaBadge?: string;
}

export interface RequirementUiIssueView {
  humanAssisted?: boolean;
  slotId?: string;
  issueId: string;
  reqId?: string;
  reqTitle?: string;
  platform: "android" | "ios" | "harmonyos";
  theme: "light" | "dark";
  fontScale: number;
  pinX: number;
  pinY: number;
  note: string;
  humanSummary: string;
  status: "open" | "ready_for_designer" | "accepted" | "escalated_l2";
  iterations: number;
  linkedRunId?: string;
  driverUsed?: string;
  visualScore?: number;
  unifiedDiff?: string;
  comments: ThreadComment[];
  createdAt: string;
}

export interface RequirementQaBugView {
  humanAssisted?: boolean;
  reportedOn?: { candidateId: string; buildId?: string; attemptId?: string };
  reproduction?: { testPatchSha256: string; methods: Array<{ method: string; red: string; green?: string }> };
  retest?: { attemptId: string; passed: boolean; missing: string[] };
  bugId: string;
  reqId?: string;
  reqTitle?: string;
  title: string;
  description: string;
  humanSummary: string;
  platform: "android" | "ios" | "harmonyos";
  severity: "P0" | "P1" | "P2";
  status: "open" | "ready_for_qa" | "closed" | "escalated_l2";
  iterations: number;
  reproTransition: "NONE" | "FAILED_TO_REPRO" | "STILL_RED" | "RED_TO_GREEN";
  linkedRunId?: string;
  driverUsed?: string;
  fallbackFrom?: string[];
  unifiedDiff?: string;
  escalationCommand?: string;
  comments: ThreadComment[];
  createdAt: string;
}

export type VerificationState = "NOT_RUN" | "SIMULATED" | "RUNNING" | "BLOCKED" | "FAILED" | "PASSED";
export interface TaskView {
  inputHash?: string;
  baseAttempt?: string;
  jobId: string;
  label: string;
  node: string;
  kind?: string;
  action?: string;
  revision: number;
  candidateId?: string;
  outputCandidate?: string;
  attempt: number;
  status: "queued" | "running" | "cancelling" | "cancelled" | "completed" | "failed" | "blocked" | "superseded";
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  heartbeatAt?: number;
  automatic?: boolean;
  runId?: string;
  executor: string;
  actor: string;
  owner: string;
  verifier: string;
  approver: string;
  error?: string;
  summary?: string;
}
export interface Member { id: string; role: string }
interface HistoricalShot { candidateId: string; attemptId: string; hash: string; buildId: string }
export interface NativeIntake {
  revision:number;
  hash:string;
  module?:string;
  enabled:boolean;
  running?:boolean;
  problem?:string;
  rules:Array<{id:string; source:string; text:string; condition?:string; expected?:string; examples?:string[]; covered:boolean}>;
  questions:Array<{owner:string; detail:string; ref?:string; suggestion?:string}>;
  summary?:{source:string;reference:string;published:number;independent:number;callers:number;callerSuites:number;constraint?:string};
  prepared?:{profile:string;file:string;regression:number;head:string;tree:string};
}
export interface RequirementView {
  liveStarted?: boolean;
  interventions?: { type: "review" | "handoff"; at: string; ref: string }[];
  nativeRepair?: { jobId:string; ids:string[] };
  nativeReviews?: Array<{
    role: string; platform: string; reviewer: string; note: string; at: string;
    revision: number; candidateId: string; attemptId: string; manifestHash: string; scope: string;
  }>;
  native?: {
    intake?: NativeIntake;
    delivery?: {
      stage: string; owner: string; detail: string; active: boolean; planHash?: string; shadow?: string;
      registration?: {module:string; requirement:string; platforms:string[]; revision:number};
      cases: Array<{ caseId: string; title: string }>;
    };
    crossPage?: boolean; scope?:string; signoffEnabled?:boolean; mode: "review" | "shadow" | "off"; promotion?: boolean; platformEnabled?: boolean; deviceMode?: "preflight" | "physical" };
  member?: Member;
  plan?: { owner: string; version: string; epic: string; due: string; priority: string; dependsOn: string[] };
  automation?: { state: "running" | "paused" | "cancelled"; template: string; driverMode: string; requestedBy: string };
  cockpit?: { tasks: TaskView[]; blocked?: string; role: string; pendingDependencies: string[] };
  revision: number;
  execution: VerificationState;
  detail: string;
  candidate?: {
    id: string;
    revision: number;
    simulated: boolean;
    needsReview: boolean;
    reviewedAt?: string;
    sourceHash: string;
    attemptId?: string;
    manifestHash?: string;
    comparison?: {
      previous?: { candidateId: string; attemptId: string };
      reason: string; rerun: string[]; proposed: string[]; missed: string[];
      tests: Array<{ method: string; before?: string; after?: string }>;
      visuals: Array<{ platform: string; slotId: string; delta: string; historic: string;
        previous?: HistoricalShot; accepted?: HistoricalShot }>;
    };
    origin?: "signed-ci" | "signed-jvm" | "diagnostic" | "untrusted" | "signed-rn";
    native?: { jobId: string; draft: string; receiptHash: string; reviewer: string };
    platformReview?: {
      round: { attemptId: string; issuedAt: string; reqId: string; revision: number; candidateId: string;
        manifestHash: string; sourceHash: string; tasks: Array<{ platform: string; buildTaskId: string;
        appId: string; channel: string; embedded?: { sha256: string } }> };
      receiptHash?: string; runner?: string; problem?: string;
      device?: { round: { deviceAttemptId: string; attemptId: string; buildReceiptHash: string; execution: { mode: "preflight" | "physical" };
        tasks: Array<{ platform: string; taskId: string; installedSha256: string }> };
        receiptHash?: string; problem?: string;
        evidence?: Array<{ platform: string; junit?: string; observation:
          { outcome: "blocked"; step: string; endedAt: string } |
          { outcome: "observed"; observedAt: string; osVersion: string; foreground: boolean;
            launchPid: number; finalPid: number; source: string; loadedBundleSha256: string }
        }> };
    };
    legacy?: boolean;
    runner?: string;
    regression?: {
      attemptId: string;
      complete: boolean;
      cases: Array<{
        caseId: string;
        matched: boolean;
        methods: Array<{ expected: string; reason?: string; execution?: { method: string; reportSha256: string; durationMs?: number } }>;
      }>;
    };
    checks: PlatformCheckView[];
  };
  createdAt?: string;
  updatedAt?: string;
  reqId: string;
  title: string;
  targetModule: string;
  platforms: string[];
  prdMarkdown: string;
  figmaUrl: string;
  figmaFrameName: string;
  currentStage: PreReleaseStage;
  clarifications: Array<{
    id: string;
    category: string;
    question: string;
    aiRecommendation: string;
    status: "pending" | "confirmed";
    answer?: string;
  }>;
  techDesign: {
    changeScope?: "tests" | "shared" | "standard";
    summary: string;
    mviStateFields: string[];
    mviIntents: string[];
    sharedFiles: string[];
    platformBridges: Record<string, string>;
    analyticsEvents: Array<{ name: string; trigger: string; params: string[] }>;
    subtasks: Array<{ id: string; title: string; target: string; status: string }>;
    goldenMatrix: Array<{
      slotId: string;
      platform: string;
      theme: string;
      fontScale: number;
      stateVariant: string;
      autoHealed: boolean;
      visualScore?: number;
    }>;
  } | null;
  codeReview: {
    linkedRunId: string;
    driverUsed: string;
    passed: boolean;
    antiHackPassed: boolean;
    kmpContractScore?: number;
    tier0GradlePassed: boolean;
    tier0DurationMs?: number;
    changedFiles: string[];
    unifiedDiff: string;
    comments: Array<{
      file: string;
      severity: string;
      rule: string;
      comment: string;
      autoFixed: boolean;
    }>;
  } | null;
  uiIssues: RequirementUiIssueView[];
  testCases: Array<{
    caseId: string;
    title: string;
    layer: string;
    platform: string;
    status: "pending" | "passed" | "failed" | "uncovered" | "blocked";
    lastRunMs?: number;
  }>;
  qaBugs: RequirementQaBugView[];
  readiness: {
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
  };
}

export interface RoleInboxItem {
  id: string;
  targetRole: "pm" | "designer" | "qa" | "rd";
  kind:
    | "clarification_needed"
    | "ui_verify_ready"
    | "bug_verify_ready"
    | "rd_l2_escalation"
    | "rd_ui_escalation" | "rd_pr_review" | "dev_needed" | "visual_review" | "qa_review";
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
  platform: "android" | "ios" | "harmonyos";
  format: "APK" | "IPA" | "HAP";
  reqId: string;
  reqTitle: string;
  sizeMb: number;
  sha256: string;
  channel: string;
  attemptId: string;
  createdAt: string;
}

export interface WorkspaceOverviewResponse {
  metrics: { total: number; ready: number; withoutRd: number; interventions: number };
  inbox: RoleInboxItem[];
  roleCounts: Record<"pm" | "designer" | "qa" | "rd", number>;
  allUiIssues: RequirementUiIssueView[];
  allQaBugs: RequirementQaBugView[];
  previewBuilds: PreviewBuildArtifact[];
}

export interface FlightEvent {
  timestamp: string;
  runId: string;
  stepId: string;
  driver: string;
  type: string;
  summary: string;
}

/** One append-only record from lifecycle_events (GET /api/events, SSE lifecycle_event). */
export interface ActivityEvent {
  seq: number;
  reqId: string;
  revision: number;
  at: string;
  actor: string;
  kind: string;
  detail: string;
  jobId?: string;
  candidateId?: string;
}

export interface ActivityStep { kind: string; detail: string; at: string }
export interface ActivityJob extends TaskView {
  req: string;
  title: string;
  steps: ActivityStep[];
}
export interface ActivitySnapshot {
  cursor: number;
  worker: { max: number; pollMs: number; lastTick: number };
  counts: { running: number; queued: number };
  running: ActivityJob[];
  queued: ActivityJob[];
}

export interface DoctorResponse {
  timestamp: string;
  cliDrivers: Array<{
    driverId: string;
    command: string;
    installed: boolean;
    version?: string;
    authMode: string;
    ready: boolean;
    note: string;
  }>;
  toolchains: Array<{
    name: string;
    category: string;
    installed: boolean;
    version?: string;
  }>;
}

export interface KmpContractsResponse {
  stackPack: string;
  report: {
    passed: boolean;
    overallScore: number;
    commonCodeRatio: number;
    targetsDetected: string[];
    checks: Array<{
      contractId: string;
      name: string;
      passed: boolean;
      score: number;
      details: string[];
    }>;
  };
  verificationPlan: Array<{
    tier: string;
    target: string;
    name: string;
    command: string;
    args: string[];
    estimatedSec: number;
  }>;
  designTokens: Record<string, Record<string, unknown>>;
  tier0Svg: string | null;
  figmaSpec: {
    source: string;
    frameName: string;
    widthPx: number;
    heightPx: number;
    designNotes: string[];
  };
}

export interface RoiResponse {
  metrics: {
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
  };
  pitfalls: Array<{
    pitfallId: string;
    moduleScope: string;
    platforms: string[];
    title: string;
    symptom: string;
    rootCauseRule: string;
    confidence: number;
    createdAt: string;
  }>;
}

export interface BenchmarkResponse {
  timestamp: string;
  mode: string;
  suiteSize: number;
  leaderboard: Array<{
    contestant: string;
    totalCases: number;
    passedCases: number;
    passRatePct: number;
    antiHackCompliancePct: number;
    avgDurationMs: number;
    estimatedAvgCostUsd: number;
  }>;
}

export interface Tier1DevicesResponse {
  android: { adbReady: boolean; devices: Array<{ deviceId: string; name: string; state: string }> };
  ios: { simctlReady: boolean; simulators: Array<{ deviceId: string; name: string; osVersion: string; state: string }> };
  harmonyos: { hvigorwReady: boolean; hdcReady: boolean; devices: Array<{ deviceId: string; name: string; state: string }> };
}

export interface ReleaseOverviewResponse {
  gateReport: {
    version: string;
    passed: boolean;
    blockersCount: number;
    findings: Array<{
      platform: string;
      gate: string;
      passed: boolean;
      severity: string;
      message: string;
    }>;
  };
  rollouts: Array<{
    rolloutId: string;
    version: string;
    platforms: string[];
    stagePct: number;
    status: string;
    activeFeatureFlags: Record<string, boolean>;
    actionsLog: Array<{ timestamp: string; autonomy: string; action: string; reason: string }>;
  }>;
  feedbackClusters: Array<{
    clusterId: string;
    theme: string;
    platforms: string[];
    ticketCount: number;
    avgRating: number;
    suggestedPriority: string;
    sampleQuotes: string[];
    proposedSpecTitle: string;
  }>;
}

export interface PlatformCheckView {
  build?: PreviewBuildArtifact;
  platform: string;
  status: VerificationState;
  detail: string;
  visualPassed?: boolean;
  blockers?: string[];
  artifactKind?: string;
  channel?: string;
  buildId?: string;
  artifactSha256?: string;
  qaReady?: boolean;
  packageVerified?: boolean;
  size?: number;
  smokePassed?: boolean;
  tests?: Array<{
    caseId: string;
    status: string;
    version: number;
    reason?: string;
    durationMs?: number;
    methods: Array<{ method: string; scope: string; execution?: { status: string; reportSha256: string } }>;
  }>;
  visuals?: Array<{
    slotId: string; stateVariant: string; theme: string; fontScale: number; screen: string; locale: string;
    deviceProfile: string; status: string; reason: string; actualSha256?: string; referenceSha256?: string; diffRatioPct?: number;
  }>;
}
