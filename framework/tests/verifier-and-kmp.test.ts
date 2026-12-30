import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createDefaultConfig } from "@client-agent-os/core-types";
import { KmpOhosStackPack } from "@client-agent-os/stack-pack-kmp-ohos";
import {
  evaluateAntiRewardHacking,
  parseUnifiedDiff,
  runDualEngineVisualCritique,
} from "@client-agent-os/verifier-engine";

describe("Verifier Engine & KMP-OHOS Stack Pack", () => {
  it("blocks reward hacking: deleted assertions, @Ignore, empty catch, raw hex/dp, blocked paths", () => {
    const policy = createDefaultConfig().verification.anti_reward_hacking;
    const cheatingDiff = `
diff --git a/shared/src/commonTest/kotlin/CheckoutReducerTest.kt b/shared/src/commonTest/kotlin/CheckoutReducerTest.kt
+++ b/shared/src/commonTest/kotlin/CheckoutReducerTest.kt
@@ -1,5 +1,5 @@
+    @Ignore
-    assertEquals(10900L, next.totalCents)
diff --git a/shared/src/commonMain/kotlin/payment/PayService.kt b/shared/src/commonMain/kotlin/payment/PayService.kt
+++ b/shared/src/commonMain/kotlin/payment/PayService.kt
@@ -10,2 +10,3 @@
+    try { pay() } catch (e: Exception) {}
diff --git a/shared/src/commonMain/kotlin/ui/CheckoutScreen.kt b/shared/src/commonMain/kotlin/ui/CheckoutScreen.kt
+++ b/shared/src/commonMain/kotlin/ui/CheckoutScreen.kt
@@ -5,1 +5,3 @@
+    val bg = Color(0xFF123456)
+    val pad = 16.dp
`;

    const verdict = evaluateAntiRewardHacking(cheatingDiff, policy, [
      "**/payment/**",
    ]);
    expect(verdict.passed).toBe(false);
    const rules = verdict.violations.map((v) => v.rule);
    expect(rules).toContain("forbid_ignore_annotations");
    expect(rules).toContain("forbid_test_deletion");
    expect(rules).toContain("forbid_empty_catch");
    expect(rules).toContain("forbid_raw_hex_colors");
    expect(rules).toContain("forbid_magic_dp_in_ui");
    expect(rules).toContain("blocked_high_risk_path");
    expect(verdict.blockedPathHits).toEqual([
      "shared/src/commonMain/kotlin/payment/PayService.kt",
    ]);
  });

  it("enforces DesignTokens catalog and designer truncation requirement in Visual Critique", () => {
    const tokensPath = resolve(
      process.cwd(),
      "examples/kmp-showcase-app/design-tokens.json",
    );

    const badChunks = parseUnifiedDiff(`
+++ b/shared/src/commonMain/kotlin/ui/CheckoutScreen.kt
+    val radius = DesignTokens.Radius.nonExistentRadius
`);
    const badResult = runDualEngineVisualCritique({
      diffChunks: badChunks,
      designTokensPath: tokensPath,
      designerNote: "商品标题超两行需要 TextOverflow.Ellipsis 省略号截断",
    });
    expect(badResult.passed).toBe(false);
    expect(badResult.tokenViolations.length).toBe(1);
    expect(badResult.layoutFindings.length).toBe(1);

    const goodChunks = parseUnifiedDiff(`
+++ b/shared/src/commonMain/kotlin/ui/CheckoutScreen.kt
+    val radius = DesignTokens.Radius.md
+    Text(text = title, maxLines = 2, overflow = TextOverflow.Ellipsis)
`);
    const goodResult = runDualEngineVisualCritique({
      diffChunks: goodChunks,
      designTokensPath: tokensPath,
      designerNote: "商品标题超两行需要 TextOverflow.Ellipsis 省略号截断",
    });
    expect(goodResult.passed).toBe(true);
    expect(goodResult.score).toBeGreaterThanOrEqual(0.85);
  });

  it("validates KMP Three-Platform (Android + iOS + HarmonyOS) Showcase App at 100/100", () => {
    const pack = new KmpOhosStackPack();
    const report = pack.validateContracts(
      resolve(process.cwd(), "examples/kmp-showcase-app"),
    );

    expect(report.passed).toBe(true);
    expect(report.overallScore).toBe(100);
    expect(report.targetsDetected).toEqual(["android", "ios", "harmonyos"]);
    expect(report.commonCodeRatio).toBeGreaterThanOrEqual(0.75);

    const plan = pack.planVerification(["android", "ios", "harmonyos"]);
    expect(plan.map((p) => p.target)).toEqual([
      "jvm-skiko",
      "android",
      "ios",
      "harmonyos",
    ]);
  });
});
