import type { CodeProof, NativeFlow, RebuildTicket } from "@client-agent-os/core-types";
import {
  contractKey,
  DeliveryError,
  type RequirementLifecycleStore,
  type RequirementRecord,
  type Task,
} from "@client-agent-os/durable-engine";
import { canonical, digest, persistBlob, sha256 } from "@client-agent-os/verifier-engine";
import {
  flowPatch,
  nativeSnapshot,
  retainsCalibration,
  type FlowReport,
  type NativeCheck,
} from "@client-agent-os/verifier-engine/native";
import { runVerificationWorker } from "./native-drafts.js";
import {
  calibratedTurn,
  checkFlowPlan,
  flowPolicy,
  independentPasses,
  preflightSummary,
  publicPasses,
  rebuildFlow,
  type Outcome,
  type Physical,
  type Plan,
  type Turn,
} from "./native-flow.js";

// Both the control plane and the independent process derive the signed scope from
// the enrolled probes. Never accept a list of files, methods or verdicts from a client.
export function flowEvidence(
  p: NativeFlow,
  proposal: Turn["proposal"],
  control: FlowReport,
  visible: FlowReport,
  independent: NativeCheck
) {
  const contract = p.contract;
  if (
    contract?.version !== "host-v2" ||
    !checkFlowPlan(p, control) ||
    visible.head !== p.head ||
    visible.tree !== p.tree ||
    !publicPasses(p, visible) ||
    !independentPasses(p, control.baseline!, independent)
  )
    throw new DeliveryError("跨模块候选缺少完整的预检、公开或独立验收证据");
  const { diff, pair } = flowPatch(p, proposal);
  if (visible.diff !== diff) throw new DeliveryError("跨模块差异与验收稿不一致");
  const units = p.units.map(({ source, test }, i) => ({
    source,
    test,
    sourceHash: sha256(pair[2 * i]![1]),
    testHash: sha256(pair[2 * i + 1]![1]),
  }));
  const c = visible.check;
  const summary = {
    originalFailures: c.original!.filter((x) => x.kind === "assertion").length,
    originalControls: c.original!.filter((x) => x.kind === "pass").length,
    tests: c.tests!.length,
    published: c.published!.length,
    independent: independent.independent!.length,
    suites: independent.suites!,
    regression: independent.regression!,
    callers: contract.probes.map(({ unit, method, baseline }) => ({
      suite: p.units[unit]!.test,
      method,
      outcome: baseline === "assertion" ? ("fixed" as const) : ("preserved" as const),
    })),
  };
  return {
    diff,
    files: { ...units[0]!, additional: units.slice(1) },
    summary,
    checks: digest([control, c, independent]),
  };
}

export function flowInput(
  store: RequirementLifecycleStore,
  p: NativeFlow,
  job: Task,
  r: RequirementRecord,
  authority: string
) {
  const read = <T>(step: string) => store.tasks.nativeRead<T>(job.jobId, step);
  const result = read<Outcome>("outcome"),
    plan = read<Plan>("plan"),
    control = read<FlowReport>("baseline");
  const first = read<Turn>("turn-1"),
    visible = read<FlowReport>("public-1");
  const independent = read<NativeCheck>("independent"),
    physical = read<Physical>("physical");
  if (
    !r.nativeDelivery ||
    !job.automatic ||
    !store.delivery.current(r) ||
    job.action !== "dev" ||
    job.calls !== 1 ||
    !store.tasks.nativeDeliveryReceipt(job) ||
    result?.status !== "review" ||
    result.turn !== 1 ||
    digest(store.tasks.result(job.jobId)) !== digest(result) ||
    !plan ||
    plan.mode !== "review" ||
    plan.policy !== flowPolicy(p) ||
    plan.policy !== job.body.nativeSpec ||
    plan.contract !== contractKey(r) ||
    plan.head !== p.head ||
    plan.tree !== p.tree ||
    !control ||
    plan.baselineHash !== digest(control) ||
    plan.baselineTests !== control.baseline?.length ||
    !plan.preflight ||
    digest(plan.preflight) !== digest(preflightSummary(control.preflight, control.trust, control.contract)) ||
    !first ||
    first.parent ||
    first.hash !== digest([job.key, 1, undefined, first.proposal]) ||
    !visible ||
    !independent ||
    !physical ||
    p.module !== r.targetModule ||
    r.platforms.slice().sort().join() !== "android,ios" ||
    digest(nativeSnapshot(p.repo)) !== digest({ head: p.head, tree: p.tree })
  )
    throw new DeliveryError("跨模块交付回执、需求或工程基线已变化");
  let turn = first,
    published = visible;
  if (visible.check.status !== "pass") {
    const adjustment = calibratedTurn(p, first, visible.check);
    const checked = read<FlowReport>("calibrated-public");
    if (
      !adjustment ||
      !checked ||
      digest(adjustment) !== digest(read("calibration") ?? null) ||
      !retainsCalibration(p, visible.check, checked.check)
    )
      throw new DeliveryError("测试校准未保留原始业务与断言");
    turn = { ...first, ...adjustment };
    published = checked;
  }
  const { diff, files, summary, checks } = flowEvidence(p, turn.proposal, control, published, independent);
  if (
    result.hash !== turn.hash ||
    physical.draft !== turn.hash ||
    physical.patch !== sha256(diff) ||
    physical.tests !== summary.tests + summary.regression ||
    !physical.fingerprint ||
    [physical.ios, physical.android].some((b) => b.fingerprint !== physical.fingerprint)
  )
    throw new DeliveryError("跨模块复建证据与最终交付稿不符");
  return {
    subject: {
      reqId: r.reqId,
      revision: r.revision,
      jobId: job.jobId,
      module: p.module,
      platforms: ["android", "ios"] as ["android", "ios"],
      parentId: null,
      parentAttempt: null,
      head: p.head,
      tree: p.tree,
      policy: plan.policy,
      contract: plan.contract,
      profile: digest(p),
      plan: digest(plan),
      draft: turn.hash,
      turn: 1 as const,
      proposal: digest(turn.proposal),
      patch: physical.patch,
      checks,
      authority,
      flowRebuild: digest(physical),
    },
    proposal: turn.proposal,
    patch: diff,
    check(proof: CodeProof) {
      const { methods, ...results } = proof.results;
      if (
        proof.verifier !== "reference.flow.rebuild.v1" ||
        methods !== physical.methods ||
        digest(results) !== digest(summary) ||
        digest(files) !== digest(proof.files)
      )
        throw new DeliveryError("跨模块签名回执未覆盖全部文件或验证方法");
    },
  };
}

// A fresh isolated rebuild by the ticket holder must reproduce the entire first
// rebuild. Its own object store holds the final tree consumed by the build worker.
export async function replayFlowTicket(
  p: NativeFlow,
  ticket: RebuildTicket,
  claim: Record<string, unknown>,
  objects: string,
  privatePaths: string[]
): Promise<CodeProof> {
  const s = ticket.subject,
    proposal = claim.proposal as Turn["proposal"];
  if (
    p.contract?.version !== "host-v2" ||
    !s.flowRebuild ||
    s.repair ||
    claim.repair ||
    s.turn !== 1 ||
    s.policy !== flowPolicy(p) ||
    s.profile !== digest(p) ||
    digest(proposal) !== s.proposal ||
    typeof claim.patch !== "string" ||
    sha256(claim.patch) !== s.patch
  )
    throw Error("跨模块复建任务未绑定登记的交付稿");
  const current = () => {
    if (Date.parse(ticket.expiresAt) <= Date.now()) throw Error("复建任务已过期");
  };
  const verify = async (stage: "plan" | "public" | "independent", baseline?: FlowReport["baseline"]) => {
    current();
    const report = await runVerificationWorker<FlowReport>(
      { flow: { stage, profile: p, privatePaths, proposal: stage === "plan" ? undefined : proposal, baseline } },
      new AbortController().signal
    );
    if (report.head !== s.head || report.tree !== s.tree || (stage !== "plan" && report.diff !== claim.patch))
      throw Error("跨模块复验输入已变化");
    return report;
  };
  const control = await verify("plan");
  if (!checkFlowPlan(p, control)) throw Error("跨模块独立预检未通过");
  const visible = await verify("public", control.baseline);
  if (!publicPasses(p, visible)) throw Error("跨模块独立公开复测未通过");
  const blind = await verify("independent", control.baseline);
  const { files, checks, summary, diff } = flowEvidence(p, proposal, control, visible, blind.check);
  if (checks !== s.checks) throw Error("跨模块复测与冻结验收记录不一致");
  const physical = await rebuildFlow(
    p,
    objects,
    privatePaths,
    { hash: s.draft, proposal },
    diff,
    [...control.baseline!, ...visible.check.tests!],
    current
  );
  if (digest(physical) !== s.flowRebuild) throw Error("两份跨模块复建结果不一致");
  const evidence = persistBlob(objects, canonical({ ticket, control, visible, blind, physical }));
  persistBlob(objects, canonical(proposal));
  persistBlob(objects, diff);
  const { baseline, treeHash, tools, fingerprint, ios, android, resources, resourceCount, methods } = physical;
  return {
    schemaVersion: "m2.rn.code.v1",
    ticket,
    finishedAt: new Date().toISOString(),
    verifier: "reference.flow.rebuild.v1",
    baseline,
    treeHash,
    replica: treeHash,
    files,
    tools,
    fingerprint,
    ios,
    android,
    resources,
    resourceCount,
    evidence,
    checks,
    results: { ...summary, methods },
    gates: { jest: true, eslint: true, typescript: true, integrity: true, bundles: true },
  };
}
