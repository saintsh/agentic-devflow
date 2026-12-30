import { createHash } from "node:crypto";
import type {
  CanaryDecision,
  CanaryReading,
  LocalCanaryCommand,
  LocalCanaryPlan,
  LocalCanaryPolicy,
  LocalCanaryState,
} from "@client-agent-os/core-types";
import { CANARY_STAGES, DEFAULT_CANARY_SLO } from "./canary.js";

// TODO(MOCK_DATA owner=release-guardian, switch_before_test): replace synthetic baselines with
// reviewed per-build, per-platform metrics before any live source is enabled.
export const LOCAL_CANARY_POLICY: LocalCanaryPolicy = {
  stages: CANARY_STAGES,
  windowMinutes: 15,
  minimumSessions: 1000,
  minimumLaunches: 100,
  consecutive: 2,
  guardrails: {
    crashBp: Math.round((100 - DEFAULT_CANARY_SLO.minCrashFreeRatePct) * 100),
    stallBp: Math.round(DEFAULT_CANARY_SLO.maxAnrRatePct * 100),
    oomBp: Math.round(DEFAULT_CANARY_SLO.maxOomRatePct * 100),
    coldStartMs: DEFAULT_CANARY_SLO.maxColdStartP90Ms,
  },
  baseline: {
    android: { crashBp: 10, stallBp: 10, oomBp: 4, coldStartMs: 820 },
    ios: { crashBp: 8, stallBp: 8, oomBp: 3, coldStartMs: 860 },
  },
  tolerance: { crashBp: 20, stallBp: 20, oomBp: 15, startupPercent: 20 },
};
type Observation = Extract<LocalCanaryCommand, { action: "observe" }>;

function assess(plan: LocalCanaryPlan, observation: Observation): CanaryReading[] {
  const { policy } = plan;
  const { guardrails, tolerance } = policy;
  return plan.packages.map(({ platform, artifactSha256 }) => {
    const sample = observation.samples.find((s) => s.platform === platform);
    if (!sample) return { platform, missing: ["未收到窗口数据"], breaches: [] };
    if (sample.artifactSha256 !== artifactSha256) throw Error("样本不属于本轮原包");
    const baseline = policy.baseline[platform],
      missing: string[] = [],
      breaches: string[] = [];
    // Compare integer counts before rounding. A sparse startup histogram cannot hide a crash spike.
    if (sample.sessions < policy.minimumSessions) missing.push("会话不足");
    else {
      for (const [key, count, label] of [
        ["crashBp", sample.crashSessions, "崩溃"],
        ["stallBp", sample.stallSessions, platform === "android" ? "ANR" : "无响应"],
        ["oomBp", sample.oomSessions, "内存溢出"],
      ] as const) {
        if (count * 10000 > guardrails[key] * sample.sessions) breaches.push(label + "率超限");
        else if (count * 10000 > (baseline[key] + tolerance[key]) * sample.sessions)
          breaches.push(label + "率较基线上升");
      }
    }
    if (sample.launches < policy.minimumLaunches || sample.coldStartP90Ms === null) missing.push("启动样本不足");
    else if (sample.coldStartP90Ms > guardrails.coldStartMs) breaches.push("冷启动 P90 超限");
    else if (sample.coldStartP90Ms * 100 > baseline.coldStartMs * (100 + tolerance.startupPercent))
      breaches.push("冷启动 P90 较基线变慢");
    return { platform, sample, missing, breaches };
  });
}

// Each platform has a ring of synthetic buckets. A fixed offset per receipt keeps cohorts nested.
function atStage(plan: LocalCanaryPlan, stage: LocalCanaryState["stage"]) {
  const offset = (platform: string) =>
    createHash("sha256")
      .update(plan.receiptHash + "|" + platform)
      .digest()
      .readUInt32BE(0) % plan.bucketsPerPlatform;
  return {
    stage,
    coverage: {
      first: { android: offset("android"), ios: offset("ios") },
      count: (plan.bucketsPerPlatform * stage) / 100,
    },
  };
}

export function localCanaryIncludes(
  plan: LocalCanaryPlan,
  state: LocalCanaryState,
  platform: "android" | "ios",
  bucket: number
) {
  const n = plan.bucketsPerPlatform;
  return (
    Number.isInteger(bucket) &&
    bucket >= 0 &&
    bucket < n &&
    (bucket + n - state.coverage.first[platform]) % n < state.coverage.count
  );
}

// Pure replayable decision. No client supplied score, clock, flag name or external action.
export function decideLocalCanary(
  plan: LocalCanaryPlan,
  before: LocalCanaryState | undefined,
  command: LocalCanaryCommand
): CanaryDecision {
  if (command.action === "start") {
    if (before) throw Error("本轮灰度已经启动");
    return { effect: "start", state: { ...atStage(plan, 1), status: "rolling", windows: 0, healthy: 0 } };
  }
  if (!before || before.status === "completed") throw Error("未启动或已经结束的演练不可操作");
  const { policy } = plan;
  if (command.action === "resume") {
    if (before.status !== "paused" || command.incidentId !== before.incidentId || before.healthy < policy.consecutive)
      throw Error("请核对当前告警并在暂停后补齐双端健康窗口");
    const { incidentId, ...rest } = before;
    return { effect: "resume", state: { ...rest, status: "rolling", healthy: 0 } };
  }
  if (command.action === "complete") {
    if (before.status !== "awaiting" || before.stage !== 20 || before.healthy < policy.consecutive)
      throw Error("当前不允许完成全量演练");
    return { effect: "complete", state: { ...before, status: "completed", ...atStage(plan, 100), healthy: 0 } };
  }
  const { stage, fromMinute, toMinute } = command;
  if (
    stage !== before.stage ||
    fromMinute !== before.windows * policy.windowMinutes ||
    toMinute !== fromMinute + policy.windowMinutes
  )
    throw Error("灰度阶段错误或观察窗口不连续");
  const readings = assess(plan, command);
  const breached = readings.some((r) => r.breaches.length > 0);
  const sparse = readings.some((r) => r.missing.length > 0);
  const healthy = breached || sparse ? 0 : Math.min(before.healthy + 1, policy.consecutive);
  const state: LocalCanaryState = {
    ...before,
    windows: before.windows + 1,
    healthy,
    last: { stage, fromMinute, toMinute, readings },
  };
  // All windows of one open incident share one pause and one alert. Recovery never auto-expands.
  if (before.status === "paused") return { effect: "still-paused", state };
  if (breached) {
    const incidentId = createHash("sha256")
      .update(JSON.stringify([plan.receiptHash, command.expectedHead, command.requestId]))
      .digest("hex");
    return { effect: "pause", state: { ...state, status: "paused", incidentId } };
  }
  if (sparse) return { effect: "hold", state: { ...state, status: "rolling" } };
  if (healthy < policy.consecutive) return { effect: "healthy", state };
  const next = policy.stages[policy.stages.indexOf(stage) + 1];
  if (!next) throw Error("当前灰度档位无效");
  if (next === 100)
    return { effect: before.status === "awaiting" ? "healthy" : "awaiting", state: { ...state, status: "awaiting" } };
  return { effect: "advance", state: { ...state, ...atStage(plan, next), healthy: 0 } };
}
