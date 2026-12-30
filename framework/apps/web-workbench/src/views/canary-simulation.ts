// TODO(MOCK_DATA owner=release-guardian, switch_before_test): replace the isolated scenario source
// with verified monitoring windows before enabling any non-synthetic rollout.
import type { LocalCanaryPlan, LocalCanarySample } from "../../../../packages/core-types/src/local-canary";
export const scenarios = {
  healthy: "双端健康",
  small: "iOS 样本不足",
  missing: "缺少 Android 观测",
  crash: "Android 崩溃激增",
  slow: "iOS 冷启动变慢",
};
export type Scenario = keyof typeof scenarios;

export function simulate(plan: LocalCanaryPlan, scenario: Scenario): LocalCanarySample[] {
  return plan.packages
    .filter((p) => !(scenario === "missing" && p.platform === "android"))
    .map(({ platform, artifactSha256 }) => {
      const ios = platform === "ios";
      if (ios && scenario === "small")
        return {
          platform,
          artifactSha256,
          sessions: 80,
          launches: 18,
          coldStartP90Ms: 850,
          crashSessions: 1,
          stallSessions: 0,
          oomSessions: 0,
        };
      return {
        platform,
        artifactSha256,
        sessions: 10000,
        launches: 700,
        crashSessions: !ios && scenario === "crash" ? 250 : 8,
        stallSessions: 5,
        oomSessions: 2,
        coldStartP90Ms: ios && scenario === "slow" ? 1060 : plan.policy.baseline[platform].coldStartMs,
      };
    });
}
