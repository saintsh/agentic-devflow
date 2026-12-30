import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MockCliDriver } from "@client-agent-os/cli-drivers";
import { ReproBundleSchema, loadAgenticConfig } from "@client-agent-os/core-types";
import {
  SqliteWorkflowStore,
  runBug2VerifiedPRWorkflow,
} from "@client-agent-os/durable-engine";

describe("Live Git Worktree + Real KMP Gradle RED -> GREEN Closed Loop", () => {
  it("reproduces a real Kotlin bug (RED), patches it in isolated worktree, verifies GREEN via ./gradlew :shared:jvmTest & Anti-Hack audit", async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "aos-live-kmp-"));
    const kmpRepo = join(tmpRoot, "kmp-app");
    const sourceShowcase = resolve(process.cwd(), "examples/kmp-showcase-app");

    try {
      // 1. Copy showcase app into an ephemeral git repo (excluding build/ & .gradle/ dirs, keeping build.gradle.kts!)
      cpSync(sourceShowcase, kmpRepo, {
        recursive: true,
        filter: (src) => !/(^|\/)(build|\.gradle)$/.test(src),
      });

      // Inject a REAL production bug: ApplyCoupon fails to clear stale errorMessage
      const contractPath = join(
        kmpRepo,
        "shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt",
      );
      const originalContract = readFileSync(contractPath, "utf-8");
      const buggyContract = originalContract.replace(
        "            errorMessage = null,\n        )",
        "            errorMessage = state.errorMessage,\n        )",
      );
      expect(buggyContract).not.toBe(originalContract);
      writeFileSync(contractPath, buggyContract, "utf-8");

      // Remove pre-existing assertion that catches this exact bug so baseline is green before Repro-First
      const existingTestPath = join(
        kmpRepo,
        "shared/src/commonTest/kotlin/com/showcase/checkout/CheckoutReducerTest.kt",
      );
      const originalTest = readFileSync(existingTestPath, "utf-8");
      writeFileSync(
        existingTestPath,
        originalTest.replace("        assertNull(next.errorMessage)\n", ""),
        "utf-8",
      );

      // Initialize a real git repository for genuine `git worktree` sandboxing
      execFileSync("git", ["init", "-q"], { cwd: kmpRepo });
      execFileSync("git", ["config", "user.email", "ci@clientagentos.dev"], { cwd: kmpRepo });
      execFileSync("git", ["config", "user.name", "ClientAgentOS"], { cwd: kmpRepo });
      execFileSync("git", ["add", "."], { cwd: kmpRepo });
      execFileSync("git", ["commit", "-q", "-m", "baseline with coupon error bug"], {
        cwd: kmpRepo,
      });

      const config = loadAgenticConfig("agentic.config.example.yaml");
      config.project.repo_root = kmpRepo;

      const store = new SqliteWorkflowStore(join(tmpRoot, "live.sqlite"));
      const bundle = ReproBundleSchema.parse(
        JSON.parse(
          readFileSync(
            resolve(sourceShowcase, "fixtures/bug-repro-bundle.json"),
            "utf-8",
          ),
        ),
      );

      // 2. Run the REAL workflow with real isolated `git worktree` + real `./gradlew :shared:jvmTest`!
      const card = await runBug2VerifiedPRWorkflow(bundle, {
        config,
        store,
        runLiveTier0Gradle: true,
        registry: {
          "codex-cli": new MockCliDriver({
            id: "codex-cli",
            responder: (req) => {
              // Step 1 (Repro-First): write a real failing Kotlin test inside the worktree sandbox
              const reproTestFile = join(
                req.cwd,
                "shared/src/commonTest/kotlin/com/showcase/checkout/CouponErrorReproTest.kt",
              );
              writeFileSync(
                reproTestFile,
                `package com.showcase.checkout

import kotlin.test.Test
import kotlin.test.assertNull

class CouponErrorReproTest {
    @Test
    fun applyingValidCouponClearsStaleNetworkError() {
        val snapshot = CheckoutUiState(
            items = listOf(CartItem("sku-1", "KMP Pro Hoodie", 12900, 1)),
            errorMessage = "NETWORK_TIMEOUT",
        )
        val next = CheckoutReducer.reduce(snapshot, CheckoutIntent.ApplyCoupon("WELCOME20", 2000))
        assertNull(next.errorMessage, "Applying a valid coupon must clear previous submission error")
    }
}
`,
                "utf-8",
              );
              return {
                finalText: "Added deterministic Repro-First failing test CouponErrorReproTest.kt",
                editedFiles: ["shared/src/commonTest/kotlin/com/showcase/checkout/CouponErrorReproTest.kt"],
              };
            },
          }),
          "claude-code": new MockCliDriver({
            id: "claude-code",
            responder: (req) => {
              // Step 2 (Root-Cause Fix): patch CheckoutContract.kt inside the worktree sandbox
              const target = join(
                req.cwd,
                "shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt",
              );
              const content = readFileSync(target, "utf-8");
              writeFileSync(
                target,
                content.replace(
                  "            errorMessage = state.errorMessage,\n        )",
                  "            errorMessage = null,\n        )",
                ),
                "utf-8",
              );
              return {
                finalText: "Fixed CheckoutReducer.ApplyCoupon to clear stale errorMessage in commonMain.",
                editedFiles: ["shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt"],
              };
            },
          }),
          "gemini-cli": new MockCliDriver({ id: "gemini-cli" }),
        },
      });

      if (card.reproTransition !== "RED_TO_GREEN") {
        throw new Error(
          `Expected RED_TO_GREEN, got ${card.reproTransition}.\nEscalation: ${JSON.stringify(card.escalationDossier, null, 2)}\nAntiHack: ${JSON.stringify(card.antiHackVerdict, null, 2)}\nTier0: ${JSON.stringify(card.tier0Verification, null, 2)}`,
        );
      }
      expect(card.reproTransition).toBe("RED_TO_GREEN");
      expect(card.autonomyLevel).toBe("L3");
      expect(card.decision).toBe("READY_FOR_QA_DESIGNER");
      expect(card.antiHackVerdict.passed).toBe(true);
      expect(card.tier0Verification?.executed).toBe(true);
      expect(card.tier0Verification?.passed).toBe(true);
      expect(card.tier0Verification?.snapshotArtifacts.length).toBeGreaterThan(0);
      expect(card.unifiedDiff).toContain("CouponErrorReproTest.kt");
      expect(card.unifiedDiff).toContain("errorMessage = null");
      expect(card.changedFiles).toContain(
        "shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutContract.kt",
      );

      store.close();
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
