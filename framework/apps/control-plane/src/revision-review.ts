import { readFlow, type Turn } from "./native-flow.js";
import { runVerificationWorker } from "./native-drafts.js";
import { checkFlowProbe, methodKey, withCallCounters, type FlowReport } from "@client-agent-os/verifier-engine/native";
import type { CheckFamily } from "./business-contract.js";

import type { RequirementLifecycleStore } from "@client-agent-os/durable-engine";
import { digest, sha256 } from "@client-agent-os/verifier-engine";
import { enterpriseReceipt } from "./enterprise.js";
import type { EnterpriseDirectory } from "./enterprise-directory.js";
import { checkQuality, resolveFinding } from "./delivery-quality.js";
import { buildOrder, workbenchRegistration, type WorkOrder } from "./workbench-registration.js";
import { runtimeHeld } from "./target-acceptance.js";

export type QualityHost = {
  store: RequirementLifecycleStore;
  directory: EnterpriseDirectory;
  input: WorkOrder;
  path: string;
};
function read(host: QualityHost) {
  const order = buildOrder(host.input),
    module = order.base.module;
  const { id } = workbenchRegistration(host.input, host.path);
  const requirement = host.store.getRequirement(id);
  checkQuality(
    requirement?.title === order.request.title &&
      requirement.prdMarkdown === order.request.prdMarkdown &&
      !host.directory.state(module).suspended
  );
  return enterpriseReceipt(host.store, module, id, host.directory);
}

export function revisionOrder(
  parent: WorkOrder,
  source: NonNullable<WorkOrder["source"]>,
  rule: CheckFamily
): WorkOrder {
  const b = parent.module.brief;
  return {
    ...parent,
    source,
    module: { ...parent.module, brief: { ...b, rule, retain: [b.rule, ...(b.retain ?? [])] } },
  };
}

// A target replay runs three sets of probes. Only the new rule can fail.
// Derive its two additional cases from the compiler, independently of the
// number or order of retained cases. Exact suite and method identity matter.
export function matchesRevision(order: WorkOrder, check: FlowReport["check"]) {
  const { base } = buildOrder(order);
  const fresh = buildOrder({
    ...order,
    source: undefined,
    module: { ...order.module, prevention: undefined, shared: undefined, brief: { ...order.module.brief, retain: [] } },
  }).base;
  const structured = (row: NonNullable<typeof check.host>[number]) =>
    !row.sample && row.kind === "assertion" && row.via === "structured" && row.matcher === "toEqual";
  if (
    check.status !== "blocked" ||
    base.contract?.version !== "host-v2" ||
    check.host?.length !== base.contract.probes.length ||
    !base.contract.probes.every((p) =>
      check.host!.some((row) => row.suite === base.units[p.unit]!.test && row.method === p.method && structured(row))
    )
  )
    return false;
  const issues = ["target-host"];
  for (const stage of ["published", "independent"] as const) {
    const rows = check[stage] ?? [];
    const state = checkFlowProbe(base[stage], rows, "candidate");
    if (state === "inconclusive") return false;
    const added = new Set(fresh[stage].cases.filter((c) => c.baseline === "assertion").map((c) => c.method));
    if (rows.some((row) => row.kind !== "pass" && (!structured(row) || !added.has(row.method)))) return false;
    if (state === "blocked") issues.push(stage + "-behavior");
  }
  return digest([...check.issues].sort()) === digest(issues.sort());
}

// Authoritative check against the delivered bytes, separate from qualification
// against the original repository. Infrastructure failures never confirm a bug.
export async function reproduceRevision(
  parent: QualityHost,
  rule: CheckFamily,
  privatePaths: string[],
  signal: AbortSignal
) {
  const before = read(parent),
    draft = before.quality?.draft;
  checkQuality(before.job && before.bound && !before.verified && draft && !draft.resolved);
  const tasks = parent.store.tasks,
    id = before.job.id;
  const turn = tasks.nativeRead<Turn>(id, "calibration") ?? tasks.nativeRead<Turn>(id, "turn-1");
  const prior = tasks.nativeRead<FlowReport>(id, "calibrated-public") ?? tasks.nativeRead<FlowReport>(id, "public-1");
  const baseline = tasks.nativeRead<FlowReport>(id, "baseline")?.baseline;
  const order = revisionOrder(parent.input, draft.source, rule),
    compiled = buildOrder(order);
  const base = compiled.base;
  const profile = { ...readFlow(parent.path), ...base, units: withCallCounters(base, true, true) };
  checkQuality(turn && prior?.check.tests && baseline && before.receipt === draft.source.receipt);
  const report = await runVerificationWorker<FlowReport>(
    { flow: { profile, baseline, proposal: turn.proposal, stage: "target", privatePaths } },
    signal
  );
  const { check } = report;
  checkQuality(
    report.diff &&
      sha256(report.diff) === draft.source.patch &&
      report.diff === prior.diff &&
      matchesRevision(order, check) &&
      !!check.tests &&
      digest(check.tests.map(methodKey).sort()) === digest([...baseline, ...prior.check.tests].map(methodKey).sort()) &&
      check.tests.length === before.tests &&
      check.tests.every((row) => row.kind === "pass") &&
      before.progress?.runtime?.fingerprint === report.target?.fingerprint
  );
  const key = compiled.card.key;
  tasks.transaction(() => {
    const job = tasks.get(id);
    checkQuality(
      tasks.nativeDeliveryReceipt(job)?.hash === before.receipt && runtimeHeld(tasks, job, draft.source.receipt)
    );
    if (!confirmed(parent, id, key))
      tasks.as("system", () =>
        tasks.record(job, "native_revision_reproduced", JSON.stringify({ key, proof: digest(report) }), job)
      );
  });
  return { order, report };
}

function confirmed(parent: QualityHost, id: string, key: string) {
  const tasks = parent.store.tasks;
  return tasks
    .events(0, tasks.get(id).reqId, -1)
    .some(
      (e) =>
        e.kind === "native_revision_reproduced" &&
        e.actor === "system" &&
        e.jobId === id &&
        JSON.parse(e.detail).key === key
    );
}

// Host-only reconciliation. No endpoint accepts a browser's success flag.
// The prior receipt remains held, even after a replacement is handed off.
export function settleRevision(parent: QualityHost, child: QualityHost) {
  const before = read(parent),
    after = read(child);
  const { source } = child.input,
    previous = parent.input.module.brief;
  checkQuality(
    source &&
      before.job &&
      before.bound &&
      !before.verified &&
      digest(source) === digest(before.quality?.draft?.source ?? null) &&
      before.decision.module === after.decision.module &&
      digest(child.input.snapshot) === digest(parent.input.snapshot) &&
      child.input.repo === parent.input.repo &&
      digest(child.input.module.brief.retain ?? []) === digest([previous.rule, ...(previous.retain ?? [])])
  );
  const prior = buildOrder(parent.input).base,
    next = buildOrder(child.input).base;
  checkQuality(
    digest(buildOrder(parent.input).history ?? null) === digest(buildOrder(child.input).history ?? null) &&
      digest([prior.units, prior.regression, prior.pages, prior.requests, prior.trust]) ===
        digest([next.units, next.regression, next.pages, next.requests, next.trust])
  );
  const tasks = parent.store.tasks,
    jobId = before.job.id;
  return tasks.transaction(() => {
    const job = tasks.get(jobId);
    checkQuality(confirmed(parent, jobId, buildOrder(child.input).card.key));
    checkQuality(tasks.nativeDeliveryReceipt(job)?.hash === source.receipt && runtimeHeld(tasks, job, source.receipt));
    return tasks.as("system", () => resolveFinding(tasks, job, source.receipt, source.id, after));
  });
}
