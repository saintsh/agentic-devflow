import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ReplayTrustSchema, type ChangeReview } from "@client-agent-os/core-types";
import {
  applyProjectChange, proposeProjectChange, reviewProjectChange, verifyProjectChange,
  deliverRequirement, locateRequirement, runPageReuse, reviewPageReuse, checkReuseWorkspace, reuseFingerprint,
  prepareEntryChange, checkPredecessor, auditProjectChange, checkChangeWorkspace,
} from "@client-agent-os/durable-engine";
import { requirementModel } from "./requirement-model.js";
import { adapter, samples, generate, audit, counterexample } from "./change-model.js";

export async function projectChangeCommand(args: string[]) {
  const phase = args[1];
  const required = (name: string) => {
    const pos = args.indexOf(name);
    const value = args[pos + 1];
    if (pos < 2 || !value || value.startsWith("--")) throw Error("请提供 " + name);
    return value;
  };
  if (phase === "reuse-id") return { adapterSha256: reuseFingerprint() };
  const artifactsDir = phase === "locate" ? "" : resolve(required("--artifacts"));
  const read = (name: string) => readFileSync(required(name), "utf8");
  const predecessor = () => {
    const values = (flag: string) => args.flatMap((arg, i) => arg === flag ? [args[i + 1]] : []);
    const keys = values("--prior-trust"), dirs = values("--prior-artifacts");
    if (keys.length !== dirs.length || keys.length > 8) throw Error("须按时间顺序提供成对的前序公钥与证据目录");
    let prior: ChangeReview | undefined;
    for (const [i, file] of keys.entries()) {
      const dir = dirs[i];
      if (!file || !dir) throw Error("缺少前序路径");
      const trust = ReplayTrustSchema.parse(JSON.parse(readFileSync(file, "utf8")));
      const pin = trust[0];
      if (trust.length !== 1 || !pin?.developerKey || !pin.auditorKey) throw Error("每份清单需要唯一的前序变更和三份公钥");
      const reviewed = reviewProjectChange(resolve(dir), pin.run, pin.developerKey, pin.publicKey, pin.auditorKey);
      checkPredecessor(reviewed.proposal.plan, prior);
      if (!reviewed.result.passed) throw Error("前序审查未通过");
      prior = reviewed;
    }
    return prior;
  };
  if (phase === "locate" || phase === "deliver") {
    const single = ["--repo", "--artifacts", "--request", ...(phase === "deliver" ? ["--bundle"] : [])];
    const seen = new Set<string>();
    for (let i = 2; i < args.length; i++) {
      const flag = args[i]!;
      const repeated = phase === "deliver" && ["--prior-trust", "--prior-artifacts"].includes(flag);
      if (!repeated && (!single.includes(flag) || seen.has(flag)))
        throw Error("需求模式不接受重复参数、入口、套件或手工实现");
      seen.add(flag);
      if (flag !== "--bundle" && (!args[++i] || args[i]!.startsWith("--"))) throw Error("请提供 " + flag);
    }
    const options = { repoRoot: required("--repo"), request: JSON.parse(read("--request")), model: requirementModel };
    if (phase === "locate") {
      const { ctx, search, select } = await locateRequirement(options);
      return { mission: ctx.mission, discovery: ctx.discovery, trace: ctx.trace, search, select,
        regression: ctx.regression, overBudget: ctx.overflow };
    }
    if (!args.includes("--bundle")) throw Error("本地交付需要 --bundle");
    const review = await deliverRequirement({ ...options, artifactsDir, prior: predecessor(), generate, audit, counterexample, samples });
    if (!review.result.passed) process.exitCode = 1;
    return review;
  }
  const reuseWorkspace = () => {
    const prior = predecessor();
    if (!prior) throw Error("请提供包含原适配器的完整前序信任链");
    return { prior, repoRoot: required("--repo"), matrix: JSON.parse(read("--matrix")) };
  };
  if (phase === "reuse") {
    if (args.some(a => ["--harness", "--negative-control", "--plan", "--mission"].includes(a)))
      throw Error("复用评测不能传入手写适配器、测试或对照实现");
    const review = await runPageReuse({ ...reuseWorkspace(), artifactsDir, models: adapter,
      privateKey: createPrivateKey(readFileSync(0)) });
    return { id: review.reuse.id, keyFingerprint: review.keyFingerprint, metrics: review.metrics, result: review.result };
  }
  if (phase === "reuse-review") {
    const review = reviewPageReuse(artifactsDir, required("--run"), read("--public-key"));
    if (args.some(a => ["--repo", "--matrix", "--prior-trust", "--prior-artifacts"].includes(a)))
      checkReuseWorkspace(reuseWorkspace(), review.reuse);
    return review;
  }
  if (phase === "prepare") {
    const auto = args.includes("--auto-adapter");
    if (auto && args.includes("--harness")) throw Error("自动适配与 --harness 不能同时启用");
    return prepareEntryChange({ repoRoot: required("--repo"), mission: JSON.parse(read("--mission")),
      ...(auto ? { adapter } : { harness: readFileSync(required("--harness")) }), generate: samples, prior: predecessor() });
  }
  if (phase === "propose") {
    const proposal = await proposeProjectChange({
      repoRoot: required("--repo"), artifactsDir, plan: JSON.parse(read("--plan")), generate, audit, counterexample, prior: predecessor(),
      negativeControl: args.includes("--negative-control") ? JSON.parse(read("--negative-control")) : undefined,
      privateKey: createPrivateKey(readFileSync(0)),
    });
    return { id: proposal.id, candidateSha256: proposal.candidateSha256, original: proposal.original,
      replacement: proposal.replacement, caller: proposal.caller, generation: proposal.generation,
      ...(proposal.plan.entry?.learning && { baselineReview: proposal.baselineReview?.review.decision,
        addedSamples: [proposal.baselineReview, ...proposal.attempts ?? []].flatMap(a => a?.promotion ? [a.promotion.sample.id] : []),
        finalTestSha256: proposal.plan.testSha256 }),
      attempts: proposal.attempts?.map(a => ({ candidateSha256: a.candidateSha256, negativeControl: a.negativeControl,
        failed: a.tests.tests.filter(t => t.status === "failed").length, verdict: a.review?.decision.verdict })) };
  }
  const run = required("--run");
  const developerKey = read("--developer-key");
  if (phase === "review") {
    const review = reviewProjectChange(artifactsDir, run, developerKey, read("--public-key"),
      args.includes("--auditor-key") ? read("--auditor-key") : undefined);
    if (args.includes("--prior-trust")) checkPredecessor(review.proposal.plan, predecessor());
    if (args.includes("--repo")) checkChangeWorkspace(required("--repo"), review);
    if (!review.result.passed) process.exitCode = 1;
    return review;
  }
  const common = { artifactsDir, run, developerKey, repoRoot: required("--repo") };
  if (phase === "apply") return applyProjectChange({ ...common, candidateSha256: required("--candidate") });
  if (phase === "verify" && args.includes("--bundle"))
    return verifyProjectChange({ ...common, privateKey: createPrivateKey(readFileSync(0)) });
  if (phase === "audit") {
    const review = await auditProjectChange({ ...common, audit, publicKey: read("--public-key"),
      privateKey: createPrivateKey(readFileSync(0)) });
    if (!review.result.passed) process.exitCode = 1;
    return review;
  }
  throw Error("请选择 locate、deliver、prepare、propose、apply、verify --bundle、audit、review、reuse 或 reuse-review");
}
