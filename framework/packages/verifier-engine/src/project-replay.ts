import { createPublicKey, randomUUID, sign, verify, type KeyObject } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  ProjectReplayProfileSchema, ProjectReplayReceiptSchema, ReplayReportSchema, ReplayRunId,
  type ProjectReplayProfile, type ProjectReplayReceipt, type ReplayReport, type ProjectReplayReview,
} from "@client-agent-os/core-types";
import { canonical, sha256, unique } from "./manifest.js";
import { decodePng } from "./pixel-diff.js";
import { projectSnapshot } from "./project-snapshot.js";
import { runJestReplay } from "./jest-replay.js";

const directory = "project-replays";
const reportNames = ["before", "after", "regression"] as const;
type Reports = Record<typeof reportNames[number], ReplayReport>;

function validateImage(p: ProjectReplayProfile, image: Buffer) {
  if (image.length > 12 * 1024 * 1024 || sha256(image) !== p.design.sha256 ||
      image.readUInt32BE(16) !== p.design.width || image.readUInt32BE(20) !== p.design.height)
    throw Error("设计参考图的摘要或尺寸不匹配");
  decodePng(image);
}

export function evaluateReplay(p: ProjectReplayProfile, reports: Reports) {
  for (const name of reportNames) {
    const { tests } = reports[name];
    unique(tests.map(t => t.suite + "#" + t.method), "测试");
    if (tests.some(t => (t.status === "failed") !== !!t.matcher))
      throw Error("失败结果必须来自可识别的断言");
    if (name === "regression") {
      const suites = new Set(tests.map(t => t.suite));
      if (suites.size !== p.suites.length || p.suites.some(s => !suites.has(s)) ||
          p.checks.some(c => !tests.some(t => t.suite === c.suite && t.method === c.method)))
        throw Error("工程回归缺少指定的套件或方法");
    } else if (tests.length !== p.probes.length || tests.some(t => t.suite !== "probe.test.js") ||
      p.probes.some(c => !tests.some(t => t.method === c.method))) throw Error("前后探针必须与冻结用例完全一致");
  }
  const reproduced = p.probes.every(c => {
    const test = reports.before.tests.find(t => t.method === c.method)!;
    if (c.before !== test.status) return false;
    if (!c.failure) return true;
    return c.failure.matcher === test.matcher &&
      (c.failure.expected === undefined || canonical(c.failure.expected) === canonical(test.expected)) &&
      (c.failure.actual === undefined || canonical(c.failure.actual) === canonical(test.actual));
  });
  const recovered = reports.after.tests.every(t => t.status === "passed");
  const regressionPassed = reports.regression.tests.filter(t => t.status === "passed").length;
  return {
    reproduced, recovered, regressionPassed,
    passed: reproduced && recovered && regressionPassed === reports.regression.tests.length,
    qaReady: false as const, integrationReady: false as const,
  };
}

export function readFile(path: string, limit: number, hash?: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || !stat.size || stat.size > limit) throw Error("无效的回放文件");
  const bytes = readFileSync(path);
  if (hash && sha256(bytes) !== hash) throw Error("回放文件摘要不一致");
  return bytes;
}

export function location(root: string, part: string) {
  const dir = join(root, part);
  if (!lstatSync(dir).isDirectory()) throw Error("回放目录无效");
  return dir;
}

// Never trust the key, the run identifier or a ready-for-QA flag supplied by a receipt.
export function reviewProjectReplay(artifacts: string, run: string, publicKey: string): { image: Buffer; review: ProjectReplayReview } {
  const dir = location(location(artifacts, directory), ReplayRunId.parse(run));
  const bytes = readFile(join(dir, "receipt.json"), 256 * 1024);
  const key = createPublicKey(publicKey);
  if (key.asymmetricKeyType !== "ed25519" || !verify(null, bytes, key, readFile(join(dir, "receipt.sig"), 64)))
    throw Error("回放签名核验失败");
  const receipt = ProjectReplayReceiptSchema.parse(JSON.parse(bytes.toString()));
  if (receipt.id !== run || receipt.beforeSha256 === receipt.afterSha256) throw Error("回放编号或文件版本不一致");
  const { profile } = receipt;
  const image = readFile(join(dir, "design.png"), 12 * 1024 * 1024, profile.design.sha256);
  readFile(join(dir, "probe.test.js"), 512 * 1024, profile.probeSha256);
  const reports = {} as Reports;
  for (const name of reportNames)
    reports[name] = ReplayReportSchema.parse(JSON.parse(readFile(join(dir, name + ".json"),
      8 * 1024 * 1024, receipt.reports[name]).toString()));
  const result = evaluateReplay(profile, reports);
  const keyFingerprint = sha256(key.export({ type: "spki", format: "der" }));
  return { image, review: { receipt, reports, result, keyFingerprint } };
}

export function outputDirectory(artifacts: string, repo: string, folder = directory) {
  const root = resolve(artifacts);
  let ancestor = root;
  while (!lstatSync(ancestor, { throwIfNoEntry: false })) ancestor = dirname(ancestor);
  const resolved = realpathSync(ancestor);
  if (resolved === repo || resolved.startsWith(repo + "/")) throw Error("证据目录不能在业务工程内");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = join(root, folder);
  if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 });
  return location(root, folder);
}

export function runProjectReplay(options: {
  repoRoot: string; artifactsDir: string; profile: unknown; design: string; probe: string; privateKey: KeyObject;
}) {
  if (options.privateKey.type !== "private" || options.privateKey.asymmetricKeyType !== "ed25519")
    throw Error("请提供回放专用的 Ed25519 私钥");
  const p = ProjectReplayProfileSchema.parse(options.profile);
  const repo = realpathSync(options.repoRoot);
  const design = readFile(options.design, 12 * 1024 * 1024, p.design.sha256);
  const probe = readFile(options.probe, 512 * 1024, p.probeSha256);
  validateImage(p, design);
  const source = projectSnapshot(repo, p);
  const root = outputDirectory(options.artifactsDir, repo);
  const { jestVersion, ...reports } = runJestReplay(repo, p, probe, source.before, source.after, source.checkSnapshot);
  evaluateReplay(p, reports);
  const id = randomUUID();
  const staging = mkdtempSync(join(root, ".pending-"));
  try {
    const hashes = {} as ProjectReplayReceipt["reports"];
    for (const name of reportNames) {
      const content = canonical(reports[name]);
      hashes[name] = sha256(content);
      writeFileSync(join(staging, name + ".json"), content);
    }
    const receipt = ProjectReplayReceiptSchema.parse({
      version: "m2.1.rn", id, profile: p, ...source.facts, nodeVersion: process.version,
      jestVersion, executedAt: new Date().toISOString(), reports: hashes,
    });
    const bytes = Buffer.from(canonical(receipt));
    writeFileSync(join(staging, "design.png"), design);
    writeFileSync(join(staging, "probe.test.js"), probe);
    writeFileSync(join(staging, "receipt.json"), bytes);
    source.checkSnapshot();
    writeFileSync(join(staging, "receipt.sig"), sign(null, bytes, options.privateKey));
    renameSync(staging, join(root, id));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  const publicKey = createPublicKey(options.privateKey).export({ type: "spki", format: "pem" }).toString();
  return reviewProjectReplay(options.artifactsDir, id, publicKey).review;
}
