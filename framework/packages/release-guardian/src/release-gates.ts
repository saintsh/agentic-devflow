import type { PlatformTarget } from "@client-agent-os/core-types";

export interface PlatformArtifactMetrics {
  platform: PlatformTarget;
  artifactFormat: "apk" | "aab" | "ipa" | "hap";
  baselineSizeMb: number;
  candidateSizeMb: number;
  coldStartP90Ms: number;
  baselineColdStartP90Ms: number;
  jankFrameRatioPct: number;
  addedPermissions: string[];
  addedSdks: string[];
  smokeTestPassed: boolean;
}

export interface ReleaseGatePolicy {
  maxSizeDeltaMb: number;
  maxColdStartRegressionMs: number;
  maxJankFrameRatioPct: number;
  restrictedPermissions: string[];
  approvedSdkAllowlist: string[];
}

export interface ReleaseGateFinding {
  platform: PlatformTarget;
  gate: "binary_size" | "cold_start" | "jank_fps" | "privacy_compliance" | "smoke_test";
  passed: boolean;
  severity: "info" | "warning" | "blocker";
  message: string;
}

export interface ReleaseGateReport {
  version: string;
  passed: boolean;
  blockersCount: number;
  findings: ReleaseGateFinding[];
  evaluatedAt: string;
}

export const DEFAULT_RELEASE_GATE_POLICY: ReleaseGatePolicy = {
  maxSizeDeltaMb: 2.5,
  maxColdStartRegressionMs: 120,
  maxJankFrameRatioPct: 3.0,
  restrictedPermissions: [
    "android.permission.READ_CONTACTS",
    "android.permission.ACCESS_FINE_LOCATION",
    "android.permission.READ_SMS",
    "NSLocationAlwaysUsageDescription",
    "NSContactsUsageDescription",
    "ohos.permission.LOCATION",
    "ohos.permission.READ_CONTACTS",
  ],
  approvedSdkAllowlist: [
    "kotlinx-serialization",
    "compose-multiplatform",
    "sentry-kmp",
    "bugly-sdk",
    "ktor-client",
  ],
};

export function evaluateReleaseGates(
  version: string,
  artifacts: PlatformArtifactMetrics[],
  policy: ReleaseGatePolicy = DEFAULT_RELEASE_GATE_POLICY,
): ReleaseGateReport {
  const findings: ReleaseGateFinding[] = [];

  for (const a of artifacts) {
    const sizeDelta = Number((a.candidateSizeMb - a.baselineSizeMb).toFixed(2));
    const sizeOk = sizeDelta <= policy.maxSizeDeltaMb;
    findings.push({
      platform: a.platform,
      gate: "binary_size",
      passed: sizeOk,
      severity: sizeOk ? "info" : "blocker",
      message: `${a.artifactFormat.toUpperCase()} size ${a.candidateSizeMb}MB (delta ${sizeDelta >= 0 ? "+" : ""}${sizeDelta}MB, cap +${policy.maxSizeDeltaMb}MB)`,
    });

    const coldDelta = a.coldStartP90Ms - a.baselineColdStartP90Ms;
    const coldOk = coldDelta <= policy.maxColdStartRegressionMs;
    findings.push({
      platform: a.platform,
      gate: "cold_start",
      passed: coldOk,
      severity: coldOk ? "info" : "blocker",
      message: `Cold-start P90 ${a.coldStartP90Ms}ms (delta ${coldDelta >= 0 ? "+" : ""}${coldDelta}ms, cap +${policy.maxColdStartRegressionMs}ms)`,
    });

    const jankOk = a.jankFrameRatioPct <= policy.maxJankFrameRatioPct;
    findings.push({
      platform: a.platform,
      gate: "jank_fps",
      passed: jankOk,
      severity: jankOk ? "info" : "blocker",
      message: `Jank frame ratio ${a.jankFrameRatioPct}% (cap ${policy.maxJankFrameRatioPct}%)`,
    });

    const badPerms = a.addedPermissions.filter((p) =>
      policy.restrictedPermissions.includes(p),
    );
    const unknownSdks = a.addedSdks.filter(
      (s) => !policy.approvedSdkAllowlist.includes(s),
    );
    const privacyOk = badPerms.length === 0 && unknownSdks.length === 0;
    findings.push({
      platform: a.platform,
      gate: "privacy_compliance",
      passed: privacyOk,
      severity: privacyOk ? "info" : "blocker",
      message: privacyOk
        ? "Privacy & SDK compliance scan clean (0 unapproved permissions/SDKs)."
        : `Blocked: restricted permissions=[${badPerms.join(", ")}] unapproved SDKs=[${unknownSdks.join(", ")}]`,
    });

    findings.push({
      platform: a.platform,
      gate: "smoke_test",
      passed: a.smokeTestPassed,
      severity: a.smokeTestPassed ? "info" : "blocker",
      message: a.smokeTestPassed
        ? "Device-farm smoke suite PASSED."
        : "Device-farm smoke suite FAILED.",
    });
  }

  const blockersCount = findings.filter((f) => !f.passed && f.severity === "blocker").length;
  return {
    version,
    passed: blockersCount === 0,
    blockersCount,
    findings,
    evaluatedAt: new Date().toISOString(),
  };
}
