import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startControlPlane } from "@client-agent-os/control-plane";
import { CodexCliDriver } from "@client-agent-os/cli-drivers";
import { ManifestInputSchema, loadAgenticConfig, type EvidenceCard } from "@client-agent-os/core-types";
import {
  RequirementLifecycleStore,
  SqliteWorkflowStore,
  computeReleaseReadiness,
} from "@client-agent-os/durable-engine";
import {
  createIsolatedSandbox, freezeManifest, decodePng,
  runCandidateCiVerification,
} from "@client-agent-os/verifier-engine";
import * as workflows from "../packages/durable-engine/src/workflows.js";
import { draftContract } from "../packages/durable-engine/src/acceptance.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initTempKmpGitRepo(): { repoDir: string; baseRevision: string } {
  const repoDir = makeTempDir("aos-ci-kmp-repo-");
  const srcDir = resolve("examples/kmp-showcase-app");
  cpSync(srcDir, repoDir, {
    recursive: true,
    filter: (src) => !/(^|\/)(build|\.gradle)$/.test(src),
  });
  execFileSync("git", ["init", "-q"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "ci@clientagentos.dev"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "ClientAgentOS CI"], { cwd: repoDir });
  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-q", "-m", "initial kmp showcase"], { cwd: repoDir });
  const baseRevision = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoDir,
    encoding: "utf-8",
  }).trim();
  return { repoDir, baseRevision };
}

function createPatchFromEdit(
  repoDir: string,
  relFile: string,
  transform: (content: string) => string,
): string {
  const absFile = join(repoDir, relFile);
  const original = readFileSync(absFile, "utf-8");
  const modified = transform(original);
  writeFileSync(absFile, modified, "utf-8");
  const patch = execFileSync("git", ["diff", "--binary", "--no-ext-diff"], {
    cwd: repoDir,
    encoding: "utf-8",
  });
  // Restore clean repo working tree
  writeFileSync(absFile, original, "utf-8");
  return patch;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Independent CI Candidate Verifier (Real Gradle + Real PNG Diff + SHA-256 Reports)", () => {
  it("automatically rebuilds a test-only patch and exposes only the current diagnostic XML for review", async () => {
    const { repoDir } = initTempKmpGitRepo();
    const dir = makeTempDir("aos-jvm-review-");
    const configPath = join(dir, "config.json");
    const config = loadAgenticConfig("agentic.config.example.yaml");
    config.project.repo_root = repoDir;
    config.execution.fallback_chain = ["codex-cli"];
    writeFileSync(configPath, JSON.stringify(config));
    // Only the CLI is stubbed. The scheduler, temporary Git trees, both Gradle runs and XML are real.
    const driver = vi.spyOn(CodexCliDriver.prototype, "execute").mockImplementation(async input => {
      let finalText = "";
      if (input.role === "spec_and_visual") {
        finalText = JSON.stringify({ mviStateFields: ["items"], mviIntents: ["SubmitOrder"],
          methodHints: [1, 2].map(scenario => ({ scenario, method: "com.showcase.checkout.CheckoutReducerTest#submitEmpty" })) });
      } else {
        const file = join(input.cwd, "shared/src/commonTest/kotlin/com/showcase/checkout/CheckoutReducerTest.kt");
        writeFileSync(file, readFileSync(file, "utf8").replace("class CheckoutReducerTest {", `class CheckoutReducerTest {
    @Test fun submitEmpty() {
        val next = CheckoutReducer.reduce(CheckoutUiState(), CheckoutIntent.SubmitOrder)
        assertEquals(false, next.isSubmitting)
        assertEquals(0L, next.totalCents)
    }`));
      }
      return { driverId: "codex-cli", success: true, exitCode: 0, finalText, stderr: "", timedOut: false, events: [], durationMs: 1 };
    });
    const cp = await startControlPlane({ port: 0, configPath, seedDemo: false, approvedModules: ["shared"],
      sqlitePath: join(dir, "db.sqlite"), artifactsDir: dir });
    try {
      const post = (path: string, payload: object) => fetch(cp.url + "/api/requirements" + path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      const { requirement } = await (await post("", { title: "购物车空列表", targetModule: "shared", platforms: ["android", "ios"],
        prdMarkdown: "仅新增回归测试，不修改界面。\n## 验收标准\n- 空购物车提交后保持未提交状态\n- 空购物车总价为零" })).json();
      const id = "/" + requirement.reqId;
      const current = async () => (await (await fetch(cp.url + "/api/requirements")).json()).requirements[0];
      expect((await post(id + "/clarify", { autoAdvance: true, revision: 1, driverMode: "codex-cli", runLiveTier0Gradle: true })).ok).toBe(true);
      await vi.waitFor(async () => expect((await current()).candidate?.regression?.complete).toBe(true), { timeout: 60_000, interval: 200 });
      const { candidate: rc, cockpit, readiness } = await current();
      expect(driver).toHaveBeenCalledTimes(2);
      expect(cockpit.tasks.map((j: { node: string }) => j.node)).toEqual(["ci-verify", "dev", "tests", "impact"]);
      const manifest = await (await fetch(cp.url + "/api/requirements" + id + "/candidate")).json();
      expect(manifest.plan.mappings).toEqual([]);
      expect(readiness).toMatchObject({ codeVerified: true, readyForQa: false, readyForIntegration: false });
      const file = rc.regression.cases[0].methods[0].execution.reportSha256 + ".xml";
      const folder = join(dir, "verification", rc.id, "runs", rc.attemptId!);
      const report = JSON.parse(readFileSync(join(folder, "diagnostic.json"), "utf8"));
      expect(report.packagingModes).toEqual({ android: "not-built", ios: "not-built" });
      expect(report.visualSlots).toEqual({});
      const xml = cp.url + "/api/requirements" + id + "/proof/" + rc.attemptId + "/" + file;
      expect(await (await fetch(xml)).text()).toContain("submitEmpty[jvm]");
      expect((await post(id + "/verification-plan", { candidateId: rc.id, draftAttempt: "obsolete", plan: {} })).status).toBe(409);
      writeFileSync(join(folder, file), "changed");
      expect((await fetch(xml)).status).toBe(409);
      await post(id + "/revision", { revision: 1, prdMarkdown: "修改需求后重新验收" });
      expect((await fetch(xml)).status).toBe(404);
      expect((await current()).candidate).toBeUndefined();
    } finally { await cp.close(); }
  });

  it("replays real KMP code and maps exact JVM methods without attesting to device builds or visuals", async () => {
    const { repoDir, baseRevision } = initTempKmpGitRepo();
    vi.stubEnv("ENABLE_IOS_NATIVE_FRAMEWORK", "0");
    vi.stubEnv("ANDROID_HOME", "");
    const artifactsDir = makeTempDir("aos-ci-artifacts-");
    const worktreesRoot = makeTempDir("aos-ci-worktrees-");

    // Create a clean compliant Kotlin patch inside CheckoutScreen.kt
    const compliantPatch = createPatchFromEdit(
      repoDir,
      "shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutScreen.kt",
      (src) =>
        src.replace(
          'fun testTag(name: String): String = "checkout.screen.$name"',
          '// Verified by independent CI\n    fun testTag(name: String): String = "checkout.screen.$name"',
        ),
    );
    expect(compliantPatch).toContain("Verified by independent CI");

    const store = new SqliteWorkflowStore(":memory:");
    const reqStore = new RequirementLifecycleStore(":memory:");
    const config = loadAgenticConfig("agentic.config.example.yaml");

    const sandbox = await createIsolatedSandbox(repoDir, "freeze", worktreesRoot);
    const treeHash = await sandbox.treeForPatch!(compliantPatch).finally(() => sandbox.cleanup());
    const card: EvidenceCard = {
      treeHash,
      workflowKind: "spec_to_kmp_feature",
      decision: "AUTO_DELIVERED",
      autonomyLevel: "L3",
      runId: "run-ci-e2e",
      driverUsed: "codex-cli",
      summary: "Implemented verified KMP checkout contract",
      simulated: false,
      acceptanceContract: draftContract({
        specId: "ci-spec",
        targetModule: "shared",
        title: "结账页三端一码交付",
        prdMarkdown: "支持优惠券、大字体截断与三端视觉一致性",
      }),
      visualCritique: {
        passed: true,
        score: 1,
        tokenViolations: [],
        layoutFindings: [],
        diffSummary: "Token compliant",
      },
      baseRevision,
      candidatePatch: compliantPatch,
      unifiedDiff: compliantPatch,
      reproTransition: "NONE",
      artifacts: [],
      fallbackDriversAttempted: [],
      changedFiles: ["shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutScreen.kt"],
      antiHackVerdict: {
        passed: true,
        changedFiles: ["shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutScreen.kt"],
        violations: [],
        blockedPathHits: [],
      },
      tier0Verification: {
        passed: true,
        executed: true,
        command: "./gradlew :shared:jvmTest",
        durationMs: 2500,
        snapshotArtifacts: [],
      },
      createdAt: new Date().toISOString(),
    };
    vi.spyOn(workflows, "runSpec2KmpFeatureWorkflow").mockResolvedValue(card);

    try {
      const { reqId } = reqStore.createRequirement({
        title: "结账页三端一码交付",
        prdMarkdown: "支持优惠券、大字体截断与三端视觉一致性",
      });
      reqStore.confirmClarifications(reqId);
      await reqStore.executeKmpDevAndReview(reqId, { store, config });

      const initial = reqStore.exportCandidate(reqId);
      expect(computeReleaseReadiness(reqStore.getRequirement(reqId)!).codeVerified).toBe(true);
      const method = "com.showcase.checkout.CheckoutReducerTest#duplicateSubmitIsIdempotent[jvm]";
      reqStore.freezeVerificationPlan(reqId, initial.candidateId, {
        targets: [], apiVersion: "v1", baselines: [],
        mappings: [{ caseId: initial.cases.find(c => c.title === "重复提交保持幂等")!.caseId, scope: "shared", method }],
      });
      const manifest = reqStore.exportCandidate(reqId);
      expect(manifest.sourceHash).toBe(initial.sourceHash);
      expect(manifest.manifestHash).not.toBe(initial.manifestHash);
      await expect(runCandidateCiVerification({ manifest: { ...manifest, patch: compliantPatch + " " },
        repoRoot: repoDir, artifactsDir, worktreesRoot })).rejects.toThrow(/摘要/);
      const changedTree = freezeManifest({ ...ManifestInputSchema.strip().parse(manifest), treeHash: "0".repeat(40) });
      await expect(runCandidateCiVerification({ manifest: changedTree, repoRoot: repoDir, artifactsDir, worktreesRoot }))
        .rejects.toThrow(/源码树/);
      const ciResult = await runCandidateCiVerification({
        manifest,
        repoRoot: repoDir,
        artifactsDir,
        worktreesRoot,
      });

      expect(ciResult.allPassed).toBe(false);
      expect(ciResult.tier0.executed).toBe(true);
      expect(ciResult.tier0.passed).toBe(true);
      expect(ciResult.tier0.passedTests.length).toBeGreaterThanOrEqual(2);
      expect(ciResult.reports).toHaveLength(3);

      // Only the default state has JVM images. Neither long_text nor network_error may borrow one.
      expect(Object.keys(ciResult.visualSlots)).toHaveLength(6);
      expect(ciResult.errors).toHaveLength(6);
      expect(ciResult.reports.every(r => r.artifactKind === "shared-jar")).toBe(true);
      expect(existsSync(join(ciResult.outDir, "ios.ipa"))).toBe(false);
      const execution = ciResult.tier0.executions.find(t => t.method === method)!;
      expect(existsSync(join(ciResult.outDir, execution.reportSha256 + ".xml"))).toBe(true);
      expect(ciResult.reports[0]!.tests[1]).toMatchObject({ status: "passed", durationMs: execution.durationMs });
      expect(ciResult.reports[0]!.tests[0]).toMatchObject({ status: "uncovered" });
      for (const [slotKey, slot] of Object.entries(ciResult.visualSlots)) {
        expect(slot.matched, `Expected slot ${slotKey} to match`).toBe(true);
        expect(slot.diffRatioPct, `Expected slot ${slotKey} 0% diff`).toBe(0);
        expect(existsSync(join(ciResult.outDir, `${slotKey}-reference.png`))).toBe(true);
        expect(existsSync(join(ciResult.outDir, `${slotKey}-actual.png`))).toBe(true);
        expect(existsSync(join(ciResult.outDir, `${slotKey}-diff.png`))).toBe(true);
        const decodedDiff = decodePng(readFileSync(join(ciResult.outDir, `${slotKey}-diff.png`)));
        expect(decodedDiff.width).toBe(390);
        expect(decodedDiff.height).toBe(220);
      }

      const verifiedReq = reqStore.recordDiagnostic(reqId, ciResult);
      expect(computeReleaseReadiness(verifiedReq)).toMatchObject({
        codeVerified: true, readyForQa: false, readyForIntegration: false, readyForRelease: false,
      });
      expect(verifiedReq.candidate?.checks.every(c => c.status === "BLOCKED" && !c.visualPassed)).toBe(true);
      expect(verifiedReq.testCases[1]!.lastRunMs).toBe(execution.durationMs);
      expect(reqStore.buildWorkspaceOverview().previewBuilds).toHaveLength(0);
      expect(reqStore.acceptanceHistory(reqId)[0]!.evidence.shared).toContainEqual(execution);
    } finally {
      reqStore.close();
      store.close();
    }
  });

  it("blocks release when a candidate patch breaks KMP visual/token invariants", async () => {
    const { repoDir, baseRevision } = initTempKmpGitRepo();
    const artifactsDir = makeTempDir("aos-ci-fail-artifacts-");
    const worktreesRoot = makeTempDir("aos-ci-fail-worktrees-");

    // Patch that breaks card cornerRadius from DesignTokens.Radius.md to raw 2
    const brokenPatch = createPatchFromEdit(
      repoDir,
      "shared/src/commonMain/kotlin/com/showcase/checkout/CheckoutScreen.kt",
      (src) => src.replace("tokenRadius = DesignTokens.Radius.md,", "tokenRadius = 2,"),
    );

    const sandbox = await createIsolatedSandbox(repoDir, "freeze", worktreesRoot);
    const treeHash = await sandbox.treeForPatch!(brokenPatch).finally(() => sandbox.cleanup());
    const ciResult = await runCandidateCiVerification({
      manifest: freezeManifest({
        schemaVersion: "m0.1", reqId: "REQ-BROKEN", revision: 1, candidateId: "REQ-BROKEN-v1-rc1",
        baseRevision, treeHash, patch: brokenPatch, platforms: ["android"],
        cases: [{ caseId: "TC-1", title: "Corner radius token check", version: 1 }],
        visualMatrix: [{ platform: "android", slotId: "default", theme: "light", fontScale: 1,
          screen: "checkout", locale: "en", deviceProfile: "android", stateVariant: "default" }],
        contract: { title: "checkout", module: "shared", prd: "", decisions: [], figmaUrl: "", frame: "",
          fields: [], intents: [], analytics: [] },
        plan: { apiVersion: "v1", baselines: [], targets: [], mappings: [{ caseId: "TC-1", scope: "shared",
          method: "com.showcase.checkout.CheckoutVisualSnapshotTest#rendersDeterministicGoldenSnapshotAndEnforcesTokens[jvm]" }] },
      }),
      repoRoot: repoDir,
      artifactsDir,
      worktreesRoot,
    });

    expect(ciResult.allPassed).toBe(false);
    expect(ciResult.tier0.executed).toBe(true);
    expect(ciResult.tier0.passed).toBe(false);
    expect(ciResult.reports.every((r) => !r.visualPassed)).toBe(true);
    expect(ciResult.reports.every((r) => r.tests.every((t) => t.status === "failed"))).toBe(true);
  });
});
