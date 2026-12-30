import { prepareKnowledgeTurn } from "./knowledge-context.js";
import type { EngineeringLibrary } from "./engineering-library.js";
import { NativeRepairSchema,issueLabel } from "@client-agent-os/core-types";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  isolatedProcess, preflightNativeCodex, runNativeCodex, type NativeTurn, type PublicCorrection,
} from "@client-agent-os/cli-drivers";
import { contractKey, DeliveryError, type RequirementLifecycleStore, type RequirementRecord, type Task } from "@client-agent-os/durable-engine";
import { digest } from "@client-agent-os/verifier-engine";
import { sourceConstraint, checkIndependent, inheritedTests, validateDraft, nativeVersion, publicCorrection, type NativeCheck, type NativeProfile, type NativeWork,
  type WorkerReport } from "@client-agent-os/verifier-engine/native";

type Plan = { version: string; mode: string; module: string; head: string; tree: string; policy: string; contract: string;
  cli: string; maxTurns: number; maxSeconds: number; baselineTests: number; independentMethods: string };
type Turn = NativeTurn & { hash: string; parent?: string };
type Outcome = { status: "review" | "shadow" | "blocked" | "inconclusive"; summary: string;
  reason?: string; turn: number; correction?: string; hash?: string };
type Ports = {
  preflight: typeof preflightNativeCodex;
  generate: typeof runNativeCodex;
  verify: (request: NativeWork, signal: AbortSignal) => Promise<WorkerReport>;
};

export function runNativeVerifier(request: NativeWork, signal: AbortSignal): Promise<WorkerReport> {
  return runVerificationWorker(request, signal);
}
export async function runVerificationWorker<T>(request: unknown, signal: AbortSignal): Promise<T> {
  const worker = createRequire(import.meta.url).resolve("@client-agent-os/verifier-engine/native/worker");
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "aos-check-")));
  try {
    return JSON.parse(
      await isolatedProcess(process.execPath, [worker], {
        signal,
        cwd: temp,
        temp,
        timeoutMs: 300_000,
        input: JSON.stringify(request),
      })
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function loadNativeProfile(file?: string) {
  if (!file) return;
  const p = JSON.parse(readFileSync(file, "utf8")) as NativeProfile;
  if (p.version !== nativeVersion || !["review", "shadow"].includes(p.mode) || !/^reference\/[\w/-]+$/.test(p.module) ||
      !/^[a-f0-9]{40}$/.test(p.head) || ![p.tree, p.requirement].every(d => /^[a-f0-9]{64}$/.test(d)) ||
      !Array.isArray(p.callers) || !p.callers.length || !Array.isArray(p.required) ||
      !p.independent?.trim() || !p.published?.trim() || !p.reference || !p.source || realpathSync(p.repo) !== p.repo ||
      realpathSync(file).startsWith(p.repo + "/") || realpathSync(join(p.repo, "apps/reference/RN")) !== join(p.repo, "apps/reference/RN"))
    throw Error("原生草稿配置不完整");
  sourceConstraint(p);
  return p;
}

// The approved proposal is stored separately from the checkout. Verify its exact
// cumulative patch and digest before handing it to a new, isolated session.
export function repairContext(store:RequirementLifecycleStore,profile:NativeProfile,job:Task) {
  if (job.action!=="native-repairs") return;
  const feedback=NativeRepairSchema.parse(job.body.repair);
  const m=store.deliveryManifest(job.reqId);
  if(m.schemaVersion!=="m2.rn.v1" || feedback.manifestHash!==m.manifestHash ||
      feedback.candidateId!==m.candidateId || feedback.attemptId!==m.receipt.proof.ticket.attemptId)
    throw new DeliveryError("修复任务已过期");
  const s=m.receipt.proof.ticket.subject;
  const turn=store.tasks.nativeRead<Turn>(s.jobId,"turn-"+s.turn);
  if(!turn || s.draft!==turn.hash || digest(turn.proposal)!==s.proposal ||
      s.profile!==digest(profile) || validateDraft(profile,turn.proposal).diff!==m.patch)
    throw new DeliveryError("原候选源码、范围或已封存测试不一致");
  return { parent:turn.proposal, labels:feedback.issues.map(issueLabel),feedback };
}

export class NativeDrafts {
  private policy: string;
  constructor(private store: RequirementLifecycleStore, readonly profile: NativeProfile | undefined,
      private file: string | undefined, private team: boolean, private privatePaths: string[],
      private ports: Ports = { preflight: preflightNativeCodex, generate: runNativeCodex, verify: runNativeVerifier }, register = true, private knowledge?: EngineeringLibrary) {
    this.policy = digest([profile ?? null, nativeVersion, 2, 420]);
    if (register) store.tasks.nativeSpec = r => this.spec(r);
  }

  private authorized() {
    try {
      return !!this.file && digest([loadNativeProfile(this.file), nativeVersion, 2, 420]) === this.policy;
    } catch { return false; }
  }

  spec(r: RequirementRecord) {
    const p = this.profile;
    if (!p || p.module !== r.targetModule || !this.authorized())
      throw new DeliveryError("模块未授权或原生配置已变化，请研发核对", 403);
    if (this.team) throw new DeliveryError("原生草稿尚未配置团队执行身份，不能使用个人登录", 403);
    if (r.figmaUrl || r.figmaFrameName || r.platforms.some(t => !["android", "ios"].includes(t)) ||
        digest([r.title, r.prdMarkdown, r.clarifications.map(c => c.answer)]) !== p.requirement)
      throw new DeliveryError("需求与登记的业务规则不一致，请更新独立验收计划");
    return this.policy;
  }

  async execute(task: Task, stopping: AbortSignal) {
    const jobs = this.store.tasks, id = task.jobId;
    const read = <T>(step: string) => jobs.nativeRead<T>(id, step);
    const record = (key: string, data: unknown, detail: string) => jobs.nativeStep(key, data, detail);
    const controller = new AbortController();
    const signal = AbortSignal.any([stopping, controller.signal]);
    const current = () => {
      signal.throwIfAborted();
      const r = this.store.getRequirement(task.reqId)!;
      if (jobs.fence(r)?.jobId !== id || !task.body.nativeSpec) throw new DeliveryError("授权已撤销");
      return r;
    };
    const profile = this.profile!;
    const repair=repairContext(this.store,profile,task);
    const watch = setInterval(() => {
      try { current(); } catch { controller.abort(); }
    }, 500).unref();
    const verify = async (stage: NativeWork["stage"], draft?: NativeWork["draft"], prior?: NativeWork["prior"]) => {
      current();
      const report = await this.ports.verify({ stage, profile, draft, prior,
        repair:repair && {parent:repair.parent,labels:repair.labels},
        privatePaths: [...this.privatePaths, this.file!] }, signal);
      current();
      if (report.error || report.tree !== profile.tree || report.head !== profile.head ||
          (stage !== "snapshot" && !report.check))
        throw new DeliveryError(report.error === "scope" ? "草稿越界或差异无效，停止执行" :
          report.error === "fixtures" ? "固定输入未通过原版正反例预检" :
          report.error === "environment" ? "验证环境异常，请研发接管" : "工程基线已变化，拒收结果");
      return report;
    };
    try {
      const r = current();
      const root = join(profile.repo, "apps/reference/RN");
      if (!read<Plan>("plan")) {
        const cli = await this.ports.preflight(root, this.file!, signal);
        const { check } = await verify("plan");
        if (check?.status !== "pass" || !check.regression || !check.independentMethods) throw new DeliveryError("原生预检未通过");
        record("plan", { cli, mode: profile.mode, module: profile.module, head: profile.head, tree: profile.tree,
          version: nativeVersion, policy: this.policy, contract: contractKey(r), maxTurns: 2, maxSeconds: 420,
          baselineTests: check.regression, independentMethods: check.independentMethods }, "原生计划已冻结 · 固定输入与隔离预检通过");
      } else await verify("snapshot");
      const finish = (result: Outcome) => {
        current();
        if (!read("outcome")) record("outcome", result, result.summary);
        return result;
      };
      const previous = read<Outcome>("outcome");
      if (previous) return previous;
      for (const n of [1, 2]) {
        const prior = read<Turn>("turn-1"), feedback = read<PublicCorrection>("repair");
        let turn = read<Turn>("turn-" + n);
        if (!turn) {
          if (read("reserve-" + n)) throw new DeliveryError("调用结果不明，禁止重新发送");
          if (n === 2 && (!feedback || !prior)) throw new DeliveryError("未授权原生修复");
          if (n === 2) await verify("snapshot");
          const history = prepareKnowledgeTurn(this.knowledge, r, profile);
          record("reserve-" + n, { at: Date.now(), knowledge: history.receipt }, n === 1 ? "原生 Codex 正在出稿" : "已预留唯一一次公开修复");
          const prefix=repair ? inheritedTests(repair.parent) : "";
          const previous=prior && {...prior.proposal,tests:prior.proposal.tests.slice(prefix.length)};
          const response = await this.ports.generate(root, { title: r.title, prd: history.prd,
            sourceConstraint:sourceConstraint(profile),
            repair:repair && {parent:repair.parent,issues:repair.feedback.issues.map((issue,i)=>({...issue,label:repair.labels[i]}))},
            decisions: r.clarifications.map(c => c.answer!) }, signal,
          n === 2 ? { previous: previous!, feedback: feedback! } : undefined);
          history.check();
          if (repair) {
            const q=response.proposal;
            response.proposal={...q,tests:prefix+q.tests,
              meta:{...q.meta,suites:[...new Set([...repair.parent.meta.suites,...q.meta.suites])]}};
          }
          current();
          turn = { ...response, parent: prior?.hash, hash: digest([task.key, n, prior?.hash, response.proposal]) };
          record("turn-" + n, turn, (n === 1 ? "首稿" : "修复稿") + "已封存 · " + turn.hash.slice(0, 12));
        }
        const q = turn.proposal;
        const priorCheck = read<WorkerReport>("public-1")?.check;
        const history = n === 2 ? { draft: prior!.proposal, check: priorCheck!, locked: feedback!.locked } : undefined;
        let result = read<WorkerReport>("public-" + n);
        if (!result) {
          result = await verify("public", q, history);
          record("public-" + n, result, "公开检查 · " + result.check!.status);
        }
        const check = result.check!;
        if (check.status !== "pass") {
          const correction = publicCorrection(check);
          if (n === 1 && correction) {
            if (!feedback) record("repair", correction, correction.locked ? "公开业务失败 · 锁定测试" : "允许一次公开修正");
            continue;
          }
          return finish({ status: check.status, summary: check.status === "blocked" ? "公开检查阻断" : "公开检查缺证",
            reason: check.issues.join(", "), turn: n, hash: turn.hash });
        }
        let independent = read<NativeCheck>("independent");
        if (!independent) {
          independent = checkIndependent(profile, read<Plan>("plan")!, (await verify("independent", q, history)).check!);
          record("independent", independent, "独立验收和调用方对照 · " + independent.status);
        }
        const status = independent.status === "pass" ? profile.mode : independent.status;
        const correction = n === 1 ? undefined : prior!.proposal.source === q.source ? "tests" :
          feedback!.locked && independent.status === "pass" ? "business" : "source";
        return finish({ status, summary: { review: repair ? "修复稿自检与复测通过，待独立复建" : "草稿可审查，等待研发复核", shadow: "旁路验证完成",
          blocked: "独立验收阻断，请研发接管", inconclusive: "独立证据不足，请研发接管" }[status],
          reason: independent.issues.join(", "), turn: n, hash: turn.hash, correction });
      }
      throw new DeliveryError("调用预算已用尽");
    } catch (error) {
      if (error instanceof DeliveryError) throw error;
      throw new DeliveryError("原生执行器异常或任务已停止，请核对草稿与调用记录");
    } finally { clearInterval(watch); }
  }

  view(task: Task, developer: boolean) {
    if (!task.body.nativeSpec) throw new DeliveryError("该任务没有原生草稿", 404);
    const read = <T>(step: string) => this.store.tasks.nativeRead<T>(task.jobId, step);
    const plan = read<Plan>("plan"), r = this.store.getRequirement(task.reqId)!;
    const promoted = r.candidate?.native?.jobId === task.jobId && r.revision === task.revision && !r.candidate.codeCheckFailed;
    const stale = task.status === "superseded" || (!promoted && !this.store.tasks.nativeCurrent(task, r));
    const show = developer && !this.team && plan?.mode === "review" && this.profile?.mode === "review" &&
      this.profile.module === r.targetModule && this.authorized();
    const turns = [1, 2].flatMap(n => {
      const turn = read<Turn>("turn-" + n);
      if (!turn) return [];
      const result = read<WorkerReport>("public-" + n);
      return [{ turn: n, hash: turn.hash, parent: turn.parent, elapsedMs: turn.elapsedMs, commands: turn.commands,
        usage: turn.usage, check: show ? result?.check : result?.check?.status,
        ...(show && result?.diff ? { diff: result.diff, meta: turn.proposal.meta } : {}) }];
    });
    const independent = read<NativeCheck>("independent");
    const outcome = read<Outcome>("outcome");
    return { jobId: task.jobId, revision: task.revision, stale, plan, turns,
      repair:show ? task.body.repair : undefined,
      outcome: task.status === "completed" ? outcome : undefined,
      feedback: show ? read<PublicCorrection>("repair") : undefined,
      independent: show ? independent : independent?.status };
  }
}
