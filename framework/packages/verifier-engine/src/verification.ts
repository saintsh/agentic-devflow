import { createPublicKey, verify } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { JvmReceiptSchema, EvidenceBundleSchema, type CandidateManifest, type EvidenceBundle, type PlatformTarget } from "@client-agent-os/core-types";
import { embeddedBundle, extension, inspectArtifact, kindLabel, nativeKind, type ArtifactKind } from "./artifact.js";
import { policy, sha256, unique, verifyManifest } from "./manifest.js";
import { comparePngBuffers } from "./pixel-diff.js";
import { caseResults, parseJUnit, type CaseResult, type Execution } from "./test-evidence.js";

export interface VisualResult {
  slotId: string;
  stateVariant: string;
  theme: string;
  fontScale: number;
  screen: string;
  locale: string;
  deviceProfile: string;
  status: "passed" | "failed" | "blocked";
  reason: string;
  referenceSha256?: string;
  actualSha256?: string;
  diffRatioPct?: number;
}

export interface PlatformEvidence {
  platform: PlatformTarget;
  tests: CaseResult[];
  visuals: VisualResult[];
  blockers: string[];
  artifactKind?: ArtifactKind;
  artifactSha256?: string;
  buildId?: string;
  channel?: string;
  size?: number;
  smokePassed: boolean;
  integrationPassed: boolean;
  qaReady: boolean;
  visualPassed: boolean;
  failed: boolean;
}

export interface VerificationResult {
  attemptId: string;
  origin: "signed-ci" | "signed-jvm" | "diagnostic" | "untrusted";
  runner?: string;
  keyFingerprint?: string;
  toolchain?: string;
  executedAt?: string;
  bundleSha256?: string;
  bundle?: EvidenceBundle;
  jvmPassed?: boolean;
  diagnostic?: {
    executed: boolean;
    passed: boolean;
    durationMs?: number;
    errors: string[];
    references?: Record<string, string>;
  };
  shared: Execution[];
  platforms: PlatformEvidence[];
}

export function evidenceDirectory(root: string, candidateId: string, attemptId: string) {
  if (![candidateId, attemptId].every(id => /^[\w-]{1,160}$/.test(id))) throw new Error("无效的候选或轮次编号");
  let dir = root;
  for (const part of ["verification", candidateId, "runs", attemptId]) {
    dir = join(dir, part);
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error("缺少独立验收轮次或目录无效");
  }
  return dir;
}

export function readEvidenceFile(dir: string, file: string, hash?: string, limit = 16 * 1024 * 1024) {
  if (!/^[\w-]+\.[a-z]+$/.test(file)) throw Error("证据文件名称无效");
  const path = join(dir, file);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isFile() || !info.size || info.size > limit) throw new Error("缺少有效证据文件 " + file);
  const bytes = readFileSync(path);
  if (hash && sha256(bytes) !== hash) throw new Error(file + " 摘要与报告不一致");
  return bytes;
}

export function readMethods(dir: string, hashes: string[]) {
  unique(hashes, "JUnit 报告");
  const methods = hashes.flatMap(hash => parseJUnit(readEvidenceFile(dir, hash + ".xml", hash)));
  unique(methods.map(m => m.method), "测试方法");
  return methods;
}

type Report = EvidenceBundle["reports"][number];
export function verifyEvidenceSignature(dir: string, file: "bundle.sig" | "platform.sig" | "device.sig", bytes: Buffer, pem: string) {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== "ed25519" || !verify(null, bytes, key, readEvidenceFile(dir, file, undefined, 64)))
    throw new Error("独立 CI 签名无效");
  return sha256(key.export({ type: "spki", format: "der" }));
}

// CI attests identity and signing facts. Independently verify the actual package and embedded bytes.
export function inspectPlatformBuild(dir: string, platform: PlatformTarget,
    target: Pick<Report, "appId" | "signingIdentity" | "channel"> | undefined,
    report: Pick<Report, "target" | "appId" | "signingIdentity" | "channel" | "artifactSha256">,
    embedded?: { sha256: string; size: number }) {
  const blockers: string[] = [];
  let artifactKind: ArtifactKind | undefined, size: number | undefined;
  if (report.target !== "device") blockers.push("安装目标并非真机");
  if (report.appId !== target?.appId) blockers.push("应用 ID 不匹配");
  if (report.signingIdentity !== target?.signingIdentity) blockers.push("应用签名身份不匹配");
  if (report.channel !== target?.channel) blockers.push("渠道不匹配");
  try {
    const bytes = readEvidenceFile(dir, platform + "." + extension[platform], report.artifactSha256, 512 * 1024 * 1024);
    artifactKind = inspectArtifact(bytes);
    size = bytes.length;
    if (artifactKind !== nativeKind[platform]) blockers.push(kindLabel[artifactKind] + " 不适用于该平台真机提测");
    else if (embedded) {
      try {
        const raw = embeddedBundle(bytes, platform, embedded.size);
        if (raw.length !== embedded.size || sha256(raw) !== embedded.sha256) throw Error();
      } catch { blockers.push("安装包中的 RN 内置包与代码回执不一致"); }
    }
  } catch (e) { blockers.push(message(e)); }
  return { blockers, size, artifactKind };
}

function verifyVisual(dir: string, manifest: CandidateManifest, slot: CandidateManifest["visualMatrix"][number],
  report?: Report): VisualResult {
  const base = manifest.plan.baselines.find(b => b.platform === slot.platform && b.slotId === slot.slotId);
  const found = report?.visuals.filter(v => v.slotId === slot.slotId) ?? [];
  const item = found[0];
  const blocked = (reason: string): VisualResult => ({ ...slot, status: "blocked", reason });
  if (!base) return blocked("缺少已冻结的正式设计基线");
  if (!item) return blocked("缺少当前构建的端侧截图");
  if (found.length !== 1) return blocked("重复的视觉状态");
  if (item.platform !== slot.platform || item.stateVariant !== slot.stateVariant || item.theme !== slot.theme ||
      item.fontScale !== slot.fontScale || item.screen !== slot.screen || item.locale !== slot.locale ||
      item.deviceProfile !== slot.deviceProfile || item.fileKey !== base.fileKey || item.nodeId !== base.nodeId ||
      item.designVersion !== base.designVersion || item.referenceSha256 !== base.pngSha256)
    return blocked("平台、状态、环境或设计版本不匹配");
  try {
    const png = (hash: string) => {
      const bytes = readEvidenceFile(dir, hash + ".png", hash, 32 * 1024 * 1024);
      const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
      if (!w || !h || w > 8192 || h > 8192 || w * h > 16_000_000) throw new Error("截图尺寸无效");
      return bytes;
    };
    const diff = comparePngBuffers(png(item.referenceSha256), png(item.actualSha256), policy);
    const passed = diff.matched && !diff.dimensionMismatch;
    return { ...slot, status: passed ? "passed" : "failed", reason: passed ? "端侧截图匹配" : "尺寸或像素差异超限",
      diffRatioPct: diff.diffRatioPct, referenceSha256: item.referenceSha256, actualSha256: item.actualSha256 };
  } catch (e) { return blocked(message(e)); }
}
const message = (e: unknown) => e instanceof Error ? e.message : "证据不可读取";

export function evaluatePlatform(manifest: CandidateManifest, platform: PlatformTarget, shared: Execution[],
  reason?: string, dir = "", report?: Report): PlatformEvidence {
  const blockers: string[] = reason ? [reason] : [];
  const target = manifest.plan.targets.find(t => t.platform === platform);
  let artifactKind: ArtifactKind | undefined;
  let size: number | undefined;
  let native: Execution[] = [];
  if (!target) blockers.push("缺少目标应用、签名及渠道契约");
  if (report) {
    const build = inspectPlatformBuild(dir, platform, target, report);
    ({ artifactKind, size } = build);
    blockers.push(...build.blockers);
    try { native = readMethods(dir, report.junit); } catch (e) { blockers.push(message(e)); }
  }
  const passed = (id?: string) => native.some(m => m.method === id && m.status === "passed");
  const smokePassed = passed(target?.smokeMethod);
  const integrationPassed = passed(target?.integrationMethod);
  if (!smokePassed) blockers.push("缺少通过的真机安装与启动冒烟");
  const qaReady = !!report && !blockers.length;
  if (!integrationPassed) blockers.push("缺少通过的接口联调测试");
  const failed = [...native, ...shared].some(m => m.status === "failed" || m.status === "error");
  if (failed) blockers.push("原始报告存在失败或执行错误");
  const tests = caseResults(manifest, platform, shared, native);
  for (const t of tests) if (t.reason) blockers.push(t.caseId + " · " + t.reason);
  const slots = manifest.visualMatrix.filter(s => s.platform === platform);
  const visuals = slots.map(slot => verifyVisual(dir, manifest, slot, report));
  const extra = report?.visuals.some(v => !slots.some(s => s.slotId === v.slotId));
  if (extra) blockers.push("视觉报告包含契约外状态");
  for (const v of visuals) if (v.status !== "passed") blockers.push(v.slotId + " · " + v.stateVariant + " · " + v.reason);
  return { platform, tests, visuals, blockers, artifactKind, size, buildId: report?.buildId,
    artifactSha256: report?.artifactSha256, channel: report?.channel, smokePassed, integrationPassed, qaReady,
    visualPassed: qaReady && !extra && !!slots.length && visuals.every(v => v.status === "passed"),
    failed: failed || visuals.some(v => v.status === "failed") };
}

export function readJvmReceipt(root: string, raw: CandidateManifest, attemptId: string, publicKey?: string): VerificationResult {
  const manifest = verifyManifest(raw);
  if (!publicKey) throw new Error("未配置共享层独立复核公钥");
  const dir = evidenceDirectory(root, manifest.candidateId, attemptId);
  const bytes = readEvidenceFile(dir, "jvm.json");
  const key = createPublicKey(publicKey);
  if (key.asymmetricKeyType !== "ed25519" || !verify(null, bytes, key, readEvidenceFile(dir, "jvm.sig")))
    throw new Error("共享层回执签名无效");
  const receipt = JvmReceiptSchema.parse(JSON.parse(bytes.toString("utf8")));
  if (receipt.candidateId !== manifest.candidateId || receipt.attemptId !== attemptId ||
      receipt.manifestHash !== manifest.manifestHash || receipt.sourceHash !== manifest.sourceHash ||
      receipt.treeHash !== manifest.treeHash) throw new Error("共享层回执与当前任务不匹配");
  const shared = readMethods(dir, receipt.sharedJUnit);
  const jvmPassed = receipt.passed && shared.some(m => m.status === "passed") &&
    !shared.some(m => m.status === "failed" || m.status === "error");
  return { attemptId, origin: "signed-jvm", runner: receipt.runner, toolchain: receipt.toolchain,
    executedAt: receipt.executedAt, keyFingerprint: sha256(key.export({ type: "spki", format: "der" })),
    bundleSha256: sha256(bytes), shared, jvmPassed,
    platforms: manifest.platforms.map(p => evaluatePlatform(manifest, p, shared, "仅复核共享 JVM，缺少端侧验收")) };
}

export function readVerification(root: string, raw: CandidateManifest, attemptId: string, publicKey?: string): VerificationResult {
  const manifest = verifyManifest(raw);
  let bundleSha256: string | undefined;
  try {
    const dir = evidenceDirectory(root, manifest.candidateId, attemptId);
    const bytes = readEvidenceFile(dir, "bundle.json");
    bundleSha256 = sha256(bytes);
    if (!publicKey) throw new Error("未配置独立 CI 公钥，来源未验证");
    const keyFingerprint = verifyEvidenceSignature(dir, "bundle.sig", bytes, publicKey);
    const parsed = EvidenceBundleSchema.safeParse(JSON.parse(bytes.toString("utf8")));
    if (!parsed.success) throw new Error("验收报告格式或来源无效 · " + parsed.error.issues[0]?.path.join("."));
    const bundle = parsed.data;
    if (bundle.candidateId !== manifest.candidateId || bundle.attemptId !== attemptId ||
        bundle.sourceHash !== manifest.sourceHash || bundle.treeHash !== manifest.treeHash ||
        bundle.manifestHash !== manifest.manifestHash) throw new Error("候选版本、源码树、清单摘要或执行轮次不一致");
    unique(bundle.reports.map(r => r.platform), "平台报告");
    unique([...bundle.sharedJUnit, ...bundle.reports.flatMap(r => r.junit)], "跨范围 JUnit 报告");
    if (bundle.reports.some(r => !manifest.platforms.includes(r.platform))) throw new Error("报告包含契约外平台");
    const shared = readMethods(dir, bundle.sharedJUnit);
    if (!shared.some(m => m.status === "passed")) throw new Error("缺少必需的共享层单测执行证据");
    return { attemptId, origin: "signed-ci", runner: bundle.runner, keyFingerprint,
      toolchain: bundle.toolchain, executedAt: bundle.executedAt, bundleSha256, bundle, shared,
      platforms: manifest.platforms.map(p => {
        const report = bundle.reports.find(r => r.platform === p);
        return evaluatePlatform(manifest, p, shared, report ? undefined : "缺少平台报告", dir, report);
      }) };
  } catch (e) {
    return { attemptId, bundleSha256, origin: "untrusted", shared: [],
      platforms: manifest.platforms.map(p => evaluatePlatform(manifest, p, [], message(e))) };
  }
}
