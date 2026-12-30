import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ContextMemoryStore } from "@client-agent-os/context-memory";
import { loadAgenticConfig } from "@client-agent-os/core-types";
import { runMobileAgentBenchmark } from "@client-agent-os/durable-engine";
import { startMacosRunnerAgent } from "@client-agent-os/macos-runner-agent";

describe("Memory Distillation Flywheel, Benchmark Leaderboard & macOS Runner Agent", () => {
  it("distills human R&D merge diffs into reusable prompt pitfalls and builds context graph", () => {
    const memory = new ContextMemoryStore(":memory:");
    try {
      memory.upsertNode({
        nodeId: "run:bugfix-demo1",
        kind: "workflow_run",
        label: "HarmonyOS BottomSheet Scroll Bug",
        metadata: {},
      });

      const entry = memory.distillHumanFix({
        runId: "bugfix-demo1",
        moduleScope: "shared/checkout",
        platforms: ["harmonyos", "ios"],
        bugTitle: "HarmonyOS BottomSheet Safe-Area Clipping",
        failedAgentSummary: "Agent adjusted padding instead of PlatformBridge safeAreaBottomPx.",
        humanMergedDiff: `
+++ b/shared/src/ohosMain/kotlin/com/showcase/platform/PlatformBridge.ohos.kt
+    actual fun safeAreaBottomPx(): Int = 28
`,
      });

      expect(entry.moduleScope).toBe("shared/checkout");
      expect(entry.rootCauseRule).toContain("safeAreaBottomPx");

      const promptBlock = memory.formatPromptMemoryBlock("shared/checkout");
      expect(promptBlock).toContain("Team Engineering Memory");
      expect(promptBlock).toContain("HarmonyOS BottomSheet Safe-Area Clipping");

      const graph = memory.listGraph();
      expect(graph.edges.some((e) => e.relation === "DISTILLED_TO")).toBe(true);
    } finally {
      memory.close();
    }
  });

  it("ranks CLI Triad above single-CLI contestants on 6-case KMP Golden Benchmark", async () => {
    const config = loadAgenticConfig("agentic.config.example.yaml");
    const report = await runMobileAgentBenchmark({
      config,
      mode: "offline-deterministic",
    });

    expect(report.suiteSize).toBe(6);
    expect(report.leaderboard[0]?.contestant).toBe("triad");
    expect(report.leaderboard[0]?.passRatePct).toBe(100);
    // Single-CLI contestants fail BENCH-06 because Cross-CLI Fallback is only enabled in Triad!
    const claudeEntry = report.leaderboard.find((e) => e.contestant === "claude-code");
    expect(claudeEntry?.passRatePct).toBeLessThan(100);
    expect(report.markdownTable).toContain("| #1 | **triad** | 100%");
  });

  it("serves real Tier-1 device inventory from macos-runner-agent daemon", async () => {
    const runner = await startMacosRunnerAgent(0);
    try {
      const health = (await (await fetch(`${runner.url}/health`)).json()) as { ok: boolean };
      expect(health.ok).toBe(true);

      const devices = (await (await fetch(`${runner.url}/devices`)).json()) as {
        hostPlatform: string;
        ios: { simctlReady: boolean };
      };
      expect(devices.hostPlatform).toBe(process.platform);
      // A Mac with just the Command Line Tools has no simulator runtime.
      const available = process.platform === "darwin" &&
        spawnSync("xcrun", ["simctl", "list", "devices", "available", "--json"], {
          timeout: 6000, maxBuffer: 5 * 1024 * 1024,
        }).status === 0;
      expect(devices.ios.simctlReady).toBe(available);
    } finally {
      await runner.close();
    }
  });
});
