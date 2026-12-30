import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MockCliDriver } from "@client-agent-os/cli-drivers";
import {
  ReproBundleSchema,
  SpecInputSchema,
  loadAgenticConfig,
} from "@client-agent-os/core-types";
import {
  SqliteWorkflowStore,
  runBug2VerifiedPRWorkflow,
  runDurableStep,
  runSpec2KmpFeatureWorkflow,
  runUIWalkthroughFixWorkflow,
} from "@client-agent-os/durable-engine";

function loadFixture<T>(relPath: string): T {
  const full = resolve(process.cwd(), relPath);
  return JSON.parse(readFileSync(full, "utf-8")) as T;
}

describe("Durable Engine & v0.1 End-to-End Workflows", () => {
  it("persists step checkpoints idempotently in SQLite", async () => {
    const store = new SqliteWorkflowStore(":memory:");
    store.createRun("run-idempotent", "bug_to_verified_pr", { test: true });

    let executions = 0;
    const first = await runDurableStep(store, "run-idempotent", "step-1", async () => {
      executions += 1;
      return { value: 42 };
    });
    const second = await runDurableStep(store, "run-idempotent", "step-1", async () => {
      executions += 1;
      return { value: 99 };
    });

    expect(first).toEqual({ value: 42 });
    expect(second).toEqual({ value: 42 });
    expect(executions).toBe(1);
    store.close();
  });

  it("runs Spec2KmpFeature (PRD + Figma -> Contract -> Codegen -> Pre-Walkthrough)", async () => {
    const config = loadAgenticConfig("agentic.config.example.yaml");
    const store = new SqliteWorkflowStore(":memory:");
    const spec = SpecInputSchema.parse(
      loadFixture("examples/kmp-showcase-app/fixtures/checkout-prd-figma.json"),
    );

    const card = await runSpec2KmpFeatureWorkflow(spec, {
      config,
      store,
      registry: {
        "gemini-cli": new MockCliDriver({ id: "gemini-cli" }),
        "claude-code": new MockCliDriver({ id: "claude-code" }),
        "codex-cli": new MockCliDriver({ id: "codex-cli" }),
      },
      simulatedDiffProvider: () => `
+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutScreen.kt
+    val radius = DesignTokens.Radius.md
+    Text(text = item.title, maxLines = 2, overflow = TextOverflow.Ellipsis)
`,
    });

    expect(card.workflowKind).toBe("spec_to_kmp_feature");
    expect(card.decision).toBe("READY_FOR_RND_REVIEW");
    expect(card.acceptanceContract?.goldenScreenshots.length).toBe(4);
    expect(card.visualCritique?.passed).toBe(true);
    expect(store.getEvidenceCard(card.runId)?.runId).toBe(card.runId);
    store.close();
  });

  it("runs UIWalkthroughFix (HarmonyOS) with L4 Zero-Dev-Touch auto delivery", async () => {
    const config = loadAgenticConfig("agentic.config.example.yaml");
    const store = new SqliteWorkflowStore(":memory:");
    const bundle = ReproBundleSchema.parse(
      loadFixture("examples/kmp-showcase-app/fixtures/ui-walkthrough-issue.json"),
    );

    const card = await runUIWalkthroughFixWorkflow(bundle, {
      config,
      store,
      registry: {
        "claude-code": new MockCliDriver({ id: "claude-code" }),
        "codex-cli": new MockCliDriver({ id: "codex-cli" }),
        "gemini-cli": new MockCliDriver({ id: "gemini-cli" }),
      },
      simulatedDiffProvider: () => `
+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutScreen.kt
+    val radius = DesignTokens.Radius.md
+    Text(text = title, maxLines = 2, overflow = TextOverflow.Ellipsis)
`,
    });

    expect(card.workflowKind).toBe("ui_walkthrough_fix");
    expect(card.autonomyLevel).toBe("L4");
    expect(card.decision).toBe("AUTO_DELIVERED");
    expect(card.visualCritique?.passed).toBe(true);
    store.close();
  });

  it("catches cheating patch from primary CLI and recovers via Cross-CLI Fallback in Bug2VerifiedPR", async () => {
    const config = loadAgenticConfig("agentic.config.example.yaml");
    const store = new SqliteWorkflowStore(":memory:");
    const bundle = ReproBundleSchema.parse(
      loadFixture("examples/kmp-showcase-app/fixtures/bug-repro-bundle.json"),
    );

    const card = await runBug2VerifiedPRWorkflow(bundle, {
      config,
      store,
      registry: {
        "claude-code": new MockCliDriver({ id: "claude-code" }),
        "codex-cli": new MockCliDriver({ id: "codex-cli" }),
        "gemini-cli": new MockCliDriver({ id: "gemini-cli" }),
      },
      simulatedDiffProvider: (_stepId, driverId) => {
        if (driverId === "claude-code") {
          // Primary CLI tries to swallow exception -> must be blocked by Anti-Reward-Hacking!
          return `
+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt
+    try { apply() } catch (e: Exception) {}
`;
        }
        // Fallback CLI (codex-cli) produces a clean root-cause fix!
        return `
+++ b/shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt
+    errorMessage = null,
`;
      },
    });

    expect(card.workflowKind).toBe("bug_to_verified_pr");
    expect(card.autonomyLevel).toBe("L3");
    expect(card.decision).toBe("READY_FOR_QA_DESIGNER");
    expect(card.reproTransition).toBe("RED_TO_GREEN");
    expect(card.driverUsed).toBe("codex-cli");
    expect(card.fallbackDriversAttempted).toEqual(["claude-code"]);
    expect(store.listEvents(card.runId).length).toBeGreaterThan(3);
    store.close();
  });
});
