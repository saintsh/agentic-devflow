import { createHash } from "node:crypto";
import {
  IncidentRecordSchema,
  IncidentRunSchema,
  IncidentPlanSchema,
  DiagnosisSchema,
  type IncidentRecord,
  type IncidentCheck,
  type IncidentPlan,
  type IncidentRun,
  type IncidentView,
  type IncidentProgress,
  type Diagnosis,
  type IncidentScenario,
} from "@client-agent-os/core-types";

export const incidentDigest = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
type Reason = NonNullable<IncidentRecord["failure"]>;
type Step = keyof Pick<IncidentRecord, "baseline" | "counterexample" | "retest" | "regression">;

function checkReceipt(r: IncidentRecord, key: Step): Reason | undefined {
  const t = r[key]!,
    red = key === "baseline" || key === "counterexample",
    independent = key === "counterexample" || key === "regression";
  const { plan: p } = r;
  const expectedProtocol = independent ? p.independentHash : p.publicHash;
  const trigger = independent ? { kind: p.kind, suite: "independent" } : r.diagnosis!.scenario;
  if (
    t.protocolHash !== expectedProtocol ||
    t.sourceHash !== (red ? p.sourceHash : r.candidate!.sourceHash) ||
    t.scenarioHash !== incidentDigest(trigger) ||
    t.outcome === "runtime"
  )
    return "runtime";
  if (!t.controls || !t.checks) return "controls";
  if (red) return t.outcome === p.kind ? undefined : "not-reproduced";
  const before = independent ? r.counterexample! : r.baseline!;
  if (t.outcome !== "passed" || t.controls !== before.controls || t.checks !== before.checks) return "regression";
}

// Derive the next permissible action from receipts, including on reload. A later
// green run cannot replace a missing or wrong failure on the historical source.
export function incidentProgress(r: IncidentRecord): IncidentProgress {
  const d = r.diagnosis,
    p = r.plan;
  if (!d) return { stage: "diagnosis" };
  if (d.source !== p.source || !p.frames.includes(d.line) || d.scenario.kind !== p.kind)
    return { stage: "diagnosis", reason: "attribution" };
  for (const [key, stage] of [
    ["baseline", "reproduce"],
    ["counterexample", "counterexample"],
    ["retest", "retest"],
    ["regression", "regression"],
  ] as const) {
    if (key === "retest") {
      if (!r.candidate) return { stage: "repair" };
      if (r.candidate.sourceHash === p.sourceHash || r.candidate.turn.promptHash === d.turn.promptHash)
        return { stage: "repair", reason: "candidate" };
    }
    if (!r[key]) return { stage };
    const reason = checkReceipt(r, key);
    if (reason) return { stage, reason };
  }
  return { stage: "review" };
}

export type IncidentPorts = {
  diagnose: () => Promise<{ turn: NonNullable<IncidentRecord["diagnosis"]>["turn"]; diagnosis: Diagnosis }>;
  verify: (step: Step, scenario: IncidentScenario) => Promise<IncidentCheck>;
  repair: (diagnosis: Diagnosis) => Promise<NonNullable<IncidentRecord["candidate"]>>;
  checkpoint: (record: IncidentRecord) => void;
};
export async function repairIncident(input: IncidentPlan, ports: IncidentPorts): Promise<IncidentRecord> {
  let r: IncidentRecord = { plan: IncidentPlanSchema.parse(input) };
  let diagnosis: Diagnosis;
  for (;;) {
    const { stage, reason } = incidentProgress(r);
    if (reason || stage === "review") {
      if (reason) r.failure = reason;
      ports.checkpoint(r);
      return r;
    }
    const previous = r;
    try {
      if (stage === "diagnosis") {
        const res = await ports.diagnose();
        diagnosis = DiagnosisSchema.parse(res.diagnosis);
        const { cause, ...data } = diagnosis;
        r = { ...r, diagnosis: { ...data, turn: res.turn, causeHash: incidentDigest(cause) } };
      } else if (stage === "repair") {
        r = { ...r, candidate: await ports.repair(diagnosis!) };
      } else {
        const key = stage === "reproduce" ? "baseline" : stage;
        r = { ...r, [key]: await ports.verify(key, r.diagnosis!.scenario) };
      }
      r = IncidentRecordSchema.parse(r);
    } catch {
      r = { ...previous, failure: stage === "diagnosis" || stage === "repair" ? "engine" : "runtime" };
      ports.checkpoint(r);
      return r;
    }
    ports.checkpoint(r);
  }
}

export function sealIncidentRun(freezeHash: string, records: IncidentRecord[]): IncidentRun {
  const body = {
    schema: "incident-repair-v1",
    mode: "offline-replay",
    freezeHash,
    records: records.map((r) => IncidentRecordSchema.parse(r)),
  };
  const run = IncidentRunSchema.parse({ ...body, digest: incidentDigest(body) });
  incidentView(run);
  return run;
}
export function incidentView(input: unknown): IncidentView {
  const { digest, ...body } = IncidentRunSchema.parse(input);
  if (incidentDigest(body) !== digest) throw Error("Incident record digest mismatch");
  const seen = new Set<string>();
  const cases = body.records.map((record) => {
    const key = [record.plan.evidenceHash, record.plan.kind].join("/");
    if (seen.has(key)) throw Error("Duplicate incident");
    seen.add(key);
    const { stage, reason } = incidentProgress(record);
    const fields = [
      record.diagnosis,
      record.baseline,
      record.counterexample,
      record.candidate,
      record.retest,
      record.regression,
    ];
    const gap = fields.indexOf(undefined);
    const completed = ["diagnosis", "reproduce", "counterexample", "repair", "retest", "regression", "review"].indexOf(
      stage
    );
    if (
      fields.filter(Boolean).length !== completed + (reason ? 1 : 0) ||
      (gap >= 0 && fields.slice(gap).some(Boolean)) ||
      (stage === "review" ? !!record.failure : !record.failure || (!!reason && record.failure !== reason))
    )
      throw Error("Inconsistent incident receipt sequence");
    return { stage, reason: record.failure, record };
  });
  return {
    freezeHash: body.freezeHash,
    digest,
    cases,
    pending: cases.filter((c) => c.stage === "review").length,
    deviceVerified: false,
    readyForRelease: false,
    applied: false,
  };
}
