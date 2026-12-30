import { flowInput } from "./flow-promotion.js";
import type { NativeFlow } from "@client-agent-os/core-types";
import { repairContext } from "./native-drafts.js";
import { NativeReviewSubmissionSchema } from "@client-agent-os/core-types";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { contractKey, DeliveryError, type RequirementLifecycleStore, type Task } from "@client-agent-os/durable-engine";
import { digest, nativeKeyId, sha256 } from "@client-agent-os/verifier-engine";
import { nativeSnapshot, validateDraft, type NativeCheck, type NativeProfile, type NativeWork, type WorkerReport } from "@client-agent-os/verifier-engine/native";
import type { CodeProof } from "@client-agent-os/core-types";

type Draft = NonNullable<NativeWork["draft"]>;
type Turn = { hash: string; parent?: string; proposal: Draft };
type Plan = { mode: string; contract: string; policy: string; tree: string; head: string; module: string; baselineTests: number };

export function resultSummary(visible: NativeCheck, independent: NativeCheck) {
  const original = visible.original ?? [];
  return { originalFailures: original.filter(r => r.kind === "assertion").length,
    originalControls: original.filter(r => r.kind === "pass").length, tests: visible.tests?.length,
    published: visible.published?.length, independent: independent.independent?.length, suites: independent.suites,
    regression: independent.regression, callers: independent.callers };
}

// The authority file contains only verification keys, identifiers and credential digests.
export class NativeAuthority {
  readonly trust: NonNullable<RequirementLifecycleStore["promotions"]["authority"]>;
  readonly materialize: NonNullable<RequirementLifecycleStore["promotions"]["input"]>;
  constructor(private store: RequirementLifecycleStore, private profile: NativeProfile | NativeFlow, private path: string, register = true) {
    if (realpathSync(path).startsWith(profile.repo + "/") || profile.mode !== "review")
      throw Error("研发授权必须在业务仓库之外且只适用于审查模式");
    if (profile.version === "reference.flow.v1" && profile.contract?.version !== "host-v2")
      throw new DeliveryError("跨模块正式候选须登记逐项和组合验证契约", 403);
    const initial = this.config();
    this.trust = (module) => {
      if (module !== profile.module) throw new DeliveryError("模块授权不匹配", 403);
      const current = this.config();
      if (current.hash !== initial.hash) throw new DeliveryError("研发授权已变化，请重新加载", 403);
      return { publicKey: current.publicKey, previousKeys: current.previousKeys, reviewer: current.reviewer, hash: current.hash };
    };
    this.materialize = (job, r, authority) => {
      const profile = this.profile;
      if (profile.version === "reference.flow.v1") return flowInput(store, profile, job, r, authority);
      const read = <T>(name: string) => store.tasks.nativeRead<T>(job.jobId, name);
      const outcome = read<{ status: string; hash: string; turn: 1 | 2 }>("outcome");
      const plan = read<Plan>("plan");
      if (!outcome || outcome.status !== "review" || !plan || plan.mode !== "review" ||
          r.platforms.slice().sort().join(",") !== "android,ios" || plan.contract !== contractKey(r) ||
          plan.policy !== job.body.nativeSpec || plan.module !== r.targetModule || plan.tree !== profile.tree ||
          plan.head !== profile.head || outcome.turn !== job.calls || digest(store.tasks.result(job.jobId)) !== digest(outcome))
        throw new DeliveryError("缺少本版可审查的封存结论");
      const n = outcome.turn, turn = read<Turn>("turn-" + n), prior = n === 2 ? read<Turn>("turn-1") : undefined;
      const visible = read<WorkerReport>("public-" + n);
      const independent = read<NativeCheck>("independent");
      if (!turn || (n === 2 && !prior) || turn.parent !== prior?.hash || outcome.hash !== turn.hash ||
          turn.hash !== digest([job.key, n, prior?.hash, turn.proposal]) || !visible?.diff || visible.check?.status !== "pass" ||
          independent?.status !== "pass" || independent.regression! < plan.baselineTests)
        throw new DeliveryError("草稿或独立检查记录不完整");
      if (digest(nativeSnapshot(profile.repo)) !== digest({ head: profile.head, tree: profile.tree }))
        throw new DeliveryError("业务基线已变化，请重新出稿");
      const { pair, diff } = validateDraft(profile, turn.proposal);
      if (diff !== visible.diff) throw new DeliveryError("累计差异与封存草稿不一致");
      const summary = resultSummary(visible.check, independent);
      const context=repairContext(store,profile,job);
      if (context && (!visible.check.repair || visible.check.repair.length!==context.labels.length ||
          visible.check.repair.some((v,i)=>v.label!==context.labels[i] || !v.methods.length || !v.controls.length)))
        throw new DeliveryError("缺少逐项修复前后证据");
      const subject = { reqId: r.reqId, revision: r.revision, jobId: job.jobId, module: r.targetModule,
        platforms: ["android","ios"] as ["android","ios"], parentId: job.candidateId??null, parentAttempt: job.baseAttempt??null,
        repair:context && {parentManifest:context.feedback.manifestHash,parentProposal:digest(context.parent),
          feedback:digest(context.feedback),verification:digest(visible.check.repair)},
        head: plan.head, tree: plan.tree, policy: plan.policy, contract: plan.contract, profile: digest(profile),
        plan: digest(plan), draft: turn.hash, turn: n, proposal: digest(turn.proposal), patch: sha256(diff),
        checks: digest([visible.check, independent]), authority };
      return { subject, repair:context, proposal: turn.proposal, patch: diff, check: (p: CodeProof) => {
        const { methods, ...results } = p.results;
        if (digest(results) !== digest(summary) || p.files.source !== profile.source || p.files.test !== profile.reference ||
            p.files.sourceHash !== sha256(pair[0]![1]) || p.files.testHash !== sha256(pair[1]![1]))
          throw new DeliveryError("回执文件或调用方证据错绑");
      } };
    };
    if (register) {
      store.promotions.authority = this.trust;
      store.promotions.input = this.materialize;
    }
  }

  private config() {
    const a = JSON.parse(readFileSync(this.path, "utf8")) as {
      module: string; profile: string; publicKey: string; reviewer: string; tokenSha256: string; previousKeys?:string[];
      signers?:Record<"designer"|"qa",{reviewer:string;tokenSha256:string}> };
    if ((a.previousKeys !== undefined && !Array.isArray(a.previousKeys)) || a.module !== this.profile.module || a.profile !== digest(this.profile) || !/^[\w-]{1,80}$/.test(a.reviewer) ||
        !/^[a-f0-9]{64}$/.test(a.tokenSha256) || a.reviewer === "local")
      throw new DeliveryError("本地研发授权无效", 403);
    nativeKeyId(a.publicKey);
    for(const key of a.previousKeys??[]) nativeKeyId(key);
    if(a.signers){
      const signers=[a,a.signers.designer,a.signers.qa];
      if(signers.some(s=>!s || s.reviewer==="local" || !/^[\w-]{1,80}$/.test(s.reviewer) || !/^[a-f0-9]{64}$/.test(s.tokenSha256)) ||
        new Set(signers.map(s=>s.tokenSha256)).size!==3 || new Set(signers.map(s=>s.reviewer)).size!==3)
        throw new DeliveryError("审批、设计和 QA 需要三个独立的本地凭证");
    }
    return { ...a, hash: digest(a) };
  }

  get signoffEnabled() {
    try {
      const config = this.config();
      return !!config.signers && this.trust(this.profile.module).hash === config.hash;
    } catch { return false; }
  }

  signoff(id:string,body:unknown,authorization?:string) {
    const data=NativeReviewSubmissionSchema.parse(body);
    const auth=this.config(), signer=auth.signers?.[data.role];
    const token=/^Bearer (\S+)$/.exec(authorization??"")?.[1];
    if(!signer || !token || this.store.promotions.authority?.(this.profile.module).hash!==auth.hash ||
      !timingSafeEqual(createHash("sha256").update(token).digest(),Buffer.from(signer.tokenSha256,"hex")))
      throw new DeliveryError("需要对应角色的独立签收凭证",403);
    return this.store.tasks.as(signer.reviewer,()=>this.store.nativeSignoff(id,data,signer.reviewer));
  }

  view(job: Task) {
    const step = this.store.promotions.latest(job.jobId);
    if (!step) return { phase: "available" };
    const { phase, ticket, receipt, approval } = step;
    const expired = phase !== "approved" && Date.now() >= Date.parse(ticket.expiresAt);
    return { phase: expired ? "expired" : phase, attemptId: ticket.attemptId, keyId: ticket.keyId,
      expiresAt: ticket.expiresAt, receiptHash: receipt && digest(receipt), proof: receipt?.proof, approval };
  }

  dispatch(id: string, action: string, body: Record<string,unknown>, authorization?: string) {
    const { tasks, promotions } = this.store;
    try {
      const fields = (...names: string[]) => {
        if (Object.keys(body).length !== names.length || names.some(k => typeof body[k] !== (k === "revision" ? "number" : "string")))
          throw new DeliveryError("请求参数不完整或有未授权字段", 400);
      };
      if (action === "approve") {
        fields("revision", "draft", "receiptHash", "requestId");
        const auth = this.config();
        const token = /^Bearer (\S+)$/.exec(authorization ?? "")?.[1];
        if (!token || !timingSafeEqual(createHash("sha256").update(token).digest(), Buffer.from(auth.tokenSha256, "hex")))
          throw new DeliveryError("需要已登记的研发审批凭证", 403);
        return tasks.as(auth.reviewer, () => promotions.approve(id, body as Parameters<typeof promotions.approve>[1]));
      }
      if (action === "rebuild") {
        fields("revision", "draft");
        return promotions.request(id, Number(body.revision), String(body.draft));
      }
      return tasks.as("rn-verifier", () => {
        if (action === "code-receipt") return promotions.receive(id, body);
        fields("signature");
        if (action !== "claim-rebuild" && action !== "fail-rebuild") throw new DeliveryError("不支持的复建请求");
        return promotions.runner(id, action === "claim-rebuild" ? "claim" : "fail", String(body.signature));
      });
    } catch (error) {
      if (error instanceof DeliveryError) throw error;
      throw new DeliveryError("签名、回执或复建输入校验失败");
    }
  }
}
