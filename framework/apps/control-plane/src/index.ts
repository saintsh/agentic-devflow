import { loadTeamCycle } from "./team-cycle.js";
import { WorkbenchIntegration, type IntegrationConfig } from "./workbench-integration.js";
import { workbenchRegistration, type WorkOrder } from "./workbench-registration.js";
import type { QualityHost } from "./revision-review.js";
import { installGovernance } from "./governance.js";
import { EnterpriseLogin } from "./enterprise-login.js";
import { EnterpriseDirectory } from "./enterprise-directory.js";
import { enterpriseReceipt, requireEnterprisePath, requireEnterpriseBody } from "./enterprise.js";
import { EngineeringLibrary } from "./engineering-library.js";
import { knowledgeForRequirement } from "./knowledge-context.js";
import { loadFeedbackView, loadIncidentView, loadQualityReport, localQualityRequest } from "./quality-replay.js";
import { loadDeliveryBenefit } from "./delivery-benefit.js";
import { canDownload, reviewFile, teamReview } from "./review-files.js";
import { matchesIncident, redact, replayOf } from "./inspector.js";
import { Scheduler } from "./scheduler.js";
import { NativePreflight } from "./native-preflight.js";
import { loadNativeProfile } from "./native-drafts.js";
import { FlowDrafts, readFlow } from "./native-flow.js";
import { loadRoutingReport, registerWithRouting } from "./model-routing.js";
import { readRelease } from "./native-registry.js";
import { buildModule } from "./release-build-input.js";
import { ReleaseService } from "./release-service.js";
import { authorize, identify, requireTeamDriver, teamConfig, type TeamConfig, type Identity } from "./team.js";
import { dispatchRequirement } from "./requirements.js";
import { handleDemoFigmaRequest, DEMO_FIGMA_TOKEN } from "./demo-figma.js";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, lstatSync, createReadStream } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import {
  MockCliDriver,
  runEnvironmentDoctor,
  type DriverRegistry,
} from "@client-agent-os/cli-drivers";
import { ContextMemoryStore } from "@client-agent-os/context-memory";
import {
  CliDriverIdSchema, DeviceTrustSchema, type DeviceTrust, VerificationProfileSchema, type VerificationProfile, ReplayTrustSchema, type ReplayTrust,
  PlatformTargetSchema,
  ReproBundleSchema,
  SpecInputSchema,
  loadAgenticConfig,
  type AgenticConfig,
  type CliDriverId,
  type EvidenceCard,
  type FlightRecorderEvent,
} from "@client-agent-os/core-types";
import {
  DeliveryError, isSharedChange, maxActiveTasks, nativeScope, publicTask, type Task,
  RequirementLifecycleStore,
  SqliteWorkflowStore,
  computeReleaseReadiness,
  runBug2VerifiedPRWorkflow,
  runMobileAgentBenchmark,
  runSpec2KmpFeatureWorkflow,
  runUIWalkthroughFixWorkflow,
} from "@client-agent-os/durable-engine";
import {
  createOrPreviewGitHubPr,
  fetchFigmaFrameSpec,
  fetchFigmaNodePng,
  renderEvidenceCardPrMarkdown,
} from "@client-agent-os/mcp-connectors";
import {
  CanaryRolloutController,
  clusterFeedbackToBacklog,
  correlateCrashToReproBundle,
  evaluateReleaseGates,
  type PlatformArtifactMetrics,
  type UserFeedbackItem,
} from "@client-agent-os/release-guardian";
import {
  KmpOhosStackPack,
  probeTier1Targets,
} from "@client-agent-os/stack-pack-kmp-ohos";
import {
  comparePngBuffers, digest, evidenceDirectory, sha256, reviewProjectReplay, reviewProjectChange, reviewPageReuse,
  loadCheckoutTokenRenderDefaults,
  renderCheckoutVisualPng,
  runCandidateCiVerification,
  type PixelDiffMetrics,
} from "@client-agent-os/verifier-engine";

export interface ControlPlaneOptions {
  productDesk?: import("./product-desk.js").ProductDesk;
  productReviews?: import("./product-review.js").ProductReviewBoard;
  port?: number;
  host?: string;
  configPath?: string;
  sqlitePath?: string;
  staticDir?: string;
  artifactsDir?: string;
  seedDemo?: boolean;
  exampleOnly?: boolean;
  ciPublicKey?: string;
  deviceTrust?: DeviceTrust;
  jvmPublicKey?: string;
  verificationProfiles?: VerificationProfile[];
  projectReplays?: ReplayTrust;
  team?: TeamConfig;
  approvedModules?: string[];
  nativeProfileFile?: string;
  businessOrder?: WorkOrder;
  integration?: IntegrationConfig;
  nativeFlowFile?: string;
  nativeIntakeRepo?: string;
  nativeFlowAuthorityFile?: string;
  nativeReleaseFile?: string;
  nativeAuthorityFile?: string;
  knowledgeFile?: string;
  deliveryBenefitFile?: string;
  teamCycleFile?: string;
  modelRoutingFile?: string;
  governanceFile?: string;
  enterpriseFile?: string;
  runtimeParentFile?: string;
  feedbackIntakeFile?: string;
  incidentRepairFile?: string;
  qualityReplayFile?: string;
  qualityReviewsFile?: string;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
  });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req: IncomingMessage, limit = Infinity): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) throw new DeliveryError("请求过大", 413);
    chunks.push(bytes);
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function buildSimulatedRegistry(mode: string): {
  registry?: DriverRegistry;
  overrideDriver?: CliDriverId;
} {
  if (mode === "mock-triad") {
    return {
      registry: {
        "gemini-cli": new MockCliDriver({ id: "gemini-cli" }),
        "claude-code": new MockCliDriver({ id: "claude-code" }),
        "codex-cli": new MockCliDriver({ id: "codex-cli" }),
      },
    };
  }
  if (mode === "mock") {
    return { overrideDriver: "mock" };
  }
  if (mode === "triad") {
    return {};
  }
  return { overrideDriver: CliDriverIdSchema.parse(mode) };
}

const DEMO_RELEASE_ARTIFACTS: PlatformArtifactMetrics[] = [
  {
    platform: "android",
    artifactFormat: "aab",
    baselineSizeMb: 28.4,
    candidateSizeMb: 29.1,
    baselineColdStartP90Ms: 820,
    coldStartP90Ms: 845,
    jankFrameRatioPct: 1.4,
    addedPermissions: [],
    addedSdks: ["kotlinx-serialization"],
    smokeTestPassed: true,
  },
  {
    platform: "ios",
    artifactFormat: "ipa",
    baselineSizeMb: 34.0,
    candidateSizeMb: 34.6,
    baselineColdStartP90Ms: 740,
    coldStartP90Ms: 755,
    jankFrameRatioPct: 0.9,
    addedPermissions: [],
    addedSdks: ["compose-multiplatform"],
    smokeTestPassed: true,
  },
  {
    platform: "harmonyos",
    artifactFormat: "hap",
    baselineSizeMb: 22.8,
    candidateSizeMb: 23.4,
    baselineColdStartP90Ms: 790,
    coldStartP90Ms: 815,
    jankFrameRatioPct: 1.2,
    addedPermissions: [],
    addedSdks: ["ktor-client"],
    smokeTestPassed: true,
  },
];

const DEMO_STORE_FEEDBACK: UserFeedbackItem[] = [
  {
    id: "rev-1",
    channel: "huawei_appgallery",
    platform: "harmonyos",
    appVersion: "2.4.0",
    rating: 2,
    text: "鸿蒙 Mate 70 开 1.3 倍大字体后，结算页商品标题被截断看不全且底部贴近手势条。",
  },
  {
    id: "rev-2",
    channel: "app_store",
    platform: "ios",
    appVersion: "2.4.0",
    rating: 2,
    text: "输入优惠券提交超时后再换一张券，页面还残留上次的错误提示。",
  },
  {
    id: "rev-3",
    channel: "google_play",
    platform: "android",
    appVersion: "2.4.0",
    rating: 1,
    text: "弱网下快速连点下单按钮偶发卡顿和重复弹窗。",
  },
  {
    id: "rev-4",
    channel: "support_ticket",
    platform: "harmonyos",
    appVersion: "2.4.0",
    rating: 2,
    text: "大额优惠券抵扣后总价展示刷新慢，希望增加明确折扣明细。",
  },
  {
    id: "rev-5",
    channel: "app_store",
    platform: "ios",
    appVersion: "2.4.0",
    rating: 3,
    text: "深色模式下卡片圆角和对比度跟设计规范略有差异。",
  },
];

export function createControlPlaneServer(options: ControlPlaneOptions = {}): {
  server: Server;
  qualityHost?: QualityHost;
  scheduler: Scheduler;
  store: SqliteWorkflowStore;
  memoryStore: ContextMemoryStore;
  canaryController: CanaryRolloutController;
  requirementStore: RequirementLifecycleStore;
  config: AgenticConfig;
} {
  const config = loadAgenticConfig(options.configPath);
  const team = teamConfig(options.team);
  const knowledgeFile = options.knowledgeFile ?? process.env.AOS_ENGINEERING_KNOWLEDGE;
  const knowledge = !team && knowledgeFile ? new EngineeringLibrary(resolve(knowledgeFile)) : undefined;
  const archive = options.modelRoutingFile ?? process.env.AOS_MODEL_ROUTING_FILE;
  const governanceFile = options.governanceFile ?? process.env.AOS_GOVERNANCE_FILE;
  const enterpriseFile = options.enterpriseFile ?? process.env.AOS_ENTERPRISE_FILE;
  const routing = team ? undefined : loadRoutingReport(archive);
  const cycle = team || enterpriseFile ? undefined : loadTeamCycle(options.teamCycleFile ?? process.env.AOS_TEAM_CYCLE_FILE);
  const benefit = team ? undefined : loadDeliveryBenefit(options.deliveryBenefitFile ?? process.env.AOS_DELIVERY_BENEFIT_FILE);
  const feedback = team ? undefined : loadFeedbackView(options.feedbackIntakeFile ?? process.env.AOS_FEEDBACK_INTAKE_FILE);
  const incidents = team ? undefined : loadIncidentView(options.incidentRepairFile ?? process.env.AOS_INCIDENT_REPAIR_FILE);
  const quality = team ? undefined : loadQualityReport(
    options.qualityReplayFile ?? process.env.AOS_QUALITY_REPLAY_FILE,
    options.qualityReviewsFile ?? process.env.AOS_QUALITY_REVIEWS_FILE
  );
  const dedicated = enterpriseFile && governanceFile ? resolve(governanceFile, "..", "enterprise") : undefined;
  const base = resolve(options.sqlitePath ?? (dedicated ? join(dedicated, "workbench.sqlite") : config.storage.sqlite_path));
  const root = resolve(options.artifactsDir ?? (dedicated ? join(dedicated, "evidence") : config.storage.artifacts_dir));
  const sqlitePath = team ? base + "." + team.space + ".sqlite" : base;
  const evidenceRoot = team ? join(root, "teams", team.space) : root;
  config.storage.sqlite_path = sqlitePath;
  config.storage.artifacts_dir = evidenceRoot;
  const replayTrust = ReplayTrustSchema.parse(options.projectReplays ?? (process.env.AOS_PROJECT_REPLAY_FILE
    ? JSON.parse(readFileSync(process.env.AOS_PROJECT_REPLAY_FILE, "utf8")) : []));
  const configuredFile = options.nativeProfileFile ?? process.env.AOS_NATIVE_PROFILE;
  const nativeFile = configuredFile ? resolve(configuredFile) : undefined;
  const releaseFile = options.nativeReleaseFile ?? process.env.AOS_NATIVE_RELEASE;
  if (releaseFile && (nativeFile || team)) throw new DeliveryError("多需求登记须使用独立本地工作台",403);
  const intakeRepo=options.nativeIntakeRepo ?? process.env.AOS_NATIVE_INTAKE_REPO;
  const loopback=["127.0.0.1","localhost","::1"].includes(options.host ?? "127.0.0.1");
  if(intakeRepo && (!loopback || team || enterpriseFile || governanceFile))
    throw new DeliveryError("原版预检仅限本机独立工作台",403);
  const flowFile = options.nativeFlowFile ?? process.env.AOS_NATIVE_FLOW;
  if (options.productReviews && !options.productDesk) throw new Error("协作面板需要开启产品工作台");
  if(options.productDesk && (!loopback || team || enterpriseFile || governanceFile || nativeFile || flowFile || releaseFile || intakeRepo))
    throw new DeliveryError("原始需求试点仅可在独立本机工作台使用",403);
  if (team && flowFile) throw new DeliveryError("跨模块草稿只允许本机研发执行", 403);
  if (
    (releaseFile || nativeFile || flowFile) &&
    !["127.0.0.1", "localhost", "::1"].includes(options.host ?? "127.0.0.1")
  )
    throw new DeliveryError("原生草稿只允许本机工作台", 403);
  const flow = flowFile
    ? { profile: readFlow(resolve(flowFile)), file: resolve(flowFile), objects: join(evidenceRoot, "flow-objects"),
        auth: options.nativeFlowAuthorityFile ?? process.env.AOS_NATIVE_FLOW_AUTHORITY }
    : undefined;
  const singleProfile = loadNativeProfile(nativeFile);
  if (enterpriseFile && (!flow?.profile.governance || !governanceFile || team || knowledge || !routing || nativeFile || releaseFile || flow.auth))
    throw new DeliveryError("企业授权需要完整的本机受管配置", 403);
  const runtimeParentFile = options.runtimeParentFile ?? process.env.AOS_RUNTIME_PARENT_FILE;
  if(runtimeParentFile && (!enterpriseFile || !flow || flow.profile.observations!=="jest-read-v7"))
    throw new DeliveryError("目标环境修复仅支持本机受管工作台及已登记运行环境",403);
  if (options.businessOrder && (!enterpriseFile || !flow || runtimeParentFile))
    throw new DeliveryError("自动登记仅供本机受管工作台使用",403);
  const registration = options.businessOrder ? workbenchRegistration(options.businessOrder,flow!.file) : undefined;
  if ((flow?.profile.units.some(u=>u.shared) || flow?.profile.published.cases.some((c) => c.method.startsWith("prevention "))) && !registration?.assertHistory)
    throw new DeliveryError("缺少受管历史缺陷契约",403);
  const registry = releaseFile ? readRelease(releaseFile) : undefined;
  const store = new SqliteWorkflowStore(sqlitePath);
  const memoryStore = new ContextMemoryStore(sqlitePath);
  const canaryController = new CanaryRolloutController(sqlitePath);
  const approvedModules = [...(options.approvedModules ?? process.env.AOS_APPROVED_MODULES?.split(",").map(s => s.trim()) ?? [])];
  if (singleProfile && !team) approvedModules.push(singleProfile.module);
  if (flow) approvedModules.push(flow.profile.module);
  if (registry) approvedModules.push(...registry.profiles.map(p=>p.profile.module));
  const jvmPublicKey = options.jvmPublicKey ?? process.env.AOS_JVM_PUBLIC_KEY;
  const deviceTrust = DeviceTrustSchema.optional().parse(options.deviceTrust ?? (process.env.AOS_DEVICE_TRUST_FILE ?
    JSON.parse(readFileSync(process.env.AOS_DEVICE_TRUST_FILE,"utf8")) : undefined));
  const profiles = VerificationProfileSchema.array().parse(options.verificationProfiles ??
    (process.env.AOS_VERIFICATION_PROFILES ? JSON.parse(readFileSync(process.env.AOS_VERIFICATION_PROFILES, "utf8")) : []));
  if (new Set(profiles.map(p => p.module)).size !== profiles.length) throw new Error("验收环境配置存在重复模块");
  const requirementStore = new RequirementLifecycleStore(sqlitePath, {
    artifactsDir: evidenceRoot, deviceTrust, ciPublicKey: options.ciPublicKey, jvmPublicKey, profiles,
    approvedModules, nativeFlowModule:flow?.profile.module,
  });
  if (!team && !enterpriseFile && !requirementStore.tasks.governance.enterpriseEnrolled() && options.seedDemo !== false) {
    requirementStore.seedCollaborativeWorkspaceIfEmpty(config.project.targets);
  }
  if (!team && !enterpriseFile && !requirementStore.tasks.governance.enterpriseEnrolled() && options.seedDemo !== false && canaryController.listRollouts(1).length === 0) {
    canaryController.startRollout({
      version: "v2.4.0-rc.1",
      platforms: config.project.targets,
    });
  }
  const repoRoot = resolve(config.project.repo_root);
  const staticDir = options.staticDir
    ? resolve(options.staticDir)
    : resolve(process.cwd(), "apps/web-workbench/dist");

  const tasks = requirementStore.tasks;
  const services = registerWithRouting(requirementStore, {
    team: !!team, knowledge,
    registry,
    flow,
    profile: singleProfile,
    file: nativeFile,
    auth: options.nativeAuthorityFile ?? process.env.AOS_NATIVE_AUTHORITY,
    hidden: [sqlitePath, evidenceRoot, ...(knowledge ? [knowledge.file] : []), ...(governanceFile ? [resolve(governanceFile)] : []),
      ...(enterpriseFile ? [resolve(enterpriseFile)] : [])],
  }, routing, runtimeParentFile, registration?.assertHistory,
    registration ? () => governance?.registeredBaseline() : undefined);
  const directory = enterpriseFile ? new EnterpriseDirectory(resolve(enterpriseFile), flow!.profile.repo) : undefined;
  const governance = installGovernance(requirementStore, flow?.profile, governanceFile, routing, archive, directory);
  const intake=loopback && !team && !directory && !governance
    ? new NativePreflight(requirementStore, intakeRepo, evidenceRoot, [
        sqlitePath, evidenceRoot, knowledge?.file, nativeFile, options.nativeAuthorityFile ?? process.env.AOS_NATIVE_AUTHORITY,
        flow?.file, flow?.auth, ...(registry?.hidden ?? []),
      ].filter((file): file is string => !!file).map(file => resolve(file))) : undefined;
  const buildProfile = profiles.find(p => p.module === buildModule);
  const buildKey = options.ciPublicKey ?? process.env.AOS_CI_PUBLIC_KEY;
  const releases = registry && new ReleaseService(requirementStore, registry,
    buildProfile && buildKey ? { profile: buildProfile, publicKey: buildKey, artifactsDir: evidenceRoot } : undefined, deviceTrust);
  const broadcastSse = (name: string, data: unknown) => scheduler.broadcast(name, data);
  function checkExample(body: Record<string, unknown>) {
    if (options.exampleOnly && (body.runLiveTier0Gradle ||
        !["mock", "mock-triad"].includes(String(body.driverMode ?? "mock-triad")))) {
      throw new DeliveryError("临时示例库只支持模拟驱动", 403);
    }
  }
  const action = (path: string, body: Record<string, unknown>) => {
    const mode = String(body.driverMode ?? "mock-triad");
    const mock = mode === "mock" || mode === "mock-triad";
    const runtime = () => {
      if (team) requireTeamDriver(config, mode);
      if (!mock && body.runLiveTier0Gradle !== true) {
        throw new DeliveryError("真实执行需要开启 JVM 验证，请检查引擎设置", 400);
      }
      return {
        config, store, memoryStore: mock ? undefined : memoryStore, ...buildSimulatedRegistry(mode),
        beforeAttempt: (runId: string, driver: CliDriverId) => tasks.beforeAttempt(runId, driver),
        beforeBuild: (patch: string) => tasks.beforeBuild(patch),
        runLiveTier0Gradle: !mock,
        simulatedDiffProvider: mock ? (step: string, driver: CliDriverId) => {
          if (step === "autonomous_bug_fix_loop" && body.simulateCheatingFallback && driver === "claude-code") {
            return "+++ b/demo/Example.kt\n+    try { submit() } catch (e: Exception) {}";
          }
          return "+++ b/demo/ExampleScreen.kt\n+    tokenRadius = DesignTokens.Radius.md,\n+    maxLines = 2, overflow = TextOverflow.Ellipsis";
        } : undefined,
        onEvent: (event: FlightRecorderEvent) => broadcastSse("flight_event", event),
      };
    };

    return dispatchRequirement(requirementStore, path, body, runtime, evidenceRoot, config.project.targets);
  };

  const diagnose = (reqId: string, body: Record<string, unknown>) => {
    // Validate candidate export eagerly so simulated/incomplete requirements fail fast with 409
    const manifest = requirementStore.exportCandidate(reqId);
    if (body.candidateId !== undefined && body.candidateId !== manifest.candidateId) throw new DeliveryError("候选已更新");
    const jvmOnly = !!tasks.current?.automatic || isSharedChange(requirementStore.getRequirement(reqId)!);
    const artifactsDir = evidenceRoot;
    const figmaFile =
      typeof body.figmaFile === "string" && body.figmaFile.trim()
        ? body.figmaFile.trim()
        : "figma-demo-kmp-checkout";
    const addr = server.address();
    const host = "127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 4310);
    const defaultDemoBase = `http://${host}/api/demo-figma`;
    const figmaBaseUrl =
      typeof body.figmaBaseUrl === "string" && body.figmaBaseUrl.trim()
        ? body.figmaBaseUrl.trim()
        : process.env.FIGMA_API_BASE_URL ?? defaultDemoBase;
    const figmaToken =
      typeof body.figmaToken === "string" && body.figmaToken.trim()
        ? body.figmaToken.trim()
        : process.env.FIGMA_ACCESS_TOKEN ?? DEMO_FIGMA_TOKEN;

    const runCiWork = async () => {
      broadcastSse("flight_event", {
        timestamp: new Date().toISOString(),
        runId: manifest.candidateId,
        stepId: "independent_ci_verify",
        driver: "system",
        type: "verifier",
        summary: jvmOnly ? "正在重建候选并核对 JVM 方法 · " + manifest.candidateId :
          `本地诊断 ${manifest.candidateId}（${manifest.platforms.join(" + ")} · Figma=${figmaFile}）`,
      });
      const attemptId = tasks.current?.jobId ?? randomUUID();
      const ciResult = await runCandidateCiVerification({
        manifest, attemptId, jvmOnly,
        repoRoot,
        artifactsDir,
        resolveReferencePng: async ({ platform, theme, fontScale, designTokensPath }) => {
          const defaults = loadCheckoutTokenRenderDefaults(designTokensPath);
          const scaleTag = fontScale >= 1.2 ? "1.3" : "1";
          const rendered = await fetchFigmaNodePng({
            fileKey: figmaFile,
            nodeId: `checkout:${platform}:${theme}:${scaleTag}`,
            apiBaseUrl: figmaBaseUrl,
            figmaAccessToken: figmaToken,
            fallbackRenderer: () =>
              renderCheckoutVisualPng({
                ...defaults,
                platform,
                theme,
                fontScale,
              }),
          });
          return { buffer: rendered.pngBuffer, source: rendered.source };
        },
      }).catch(error => {
        requirementStore.recordDiagnosticFailure(reqId, manifest.candidateId, attemptId);
        broadcastSse("workspace_changed", {});
        throw error;
      });
      const updated = requirementStore.recordDiagnostic(reqId, ciResult);
      broadcastSse("flight_event", {
        timestamp: new Date().toISOString(),
        runId: manifest.candidateId,
        stepId: "independent_ci_verify",
        driver: "system",
        type: ciResult.tier0.passed ? "final" : "error",
        summary: ciResult.tier0.passed ? "JVM 诊断完成，等待独立端侧验收" : "JVM 验证未通过，请检查原始报告",
      });
      return {
        ciResult: {
          candidateId: ciResult.candidateId,
          allPassed: ciResult.allPassed,
          attemptId: ciResult.attemptId,
          figmaFile,
          packagingModes: ciResult.packagingModes,
          reports: ciResult.reports,
          visualSlots: ciResult.visualSlots,
        },
        requirement: {
          ...updated,
          readiness: computeReleaseReadiness(updated),
        },
      };
    };
    return runCiWork();
  };

  const scheduler: Scheduler = new Scheduler(requirementStore, async (task: Task, signal) => {
    if (team) {
      const actor = team.members.find(m => m.id === task.actor);
      if (!actor) throw new DeliveryError("委托人已失去执行权限", 403);
      const target = requirementStore.getRequirement(task.reqId);
      if (!target || !approvedModules.includes(target.targetModule)) throw new DeliveryError("模块执行授权已变化", 403);
      if (task.attempt === 1) authorize(actor, "POST", "/api/requirements/" + task.reqId + "/" + task.action);
      else if (actor.role !== "rd") throw new DeliveryError("仅研发可核对后重试", 403);
    }
    if (task.body.nativeSpec) return services.forJob(task).drafts.execute(task, signal);
    const body = { ...task.body, revision: task.revision, candidateId: task.candidateId };
    if (task.node === "ci-verify") return diagnose(task.reqId, body);
    const result = await action("/" + task.reqId + "/" + task.action, body);
    if (result.card) broadcastSse("run_completed", { runId: result.card.runId });
    return result;
  });

  const integration = options.integration && loopback && directory && flow && governance ?
    new WorkbenchIntegration({...options.integration,hidden:[...(options.integration.hidden??[]),resolve(enterpriseFile!),sqlitePath,evidenceRoot]},directory,flow.profile.repo,governance.module) : undefined;
  if(options.integration && !integration)throw new DeliveryError("合版仅允许在本地企业工作台执行",403);
  const login = directory?.login ? new EnterpriseLogin(directory) : undefined;
  const server = createServer(async (req, res) => {
    try {
      // Local browser clients must use the same service as the workbench.
      // Non-browser clients (including the CLI) normally send no Origin.
      const host = req.headers.host ?? "";
      const sameOrigin = req.headers.origin === undefined || req.headers.origin === "http://" + host ||
        (!loopback && req.headers.origin === "https://" + host);
      if ((loopback && !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)) ||
          !sameOrigin ||
          req.headers["sec-fetch-site"] === "cross-site") {
        return sendJson(res, 403, { error: "Open the workbench at the address printed by the server." });
      }
      const url = new URL(req.url ?? "/", "http://localhost");
      if (options.exampleOnly && req.method === "POST" &&
          !/^\/api\/(?:requirements(?:\/[^/]+(?:\/.*)?)?|runs\/(?:spec|ui-fix|bug-fix)|release\/canary\/(?:start|step|approve))$/.test(url.pathname)) {
        return sendJson(res, 403, { error: "临时示例库不接受外部执行请求" });
      }
      if (options.productDesk && url.pathname.startsWith("/api/")) {
        res.setHeader("Cache-Control","no-store");
        const reviews = options.productReviews;
        const decision = !!reviews && url.pathname === "/api/product-reviews";
        if ((!decision && url.pathname !== "/api/product-delivery") || !localQualityRequest(req) || url.search)
          throw new DeliveryError("只允许本机原始需求工作台访问",403);
        if (req.method === "GET" && !decision) {
          const view = reviews
            ? await reviews.respond(options.productDesk, req.headers.authorization, "view")
            : options.productDesk.view();
          return sendJson(res,200,view);
        }
        if (req.method!=="POST" || req.headers.origin!=="http://"+req.headers.host ||
          req.headers["content-type"]?.split(";")[0]!=="application/json") throw new DeliveryError("仅允许同源提交",403);
        const raw=await readJsonBody(req,24000).catch(()=>{throw new DeliveryError("请求格式错误",400)});
        if (reviews) {
          const view = await reviews.respond(options.productDesk, req.headers.authorization, decision ? "review" : "register", raw);
          return sendJson(res, decision ? 200 : 202, view);
        }
        return sendJson(res,202,options.productDesk.submit(raw));
      }
      if (directory && url.pathname.startsWith("/api/")) {
        res.setHeader("Cache-Control", "no-store");
        if (url.pathname === "/api/session" && req.method === "GET" && localQualityRequest(req))
          return sendJson(res, 200, { enterprise: true, ...(login ? { sso: true } : {}) });
        const module = governance!.module;
        if (login && req.method === "POST" && ["/api/login/start", "/api/login/finish"].includes(url.pathname)) {
          if (!localQualityRequest(req) || url.search || req.headers.origin !== "http://" + req.headers.host ||
              req.headers["content-type"]?.split(";")[0] !== "application/json")
            throw new DeliveryError("仅允许本机同源登录", 403);
          const body = await readJsonBody(req, 16384).catch(() => { throw new DeliveryError("登录请求格式错误", 400); });
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new DeliveryError("登录请求格式错误", 400);
          return sendJson(res, 200, await login.handle(module, req.headers.origin, url.pathname.slice(11), body));
        }
        await directory.request(module, req.headers.authorization, async (user) => {
          requireEnterprisePath(req, url, requirementStore, module);
          if (url.pathname !== "/api/identity" || req.method === "GET") registration?.assertHistory?.();
          if (url.pathname === "/api/identity")
            return sendJson(res, 200, req.method === "GET" ? {
              ...(integration && (user.role==="rd" || user.role==="owner") ? {integration:true}:{}),
              ...(registration && user.role === "requester" ? {registration:registration.card} : {}),
              ...directory.overview(module), ...(tasks.nativeParentReceipt ? {repairReceipt:tasks.nativeParentReceipt} : {}), ...(governance!.budgetStudy ? { budgetStudy: governance!.budgetStudy } : {})
            } :
              directory.control(module, await readJsonBody(req)));
          if (url.pathname === "/api/integration") {
            if (!integration) throw new DeliveryError("尚未登记集成成员",403);
            return sendJson(res,200,req.method==="GET" ? integration.view() : integration.launch(await readJsonBody(req,256)));
          }
          if (url.pathname === "/api/registration") {
            if (!registration) throw new DeliveryError("模块未启用自动登记",403);
            const body=await readJsonBody(req,1024);
            const requirement=tasks.as(user.id,()=>registration.register(requirementStore,directory,body));
            return sendJson(res,200,{requirement});
          }
          if (registration && req.method==="POST" && url.pathname==="/api/requirements")
            throw new DeliveryError("请使用已核准的业务契约",403);
          const receipt = url.pathname.match(/^\/api\/requirements\/([\w-]+)\/(receipt|handoff|quality)$/);
          if (receipt) {
            const command = receipt[2] === "handoff" ? await readJsonBody(req, 2048) : undefined;
            const quality = receipt[2] === "quality" ? await readJsonBody(req,2048) : undefined;
            const value = tasks.as(user.id, () => enterpriseReceipt(requirementStore, module, receipt[1]!, directory, command, quality));
            return sendJson(res, 200, value);
          }
          if (user.role === "designer" || user.role === "qa") {
            if (req.method !== "GET" || url.pathname !== "/api/requirements")
              throw new DeliveryError("该角色仅能读取本模块需求和签收交接材料", 403);
            const requirements = requirementStore.listRequirements(-1)
              .filter(r => r.targetModule === module)
              .map(({ reqId, revision, title, prdMarkdown, targetModule, platforms, techDesign }) =>
                ({ reqId, revision, title, prdMarkdown, targetModule, platforms, techDesign: !!techDesign }));
            return sendJson(res, 200, { requirements });
          }
          await tasks.as(user.id, () => handle(req, res, url));
        });
        return;
      }
      if (url.pathname === "/api/engineering-knowledge" || url.pathname.startsWith("/api/engineering-knowledge/")) {
        res.setHeader("Cache-Control", "no-store");
        if (!knowledge) return sendJson(res, 404, { error: "未启用工程知识" });
        if (!localQualityRequest(req)) return sendJson(res, 403, { error: "仅限本机同源读取" });
        if (url.search) return sendJson(res, 400, { error: "不接受查询参数" });
        try {
          if (req.method === "GET" && url.pathname === "/api/engineering-knowledge") return sendJson(res, 200, knowledge.view());
          const match = /^\/api\/engineering-knowledge\/requirements\/([a-zA-Z0-9_-]+)$/.exec(url.pathname);
          if (req.method === "GET" && match) {
            const record = requirementStore.getRequirement(match[1]!);
            if (!record?.targetModule.startsWith("reference/")) return sendJson(res, 404, { error: "无匹配的 Reference 需求" });
            return sendJson(res, 200, knowledgeForRequirement(knowledge, record, services.forModule(record.targetModule).profile));
          }
          if (req.method === "POST" && url.pathname === "/api/engineering-knowledge/search") {
            if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "") ||
                !(Number(req.headers["content-length"]) <= 16_384)) return sendJson(res, 400, { error: "查询格式不符" });
            const body = await readJsonBody(req);
            if (Object.keys(body).length !== 1 || typeof body.text !== "string" || !body.text.trim() || body.text.length > 4096)
              return sendJson(res, 400, { error: "仅接受查询文字" });
            return sendJson(res, 200, knowledge.lookup({ text: body.text }));
          }
          return sendJson(res, 405, { error: "不支持此操作" });
        } catch { return sendJson(res, 409, { error: "知识校验失败或查询无效" }); }
      }
      if (["/api/team-cycle", "/api/quality-replay", "/api/incident-repairs", "/api/feedback-intake", "/api/delivery-benefit", "/api/model-routing"].includes(url.pathname)) {
        const report = url.pathname === "/api/team-cycle" ? cycle : url.pathname === "/api/model-routing" ? routing :
          url.pathname === "/api/delivery-benefit" ? benefit :
          url.pathname === "/api/feedback-intake" ? feedback :
          url.pathname === "/api/quality-replay" ? quality : incidents;
        res.setHeader("Cache-Control", "no-store");
        if (!report) return sendJson(res, 404, { error: "未启用本地回放" });
        if (!localQualityRequest(req)) return sendJson(res, 403, { error: "仅限本机同源读取" });
        if (req.method !== "GET") return sendJson(res, 405, { error: "仅支持只读回放" });
        if (url.search) return sendJson(res, 400, { error: "不支持选择归档" });
        return sendJson(res, 200, report);
      }
      if(url.pathname.startsWith("/api/native-intake/")){
        res.setHeader("Cache-Control","no-store");
        if(!intake || !localQualityRequest(req))throw new DeliveryError("仅限本机同源需求分析",403);
        if(req.method!=="POST" || url.search || !/^application\/json\b/i.test(req.headers["content-type"]??""))
          throw new DeliveryError("仅支持本机 JSON 请求",400);
        const body=await readJsonBody(req,100_000);
        if(url.pathname==="/api/native-intake/preview") return sendJson(res,200,intake.preview(body));
        const selected=/^\/api\/native-intake\/([\w-]+)\/prepare$/.exec(url.pathname);
        if(!selected)throw new DeliveryError("未知的预检请求",404);
        const result=await intake.run(selected[1]!,body);
        sendJson(res,200,result);
        broadcastSse("workspace_changed",{});
        return;
      }
      const member = team && identify(req, team);
      if ((services.modules.size || url.pathname.endsWith("/native-delivery") || (releases && url.pathname.startsWith("/api/releases")) || /\/(platform|device)-(round|review)$/.test(url.pathname)) && /^\/api\/(?:requirements|jobs|events|releases)(?:\/|$)/.test(url.pathname)) {
        res.setHeader("Cache-Control", "no-store");
        if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(req.headers.host ?? "") ||
            (req.headers.origin && req.headers.origin !== "http://" + req.headers.host) ||
            req.headers["sec-fetch-site"] === "cross-site" ||
            (req.method === "POST" && !/^application\/json\b/i.test(req.headers["content-type"] ?? "")))
          throw new DeliveryError("原生执行只接受同源 JSON 请求", 403);
      }
      if (member) {
        res.setHeader("Cache-Control", "no-store");
        authorize(member, req.method, url.pathname);
      }
      await tasks.as(member?.id ?? "local", () => handle(req, res, url, member));
    } catch (err) {
      if (team && err instanceof DeliveryError && err.status === 401)
        res.setHeader("WWW-Authenticate", 'Basic realm="ClientAgentOS", charset="UTF-8"');
      sendJson(res, err instanceof DeliveryError ? err.status : err instanceof SyntaxError || (err instanceof Error && err.name === "ZodError") ? 400 : 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL, member?: Identity) {
      const pathname = url.pathname;
      const permission = pathname.match(/^\/api\/requirements\/([\w-]+)\/governance$/);
      if (permission) {
        res.setHeader("Cache-Control", "no-store");
        if (!governance) throw new DeliveryError("未启用自主权限治理", 404);
        if (!localQualityRequest(req) || member || url.search) throw new DeliveryError("只允许本机同源操作", 403);
        if (req.method !== "GET" && req.method !== "POST") throw new DeliveryError("不支持该操作", 405);
        const input = req.method === "POST" ? await readJsonBody(req) : undefined;
        return sendJson(res, 200, governance.handle(permission[1]!, input, req.headers.authorization));
      }
      if (req.method === "GET" && pathname === "/api/session") {
        const local = localQualityRequest(req);
        sendJson(res, 200, {
          member, space: team?.space, team: !!team, releases: !!releases && !team,
          ...(quality && local ? { qualityReplay: true } : {}),
          ...(knowledge && local ? { engineeringKnowledge: true } : {}),
          ...(governance && local ? { governanceModule: governance.module } : {}),
          ...(routing && local ? { modelRouting: true } : {}),
          ...(cycle && local ? { teamCycle: true } : {}),
          ...(benefit && local ? { deliveryBenefit: true } : {}),
          ...(feedback && local ? { feedbackIntake: true } : {}),
          ...(incidents && local ? { incidentRepairs: true } : {}),
          projectReplays: replayTrust.length,
        });
        return;
      }

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname === "/api/project-replays" || pathname.startsWith("/api/project-replays/")) {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
        res.setHeader("X-Content-Type-Options", "nosniff");
        if (req.method !== "GET" || req.headers["sec-fetch-site"] === "cross-site" ||
            req.headers.origin && !["http://" + req.headers.host, "https://" + req.headers.host].includes(req.headers.origin))
          throw new DeliveryError("工程回放仅供同源只读访问", 403);
        if (pathname === "/api/project-replays") {
          sendJson(res, 200, { runs: replayTrust.map(t => t.run),
            labels: Object.fromEntries(replayTrust.filter(t => t.label).map(t => [t.run, t.label])) });
          return;
        }
        const match = /^\/api\/project-replays\/([a-f0-9-]+)(?:\/([a-f0-9]{64})\.png)?$/.exec(pathname);
        const entry = replayTrust.find(t => t.run === match?.[1]);
        if (!entry || !match) throw new DeliveryError("未配置该回放", 404);
        if (entry.kind === "reuse") {
          if (match[2]) throw new DeliveryError("复用评测不含图片", 404);
          let reuse;
          try { reuse = reviewPageReuse(evidenceRoot, entry.run, entry.publicKey); }
          catch { throw new DeliveryError("复用评测不可用，请检查签名、清单及逐项报告", 409); }
          sendJson(res, 200, reuse);
          return;
        }
        if (entry.developerKey) {
          if (match[2]) throw new DeliveryError("工程变更没有回放图片", 404);
          let change;
          try { change = reviewProjectChange(evidenceRoot, entry.run, entry.developerKey, entry.publicKey, entry.auditorKey); }
          catch { throw new DeliveryError("工程证据无效，请检查各阶段公钥、签名和测试文件", 409); }
          sendJson(res, 200, member && member.role !== "rd" ? teamReview(change) : change);
          return;
        }
        let verified;
        try { verified = reviewProjectReplay(evidenceRoot, entry.run, entry.publicKey); }
        catch { throw new DeliveryError("工程证据缺失或验签失败，请复核本轮文件和公钥", 409); }
        if (match[2]) {
          if (match[2] !== verified.review.receipt.profile.design.sha256) throw new DeliveryError("设计摘要不匹配", 404);
          res.writeHead(200, { "Content-Type": "image/png" });
          res.end(verified.image);
        } else sendJson(res, 200, verified.review);
        return;
      }

      if (handleDemoFigmaRequest(req, res, url, repoRoot)) {
        return;
      }

      if (req.method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          version: "0.1.0-alpha.0",
          sqlitePath,
          repoRoot,
          targets: config.project.targets,
          preset: config.execution.preset,
          roleRouting: config.execution.role_routing,
          fallbackChain: config.execution.fallback_chain,
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/workspace/overview") {
        const rawRole = url.searchParams.get("role") ?? "all";
        const role = (["all", "pm", "designer", "qa", "rd"].includes(rawRole)
          ? rawRole
          : "all") as "all" | "pm" | "designer" | "qa" | "rd";
        const overview = requirementStore.buildWorkspaceOverview(role);
        if (!canDownload(member)) overview.previewBuilds = [];
        sendJson(res, 200, overview);
        return;
      }

      if (pathname==="/api/releases" || pathname.startsWith("/api/releases/")) {
        if (!releases || member) throw new DeliveryError("本机未启用版本集成",403);
        if (req.method==="GET") {
          const file = releases.download(pathname);
          if (file) {
            res.writeHead(200, {
              "Content-Type": "application/octet-stream", "Content-Length": file.bytes.length,
              "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin",
              "Content-Disposition": 'attachment; filename="' + file.filename + '"',
            });
            res.end(file.bytes);
            return;
          }
          sendJson(res,200,releases.read(pathname));
        } else if (req.method==="POST") {
          const result = releases.write(pathname,await readJsonBody(req));
          sendJson(res,200,result);
          scheduler.pump();
          broadcastSse("workspace_changed",{});
        } else throw new DeliveryError("不支持的操作",405);
        return;
      }

      if (req.method === "GET" && pathname === "/api/requirements") {
        const intakeView = intake && localQualityRequest(req) ? intake.listing() : undefined;
        const items = requirementStore.listRequirements(-1).filter(r => !directory || r.targetModule === governance!.module).map((r) => {
          const {profile:nativeProfile,authority}=services.forModule(r.targetModule);
          const delivery=!team && r.targetModule.startsWith("reference/") ? requirementStore.delivery.view(r) : undefined;
          return ({
          ...r, cockpit: requirementStore.cockpit(r),
          native: r.targetModule.startsWith("reference/") ? {
            mode: nativeProfile?.module === r.targetModule && !team ? nativeProfile.mode : "off",
            delivery, intake: delivery?.registration ? intakeView?.(r) : undefined,
            crossPage: nativeProfile?.version === "reference.flow.v1",
            scope:r.candidate?.native?nativeScope(r):undefined, signoffEnabled:authority?.signoffEnabled??false,
            deviceMode: deviceTrust ? "physical" : "preflight",
            promotion: !!authority && nativeProfile?.module === r.targetModule,
            platformEnabled: !!authority && nativeProfile?.module === r.targetModule &&
              !!(options.ciPublicKey ?? process.env.AOS_CI_PUBLIC_KEY) && profiles.filter(p => p.module === r.targetModule).length === 1,
          } : undefined,
          readiness: computeReleaseReadiness(r),
        })});
        const nativeModules = team ? [] : [...services.modules.keys()];
        sendJson(res, 200, { requirements: items, member, space: team?.space, nativeModule:nativeModules[0], nativeModules, nativeIntake: !!intakeView, releases:!!releases });
        return;
      }

      const platform = pathname.match(/^\/api\/requirements\/([\w-]+)\/(platform|device)-(round|review)$/);
      if (platform) {
        if (member || !["127.0.0.1","localhost","::1"].includes(options.host ?? "127.0.0.1"))
          throw new DeliveryError("端侧轮次目前只在本机启用", 403);
        const id = platform[1]!;
        if (req.method === "POST") {
          const input = await readJsonBody(req);
          if (platform[2] === "device") {
            if (platform[3] === "round") requirementStore.openDeviceRound(id,input);
            else requirementStore.reviewDeviceRound(id,input);
          } else if (platform[3] === "round") requirementStore.openPlatformRound(id, input);
          else requirementStore.reviewPlatformRound(id, input);
          broadcastSse("workspace_changed", {});
        } else if (req.method !== "GET" || platform[3] !== "round") throw new DeliveryError("不支持的操作", 405);
        const r = requirementStore.getRequirement(id);
        if (!r?.candidate) throw new DeliveryError("当前没有正式候选");
        const rc = r.candidate, state = rc.platformReview;
        sendJson(res, 200, { reqId: id, revision: r.revision, candidateId: rc.id, manifestHash: rc.manifestHash,
          codeAttemptId: rc.attemptId, ...state, roundHash: state && digest(state.round),
          checks: rc.checks, readiness: computeReleaseReadiness(r) });
        return;
      }

      const archived = pathname.match(/^\/api\/requirements\/([\w-]+)\/history\/([\w-]+)\/manifest$/);
      if (req.method === "GET" && archived) {
        sendJson(res, 200, requirementStore.archivedManifest(archived[1]!, archived[2]!));
        return;
      }

      const history = pathname.match(/^\/api\/requirements\/([\w-]+)\/history$/);
      if (req.method === "GET" && history) {
        sendJson(res, 200, { events: requirementStore.acceptanceHistory(history[1]!) });
        return;
      }

      if (req.method === "GET" && reviewFile(pathname, res, requirementStore, evidenceRoot, member)) return;

      const draft = pathname.match(/^\/api\/requirements\/([\w-]+)\/verification-draft$/);
      if (req.method === "GET" && draft) {
        sendJson(res, 200, requirementStore.verificationDraft(draft[1]!));
        return;
      }

      const proof = pathname.match(/^\/api\/requirements\/([\w-]+)\/proof\/([\w-]+)\/([a-f0-9]{64})\.(png|xml)$/);
      if (req.method === "GET" && proof) {
        const rc = requirementStore.getRequirement(proof[1]!)?.candidate;
        const hash = proof[3]!;
        const xml = proof[4] === "xml";
        const available = xml ? !team && (rc?.origin === "diagnostic" || rc?.origin === "signed-jvm") && rc.regression && rc.regression.attemptId === proof[2] &&
          rc.regression.cases.some(c => c.methods.some(m => m.execution?.reportSha256 === hash)) :
          rc?.origin === "signed-ci" && rc.checks.some(c => c.visuals?.some(v => v.actualSha256 === hash || v.referenceSha256 === hash));
        if (!rc || rc.attemptId !== proof[2] || !available) throw new DeliveryError("未找到本轮证据", 404);
        const path = join(evidenceDirectory(evidenceRoot, rc.id, rc.attemptId!), hash + "." + proof[4]);
        const info = lstatSync(path, { throwIfNoEntry: false });
        if (!info?.isFile() || info.size > 32 * 1024 * 1024) throw new DeliveryError("证据不可用", 404);
        const bytes = readFileSync(path);
        if (sha256(bytes) !== hash) throw new DeliveryError("证据已变化，请重新核验");
        if (xml) res.setHeader("Content-Disposition", 'attachment; filename="' + hash + '.xml"');
        res.writeHead(200, { "Content-Type": xml ? "application/octet-stream" : "image/png", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
        res.end(bytes);
        return;
      }

      const manifest = pathname.match(/^\/api\/requirements\/([\w-]+)\/candidate$/);
      if (req.method === "GET" && manifest) {
        sendJson(res, 200, requirementStore.deliveryManifest(manifest[1]!));
        return;
      }

      const visualMetrics = pathname.match(/^\/api\/requirements\/([\w-]+)\/visual\/([\w-]+)\/metrics$/);
      if (req.method === "GET" && visualMetrics) {
        const record = requirementStore.getRequirement(visualMetrics[1]!);
        const dir = resolve(evidenceRoot, "verification", visualMetrics[2]!,
          ...(record?.candidate?.attemptId ? ["runs", record.candidate.attemptId] : []));
        if (!record?.candidate || record.candidate.simulated || record.candidate.id !== visualMetrics[2] ||
            !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
          sendJson(res, 200, { candidateId: visualMetrics[2], slots: {} });
          return;
        }
        const savedPath = join(dir, "visual-diff.json");
        if (lstatSync(savedPath, { throwIfNoEntry: false })?.isFile()) {
          sendJson(res, 200, JSON.parse(readFileSync(savedPath, "utf-8")));
          return;
        }
        const slots: Record<string, PixelDiffMetrics & { hasDiffPng: boolean }> = {};
        for (const p of record.platforms) {
          for (const theme of ["light", "dark"] as const) {
            for (const scale of ["1", "1.3"] as const) {
              const slotKey = `${p}-${theme}-${scale}`;
              const refPath = join(dir, `${slotKey}-reference.png`);
              const actPath = join(dir, `${slotKey}-actual.png`);
              if (lstatSync(refPath, { throwIfNoEntry: false })?.isFile() &&
                  lstatSync(actPath, { throwIfNoEntry: false })?.isFile()) {
                try {
                  const diff = comparePngBuffers(readFileSync(refPath), readFileSync(actPath));
                  const { diffPngBuffer: _ignored, ...metrics } = diff;
                  slots[slotKey] = { ...metrics, hasDiffPng: true };
                } catch {
                  // Ignore malformed image files
                }
              }
            }
          }
        }
        sendJson(res, 200, { candidateId: visualMetrics[2], slots });
        return;
      }

      const shot = pathname.match(/^\/api\/requirements\/([\w-]+)\/visual\/([\w-]+)\/((android|ios|harmonyos)-(light|dark)-(1|1\.3)-(reference|actual|diff)\.png)$/);
      if (req.method === "GET" && shot) {
        const record = requirementStore.getRequirement(shot[1]!);
        const dir = resolve(evidenceRoot, "verification", shot[2]!,
          ...(record?.candidate?.attemptId ? ["runs", record.candidate.attemptId] : []));
        const file = join(dir, shot[3]!);
        const kind = shot[7]!;
        if (!record?.candidate || record.candidate.simulated || record.candidate.id !== shot[2] ||
            !record.platforms.some(p => p === shot[4]) || !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
          sendJson(res, 404, { error: "截图尚未生成" });
          return;
        }
        if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
          res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
          createReadStream(file).on("error", () => res.destroy()).pipe(res);
          return;
        }
        if (kind === "diff") {
          const slotPrefix = `${shot[4]}-${shot[5]}-${shot[6]}`;
          const refPath = join(dir, `${slotPrefix}-reference.png`);
          const actPath = join(dir, `${slotPrefix}-actual.png`);
          if (lstatSync(refPath, { throwIfNoEntry: false })?.isFile() &&
              lstatSync(actPath, { throwIfNoEntry: false })?.isFile()) {
            const diff = comparePngBuffers(readFileSync(refPath), readFileSync(actPath));
            res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
            res.end(diff.diffPngBuffer);
            return;
          }
        }
        sendJson(res, 404, { error: "截图尚未生成" });
        return;
      }

      if (req.method === "GET" && pathname === "/api/inspector/triage") {
        sendJson(res, 200, { incidents: requirementStore.pendingIncidents() });
        return;
      }
      if (req.method === "POST" && pathname === "/api/inspector/ingest") {
        const body = await readJsonBody(req);
        const rawBundle =
          body.bundle && typeof body.bundle === "object" ? body.bundle : body;
        const bundle = ReproBundleSchema.parse(rawBundle);

        const requestedReqId =
          typeof body.reqId === "string" && body.reqId.trim()
            ? body.reqId.trim()
            : typeof bundle.stateSnapshot?.reqId === "string" && bundle.stateSnapshot.reqId.trim()
              ? bundle.stateSnapshot.reqId.trim()
              : undefined;

        const targetReq = requestedReqId ? requirementStore.getRequirement(requestedReqId) : null;
        const standaloneDemo = !requestedReqId && !requirementStore.listRequirements(1).length &&
          (!body.driverMode || String(body.driverMode).startsWith("mock")) &&
          !bundle.stateSnapshot.candidateId && !bundle.stateSnapshot.buildId;
        if (!standaloneDemo && !matchesIncident(targetReq, bundle)) {
          sendJson(res, 202, { routedTo: "triage", incident: requirementStore.triageIncident(bundle) });
          return;
        }
        if (targetReq?.candidate && !targetReq.candidate.simulated) {
          const rc = targetReq.candidate;
          const automation = targetReq.automation;
          if (!automation || automation.state !== "running" || automation.driverMode !== body.driverMode ||
              !approvedModules.includes(targetReq.targetModule) || body.runLiveTier0Gradle !== true ||
              tasks.blocker(targetReq) || !/^[\w-]{1,100}$/.test(bundle.bundleId))
            throw new DeliveryError("需要明确的执行授权、现场编号与当前需求的驱动配置", 403);
          const ui = bundle.kind === "ui_walkthrough";
          const job = tasks.submit(targetReq.reqId, ui ? "ui-issues" : "qa/bugs", {
            requestId: "inspector-" + sha256(bundle.bundleId), revision: targetReq.revision, candidateId: rc.id,
            attemptId: rc.attemptId, driverMode: automation.driverMode, runLiveTier0Gradle: true,
            platform: bundle.platform, theme: bundle.theme, fontScale: bundle.fontScale, replay: replayOf(bundle),
            title: redact(bundle.title), description: redact(bundle.description), severity: bundle.crashTrace ? "P0" : "P1",
            note: redact(bundle.title + " " + bundle.description), slotId: bundle.stateSnapshot.slotId,
            pinX: Number(bundle.stateSnapshot.pinX ?? 50), pinY: Number(bundle.stateSnapshot.pinY ?? 50),
          });
          scheduler.pump();
          sendJson(res, 202, { routedTo: "repair", ...publicTask(job) });
          return;
        }

        const defaultMode = targetReq?.candidate
          ? targetReq.candidate.simulated
            ? "mock-triad"
            : "triad"
          : "mock-triad";
        const mode = String(body.driverMode ?? defaultMode);
        const mock = mode === "mock" || mode === "mock-triad";

        if (!mock && body.runLiveTier0Gradle !== true) {
          throw new DeliveryError("真实执行需要开启 JVM 验证，请传入 runLiveTier0Gradle: true", 400);
        }

        const runtimeCtx = {
          config,
          store,
          memoryStore: mock ? undefined : memoryStore,
          ...buildSimulatedRegistry(mode),
          runLiveTier0Gradle: !mock,
          simulatedDiffProvider: mock
            ? () =>
                bundle.kind === "ui_walkthrough"
                  ? "+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutScreen.kt\n+    tokenRadius = DesignTokens.Radius.md,\n+    maxLines = 2, overflow = TextOverflow.Ellipsis"
                  : "+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt\n+    discountCents = intent.discountCents.coerceAtLeast(0L),\n+    errorMessage = null,"
            : undefined,
          onEvent: (event: FlightRecorderEvent) => broadcastSse("flight_event", event),
        };

        const deviceTag = `[${bundle.deviceModel} · ${bundle.osVersion} · ${bundle.route}]`;
        const nodeTag = bundle.uiNodeRef?.testTag
          ? ` (testTag=${bundle.uiNodeRef.testTag})`
          : "";
        const enrichedDetail = `${deviceTag}${nodeTag} ${bundle.description}${
          bundle.crashTrace ? `\n\nStackTrace:\n${bundle.crashTrace}` : ""
        }`;

        if (targetReq && targetReq.candidate) {
          try {
            const payload = await requirementStore.once(
              body.requestId,
              ["/api/inspector/ingest", targetReq.reqId, bundle.bundleId, mode],
              async () => {
                if (bundle.kind === "ui_walkthrough") {
                  const pinX = Number(bundle.stateSnapshot?.pinX ?? 50);
                  const pinY = Number(bundle.stateSnapshot?.pinY ?? 50);
                  const out = await requirementStore.submitAndAutoFixUiIssue(
                    targetReq.reqId,
                    {
                      platform: bundle.platform,
                      theme: bundle.theme,
                      fontScale: bundle.fontScale,
                      pinX: Number.isFinite(pinX) ? pinX : 50,
                      pinY: Number.isFinite(pinY) ? pinY : 50,
                      note: `${bundle.title} — ${enrichedDetail}`,
                    },
                    runtimeCtx,
                  );
                  return {
                    routedTo: "requirement_ui_issue" as const,
                    reqId: targetReq.reqId,
                    bundleId: bundle.bundleId,
                    issue: out.issue,
                    card: out.card,
                    requirement: {
                      ...out.requirement,
                      readiness: computeReleaseReadiness(out.requirement),
                    },
                  };
                }
                const severity: "P0" | "P1" | "P2" = bundle.crashTrace ? "P0" : "P1";
                const out = await requirementStore.submitAndAutoFixQaBug(
                  targetReq.reqId,
                  {
                    platform: bundle.platform,
                    title: bundle.title,
                    description: enrichedDetail,
                    severity,
                  },
                  runtimeCtx,
                );
                return {
                  routedTo: "requirement_qa_bug" as const,
                  reqId: targetReq.reqId,
                  bundleId: bundle.bundleId,
                  bug: out.bug,
                  card: out.card,
                  requirement: {
                    ...out.requirement,
                    readiness: computeReleaseReadiness(out.requirement),
                  },
                };
              },
            );
            if (payload.card) broadcastSse("run_completed", { runId: payload.card.runId });
            sendJson(res, 200, payload);
          } finally {
            broadcastSse("workspace_changed", {});
          }
          return;
        }

        // Standalone ReproBundle execution when no matching requirement candidate exists
        const card =
          bundle.kind === "ui_walkthrough"
            ? await runUIWalkthroughFixWorkflow(bundle, runtimeCtx)
            : await runBug2VerifiedPRWorkflow(bundle, runtimeCtx);
        broadcastSse("run_completed", { runId: card.runId, card });
        sendJson(res, 200, {
          routedTo: "standalone_workflow",
          bundleId: bundle.bundleId,
          card,
          prMarkdown: renderEvidenceCardPrMarkdown(card),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/events") {
        const reqId = url.searchParams.get("reqId") ?? undefined;
        const tailParam = url.searchParams.get("tail");
        if (tailParam !== null) {
          const tail = Number(tailParam);
          if (!Number.isSafeInteger(tail) || tail < 1 || tail > 500) throw new DeliveryError("事件数量无效", 400);
          const beforeParam = url.searchParams.get("before");
          const before = beforeParam === null ? undefined : Number(beforeParam);
          if (before !== undefined && (!Number.isSafeInteger(before) || before < 0)) throw new DeliveryError("事件游标无效", 400);
          const page = tasks.recent(tail + 1, before, reqId);
          const hasMore = page.length > tail;
          const events = hasMore ? page.slice(1) : page;
          sendJson(res, 200, {
            events, oldest: events[0]?.seq ?? null, hasMore,
            cursor: events.at(-1)?.seq ?? before ?? tasks.cursor,
          });
          return;
        }
        const after = Number(url.searchParams.get("after") ?? 0);
        if (!Number.isSafeInteger(after) || after < 0) throw new DeliveryError("事件游标无效", 400);
        const events = tasks.events(after, reqId);
        sendJson(res, 200, { events, cursor: events.at(-1)?.seq ?? after });
        return;
      }

      if (req.method === "GET" && pathname === "/api/activity") {
        const active = tasks.active();
        const titles = new Map(requirementStore.listRequirements(-1).map(r => [r.reqId, r.title]));
        const recent = tasks.recent(400);
        const describe = (j: Task) => ({
          ...publicTask(j), title: titles.get(j.reqId) ?? "",
          steps: recent.filter(e => e.jobId === j.jobId && e.kind.startsWith("native_") &&
            e.kind !== "native_delegated" && e.kind !== "native_stopped")
            .map(e => ({ kind: e.kind, detail: e.detail, at: e.at })),
        });
        const running = active.filter(j => j.status !== "queued").map(describe);
        const queued = active.filter(j => j.status === "queued")
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(describe);
        sendJson(res, 200, {
          cursor: tasks.cursor,
          worker: { max: maxActiveTasks, pollMs: 500, lastTick: scheduler.lastTick },
          counts: { running: running.length, queued: queued.length },
          running, queued,
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/jobs") {
        if (url.searchParams.get("pending") === "native-rebuild") {
          const module = url.searchParams.get("module") ?? "";
          const { profile, authority } = services.forModule(module);
          if (team || !profile || !authority) throw new DeliveryError("需登记本机独立复建身份", 403);
          const keyId = url.searchParams.get("keyId") ?? "";
          if (!/^[a-f0-9]{64}$/.test(keyId)) throw new DeliveryError("请选择验证器公钥", 400);
          return sendJson(res, 200, { jobId: requirementStore.promotions.nextDelegated(module, digest(profile), keyId) ?? null });
        }
        const reqId = url.searchParams.get("reqId") ?? undefined;
        const jobs = url.searchParams.get("pending") === "verify" ? tasks.pendingVerification() : tasks.list(reqId);
        sendJson(res, 200, { jobs: jobs.map(publicTask) });
        return;
      }

      const rnAction = pathname.match(/^\/api\/jobs\/([\w-]+)\/(rebuild|claim-rebuild|fail-rebuild|code-receipt|approve)$/);
      if (rnAction) {
        const {authority}=services.forJob(tasks.get(rnAction[1]!));
        if (!authority) throw new DeliveryError("未配置独立验证器及研发审批身份", 403);
        const id = rnAction[1]!, action = rnAction[2]!;
        if (req.method === "GET" && action === "rebuild") {
          sendJson(res, 200, { ticket: requirementStore.promotions.latest(id)?.ticket });
          return;
        }
        if (req.method !== "POST") throw new DeliveryError("不支持的操作", 405);
        const result = authority.dispatch(id, action, await readJsonBody(req), req.headers.authorization);
        sendJson(res, 200, result);
        scheduler.pump();
        return;
      }
      const proposals = pathname.match(/^\/api\/jobs\/([\w-]+)\/proposals$/);
      if (req.method === "GET" && proposals) {
        res.setHeader("Cache-Control", "no-store");
        const job = tasks.get(proposals[1]!);
        const {drafts,authority}=services.forJob(job);
        const approved = !directory || !tasks.nativeTarget || (job.status === "completed" &&
          enterpriseReceipt(requirementStore, governance!.module, job.reqId).verified === true);
        const view = drafts.view(job, approved && (!member || member.role === "rd"));
        const r = requirementStore.getRequirement(job.reqId);
        const promotable = !(drafts instanceof FlowDrafts) || (job.automatic && r && requirementStore.delivery.current(r));
        sendJson(res, 200, { ...view, promotion: promotable && view.outcome?.status === "review" ? authority?.view(job) : undefined });
        return;
      }
      const jobMatch = pathname.match(/^\/api\/jobs\/([\w-]+)$/);
      if (req.method === "GET" && jobMatch) {
        const job = tasks.get(jobMatch[1]!);
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, 200, {
          ...publicTask(job), result: tasks.result(job.jobId), receipt: tasks.receipt(job.jobId),
          nativeReceipt: tasks.nativeDeliveryReceipt(job),
        });
        return;
      }

      const control = pathname.match(/^\/api\/jobs\/([\w-]+)\/(claim|heartbeat|receipt|stopped|cancel|retry)$/);
      if (req.method === "POST" && control) {
        const id = control[1]!;
        const op = control[2]!;
        const body = await readJsonBody(req);
        const j = tasks.get(id);
        if (op === "claim") {
          const scope = j.action === "verify-shared" ? "shared" : "platform";
          if ((body.scope ?? "platform") !== scope) throw new DeliveryError("执行器范围与当前验收任务不同");
          if (scope === "shared" ? !jvmPublicKey : !options.ciPublicKey && !process.env.AOS_CI_PUBLIC_KEY)
            throw new DeliveryError("未配置独立 CI 公钥");
          if (j.node !== "verify") throw new DeliveryError("该任务不是独立验收");
          const manifest = requirementStore.exportCandidate(j.reqId);
          if (manifest.manifestHash !== j.body.manifestHash) throw new DeliveryError("清单已发生变化");
          const claimed = tasks.claimVerification(id);
          sendJson(res, 200, { attemptId: id, scope, lease: claimed.lease, leaseUntil: claimed.leaseUntil, manifest });
        } else if (op === "cancel" || op === "retry") {
          const job = op === "cancel" ? tasks.cancel(id) : tasks.retry(id, body.reconciled === true);
          sendJson(res, 200, publicTask(job));
        } else {
          if (j.node !== "verify" || j.executor !== tasks.actor || !j.lease || body.lease !== j.lease)
            throw new DeliveryError("需要当前独立验收租约", 403);
          if (op === "receipt") sendJson(res, 200, requirementStore.receiveVerification(id, j.lease, evidenceRoot));
          else if (op === "stopped") {
            tasks.settle(j, undefined, new Error("独立执行器报告中断"));
            sendJson(res, 200, publicTask(tasks.get(id)));
          } else sendJson(res, 200, { active: tasks.heartbeat(id, j.lease), status: j.status });
        }
        scheduler.pump();
        return;
      }

      const prMatch = pathname.match(/^\/api\/requirements\/([\w-]+)\/pr$/);
      if (req.method === "POST" && prMatch) {
        const reqId = prMatch[1]!;
        const body = await readJsonBody(req);
        const manifest = requirementStore.exportCandidate(reqId);
        const rec = requirementStore.getRequirement(reqId)!;
        const card = rec.candidate?.runId ? store.getEvidenceCard(rec.candidate.runId) : null;
        if (!card || card.simulated) {
          throw new DeliveryError("需要经真实验证的 Evidence Card 才能生成 PR", 409);
        }
        const owner = String(body.owner ?? process.env.GITHUB_OWNER ?? "client-agent-os");
        const repo = String(body.repo ?? process.env.GITHUB_REPO ?? config.project.name);
        const headBranch = String(
          body.headBranch ?? `aos/${manifest.candidateId.toLowerCase()}`,
        );
        const baseBranch = String(body.baseBranch ?? "main");
        const scope = [manifest.manifestHash, owner, repo, headBranch, baseBranch];
        const idempotencyKey = process.env.GITHUB_TOKEN ? "pr-" + sha256(JSON.stringify(scope)) : undefined;
        const result = await requirementStore.once(idempotencyKey, scope, () => createOrPreviewGitHubPr(card, {
          owner,
          repo,
          headBranch,
          baseBranch,
          title:
            typeof body.title === "string" && body.title.trim()
              ? body.title.trim()
              : `[ClientAgentOS] ${rec.title} (${manifest.candidateId})`,
        }));
        sendJson(res, 200, { candidateId: manifest.candidateId, ...result });
        return;
      }

      const ciVerifyMatch = pathname.match(/^\/api\/requirements\/([\w-]+)\/ci-verify$/);
      if (req.method === "POST" && /^\/api\/requirements(?:\/|$)/.test(pathname)) {
        const body = await readJsonBody(req);
        checkExample(body);
        if (body.replay !== undefined) throw new DeliveryError("现场包只能从 Inspector 提交", 400);
        const path = pathname.slice("/api/requirements".length);
        const [id, ...rest] = path.split("/").filter(Boolean);
        const op = rest.join("/");
        if (directory) requireEnterpriseBody(directory, flow!.profile, op, body);
        const jobAction = /^(dev|ci-verify|qa\/bugs|ui-issues|(?:ui-issues|qa\/bugs)\/[\w-]+\/(?:reject|rd-resolve))$/.test(op);
        const base = id && requirementStore.getRequirement(id);
        const native = base && base.targetModule.startsWith("reference/");
        const {drafts,profile:nativeProfile,authority}=services.forModule(base ? base.targetModule : undefined);
        if (!id && body.matchNative === true) {
          if (team || !services.modules.size || body.targetModule || body.figmaUrl || body.figmaFrameName ||
              body.platforms || typeof body.title !== "string" || typeof body.prdMarkdown !== "string")
            throw new DeliveryError("自动匹配仅接受本机已登记的标题和需求原文", 400);
          const text = body.prdMarkdown.trim();
          const key = digest([body.title.trim(), text, [text]]);
          const matches = [...services.modules.values()].filter(m => m.profile.requirement === key);
          if (matches.length !== 1) throw new DeliveryError(matches.length
            ? "原文匹配多个模块，请指定目标模块" : "未匹配到已登记的原文，请选择模块创建草案并核对验收规则");
          body.targetModule = matches[0]!.profile.module;
        }
        if (!id && typeof body.targetModule === "string" && body.targetModule.trim().startsWith("reference/"))
          body.platforms ??= ["android", "ios"];
        if (op === "native-delivery") {
          if (!id || !native || member || (body.command !== "stop" && (!authority || nativeProfile?.mode !== "review")))
            throw new DeliveryError("自动交付仅开放给已登记的本机审查模块", 403);
          const {revision, planHash, command, requestId} = body;
          if (typeof revision !== "number" || typeof planHash !== "string" || !/^[a-f0-9]{64}$/.test(planHash) ||
              (command !== "start" && command !== "stop") || !requestId ||
              Object.keys(body).some(k => !["revision","command","planHash","requestId"].includes(k)))
            throw new DeliveryError("请选择当前版本及服务端生成的交付计划", 400);
          const result = await requirementStore.once(requestId, [tasks.actor,pathname,body], async () => {
            const requirement = requirementStore.delivery[command](id, revision, planHash);
            return {requirement: {...requirement, readiness:computeReleaseReadiness(requirement)}};
          });
          sendJson(res, 200, result);
          scheduler.pump();
          return;
        }
        if (op==="native-repairs" || op==="native-signoff") {
          if (!id || !native || member || !authority || !base.candidate?.native || nativeProfile?.mode!=="review")
            throw new DeliveryError("原生修复和签收仅开放给已授权的本机正式候选",403);
          if (op==="native-repairs" && nativeProfile.version === "reference.flow.v1")
            throw new DeliveryError("跨模块反馈需修订需求并重新验收");
          if (op==="native-signoff") {
            sendJson(res,200,authority.signoff(id,body,req.headers.authorization));
          } else {
            drafts.spec(base);
            const job=tasks.submit(id,op,body);
            sendJson(res,202,{accepted:true,...publicTask(job)});
            scheduler.pump();
          }
          broadcastSse("workspace_changed",{});
          return;
        }
        if (native) {
          if (body.autoAdvance || body.autoDevelop || (jobAction && op !== "dev"))
            throw new DeliveryError("原生草稿不允许自动转入正式交付或修复");
          if (op === "dev" || (op === "automation" && body.command === "start")) {
            const allowed = ["driverMode", "requestId", "async", "revision", ...(op === "automation" ? ["command", "template"] : [])];
            if (body.driverMode !== "native-codex" || body.revision !== base.revision ||
                Object.keys(body).some(k => !allowed.includes(k)))
              throw new DeliveryError("只接受当前版本的原生草稿请求，执行策略由服务端决定", 400);
            drafts.spec(base);
          }
        } else if (body.driverMode === "native-codex") throw new DeliveryError("模块未登记原生执行", 403);
        if (member) {
          if (id && (!base || body.revision !== base.revision)) throw new DeliveryError("请提供当前需求版本");
          if (base && op.startsWith("clarifications/")) {
            const question = base.clarifications.find(c => c.id === rest[1]);
            if ((question?.category === "figma_token") !== (member.role === "designer"))
              throw new DeliveryError("请由对应负责人确认", 403);
          }
          if (base && op === "clarify" && base.clarifications.some(c => c.category === "figma_token" &&
              (c.status !== "confirmed" || (body.answers && Object.hasOwn(body.answers, c.id) &&
                (body.answers as Record<string, unknown>)[c.id] !== c.answer))))
            throw new DeliveryError("设计问题需要设计师单独确认", 403);
          if (body.autoAdvance || body.autoDevelop) throw new DeliveryError("请由研发在驾驶舱委托任务", 403);
          if (jobAction || (op === "automation" && body.command === "start")) {
            requireTeamDriver(config, String(body.driverMode ?? ""));
            if (body.runLiveTier0Gradle !== true) throw new DeliveryError("必须启用 JVM 验证", 400);
          }
          if (jobAction && base && !approvedModules.includes(base.targetModule))
            throw new DeliveryError("目标模块未获团队执行授权", 403);
          if (jobAction && base && member.role !== "rd" &&
              (base.automation?.state !== "running" || base.automation.driverMode !== body.driverMode ||
                tasks.blocker(base)))
            throw new DeliveryError("请先由研发确认当前版本的自动执行权限和阻塞项", 403);
          if (base && base.candidate && jobAction && body.candidateId !== base.candidate.id)
            throw new DeliveryError("请提供本轮父候选");
        }
        if (id && jobAction && (native || body.async === true || member || (base && base.automation))) {
          if (ciVerifyMatch) {
            requirementStore.exportCandidate(id);
            if (body.figmaToken || body.figmaBaseUrl) throw new DeliveryError("后台诊断仅使用服务端凭据与地址", 400);
          }
          const job = tasks.submit(id, op, body);
          scheduler.pump();
          sendJson(res, 202, { accepted: true, ...publicTask(tasks.get(job.jobId)) });
          return;
        }
        if (ciVerifyMatch) {
          sendJson(res, 200, await diagnose(ciVerifyMatch[1]!, body));
          broadcastSse("workspace_changed", {});
          return;
        }
        const payload = await requirementStore.once(body.requestId, [tasks.actor, pathname, body], () => action(path, body));
        if (payload.card) broadcastSse("run_completed", { runId: payload.card.runId });
        if (id && native && op === "automation" && body.command === "resume") requirementStore.delivery.advance(id);
        sendJson(res, 200, payload);
        scheduler.pump();
        return;
      }

      if (req.method === "GET" && pathname === "/api/doctor") {
        const report = await runEnvironmentDoctor(config);
        sendJson(res, 200, report);
        return;
      }

      if (req.method === "GET" && pathname === "/api/devices") {
        const report = await probeTier1Targets();
        sendJson(res, 200, report);
        return;
      }

      if (req.method === "POST" && pathname === "/api/devices/capture") {
        const body = await readJsonBody(req);
        const platform = PlatformTargetSchema.parse(body.platform ?? "ios");
        const outDir = resolve(options.artifactsDir ?? config.storage.artifacts_dir, "simulator-captures");
        mkdirSync(outDir, { recursive: true });
        const outFile = join(outDir, `${platform}-live.png`);

        if (platform === "ios") {
          const script = join(repoRoot, "platforms/ios/run-ios-simulator.sh");
          const appBundle = join(outDir, "ShowcaseCheckout.app");
          if (!existsSync(script)) throw new DeliveryError("未找到 iOS 模拟器启动脚本", 404);
          const { stdout, stderr } = await execFileAsync("bash", [script, appBundle, outFile], {
            cwd: repoRoot,
            timeout: 120_000,
            maxBuffer: 10 * 1024 * 1024,
          });
          const captured = existsSync(outFile);
          sendJson(res, 200, {
            ok: captured,
            platform,
            screenshotUrl: captured ? `/api/devices/screenshot/ios.png?t=${Date.now()}` : null,
            outputTail: `${stdout}\n${stderr}`.trim().split(/\r?\n/).slice(-8).join("\n"),
          });
          return;
        }

        if (platform === "android") {
          const script = join(repoRoot, "platforms/android/run-android-emulator.sh");
          if (!existsSync(script)) throw new DeliveryError("未找到 Android 模拟器启动脚本", 404);
          const { stdout, stderr } = await execFileAsync("bash", [script, outFile], {
            cwd: repoRoot,
            timeout: 120_000,
            maxBuffer: 10 * 1024 * 1024,
          });
          const captured = existsSync(outFile);
          sendJson(res, 200, {
            ok: captured,
            platform,
            screenshotUrl: captured ? `/api/devices/screenshot/android.png?t=${Date.now()}` : null,
            outputTail: `${stdout}\n${stderr}`.trim().split(/\r?\n/).slice(-8).join("\n"),
          });
          return;
        }

        throw new DeliveryError("当前仅开启 Android 与 iOS 模拟器真机截屏", 400);
      }

      const simShot = pathname.match(/^\/api\/devices\/screenshot\/(android|ios)\.png$/);
      if (req.method === "GET" && simShot) {
        const file = resolve(
          options.artifactsDir ?? config.storage.artifacts_dir,
          "simulator-captures",
          `${simShot[1]}-live.png`,
        );
        if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
          sendJson(res, 404, { error: "尚未采集该端真机截图" });
          return;
        }
        res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
        createReadStream(file).on("error", () => res.destroy()).pipe(res);
        return;
      }

      if (req.method === "GET" && pathname === "/api/roi") {
        const allCards = store
          .listRuns(200)
          .map((r) => store.getEvidenceCard(r.runId))
          .filter((c): c is EvidenceCard => c?.simulated === false);
        const metrics = memoryStore.computeRoiMetrics(allCards);
        const pitfalls = memoryStore.listPitfalls(undefined, 25);
        const graph = memoryStore.listGraph(40);
        sendJson(res, 200, { metrics, pitfalls, graph });
        return;
      }

      if (req.method === "POST" && pathname === "/api/memory/distill") {
        const body = await readJsonBody(req);
        const runId = String(body.runId ?? "");
        const card = store.getEvidenceCard(runId);
        if (!card || card.simulated !== false || !card.candidatePatch || !card.tier0Verification?.passed ||
            !card.tier0Verification.executed || typeof body.moduleScope !== "string" || !body.moduleScope ||
            !Array.isArray(body.platforms) || !body.platforms.length || typeof body.bugTitle !== "string" ||
            typeof body.failedAgentSummary !== "string" || body.humanMergedDiff !== card.candidatePatch) {
          throw new DeliveryError("需要提供经验证的真实运行记录和对应代码差异", 400);
        }
        const entry = memoryStore.distillHumanFix({
          runId, moduleScope: body.moduleScope, platforms: body.platforms.map(p => PlatformTargetSchema.parse(p)),
          bugTitle: body.bugTitle, failedAgentSummary: body.failedAgentSummary, humanMergedDiff: card.candidatePatch,
        });
        sendJson(res, 200, { entry });
        return;
      }

      if (req.method === "POST" && pathname === "/api/benchmark") {
        const report = await runMobileAgentBenchmark({
          config,
          mode: "offline-deterministic",
        });
        sendJson(res, 200, report);
        return;
      }

      if (releases && pathname.startsWith("/api/release/")) {
        throw new DeliveryError("已启用版本发布守卫，演示灰度与模拟指标已关闭", 403);
      }
      if (req.method === "GET" && pathname === "/api/release/overview") {
        const rollouts = canaryController.listRollouts(10);
        const latestVersion = rollouts[0]?.version ?? "v2.4.0-rc.1";
        const gateReport = evaluateReleaseGates(latestVersion, DEMO_RELEASE_ARTIFACTS);
        const feedbackClusters = feedback ? [] : clusterFeedbackToBacklog(DEMO_STORE_FEEDBACK);
        sendJson(res, 200, {
          gateReport,
          rollouts,
          feedbackClusters,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/release/canary/start") {
        const body = await readJsonBody(req);
        const version = String(
          body.version ?? `v2.4.${Math.floor(Date.now() / 1000) % 100}-rc.1`,
        );
        const rollout = canaryController.startRollout({
          version,
          platforms: ["android", "ios", "harmonyos"],
        });
        sendJson(res, 200, { rollout });
        return;
      }

      if (req.method === "POST" && pathname === "/api/release/canary/step") {
        const body = await readJsonBody(req);
        const rolloutId = String(body.rolloutId ?? "");
        const mode = String(body.mode ?? "healthy");

        if (mode === "p0_crash_spike") {
          const outcome = canaryController.evaluateTelemetryAndAct(rolloutId, {
            crashFreeRatePct: 98.12,
            anrRatePct: 0.72,
            oomRatePct: 0.14,
            coldStartP90Ms: 920,
            offendingFeatureFlag: "checkout_coupon_stacking",
          });

          const crashAnalysis = correlateCrashToReproBundle({
            alertId: `p0-${Date.now().toString().slice(-4)}`,
            source: "bugly",
            severity: "P0",
            platform: "harmonyos",
            appVersion: outcome.record.version,
            osVersion: "HarmonyOS NEXT 5.0",
            deviceModel: "HUAWEI Mate 70 Pro",
            exceptionType: "IllegalStateException",
            message: "Coupon discount state race during concurrent SubmitOrder",
            stackTrace:
              "at com.showcase.checkout.CheckoutReducer.reduce(CheckoutContract.kt:44)\nat com.showcase.platform.PlatformBridge.ohos(PlatformBridge.ohos.kt:8)",
            affectedUsers: 1482,
            crashCount: 3910,
            featureFlagHint: "checkout_coupon_stacking",
            breadcrumbs: ["ApplyCoupon", "SubmitOrder", "SubmitOrder"],
          });

          const { registry } = buildSimulatedRegistry("mock-triad");
          const hotfixCard = await runBug2VerifiedPRWorkflow(
            crashAnalysis.reproBundle,
            {
              config,
              store,
              memoryStore,
              registry,
              simulatedDiffProvider: () =>
                `+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt\n+    if (state.isSubmitting) return state\n+    errorMessage = null,`,
              onEvent: (ev) => broadcastSse("flight_event", ev),
            },
          );
          broadcastSse("run_completed", { runId: hotfixCard.runId, card: hotfixCard });

          sendJson(res, 200, {
            ...outcome,
            crashAnalysis,
            hotfixCard,
          });
          return;
        }

        const outcome = canaryController.evaluateTelemetryAndAct(rolloutId, {
          crashFreeRatePct: 99.94,
          anrRatePct: 0.08,
          oomRatePct: 0.04,
          coldStartP90Ms: 830,
        });
        sendJson(res, 200, outcome);
        return;
      }

      if (req.method === "POST" && pathname === "/api/release/canary/approve") {
        const body = await readJsonBody(req);
        const rollout = canaryController.approveFullProductionExposure(
          String(body.rolloutId ?? ""),
          String(body.approver ?? "Release Manager (L2)"),
        );
        sendJson(res, 200, { rollout });
        return;
      }

      if (req.method === "GET" && pathname === "/api/kmp/contracts") {
        const pack = new KmpOhosStackPack();
        const report = pack.validateContracts(repoRoot);
        const plan = pack.planVerification(config.project.targets);
        const tokensFile = join(repoRoot, "design-tokens.json");
        const tokens = existsSync(tokensFile)
          ? JSON.parse(readFileSync(tokensFile, "utf-8"))
          : {};
        const svgPath = join(
          repoRoot,
          "shared/build/reports/tier0-snapshots/checkout-summary-light-1x.svg",
        );
        const tier0Svg = existsSync(svgPath) ? readFileSync(svgPath, "utf-8") : null;
        const figmaSpec = await fetchFigmaFrameSpec({
          fileKey: "figma-demo-kmp-checkout",
          nodeId: "104:882",
          localTokensPath: tokensFile,
        });
        sendJson(res, 200, {
          stackPack: pack.displayName,
          report,
          verificationPlan: plan,
          designTokens: tokens,
          tier0Svg,
          figmaSpec,
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/fixtures") {
        const readFixture = (name: string) => {
          const p = join(repoRoot, "fixtures", name);
          return existsSync(p) ? JSON.parse(readFileSync(p, "utf-8")) : null;
        };
        sendJson(res, 200, {
          spec: readFixture("checkout-prd-figma.json"),
          uiFix: readFixture("ui-walkthrough-issue.json"),
          bugFix: readFixture("bug-repro-bundle.json"),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/events/stream") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
        const since = Number(req.headers["last-event-id"] ?? url.searchParams.get("after") ?? NaN);
        scheduler.connect(res, Number.isSafeInteger(since) && since >= 0 ? since : undefined);
        return;
      }

      if (req.method === "GET" && pathname === "/api/runs") {
        const runs = store.listRuns(40).map((r) => {
          const card = store.getEvidenceCard(r.runId);
          const eventsCount = store.listEvents(r.runId).length;
          return {
            ...r,
            autonomyLevel: card?.autonomyLevel ?? "L2",
            decision: card?.decision ?? "RUNNING",
            driverUsed: card?.driverUsed ?? null,
            reproTransition: card?.reproTransition ?? "NONE",
            summary: card?.summary ?? "",
            eventsCount,
          };
        });
        sendJson(res, 200, { runs });
        return;
      }

      const runDetailMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
      if (req.method === "GET" && runDetailMatch) {
        const runId = decodeURIComponent(runDetailMatch[1]!);
        const run = store.getRun(runId);
        if (!run) {
          sendJson(res, 404, { error: `Run not found: ${runId}` });
          return;
        }
        const steps = store.listSteps(runId);
        const events = store.listEvents(runId);
        const card = store.getEvidenceCard(runId);
        sendJson(res, 200, {
          run: { ...run, input: JSON.parse(run.inputJson) },
          steps,
          events,
          card,
          prMarkdown: card ? renderEvidenceCardPrMarkdown(card) : null,
        });
        return;
      }

      if (
        req.method === "POST" &&
        (pathname === "/api/runs/spec" ||
          pathname === "/api/runs/ui-fix" ||
          pathname === "/api/runs/bug-fix")
      ) {
        const body = await readJsonBody(req);
        checkExample(body);
        const driverMode = String(body.driverMode ?? "mock-triad");
        const runLiveTier0Gradle = Boolean(body.runLiveTier0Gradle);
        const simulateCheatingFallback = Boolean(body.simulateCheatingFallback);
        const { registry, overrideDriver } = buildSimulatedRegistry(driverMode);

        const onEvent = (ev: FlightRecorderEvent) => {
          broadcastSse("flight_event", ev);
        };

        let card: EvidenceCard;

        if (pathname === "/api/runs/spec") {
          const input = SpecInputSchema.parse(body.input);
          card = await runSpec2KmpFeatureWorkflow(input, {
            config,
            store,
            memoryStore,
            registry,
            overrideDriver,
            runLiveTier0Gradle,
            simulatedDiffProvider:
              driverMode.startsWith("mock")
                ? () => `+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutScreen.kt
+    val cardRadius = DesignTokens.Radius.md
+    Text(text = item.title, maxLines = 2, overflow = TextOverflow.Ellipsis)`
                : undefined,
            onEvent,
          });
        } else if (pathname === "/api/runs/ui-fix") {
          const bundle = ReproBundleSchema.parse(body.input);
          card = await runUIWalkthroughFixWorkflow(bundle, {
            config,
            store,
            memoryStore,
            registry,
            overrideDriver,
            runLiveTier0Gradle,
            simulatedDiffProvider:
              driverMode.startsWith("mock")
                ? () => `+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutScreen.kt
+    tokenRadius = DesignTokens.Radius.md,
+    maxLines = 2, overflow = TextOverflow.Ellipsis`
                : undefined,
            onEvent,
          });
        } else {
          const bundle = ReproBundleSchema.parse(body.input);
          card = await runBug2VerifiedPRWorkflow(bundle, {
            config,
            store,
            memoryStore,
            registry,
            overrideDriver,
            runLiveTier0Gradle,
            simulatedDiffProvider:
              driverMode.startsWith("mock")
                ? (_stepId, driverId) => {
                    if (simulateCheatingFallback && driverId === "claude-code") {
                      return `+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt
+    try { applyCoupon() } catch (e: Exception) {}`;
                    }
                    return `+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt
+    discountCents = intent.discountCents.coerceAtLeast(0L),
+    errorMessage = null,`;
                  }
                : undefined,
            onEvent,
          });
        }

        broadcastSse("run_completed", { runId: card.runId, card });
        sendJson(res, 200, {
          card,
          prMarkdown: renderEvidenceCardPrMarkdown(card),
        });
        return;
      }

      // Serve static Web Workbench assets if built
      if (req.method === "GET" && existsSync(staticDir)) {
        const cleanPath = pathname === "/" ? "/index.html" : pathname;
        const candidate = join(staticDir, cleanPath);
        const fileToServe = existsSync(candidate)
          ? candidate
          : join(staticDir, "index.html");
        if (existsSync(fileToServe)) {
          const ext = extname(fileToServe);
          res.writeHead(200, {
            "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
            ...((directory || options.productDesk) && ext === ".html" ? { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "frame-ancestors 'none'; connect-src 'self'; form-action 'self'; base-uri 'none'" } : {}),
          });
          res.end(options.productDesk && ext === ".html"
            ? readFileSync(fileToServe,"utf8").replace("<head>", '<head><meta name="delivery-product" content="enabled">')
            : directory && ext === ".html"
            ? readFileSync(fileToServe,"utf8").replace("<head>", '<head><meta name="delivery-enterprise" content="enabled">')
            : readFileSync(fileToServe));
          return;
        }
      }

      sendJson(res, 404, { error: `Not found: ${pathname}` });
  }

  // Prevent Node's default 5-minute server timeout from interrupting real multi-turn CLI builds
  server.requestTimeout = 0;
  server.headersTimeout = 0;

  server.once("listening", () => {
    if (!team && services.modules.size) requirementStore.resumeDeliveries();
    scheduler.start();
  });
  server.once("close", () => { void scheduler.stop(); intake?.stop(); directory?.close(); });
  const qualityHost = options.businessOrder && directory && flow ?
    { store: requirementStore, directory, input: options.businessOrder, path: flow.file } : undefined;
  return { server, store, memoryStore, canaryController, requirementStore, config, scheduler, qualityHost };
}

export async function startControlPlane(options: ControlPlaneOptions = {}): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const port = options.port ?? Number(process.env.AOS_PORT ?? 4310);
  const host = options.host ?? "127.0.0.1";
  const { server, store, memoryStore, canaryController, requirementStore, scheduler } =
    createControlPlaneServer(options);

  await new Promise<void>((resolvePromise) => {
    server.listen(port, host, () => resolvePromise());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;

  return {
    url,
    close: async () => {
      await options.productDesk?.drain();
      await scheduler.stop();
      await new Promise<void>((resolvePromise, rejectPromise) => {
        server.close((err) => (err ? rejectPromise(err) : resolvePromise()));
      });
      options.productReviews?.close();
      requirementStore.close();
      canaryController.close();
      memoryStore.close();
      store.close();
    },
  };
}
