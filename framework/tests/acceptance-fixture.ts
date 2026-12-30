// Ephemeral protocol fixtures only. These ZIPs model structural markers, not installable apps.
import { draftContract } from "../packages/durable-engine/src/acceptance.js";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CandidateManifest, EvidenceCard, EvidenceBundle, VerificationPlan } from "@client-agent-os/core-types";
import { encodePng, extension, sha256 } from "@client-agent-os/verifier-engine";

export function fixtureZip(root: string, name: string, files: Record<string, Buffer | string>) {
  const cwd = join(root, name);
  for (const [file, contents] of Object.entries(files)) {
    const path = join(cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
  return execFileSync("zip", ["-q", "-r", "-", "."], { cwd });
}

export function fixtureMachO(target: "ios" | "simulator" | "framework") {
  const binary = Buffer.alloc(56);
  for (const [i, n] of [0xfeedfacf, 0x100000c, 0, 2, 1, 24, 0, 0, 0x32, 24, target === "ios" ? 2 : 7].entries())
    binary.writeUInt32LE(n, i * 4);
  return binary;
}

export function fixtureApp(root: string, target: "android" | "ios" | "simulator" | "framework",
    resources: Record<string, Buffer> = {}, name = "Demo") {
  if (target === "android") {
    const dex = Buffer.alloc(112);
    dex.write("dex\n038\0");
    return fixtureZip(root, target, { "classes.dex": dex, "AndroidManifest.xml": Buffer.from([3, 0, 8, 0, 8, 0, 0, 0]), ...resources });
  }
  const app = "Payload/" + name + ".app/";
  const binary = fixtureMachO(target);
  return fixtureZip(root, target, {
    ...resources,
    [app + "Info.plist"]: "fixture", [app + (target === "framework" ? "Frameworks/Test.framework/Test" : name)]: binary,
  });
}

const reference = encodePng(2, 2, Buffer.alloc(16, 255));
const capture = encodePng(2, 2, Buffer.from([254, ...Buffer.alloc(15, 255)]));

export function fixturePlan(m: {
  platforms: CandidateManifest["platforms"];
  cases: { caseId: string }[];
  visualMatrix: Pick<CandidateManifest["visualMatrix"][number], "platform" | "slotId">[];
}): VerificationPlan {
  return {
    apiVersion: "checkout-v1",
    targets: m.platforms.map(platform => ({
      platform, appId: "fixture." + platform, channel: "internal", signingIdentity: "test-key-" + platform,
      smokeMethod: "Device#launch", integrationMethod: "Device#api",
    })),
    mappings: [
      ...m.cases.map(c => ({ caseId: c.caseId, method: "Suite#" + c.caseId, scope: "shared" as const })),
      ...m.platforms.map(scope => ({ caseId: m.cases[0]!.caseId, method: "Device#checkout", scope })),
    ],
    baselines: m.visualMatrix.map(({ platform, slotId }, i) => ({
      platform, slotId, fileKey: "file-01", nodeId: "1:" + i, designVersion: "2026-12-16.1",
      screen: "checkout", locale: "zh-CN", deviceProfile: platform + "-phone", pngSha256: sha256(reference),
    })),
  };
}

export function fixtureRunner(root: string) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const android = fixtureApp(root, "android");
  const ios = fixtureApp(root, "ios");
  return {
    publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
    write(m: CandidateManifest, attemptId: string, change?: (b: EvidenceBundle, dir: string) => void) {
      const dir = join(root, "verification", m.candidateId, "runs", attemptId);
      mkdirSync(dir, { recursive: true });
      function save(data: Buffer, ext: "png" | "xml") {
        const hash = sha256(data);
        writeFileSync(join(dir, hash + "." + ext), data);
        return hash;
      }
      const shared = Buffer.from('<testsuite name="Shared">' + m.cases.map(c =>
        '<testcase classname="Suite" name="' + c.caseId + '" time="0.012"/>').join("") + "</testsuite>");
      const bundle: EvidenceBundle = {
        schemaVersion: "m0.1", candidateId: m.candidateId, attemptId, manifestHash: m.manifestHash, sourceHash: m.sourceHash,
        treeHash: m.treeHash, runner: "test-only", toolchain: "fixture", executedAt: new Date().toISOString(),
        sharedJUnit: [save(shared, "xml")],
        reports: m.plan.targets.map(t => {
          const platform = t.platform;
          const bytes = platform === "android" ? android : ios;
          writeFileSync(join(dir, platform + "." + extension[platform]), bytes);
          const native = Buffer.from('<testsuite name="' + platform + '">' + ["checkout", "api", "launch"].map(name =>
            '<testcase classname="Device" name="' + name + '"/>').join("") + "</testsuite>");
          return {
            platform, buildId: "build-" + platform, appId: t.appId, signingIdentity: t.signingIdentity, channel: t.channel,
            artifactSha256: sha256(bytes), target: "device", device: "fixture-phone", osVersion: "fixture-os",
            junit: [save(native, "xml")],
            visuals: m.visualMatrix.filter(v => v.platform === platform).map(v => {
              const base = m.plan.baselines.find(b => b.platform === platform && b.slotId === v.slotId)!;
              return { ...v, fileKey: base.fileKey, nodeId: base.nodeId, designVersion: base.designVersion,
                source: "figma-version", capture: "device", actualSha256: save(capture, "png"), referenceSha256: save(reference, "png") };
            }),
          };
        }),
      };
      change?.(bundle, dir);
      const data = Buffer.from(JSON.stringify(bundle));
      writeFileSync(join(dir, "bundle.json"), data);
      writeFileSync(join(dir, "bundle.sig"), sign(null, data, privateKey));
      return dir;
    },
  };
}

export function testCard(): EvidenceCard {
  return {
    workflowKind: "spec_to_kmp_feature", decision: "READY_FOR_RND_REVIEW", autonomyLevel: "L2",
    runId: "test-run", driverUsed: "codex-cli", summary: "fixture", simulated: false,
    acceptanceContract: draftContract({ specId: "fixture", targetModule: "shared", title: "收藏入口", prdMarkdown: "点击后加入收藏" }),
    visualCritique: { passed: true, score: 1, tokenViolations: [], layoutFindings: [], diffSummary: "fixture" },
    baseRevision: "a".repeat(40), treeHash: "b".repeat(40), candidatePatch: "patch", unifiedDiff: "patch",
    reproTransition: "NONE", artifacts: [], fallbackDriversAttempted: [], changedFiles: ["Test.kt"],
    antiHackVerdict: { passed: true, changedFiles: ["Test.kt"], violations: [], blockedPathHits: [] },
    tier0Verification: { passed: true, executed: true, command: "fixture", durationMs: 1, snapshotArtifacts: [] },
    createdAt: new Date().toISOString(),
  };
}
