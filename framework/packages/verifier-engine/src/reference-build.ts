import { createPublicKey, sign, type KeyObject } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import {
  PlatformReceiptSchema,
  PlatformRoundSchema,
  ReviewPlatformRoundSchema,
  type PlatformRound,
  type PlatformReceipt,
} from "@client-agent-os/core-types";
import { digest, sha256 } from "./manifest.js";
import { verifyNativeManifest } from "./native-receipt.js";
import { freezePlatformRound, readPlatformReceipt } from "./platform-round.js";
import { candidateTree, withSealedRnTree, type SealedRnTree } from "./rn-workspace.js";
import { buildAndroid, buildIos, referenceVersion } from "./reference-native-build.js";
import { inspectApk, inspectIpa, referenceSigning } from "./reference-signing.js";
import { inspectPlatformBuild, readEvidenceFile } from "./verification.js";

interface ReferenceConfig {
  repo: string;
  objects: string;
  sourceCache?: string;
  artifactsDir: string;
  codeKey: string;
}
type Selection = Pick<PlatformRound, "revision" | "candidateId" | "manifestHash" | "attemptId">;

function childDir(parent: string, component: string) {
  const dir = join(parent, component);
  if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw Error("构建归档路径必须是独立目录");
  return dir;
}

export function checkBuildState(value: unknown, expected: PlatformRound, codeAttempt: string) {
  const state = value as {
    round?: unknown;
    roundHash?: string;
    codeAttemptId?: string;
    reqId?: string;
    revision?: number;
    candidateId?: string;
    manifestHash?: string;
    readiness?: { codeVerified?: boolean };
    problem?: string;
    receiptHash?: string;
  };
  if (
    !state ||
    state.problem ||
    state.receiptHash ||
    state.readiness?.codeVerified !== true ||
    state.codeAttemptId !== codeAttempt ||
    state.reqId !== expected.reqId ||
    state.revision !== expected.revision ||
    state.manifestHash !== expected.manifestHash ||
    state.candidateId !== expected.candidateId ||
    state.roundHash !== digest(expected) ||
    digest(PlatformRoundSchema.parse(state.round)) !== digest(expected) ||
    Date.parse(expected.issuedAt) > Date.now()
  )
    throw Error("端侧计划已变化、未获批准或已封存");
}

// Local worker only. Neither the API nor the candidate supplies commands, output paths or keys.
export async function runReferenceBuild(base: URL, reqId: string, raw: unknown, config: ReferenceConfig, key: KeyObject) {
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) ||
    base.protocol !== "http:" ||
    base.username ||
    base.password ||
    !/^[\w-]{1,160}$/.test(reqId)
  )
    throw Error("仅允许本机工作台");
  const selected: Selection = ReviewPlatformRoundSchema.parse(raw);
  if (key.type !== "private" || key.asymmetricKeyType !== "ed25519") throw Error("需要独立的 Ed25519 构建签名密钥");
  const publicKey = createPublicKey(key).export({ format: "pem", type: "spki" }).toString();
  const { repo, objects, artifactsDir, codeKey } = config;
  const api = async (endpoint: string, body?: Selection) => {
    const response = await fetch(new URL("/api/requirements/" + reqId + "/" + endpoint, base), {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
      headers: { "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw Error("工作台拒绝 " + endpoint + " (" + response.status + ")");
    return response.json();
  };
  const manifest = verifyNativeManifest(await api("candidate"), codeKey);
  if (
    manifest.manifestHash !== selected.manifestHash ||
    manifest.reqId !== reqId ||
    manifest.candidateId !== selected.candidateId ||
    manifest.revision !== selected.revision
  )
    throw Error("未选中当前正式候选");
  const ticket = manifest.receipt.proof.ticket;
  const state = (await api("platform-round")) as { round: unknown };
  const plan = PlatformRoundSchema.parse(state.round);
  if (
    plan.attemptId !== selected.attemptId ||
    plan.tasks
      .map((t) => t.platform)
      .sort()
      .join() !== "android,ios"
  )
    throw Error("仅接受当前双端构建轮次");
  const { apple, profile } = referenceSigning(repo, ticket.subject.head, ticket.subject.module);
  const round = freezePlatformRound(manifest, { ...plan, publicKey, codeKey, profile });
  checkBuildState(state, round, ticket.attemptId);
  const { revision, candidateId, sourceHash, treeHash, attemptId, manifestHash } = round;
  const hash = await buildReferencePair(config, candidateId, attemptId, candidateTree(manifest), round.tasks, apple, key, {
    receipt: (reports) =>
      PlatformReceiptSchema.parse({
        schemaVersion: "m2.platform.receipt.v1",
        reqId,
        revision,
        candidateId,
        manifestHash,
        sourceHash,
        treeHash,
        attemptId,
        roundHash: digest(round),
        runner: "reference-local-build-v1",
        executedAt: new Date().toISOString(),
        reports,
      }),
    verify: (root) => {
      const review = readPlatformReceipt(root, round, publicKey);
      if (review.platforms.some((p) => !p.packageVerified || p.smokePassed || p.qaReady))
        throw Error("无设备构建复核失败");
      return review.receiptHash;
    },
    current: async () => checkBuildState(await api("platform-round"), round, ticket.attemptId),
  });
  const result = (await api("platform-review", selected)) as { receiptHash?: string };
  if (result.receiptHash !== hash) throw Error("工作台复核摘要不匹配");
  return result;
}

// The two scopes share one restore, native compilation, package inspection and atomic publication path.
export async function buildReferencePair(
  config: Omit<ReferenceConfig, "codeKey">,
  subjectId: string,
  attemptId: string,
  tree: SealedRnTree,
  tasks: PlatformRound["tasks"],
  apple: ReturnType<typeof referenceSigning>["apple"],
  key: KeyObject,
  seal: {
    receipt: (reports: PlatformReceipt["reports"], version: string, stage: string) => unknown;
    verify: (root: string) => string;
    current: () => Promise<void>;
  }
) {
  if (
    ![subjectId, attemptId].every((id) => /^[\w-]{1,160}$/.test(id)) ||
    tasks
      .map((t) => t.platform)
      .sort()
      .join() !== "android,ios" ||
    tasks.some((t) => !t.embedded)
  )
    throw Error("构建输入错误");
  const { repo, objects, artifactsDir } = config;
  for (const path of [repo, objects, artifactsDir])
    if (!isAbsolute(path) || realpathSync(path) !== path || !lstatSync(path).isDirectory())
      throw Error("请登记已存在的本地绝对目录");
  if ([repo, objects].some((dir) => (artifactsDir + sep).startsWith(dir + sep)))
    throw Error("禁止在源码或对象库内归档安装包");
  const runs = ["verification", subjectId, "runs"].reduce(childDir, artifactsDir);
  const final = join(runs, attemptId);
  if (existsSync(final)) throw Error("本轮已有归档，请直接复核");
  const lock = join(runs, "." + attemptId + ".lock");
  mkdirSync(lock, { mode: 0o700 });
  try {
    if (existsSync(final)) throw Error("本轮已有归档，请直接复核");
    const logs = mkdtempSync(join(childDir(artifactsDir, "build-logs"), attemptId + "-"));
    const stage = ["verification", subjectId, "runs", attemptId].reduce(childDir, lock);
    const builds = await withSealedRnTree(repo, objects, tree, [artifactsDir], async (root) => {
      const jobs = await Promise.allSettled([
        buildAndroid(root, stage, logs, config.sourceCache),
        buildIos(repo, root, stage, logs, apple),
      ]);
      const errors = jobs.flatMap((j) => (j.status === "rejected" ? [String(j.reason)] : []));
      if (errors.length) throw Error(errors.join("\n"));
      const [android, ios] = jobs.map((j) => {
        if (j.status === "rejected") throw j.reason;
        return j.value;
      });
      return { android, ios, ...referenceVersion(root) };
    });
    const reports = tasks.map((task) => {
      const { platform, buildTaskId } = task;
      if (platform === "harmonyos" || !task.embedded) throw Error("未登记双端内置包");
      const file = platform === "android" ? "android.apk" : "ios.ipa";
      const artifactSha256 = sha256(readEvidenceFile(stage, file, undefined, 512 * 1024 * 1024));
      const facts = (platform === "android" ? inspectApk : inspectIpa)(join(stage, file));
      const { appId, signingIdentity, channel, buildId } = facts;
      if (facts.version !== builds.version || buildId !== builds.buildId)
        throw Error("应用版本或构建号与批准工程不一致");
      const report = {
        platform,
        buildTaskId,
        appId,
        signingIdentity,
        channel,
        buildId,
        artifactSha256,
        ...builds[platform]!,
        target: "device" as const,
      };
      const check = inspectPlatformBuild(stage, platform, task, report, task.embedded);
      if (check.blockers.length) throw Error(platform + " " + check.blockers.join(" · "));
      return report;
    });
    const receipt = seal.receipt(reports, builds.version, stage);
    const bytes = Buffer.from(JSON.stringify(receipt));
    writeFileSync(join(stage, "platform.json"), bytes, { flag: "wx", mode: 0o600 });
    writeFileSync(join(stage, "platform.sig"), sign(null, bytes, key), { flag: "wx", mode: 0o600 });
    const hash = seal.verify(lock);
    if (hash !== sha256(bytes)) throw Error("签名回执与本轮产物不一致");
    await seal.current();
    if (existsSync(final)) throw Error("构建归档已存在");
    renameSync(stage, final);
    return hash;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
