import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { CandidateManifest, PlatformTarget } from "@client-agent-os/core-types";
import { extension, inspectArtifact, nativeKind } from "./artifact.js";
import { runKmpTier0Verification } from "./kmp-runner.js";
import { sha256, verifyManifest } from "./manifest.js";
import { comparePngBuffers, loadCheckoutTokenRenderDefaults, renderCheckoutVisualPng, type PixelDiffMetrics } from "./pixel-diff.js";
import { createIsolatedSandbox } from "./sandbox.js";
import { evaluatePlatform } from "./verification.js";

export type { CandidateManifest } from "@client-agent-os/core-types";
const execFileAsync = promisify(execFile);

export interface CiVisualSlotReport extends PixelDiffMetrics {
  hasDiffPng: boolean;
  referenceSource: string;
  slotId: string;
  stateVariant: string;
}

export interface CiVerifyOptions {
  manifest: CandidateManifest;
  repoRoot: string;
  artifactsDir: string;
  worktreesRoot?: string;
  maxDiffRatioPct?: number;
  buildIdPrefix?: string;
  buildPlatforms?: boolean;
  /** Reconstruct source and archive JUnit only. Never fetch design references or invoke packaging scripts. */
  jvmOnly?: boolean;
  attemptId?: string;
  resolveReferencePng?: (slot: {
    platform: PlatformTarget;
    theme: "light" | "dark";
    fontScale: number;
    designTokensPath: string;
  }) => Promise<{ buffer: Buffer; source: string }>;
}

export type CiVerifyResult = Awaited<ReturnType<typeof runCandidateCiVerification>>;

export function archiveJUnit(cwd: string, outDir: string, tier0: Awaited<ReturnType<typeof runKmpTier0Verification>>) {
  const pending = new Set(tier0.executions.map(t => t.reportSha256));
  if (!pending.size) return;
  mkdirSync(outDir, { recursive: true });
  const folder = join(cwd, "shared/build/test-results/jvmTest");
  for (const name of readdirSync(folder).filter(f => /^TEST-.*\.xml$/.test(f))) {
    const xml = readFileSync(join(folder, name));
    const hash = sha256(xml);
    if (pending.delete(hash)) writeFileSync(join(outDir, hash + ".xml"), xml, { flag: "wx", mode: 0o600 });
  }
  if (pending.size) throw new Error("原始 JUnit 报告已改变");
}

// Local JVM, reference images and packaging are developer diagnostics. Only an independently
// attested platform run can supply the device checks consumed by the integration gate.
export async function runCandidateCiVerification(options: CiVerifyOptions) {
  const manifest = verifyManifest(options.manifest);
  const attemptId = options.attemptId ?? randomUUID();
  if (!/^[\w-]{1,160}$/.test(attemptId)) throw new Error("无效轮次编号");
  const runs = join(resolve(options.artifactsDir), "verification", manifest.candidateId, "runs");
  mkdirSync(runs, { recursive: true });
  const outDir = join(runs, attemptId);
  mkdirSync(outDir);
  const sandbox = await createIsolatedSandbox(options.repoRoot, "ci-" + attemptId, options.worktreesRoot, manifest);
  try {
    if (sandbox.baselineTree !== manifest.treeHash) throw new Error("独立重建的源码树与候选清单不一致");
    const tier0 = await runKmpTier0Verification(sandbox.cwd);
    archiveJUnit(sandbox.cwd, outDir, tier0);
    const designTokensPath = join(sandbox.cwd, "design-tokens.json");
    const snapshotDir = join(sandbox.cwd, "shared/build/reports/tier0-snapshots");
    const visualSlots: Record<string, CiVisualSlotReport> = {};
    const errors: string[] = [];
    // The showcase JVM renderer emits only the default state. Never substitute that PNG for
    // another named state, locale or screen, even when its theme and scale happen to match.
    for (const slot of options.jvmOnly ? [] : manifest.visualMatrix) {
      const { platform, theme, fontScale, stateVariant, slotId } = slot;
      const key = [platform, theme, fontScale].join("-");
      const source = join(snapshotDir, key + "-actual.png");
      if (stateVariant !== "default" || visualSlots[key] || !existsSync(source)) {
        errors.push([platform, slotId, stateVariant, "无对应 JVM 快照"].join(" · "));
        continue;
      }
      try {
        const actual = readFileSync(source);
        const ref = options.resolveReferencePng
          ? await options.resolveReferencePng({ platform, theme, fontScale, designTokensPath })
          : { buffer: renderCheckoutVisualPng({ ...loadCheckoutTokenRenderDefaults(designTokensPath), platform, theme, fontScale }),
              source: "local-token-render" };
        const { diffPngBuffer, ...metrics } = comparePngBuffers(ref.buffer, actual, { maxDiffRatioPct: options.maxDiffRatioPct });
        writeFileSync(join(outDir, key + "-reference.png"), ref.buffer);
        writeFileSync(join(outDir, key + "-actual.png"), actual);
        writeFileSync(join(outDir, key + "-diff.png"), diffPngBuffer);
        visualSlots[key] = { ...metrics, slotId, stateVariant, hasDiffPng: true, referenceSource: ref.source };
      } catch { errors.push(platform + " · " + slotId + " · 无法取得或比较诊断图"); }
    }
    const generatedAt = new Date().toISOString();
    writeFileSync(join(outDir, "visual-diff.json"), JSON.stringify({
      candidateId: manifest.candidateId, attemptId, generatedAt, diagnostic: true, slots: visualSlots, errors,
    }, null, 2));

    const reports = [];
    const packagingModes: Record<string, string> = {};
    for (const platform of manifest.platforms) {
      const report = evaluatePlatform(manifest, platform, tier0.executions, "本地 JVM 诊断，缺少独立签名的端侧验收");
      const script = join(sandbox.cwd, "platforms", platform, "build-" + platform + ".sh");
      const file = join(outDir, platform + "." + extension[platform]);
      packagingModes[platform] = "not-built";
      if (tier0.passed && !options.jvmOnly && options.buildPlatforms !== false && existsSync(script)) {
        try {
          await execFileAsync("bash", [script, file], { cwd: sandbox.cwd, timeout: 180_000, maxBuffer: 10 * 1024 * 1024 });
          const bytes = readFileSync(file);
          report.artifactKind = inspectArtifact(bytes);
          report.artifactSha256 = sha256(bytes);
          report.size = bytes.length;
          report.buildId = (options.buildIdPrefix ?? attemptId) + "-" + platform;
          packagingModes[platform] = report.artifactKind;
          if (report.artifactKind !== nativeKind[platform]) renameSync(file, join(outDir, platform + ".preview.zip"));
        } catch {
          if (existsSync(file)) renameSync(file, file + ".incomplete");
          report.blockers.unshift("构建失败，未生成可分发产物");
          packagingModes[platform] = "build-failed";
        }
      }
      reports.push(report);
    }
    const result = { candidateId: manifest.candidateId, manifestHash: manifest.manifestHash, attemptId,
      allPassed: false, generatedAt, tier0, reports, visualSlots, packagingModes, errors };
    writeFileSync(join(outDir, "diagnostic.json"), JSON.stringify(result, null, 2));
    return { ...result, outDir };
  } finally {
    await sandbox.cleanup();
  }
}
