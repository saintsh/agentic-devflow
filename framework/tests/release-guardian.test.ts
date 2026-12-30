import { describe, expect, it } from "vitest";
import { createSampleEnterpriseAdapterPack } from "@client-agent-os/enterprise-adapter-template";
import {
  CanaryRolloutController,
  clusterFeedbackToBacklog,
  correlateCrashToReproBundle,
  evaluateReleaseGates,
} from "@client-agent-os/release-guardian";

describe("Release Guardian, Canary Circuit Breaker, Telemetry & Enterprise Adapters", () => {
  it("blocks release when Android/iOS/HarmonyOS exceeds size, cold-start, or restricted privacy permissions", () => {
    const report = evaluateReleaseGates("v2.5.0-rc.1", [
      {
        platform: "harmonyos",
        artifactFormat: "hap",
        baselineSizeMb: 22.0,
        candidateSizeMb: 26.5,
        baselineColdStartP90Ms: 780,
        coldStartP90Ms: 950,
        jankFrameRatioPct: 4.2,
        addedPermissions: ["ohos.permission.LOCATION"],
        addedSdks: ["unapproved-ad-tracker"],
        smokeTestPassed: true,
      },
    ]);

    expect(report.passed).toBe(false);
    expect(report.blockersCount).toBe(4);
    const failedGates = report.findings.filter((f) => !f.passed).map((f) => f.gate);
    expect(failedGates).toEqual([
      "binary_size",
      "cold_start",
      "jank_fps",
      "privacy_compliance",
    ]);
  });

  it("promotes healthy canary 1% -> 5% -> 20% -> L2 approval, and autonomously halts + kills flag on P0 breach", () => {
    const ctrl = new CanaryRolloutController(":memory:");
    try {
      const r1 = ctrl.startRollout({ version: "v2.5.0-rc.1" });
      expect(r1.stagePct).toBe(1);

      const s1 = ctrl.evaluateTelemetryAndAct(r1.rolloutId, {
        crashFreeRatePct: 99.95,
        anrRatePct: 0.05,
        oomRatePct: 0.02,
        coldStartP90Ms: 800,
      });
      expect(s1.record.stagePct).toBe(5);

      const s2 = ctrl.evaluateTelemetryAndAct(r1.rolloutId, {
        crashFreeRatePct: 99.93,
        anrRatePct: 0.06,
        oomRatePct: 0.03,
        coldStartP90Ms: 810,
      });
      expect(s2.record.stagePct).toBe(20);

      const s3 = ctrl.evaluateTelemetryAndAct(r1.rolloutId, {
        crashFreeRatePct: 99.92,
        anrRatePct: 0.07,
        oomRatePct: 0.03,
        coldStartP90Ms: 815,
      });
      expect(s3.record.status).toBe("AWAITING_PROD_APPROVAL");

      const prod = ctrl.approveFullProductionExposure(r1.rolloutId, "Lead RM");
      expect(prod.stagePct).toBe(100);
      expect(prod.status).toBe("COMPLETED");

      // Now test P0 SLO breach on a second rollout -> L3 autonomous halt & kill switch!
      const r2 = ctrl.startRollout({ version: "v2.5.1-rc.1" });
      const halt = ctrl.evaluateTelemetryAndAct(r2.rolloutId, {
        crashFreeRatePct: 97.8,
        anrRatePct: 0.9,
        oomRatePct: 0.1,
        coldStartP90Ms: 890,
        offendingFeatureFlag: "checkout_coupon_stacking",
      });
      expect(halt.breached).toBe(true);
      expect(halt.record.status).toBe("HALTED_AUTONOMOUSLY");
      expect(halt.record.activeFeatureFlags.checkout_coupon_stacking).toBe(false);
    } finally {
      ctrl.close();
    }
  });

  it("normalizes Bugly webhook via Enterprise Adapter, symbolicates HarmonyOS crash to ReproBundle, and clusters store feedback", () => {
    const enterprise = createSampleEnterpriseAdapterPack("demo-corp");
    const buglyNormalizer = enterprise.telemetryNormalizers![0]!;
    const alert = buglyNormalizer.normalizeWebhookPayload({
      issueId: "9912",
      severity: "P0",
      platform: "harmonyos",
      appVersion: "2.5.1",
      exceptionType: "NullPointerException",
      message: "Null inset on PlatformBridge.ohos",
      stackTrace: "at com.showcase.platform.PlatformBridge.ohos(PlatformBridge.ohos.kt:8)",
      affectedUsers: 412,
      crashCount: 980,
    });

    const analysis = correlateCrashToReproBundle(alert);
    expect(analysis.recommendedAction).toBe("HALT_CANARY_AND_HOTFIX");
    expect(analysis.suspectedSourceFile).toContain("PlatformBridge.ohos.kt");
    expect(analysis.reproBundle.platform).toBe("harmonyos");

    const clusters = clusterFeedbackToBacklog([
      {
        id: "1",
        channel: "huawei_appgallery",
        platform: "harmonyos",
        appVersion: "2.5.1",
        rating: 1,
        text: "鸿蒙端大字体下标题截断遮挡",
      },
      {
        id: "2",
        channel: "app_store",
        platform: "ios",
        appVersion: "2.5.1",
        rating: 2,
        text: "优惠券叠加总价计算有误",
      },
    ]);
    expect(clusters.length).toBe(2);
    expect(clusters.some((c) => c.clusterId === "cluster-ui_accessibility")).toBe(true);
    expect(clusters.some((c) => c.clusterId === "cluster-checkout_coupon")).toBe(true);
  });
});
