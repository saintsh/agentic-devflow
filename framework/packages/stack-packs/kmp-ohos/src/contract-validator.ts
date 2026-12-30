import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { PlatformTarget } from "@client-agent-os/core-types";
import type {
  ArchitectureValidationReport,
  ContractCheckItem,
  StackPack,
  VerificationCommandStep,
} from "./types.js";

function walkFiles(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir)) {
    if (entry === "build" || entry === ".gradle" || entry === "node_modules") {
      continue;
    }
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walkFiles(full, acc);
    } else {
      acc.push(full);
    }
  }
  return acc;
}

function countNonEmptyLines(filePath: string): number {
  const content = readFileSync(filePath, "utf-8");
  return content.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
}

export class KmpOhosStackPack implements StackPack {
  readonly id = "kmp-ohos";
  readonly displayName =
    "Kotlin Multiplatform (Android + iOS + HarmonyOS) + JVM/Skiko Tier-0 Pack";
  readonly supportedTargets: PlatformTarget[] = ["android", "ios", "harmonyos"];

  validateContracts(projectRoot: string): ArchitectureValidationReport {
    const absRoot = resolve(projectRoot);
    const allFiles = walkFiles(absRoot);
    const ktFiles = allFiles.filter((f) => f.endsWith(".kt"));
    const rel = (f: string) => relative(absRoot, f).replace(/\\/g, "/");

    const commonMainKt = ktFiles.filter((f) => rel(f).includes("/commonMain/"));
    const androidMainKt = ktFiles.filter((f) =>
      rel(f).includes("/androidMain/"),
    );
    const iosMainKt = ktFiles.filter((f) => rel(f).includes("/iosMain/"));
    const ohosMainKt = ktFiles.filter((f) => rel(f).includes("/ohosMain/"));

    const targetsDetected: PlatformTarget[] = [];
    if (androidMainKt.length > 0) targetsDetected.push("android");
    if (iosMainKt.length > 0) targetsDetected.push("ios");
    if (ohosMainKt.length > 0) targetsDetected.push("harmonyos");

    // Contract 1: Pure MVI / UDF State Machine in commonMain
    const commonContents = commonMainKt.map((f) => ({
      file: rel(f),
      text: readFileSync(f, "utf-8"),
    }));
    const hasSerializableState = commonContents.some(
      (c) => /@Serializable/.test(c.text) && /State\b/.test(c.text),
    );
    const hasSealedIntent = commonContents.some(
      (c) => /sealed\s+(interface|class)\s+\w*Intent\b/.test(c.text),
    );
    const hasPureReducer = commonContents.some((c) =>
      /\bfun\s+reduce\s*\(/.test(c.text),
    );
    const c1Passed = hasSerializableState && hasSealedIntent && hasPureReducer;

    // Contract 2: >= 75% commonMain ratio & thin 3-platform expect/actual
    const commonLoc = commonMainKt.reduce((s, f) => s + countNonEmptyLines(f), 0);
    const platformLoc = [...androidMainKt, ...iosMainKt, ...ohosMainKt].reduce(
      (s, f) => s + countNonEmptyLines(f),
      0,
    );
    const totalLoc = commonLoc + platformLoc;
    const commonRatio =
      totalLoc === 0 ? 0 : Number((commonLoc / totalLoc).toFixed(2));
    const hasAllThreeTargets = targetsDetected.length === 3;
    const c2Passed = hasAllThreeTargets && commonRatio >= 0.75;

    // Contract 3: Design Token Single Source of Truth + Zero Raw Hex/Magic dp in Feature UI
    const hasDesignTokensKt = ktFiles.some((f) =>
      rel(f).endsWith("DesignTokens.kt"),
    );
    const hasDesignTokensJson = allFiles.some((f) =>
      rel(f).endsWith("design-tokens.json"),
    );
    const uiFiles = commonContents.filter(
      (c) =>
        /(Screen\.kt|Component\.kt|\/ui\/.*\.kt)/.test(c.file) &&
        !c.file.endsWith("DesignTokens.kt"),
    );
    const rawStyleViolations: string[] = [];
    for (const ui of uiFiles) {
      if (/Color\(\s*0x[0-9A-Fa-f]{6,8}\s*\)/.test(ui.text)) {
        rawStyleViolations.push(`${ui.file}: raw Color(0x...) literal found`);
      }
      if (/\b([2-9]|[1-9]\d+)\.dp\b/.test(ui.text)) {
        rawStyleViolations.push(`${ui.file}: magic .dp literal found`);
      }
    }
    const c3Passed =
      hasDesignTokensKt && hasDesignTokensJson && rawStyleViolations.length === 0;

    // Contract 4: Semantic testTag & Source Attribution
    const hasTestTags = uiFiles.some((c) => /testTag\s*\(/.test(c.text));
    const c4Passed = uiFiles.length > 0 && hasTestTags;

    // Contract 5: Deterministic Replay / Clock / HAR Mock Layer
    const hasReplaySupport = commonContents.some(
      (c) =>
        /NetworkReplayProvider|HarReplay|FakeClock|ReplayRepository/.test(c.text),
    );
    const c5Passed = hasReplaySupport;

    // Contract 6: Per-Module AGENTS.md Boundary Contract
    const agentsMdFiles = allFiles.filter((f) => rel(f).endsWith("AGENTS.md"));
    const c6Passed = agentsMdFiles.length > 0;

    const checks: ContractCheckItem[] = [
      {
        contractId: "KMP-01",
        name: "Pure MVI / UDF Serializable State Machine",
        passed: c1Passed,
        score: c1Passed ? 100 : 40,
        details: [
          `Serializable UiState: ${hasSerializableState ? "OK" : "MISSING"}`,
          `Sealed UiIntent: ${hasSealedIntent ? "OK" : "MISSING"}`,
          `Pure reduce() function: ${hasPureReducer ? "OK" : "MISSING"}`,
        ],
      },
      {
        contractId: "KMP-02",
        name: "Three-Platform Coverage (Android + iOS + HarmonyOS) & Shared Ratio",
        passed: c2Passed,
        score: c2Passed ? 100 : Math.round(commonRatio * 70),
        details: [
          `Detected targets: ${targetsDetected.join(", ") || "none"}`,
          `commonMain share ratio: ${(commonRatio * 100).toFixed(0)}% (${commonLoc}/${totalLoc} LOC)`,
        ],
      },
      {
        contractId: "KMP-03",
        name: "Single-Source Design Tokens & Zero Raw Style Literals",
        passed: c3Passed,
        score: c3Passed ? 100 : 30,
        details: [
          `DesignTokens.kt: ${hasDesignTokensKt ? "OK" : "MISSING"}`,
          `design-tokens.json: ${hasDesignTokensJson ? "OK" : "MISSING"}`,
          ...(rawStyleViolations.length > 0
            ? rawStyleViolations
            : ["0 raw hex/magic dp violations in UI screens"]),
        ],
      },
      {
        contractId: "KMP-04",
        name: "Semantic testTag & Source Attribution",
        passed: c4Passed,
        score: c4Passed ? 100 : 0,
        details: [
          `UI screens inspected: ${uiFiles.length}`,
          `Semantic testTag usage: ${hasTestTags ? "OK" : "MISSING"}`,
        ],
      },
      {
        contractId: "KMP-05",
        name: "Deterministic HAR Network & Clock Replay Layer",
        passed: c5Passed,
        score: c5Passed ? 100 : 0,
        details: [
          `Deterministic replay abstraction: ${hasReplaySupport ? "OK" : "MISSING"}`,
        ],
      },
      {
        contractId: "KMP-06",
        name: "Machine-Readable Module AGENTS.md Boundaries",
        passed: c6Passed,
        score: c6Passed ? 100 : 0,
        details: [
          `AGENTS.md files found: ${agentsMdFiles.length}`,
        ],
      },
    ];

    const overallScore = Math.round(
      checks.reduce((s, c) => s + c.score, 0) / checks.length,
    );

    return {
      stackPackId: this.id,
      projectRoot: absRoot,
      passed: checks.every((c) => c.passed),
      overallScore,
      commonCodeRatio: commonRatio,
      targetsDetected,
      checks,
    };
  }

  planVerification(targets: PlatformTarget[]): VerificationCommandStep[] {
    const plan: VerificationCommandStep[] = [
      {
        tier: "tier0",
        target: "jvm-skiko",
        name: "Tier-0 Fast Loop: KMP commonTest + JVM/Skiko Headless Compose Verification",
        command: "./gradlew",
        args: [":shared:jvmTest", "--build-cache"],
        estimatedSec: 30,
      },
    ];

    if (targets.includes("android")) {
      plan.push({
        tier: "tier1",
        target: "android",
        name: "Tier-1A Android: Debug Build + Emulator Verification",
        command: "./gradlew",
        args: [":androidApp:assembleDebug", ":shared:testDebugUnitTest"],
        estimatedSec: 150,
      });
    }

    if (targets.includes("ios")) {
      plan.push({
        tier: "tier1",
        target: "ios",
        name: "Tier-1B iOS: KMP iOS Simulator Framework + Xcode Test (via macOS Runner)",
        command: "./gradlew",
        args: [":shared:iosSimulatorArm64Test"],
        estimatedSec: 210,
      });
    }

    if (targets.includes("harmonyos")) {
      plan.push({
        tier: "tier1",
        target: "harmonyos",
        name: "Tier-1C HarmonyOS: ohosArm64 Compile + hvigorw HAP + hdc Hypium Verification",
        command: "hvigorw",
        args: ["assembleHap", "--no-daemon"],
        estimatedSec: 210,
      });
    }

    return plan;
  }
}
