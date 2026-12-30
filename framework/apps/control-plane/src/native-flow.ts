import { generationSlots, rebuildSlots, type Admission } from "./rebuild-slots.js";
import { prepareWhileChecking } from "./prepared-rebuild.js";
import { assessRuntime, repairFeedback, type RuntimeDecision, type RuntimeParent } from "./target-acceptance.js";
import { prepareKnowledgeTurn } from "./knowledge-context.js";
import type { EngineeringLibrary } from "./engineering-library.js";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NativeFlowSchema, type NativeFlow } from "@client-agent-os/core-types";
import { preflightNativeCodex, runFlowCodex, type FlowTurn, type PublicCorrection } from "@client-agent-os/cli-drivers";
import {
  contractKey,
  DeliveryError,
  type RequirementLifecycleStore,
  type RequirementRecord,
  type Task,
} from "@client-agent-os/durable-engine";
import { EngineeringFailure, digest, freezeRnWorkspace, sha256, withRnCheckout } from "@client-agent-os/verifier-engine";
import {
  baselineKey,
  currentBaseline,
  calibrationPlan,
  validFixtures,
  validDiscovery,
  validPreflight,
  validTrust,
  validContract,
  hostPasses,
  controlContract,
  type CapabilityProof,
  retainsCalibration,
  checkFlowProbe,
  flowPatch,
  imageSuite,
  sharedPlan,
  provenReuse,
  flowSuites,
  methodKey,
  nativeSnapshot, targetRuntime,
  physicalJestRows,
  type FlowWork,
  type FlowReport,
  type NativeCheck,
} from "@client-agent-os/verifier-engine/native";
import { runVerificationWorker } from "./native-drafts.js";

export function readFlow(file: string) {
  const p = NativeFlowSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const root = join(p.repo, "apps/reference/RN");
  if (realpathSync(p.repo) !== p.repo || realpathSync(root) !== root || realpathSync(file).startsWith(p.repo + "/"))
    throw new DeliveryError("跨模块配置须在真实业务仓库之外");
  return p;
}

export type Turn = FlowTurn & { hash: string; parent?: string };
export type Outcome = {
  status: "review" | "blocked" | "inconclusive";
  summary: string;
  turn: number;
  hash: string;
  correction?: string;
};
export type Plan = {
  cli: string;
  head: string;
  tree: string;
  version: string;
  policy: string;
  contract: string;
  maxTurns: number;
  maxSeconds: number;
  preflight?: Pick<CapabilityProof, "version" | "digest" | "jest" | "total"> & { trust?: string; contract?: string; boundaries?: number };
  calibration?: NativeFlow["calibration"];
  pages: string[];
  requests: string[];
  units: string[];
  baselineTests: number;
  baselineHash: string;
  validation?: { cliMs: number; baselineMs: number; source: "registration" | "worker" | "journal"; lookupMs: number };
  mode: string;
};
export type Physical = Awaited<ReturnType<typeof rebuildFlow>>;
type Ports = {
  preflight: typeof preflightNativeCodex;
  generate: typeof runFlowCodex;
  verify: (flow: FlowWork, signal: AbortSignal) => Promise<FlowReport>;
  prepareWhileChecking?: boolean;
  registeredBaseline?: () => RegisteredBaseline | undefined;
  rebuild: typeof rebuildFlow;
};

const snapshot = (p: NativeFlow) => {
  const current = nativeSnapshot(p.repo);
  if (current.head !== p.head || current.tree !== p.tree) throw new DeliveryError("业务基线已变化");
};
export function flowCorrection(c: NativeCheck): PublicCorrection | undefined {
  if (
    c.status !== "blocked" ||
    !c.issues.length ||
    c.issues.some((i) => !["published-behavior", "static", "candidate-red"].includes(i))
  )
    return;
  const failures = [...(c.published ?? []), ...(c.tests ?? [])].filter((r) => r.kind === "assertion");
  return {
    locked: true,
    issues: [...c.issues, ...(c.staticChecks ?? []).slice(0, 12)],
    cases: failures.map((r) => r.method.slice(0, 160)).slice(0, 8),
  };
}

// Older sealed receipts remain auditable. A new dispatch must prove the
// current preflight against the actual registered suite bodies.
export function dispatchableFlowPlan(p: NativeFlow, r: FlowReport) {
  return validFixtures(p, r.inputs) && checkFlowPlan(p, r);
}

export function checkFlowPlan(p: NativeFlow, r: FlowReport) {
  const rows = r.baseline ?? [],
    suites = flowSuites(p);
  return (
    r.head === p.head &&
    r.tree === p.tree &&
    validDiscovery(p,r.discovery,rows) &&
    validPreflight(p, rows, r.preflight) &&
    validTrust(p, rows, r.trust) &&
    validContract(p, rows, r.contract) &&
    r.check.status === "pass" &&
    !r.check.issues.length &&
    r.check.suites === suites.length &&
    r.check.regression === rows.length &&
    rows.every((v) => v.kind === "pass" && suites.includes(v.suite)) &&
    new Set(rows.map(methodKey)).size === rows.length &&
    suites.every((s) => rows.some((v) => v.suite === s)) &&
    checkFlowProbe(p.published, r.check.published ?? [], "plan") === "pass" &&
    checkFlowProbe(p.independent, r.check.independent ?? [], "plan") === "pass"
  );
}

export type RegisteredBaseline = { policy: string; hash: string; proof: FlowReport };

// Only the trusted registration adapter can offer a report. Never reuse a
// candidate, generated test, runtime decision, approval or completed receipt.
export async function acquireBaseline(
  p: NativeFlow, read: Ports["registeredBaseline"], current: () => void, run: () => Promise<FlowReport>
) {
  const start = performance.now();
  current();
  const entry = read?.();
  if (entry) {
    if (!p.governance || entry.policy !== p.governance || digest(entry.proof) !== entry.hash)
      throw new DeliveryError("基线证据与当前授权不一致", 403);
    snapshot(p);
    if (currentBaseline(entry.proof.qualification, baselineKey(p), Date.now()) && dispatchableFlowPlan(p, entry.proof)) {
      current();
      const lookupMs = Math.round(performance.now() - start);
      return { control: entry.proof, source: "registration" as const, lookupMs, baselineMs: lookupMs };
    }
  }
  const lookupMs = Math.round(performance.now() - start);
  const control = await run();
  current();
  return { control, source: "worker" as const, lookupMs, baselineMs: Math.round(performance.now() - start) };
}

export function publicPasses(p: NativeFlow, result: FlowReport) {
  const c = result.check;
  if (p.units.some((u) => u.shared?.version === "reference.image.v1") &&
      (c.tests?.some((v) => v.suite === imageSuite) || sharedPlan(p)?.install)) {
    const controls = c.original?.filter((r) => r.suite !== imageSuite);
    if (!controls?.some((r) => r.kind === "assertion") || !controls.some((r) => r.kind === "pass") ||
        !c.tests?.some((r) => r.suite === imageSuite)) return false;
  }
  return c.status === "pass" && !(
    c.issues.length ||
    !result.diff ||
    !c.original?.some((v) => v.kind === "assertion") ||
    !c.original.some((v) => v.kind === "pass") ||
    !c.tests?.length ||
    c.staticChecks?.length ||
    c.original.some((v) => !["pass", "assertion"].includes(v.kind)) ||
    p.units.some((u) => !c.tests!.some((v) => v.suite === u.test)) ||
    new Set(c.tests.map(methodKey)).size !== c.tests.length ||
    digest(c.original.map(methodKey).sort()) !== digest(c.tests.map(methodKey).sort()) ||
    c.tests.some((v) => v.kind !== "pass") ||
    checkFlowProbe(p.published, c.published ?? [], "candidate") !== "pass"
  );
}

export function independentPasses(p: NativeFlow, baseline: NonNullable<FlowReport["baseline"]>, independent: NativeCheck) {
  return independent.status === "pass" && !(
    independent.issues.length ||
    !hostPasses(p, independent.host) ||
    independent.regression !== baseline.length ||
    independent.suites !== flowSuites(p).length ||
    checkFlowProbe(p.independent, independent.independent ?? [], "candidate") !== "pass"
  );
}

export function compareMethods(rows: string[][], expected: NonNullable<FlowReport["baseline"]>) {
  const encode = (entries: string[][]) => entries.map((a) => JSON.stringify(a)).sort();
  const count = new Map<string, number>();
  for (const r of expected) {
    const k = JSON.stringify([r.suite, r.method]);
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  const planned = expected.map((r) => {
    const pair = [r.suite, r.method];
    if (count.get(JSON.stringify(pair)) === 1) return pair;
    if (!r.sample) throw new DeliveryError("用例身份冲突");
    return [...pair, r.sample];
  });
  if (digest(encode(planned)) !== digest(encode(rows))) throw new DeliveryError("复建用例身份不完整");
}

// Use a disposable Git tree after the blind gate. This produces a review artifact,
// never a signed M2 candidate, and grants no authority to install or release.
export async function rebuildFlow(
  p: NativeFlow,
  objects: string,
  denied: string[],
  turn: Pick<Turn, "hash" | "proposal">,
  diff: string,
  expected: NonNullable<FlowReport["baseline"]>,
  current: () => void,
  targetFingerprint?: string,
  beforeUse?: () => Promise<number>,
  slots = rebuildSlots
) {
  const run = async (queueMs: number, admission?: Admission) => {
    current();
    snapshot(p);
    const patch = flowPatch(p, turn.proposal);
    if (patch.diff !== diff) throw new DeliveryError("交付差异已变化");
    const started = performance.now();
    const timed = p.observations === "jest-read-v5" || p.observations === "jest-read-v6" || p.observations === "jest-read-v7";
    let ready = started, preparationOverlapMs = 0, admissionWaitMs = 0;
    const tree = freezeRnWorkspace(p.repo, objects, p.head);
    snapshot(p);
    const result = await withRnCheckout(p.repo, objects, tree, denied, async (ctx) => {
      if (beforeUse) {
        const prepared = performance.now();
        const accepted = await beforeUse();
        preparationOverlapMs = Math.round(Math.max(0, Math.min(prepared, accepted) - started));
        admissionWaitMs = Math.round(Math.max(0, accepted - prepared));
        snapshot(p);
      }
      current();
      if (targetFingerprint && targetRuntime(ctx.root).fingerprint !== targetFingerprint)
        throw new DeliveryError("隔离工程与目标运行库不一致");
      ready = performance.now();
      return ctx.integrate(
        tree,
        patch.diff,
        patch.pair,
        flowSuites(p),
        (raw, version, fixtures) => physicalJestRows(raw, version, fixtures, { root: ctx.root, base: p.repo, expected }),
        (rows) => {
          current();
          compareMethods(rows, expected);
        },
        p.observations === "jest-read-v7" ? "overlap" : timed
      );
    });
    current();
    snapshot(p);
    const { rows, ...proof } = result;
    return { ...proof, ...(p.observations === "jest-read-v7" ? {rebuildQueueMs:queueMs, admission} : {}), ...(beforeUse ? { preparationOverlapMs, admissionWaitMs } : {}), ...(timed ? { workspaceMs: Math.round(ready-started), rebuildMs: Math.round(performance.now()-started) } : {}), tests: rows.length, patch: sha256(diff), draft: turn.hash, baseline: digest(tree) };
  };
  return p.observations === "jest-read-v7" ? slots.run(current,run) : run(0);
}

const ports: Ports = {
  preflight: preflightNativeCodex,
  generate: runFlowCodex,
  verify: (flow, signal) => runVerificationWorker<FlowReport>({ flow }, signal),
  prepareWhileChecking: true,
  rebuild: rebuildFlow,
};

export const flowPolicy = (p: NativeFlow) => digest([p, p.calibration ? 1 : 2, 420, ...(p.preflight ? [controlContract] : [])]);

export function preflightSummary(proof?: CapabilityProof, trust?: FlowReport["trust"], contract?: FlowReport["contract"]) {
  if (!proof) return;
  const { version, digest, jest, total } = proof;
  return { version, digest, jest, total, ...(trust ? { trust: trust.digest } : {}), ...(contract ? { contract: contract.digest } : {}), ...(contract?.individual ? { boundaries: contract.individual.length } : {}) };
}

export function calibratedTurn(p: NativeFlow, first: Turn, check: NativeCheck) {
  const plan = calibrationPlan(p, first.proposal, check);
  if (!plan) return;
  const { proposal, ...evidence } = plan;
  return { parent: first.hash, hash: digest([p.calibration, first.hash, plan]), evidence, proposal };
}

type Adjustment = NonNullable<ReturnType<typeof calibratedTurn>>;

export class FlowDrafts {
  readonly policy: string;
  constructor(
    private store: RequirementLifecycleStore,
    readonly profile: NativeFlow,
    private file: string,
    private objects: string,
    private hidden: string[],
    private io: Ports = ports,
    private knowledge?: EngineeringLibrary,
    private runtimeParent?: RuntimeParent
  ) {
    this.policy = flowPolicy(profile);
  }
  spec(r: RequirementRecord) {
    const p = this.profile;
    if (
      p.module !== r.targetModule ||
      flowPolicy(readFlow(this.file)) !== this.policy ||
      r.figmaUrl ||
      r.figmaFrameName ||
      r.platforms.slice().sort().join(",") !== "android,ios" ||
      digest([r.title, r.prdMarkdown, r.clarifications.map((c) => c.answer)]) !== p.requirement
    )
      throw new DeliveryError("跨页面需求或验证配置未登记", 403);
    return this.policy;
  }
  async execute(task: Task, stop: AbortSignal) {
    const p = this.profile,
      jobs = this.store.tasks,
      id = task.jobId;
    const read = <T>(key: string) => jobs.nativeRead<T>(id, key);
    const save = (key: string, data: unknown, detail: string) => jobs.nativeStep(key, data, detail);
    const controller = new AbortController();
    const signal = AbortSignal.any([stop, controller.signal]);
    const current = () => {
      signal.throwIfAborted();
      const r = this.store.getRequirement(task.reqId)!;
      if (task.action !== "dev" || jobs.fence(r)?.jobId !== id || task.body.nativeSpec !== this.policy)
        throw new DeliveryError("任务已失效");
      return r;
    };
    const watch = setInterval(() => {
      try {
        current();
      } catch {
        controller.abort();
      }
    }, 500).unref();
    const root = join(p.repo, "apps/reference/RN");
    const privatePaths = [
      ...this.hidden,
      ...(this.runtimeParent?[this.runtimeParent.directory]:[]),
      this.file,
      this.objects,
      fileURLToPath(new URL("../../../", import.meta.url)),
    ];
    try {
      const r = current();
      const binding=jobs.nativeTarget?.();
      if (!binding && p.units.some((u) => u.shared))
        throw new DeliveryError("公共能力验收需要绑定目标运行环境");
      const assertBinding=()=>{
        current();
        if (digest(task.body.target??null)!==digest(jobs.nativeTarget?.()??null))
          throw new DeliveryError("派发后目标运行环境或修复依据发生变化");
      };
      assertBinding();
      const verify = async (stage: FlowWork["stage"], turn?: Turn, baseline?: FlowReport["baseline"]) => {
        current();
        const result = await this.io.verify(
          { stage, profile: p, privatePaths, proposal: turn?.proposal, baseline },
          signal
        );
        current();
        if (result?.head !== p.head || result.tree !== p.tree || !result.check)
          throw new DeliveryError("跨模块验证异常或业务基线已变化");
        return result;
      };
      let plan = read<Plan>("plan"),
        control = read<FlowReport>("baseline");
      if (!plan) {
        const started = performance.now();
        const cli = await this.io.preflight(root, this.file, signal);
        const cliMs = Math.round(performance.now() - started);
        let validation: NonNullable<Plan["validation"]> = { cliMs, baselineMs: 0, lookupMs: 0, source: "journal" };
        if (!control) {
          const measured = await acquireBaseline(
            p, binding && !this.runtimeParent ? this.io.registeredBaseline : undefined,
            assertBinding, () => verify("plan")
          );
          control = measured.control;
          validation = { cliMs, source: measured.source, baselineMs: measured.baselineMs, lookupMs: measured.lookupMs };
          save("baseline", control, control.check.status === "pass" ? "已记录原版回归与正反例" : "派发前验证未通过");
        }
        if (!validFixtures(p,control.inputs)) throw new DeliveryError("验收数据类型与工程契约不符或缺少预检凭据，已停止派发",409);
        if (p.preflight && !validPreflight(p, control.baseline ?? [], control.preflight))
          throw new DeliveryError("验证器能力预检未通过，已停止派发");
        if (p.contract && !control.contract) {
          const issue = control.check.issues.find(i => i.startsWith("contract-"));
          if (issue) {
            const scope = control.contractDetails?.slice(0, 6).join(" · ") ?? "";
            const why = issue === "contract-regression-conflict" ? "需求边界与既有回归冲突" :
              issue === "contract-combined-conflict" ? "组合边界与既有回归冲突" :
              issue === "contract-regression-runtime" ? "需求边界触发既有测试运行异常" :
              "宿主测试或边界行为缺证";
            throw new DeliveryError(why + "，已停止派发 " + issue + " " + scope);
          }
        }
        if (p.trust && !control.trust)
          throw new DeliveryError("异步验收路径未能识别注入故障，已停止派发");
        if (!checkFlowPlan(p, control)) throw new DeliveryError("原版基线缺证或未复现登记的业务缺口");
        plan = {
          cli,
          version: p.version,
          mode: p.mode,
          policy: this.policy,
          head: p.head,
          tree: p.tree,
          contract: contractKey(r),
          pages: p.pages,
          requests: p.requests,
          units: p.units.map((u) => u.name),
          preflight: preflightSummary(control.preflight, control.trust, control.contract),
          calibration: p.calibration,
          maxTurns: p.calibration ? 1 : 2,
          maxSeconds: 420,
          baselineTests: control.baseline!.length,
          baselineHash: digest(control),
          ...(p.observations === "jest-read-v7" ? { validation } : {}),
        };
        save("plan", plan, "跨页面计划已冻结，原版缺口已复现");
      }
      if (
        !control ||
        !checkFlowPlan(p, control) ||
        (p.preflight && digest(plan.preflight ?? null) !== digest(preflightSummary(control.preflight, control.trust, control.contract))) ||
        digest(control) !== plan.baselineHash ||
        plan.policy !== this.policy ||
        plan.contract !== contractKey(r)
      )
        throw new DeliveryError("冻结输入或基线证据已变化");
      const baseline = control.baseline!;
      const outcome = read<Outcome>("outcome");
      if (outcome) return outcome;
      if (!validFixtures(p,control.inputs)) throw new DeliveryError("验收输入预检凭据失效，请重新登记",409);
      const targetCheck=async (name:string, draft:Turn, pub:FlowReport)=>{
        assertBinding();
        let proof=read<RuntimeDecision>(name);
        if(!proof){
          const at=performance.now();
          const report=await verify("target",draft,baseline);
          assertBinding();
          proof=assessRuntime(p,draft,pub,baseline,report,Math.round(performance.now()-at));
          save(name,proof,"目标运行库复验 · "+proof.status);
        }
        if(proof.environment.fingerprint!==binding?.fingerprint || proof.draft!==draft.hash ||
          proof.patch!==sha256(pub.diff!))throw new DeliveryError("运行环境证据与原稿不符");
        if (proof.status === "pass" && !provenReuse(p, proof.reuse))
          throw new DeliveryError("公共能力复用证据缺失或与候选不符");
        return proof;
      };
      const origin=this.runtimeParent;
      let repairInput:Parameters<typeof runFlowCodex>[3];
      if(origin){
        if(!binding || binding.parent!==origin.receipt || !p.calibration || !r.techDesign)
          throw new DeliveryError("修复任务未绑定原始回执");
        const lineage={receipt:origin.receipt,draft:origin.turn.hash,patch:origin.patch,
          tests:digest(origin.turn.proposal.files.map(f=>f.tests))};
        if(!read("runtime-parent"))save("runtime-parent",lineage,"已冻结原回执和测试，旧稿禁止交接");
        if(digest(read("runtime-parent"))!==digest(lineage))throw new DeliveryError("修复原稿已变化");
        let prior=read<FlowReport>("origin-public");
        if(!prior){
          prior=await verify("public",origin.turn,baseline);
          save("origin-public",prior,"原稿 Node 行为对照");
        }
        if(!publicPasses(p,prior) || sha256(prior.diff!)!==origin.patch)
          throw new DeliveryError("原稿在当前公开检查中未通过，停止自动修复");
        const first=await targetCheck("origin-target",origin.turn,prior);
        if(first.status!=="incompatible")throw new DeliveryError("未发现可复现的目标环境差异，不消耗修复额度");
        const repeat=await targetCheck("origin-repeat",origin.turn,prior);
        const feedback=repairFeedback(first,repeat);
        if(!read("runtime-feedback"))save("runtime-feedback",feedback,"已复现目标环境问题，仅开放原稿新增用例名称");
        repairInput={previous:origin.turn.proposal,feedback};
      }
      for (const n of p.calibration ? [1] : [1, 2]) {
        const previous = read<Turn>("turn-1"),
          feedback = read<PublicCorrection>("repair");
        let turn = read<Turn>("turn-" + n);
        if (!turn) {
          const generate = async (generationQueueMs?: number) => {
            if (read("reserve-" + n) || (n === 2 && (!previous || !feedback?.locked)))
              throw new DeliveryError("原生调用状态不明，拒绝重复派发");
            current();
            snapshot(p);
            if(binding)assertBinding();
            if (control.qualification && !currentBaseline(control.qualification, baselineKey(p), Date.now()))
              throw new DeliveryError("验证依据已过期或依赖已变化，停止派发", 409);
            const history = prepareKnowledgeTurn(this.knowledge, r, p);
            save(
              "reserve-" + n,
              { at: Date.now(), knowledge: history.receipt, ...(generationQueueMs === undefined ? {} : { generationQueueMs }) },
              n === 1 ? (origin ? "执行一次目标环境修复，测试已锁定" : "原生 Codex 正在跨模块开发") : "执行一次公开修复，测试已锁定"
            );
            const response = await this.io.generate(
              root,
              {
                title: r.title,
                prd: history.prd,
                decisions: r.clarifications.map((c) => c.answer!),
                pages: p.pages,
                requests: p.requests,
                units: p.units,
                ...(p.preflight ? { preflight: p.preflight } : {}),
                ...(p.trust ? { trust: p.trust.version } : {}),
                ...(p.contract ? { contract: p.contract.version } : {}),
              },
              signal,
              n === 2 ? { previous: previous!.proposal, feedback: feedback! } : repairInput
            );
            current();
            history.check();
            const parent = n === 2 ? previous!.hash : origin?.turn.hash;
            const sealed = { ...response, parent, hash: digest([task.key, n, parent, response.proposal]) };
            save("turn-" + n, sealed, "跨模块交付稿已封存");
            return sealed;
          };
          turn = p.observations === "jest-read-v7"
            ? await generationSlots.run(current, generate)
            : await generate();
        }
        if(origin && (turn.parent!==origin.turn.hash || digest(turn.proposal.files.map(f=>f.tests))!==
          digest(origin.turn.proposal.files.map(f=>f.tests)))) throw new DeliveryError("目标环境修复不得改写测试");
        const firstHash = turn.hash;
        let adjustment: Adjustment | undefined;
        const finish = (status: Outcome["status"], summary: string) => {
          current();
          const value: Outcome = {
            status,
            summary,
            turn: n,
            hash: adjustment?.hash ?? firstHash,
            correction: adjustment ? "tests" : n === 2 ? "source" : undefined,
          };
          save("outcome", value, summary);
          return value;
        };
        let result = read<FlowReport>("public-" + n);
        if (!result) {
          result = await verify("public", turn, baseline);
          save("public-" + n, result, "公开场景与新增测试 · " + result.check.status);
        }
        if (p.calibration && !origin && result.check.status !== "pass") {
          snapshot(p);
          const first = result.check;
          adjustment = calibratedTurn(p, turn, first);
          const prior = read<Adjustment>("calibration");
          if (prior && (!adjustment || digest(adjustment) !== digest(prior))) throw new DeliveryError("校准依据已变化");
          if (adjustment) {
            if (!prior) save("calibration", adjustment, "业务源码与原断言已锁定，执行受控测试校准");
            turn = { ...turn, ...adjustment };
            let verified = read<FlowReport>("calibrated-public");
            if (!verified) {
              verified = await verify("public", turn, baseline);
              if (verified.check.status === "pass" && !retainsCalibration(p, first, verified.check))
                verified = {
                  ...verified,
                  check: { ...verified.check, status: "blocked", issues: ["calibration-controls"] },
                };
              save("calibrated-public", verified, "校准后原版和候选对照 · " + verified.check.status);
            }
            result = verified;
            if (verified.check.status === "pass" && !retainsCalibration(p, first, verified.check))
              throw new DeliveryError("校准后的对照证据不一致");
          }
          // Terminal diagnostic only, never disclosed to the generator or used for promotion.
          if (result.check.status !== "pass" && !read("business")) {
            const source = await verify("business", turn, baseline);
            save("business", source, "独立核验业务源码 · " + source.check.status);
          }
        }
        const c = result.check;
        if (c.status !== "pass") {
          const next = p.calibration ? undefined : flowCorrection(c);
          if (n === 1 && next) {
            if (!feedback) save("repair", next, "仅开放公开失败信息");
            continue;
          }
          return finish(c.status, "跨模块公开验证未通过");
        }
        if (!result.diff || !c.tests || !publicPasses(p, result))
          return finish("inconclusive", "公开验证缺证");
        if(binding){
          const runtime=await targetCheck("runtime",turn,result);
          if(runtime.status!=="pass")
            return finish(runtime.status==="inconclusive"?"inconclusive":"blocked","目标运行环境未通过，禁止交接");
          if(origin && runtime.patch===origin.patch) return finish("blocked","原稿差异未修复");
        }
        const priorCheck = read<NativeCheck>("independent");
        const priorProof = read<Physical>("physical");
        const diff = result.diff, expected = [...baseline, ...c.tests];
        const check = async () => {
          if (priorCheck) return priorCheck;
          const blind = await verify("independent", turn, baseline);
          if (blind.diff !== diff) throw new DeliveryError("独立复测差异不一致");
          save("independent", blind.check, "独立跨页场景与回归 · " + blind.check.status);
          return blind.check;
        };
        const failed = read<{draft:string}>("engineering-failure");
        if (failed) {
          if (failed.draft !== turn.hash || priorProof) throw new DeliveryError("工程失败回执与候选不符");
          return finish("inconclusive", "隔离工程复建未通过，已保留命令回执");
        }
        const rebuild = async (beforeUse?: () => Promise<number>) => {
          const at = performance.now(), startedAt = new Date().toISOString();
          try {
            return await this.io.rebuild(p, this.objects, privatePaths, turn, diff, expected,
              binding ? assertBinding : current, binding?.fingerprint, beforeUse);
          } catch (e) {
            if (e instanceof EngineeringFailure) {
              current();
              save("engineering-failure", {
                draft: turn.hash, patch: sha256(diff), startedAt, finishedAt: new Date().toISOString(),
                durationMs: Math.round(performance.now()-at), failed: e.record, commands: e.history
              }, e.message);
            }
            throw e;
          }
        };
        let proof: Physical;
        try {
          const pending = this.io.prepareWhileChecking && binding && !priorCheck && !priorProof &&
            p.observations === "jest-read-v7"
            ? await prepareWhileChecking(check, value => value.status === "pass" && independentPasses(p,baseline,value), rebuild)
            : undefined;
          const independent = pending?.check ?? await check();
          if (independent.status !== "pass") return finish(independent.status, "独立跨页验收未通过，停止自动修复");
          if (!independentPasses(p, baseline, independent))
            return finish("inconclusive", "独立验证缺证");
          proof = priorProof ?? pending?.proof ?? await rebuild();
        } catch(e) {
          if (e instanceof EngineeringFailure && read("engineering-failure"))
            return finish("inconclusive", e.message);
          throw e;
        }
        if (!priorProof) save("physical", proof, "隔离复建、物理回归和双端内置包指纹通过");
        if (
          proof.draft !== turn.hash ||
          proof.patch !== sha256(result.diff) ||
          proof.tests !== baseline.length + c.tests.length ||
          !proof.fingerprint ||
          [proof.ios, proof.android].some((bundle) => bundle?.fingerprint !== proof.fingerprint)
        )
          return finish("inconclusive", "复建证据与交付稿不符");
        if(binding)assertBinding();
        return finish("review", "跨页面草稿已验证，待研发审查");
      }
      throw new DeliveryError("试点预算耗尽");
    } catch (e) {
      if (e instanceof DeliveryError) throw e;
      throw new DeliveryError("跨模块执行异常，已保留检查点，未授予交付资格");
    } finally {
      clearInterval(watch);
    }
  }

  view(task: Task, developer: boolean) {
    if (!task.body.nativeSpec) throw new DeliveryError("任务没有原生交付稿", 404);
    const read = <T>(step: string) => this.store.tasks.nativeRead<T>(task.jobId, step);
    const r = this.store.getRequirement(task.reqId)!;
    const promoted = r.candidate?.native?.jobId === task.jobId && !r.candidate.codeCheckFailed;
    const stale = task.status === "superseded" || (!promoted && !this.store.tasks.nativeCurrent(task, r));
    const show = developer && !stale && task.body.nativeSpec === this.policy;
    const turns = [1, 2].flatMap((n) => {
      const t = read<Turn>("turn-" + n);
      if (!t) return [];
      const result = read<FlowReport>("public-" + n);
      return [
        {
          turn: n,
          hash: t.hash,
          elapsedMs: t.elapsedMs,
          usage: t.usage,
          commands: t.commands,
          check: show ? result?.check : result?.check.status,
          ...(show && result?.diff ? { diff: result.diff, meta: { chain: t.proposal.chain } } : {}),
        },
      ];
    });
    const check = read<NativeCheck>("independent");
    const physical = read<Physical>("physical");
    const adjustment = read<Adjustment>("calibration");
    const calibrated = read<FlowReport>("calibrated-public");
    const business = read<FlowReport>("business");
    return {
      jobId: task.jobId,
      revision: task.revision,
      stale,
      turns,
      calibration:
        adjustment &&
        (show
          ? {
              hash: adjustment.hash,
              parent: adjustment.parent,
              ...adjustment.evidence,
              check: calibrated?.check,
              diff: calibrated?.diff,
            }
          : calibrated?.check.status),
      business: show ? business?.check : business?.check.status,
      plan: read<Plan>("plan"),
      engineeringFailure: show ? read("engineering-failure") : undefined,
      independent: show ? check : check?.status,
      feedback: show ? read<PublicCorrection>("repair") : undefined,
      physical: show ? physical : undefined,
      outcome: task.status === "completed" ? read<Outcome>("outcome") : undefined,
    };
  }
}
