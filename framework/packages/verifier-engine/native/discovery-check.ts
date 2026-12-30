import { admittedApplication, type ApplicationProof } from "./media-application.js";
import { validCallers, type CallerProof } from "./caller-compatibility.js";
import type { NativeFlow } from "@client-agent-os/core-types";
import { addedEvidence, sha256, type EvidenceRow } from "./index.js";
import { replayJest } from "./reference-jest.js";
import { sharedPlan } from "./shared-image.js";

type Plan = NonNullable<ReturnType<typeof sharedPlan>>;
export type DiscoveryCheck = {
  callers?: CallerProof;
  application?: ApplicationProof;
  index: string;
  fixture: string;
  source: string;
  mutation: string;
  normal: EvidenceRow[];
  changed: EvidenceRow[];
};
// Execute two matched consumers before dispatch. One uses the real export
// (including a valid fallback for normalized URLs). The second ignores it.
// A usable mutation must break every direct observation and no bypass control.
export function discoveryControls(plan: Plan) {
  const spec = plan.rule;
  if (!spec) throw Error("缺少受管工程能力");
  const path = "../" + plan.path.split("/").at(-1)!.slice(0, -3);
  return spec.cases.flatMap(({ input, expected }, i) => {
    const raw = JSON.stringify(input);
    const call = "require(" + JSON.stringify(path) + ")." + plan.symbol + "(" + raw + ")";
    const expr =
      typeof expected === "string"
        ? "(" + call + " ?? " + raw + ")"
        : spec.kind === "author"
        ? "!" + call
        : spec.kind === "campaign"
        ? call
        : "Boolean(" + call + ")";
    const want = JSON.stringify(expected);
    return ["direct", "bypass"].map((kind) => {
      const method = "index " + kind + " " + i;
      const actual = kind === "direct" ? expr : want;
      return {
        method,
        breaks: kind === "direct",
        body: "it(" + JSON.stringify(method) + ",()=>{expect(" + actual + ").toEqual(" + want + ");});",
      };
    });
  });
}
export function checkEffects(plan: Plan, rows: EvidenceRow[], changed: boolean) {
  const cases = discoveryControls(plan);
  return (
    cases.length === rows.length &&
    cases.every((c) =>
      rows.some(
        (r) =>
          r.suite === plan.test &&
          r.method === c.method &&
          !r.sample &&
          (changed && c.breaks
            ? r.kind === "assertion" && r.via === "structured" && r.matcher === "toEqual"
            : r.kind === "pass")
      )
    )
  );
}
function fixture(plan: Plan) {
  const code = discoveryControls(plan)
    .map((x) => x.body)
    .join("\n");
  return { code, pin: sha256(code) };
}
export function measureDiscovery(
  p: NativeFlow,
  base: EvidenceRow[],
  paths: string[],
  plan: Plan
): DiscoveryCheck | undefined {
  const index = p.units[0]?.shared?.index;
  if (!index || !plan.rule) return;
  const { code, pin } = fixture(plan);
  const context = replayJest(p.repo, paths, "jest-read-v7", true)(plan.path, [plan.test], code);
  const run = (input: string, flip: boolean) => {
    const proof = addedEvidence(
      context.run(input),
      base.filter((r) => r.suite === plan.test)
    );
    if (
      proof.status === "complete" &&
      proof.fixture === context.fixture &&
      proof.implementation === sha256(input) &&
      checkEffects(plan, proof.rows, flip)
    )
      return proof.rows;
  };
  const normal = run(plan.source, false),
    changed = run(plan.mutant, true);
  if (normal && changed)
    return { index, fixture: pin, source: sha256(plan.source), mutation: sha256(plan.mutant), normal, changed };
}
export function validDiscovery(p: NativeFlow, proof?: DiscoveryCheck, base: EvidenceRow[] = []) {
  if (!p.units.some((u) => u.shared?.index)) return !proof;
  if (!proof || p.units.some((u) => u.shared?.index !== proof.index)) return false;
  const plan = sharedPlan(p);
  return (
    !!plan?.rule &&
    validCallers(p, plan, base, proof.callers) &&
    admittedApplication(p, plan, proof.application) &&
    proof.fixture === fixture(plan).pin &&
    proof.source === sha256(plan.source) &&
    proof.mutation === sha256(plan.mutant) &&
    Array.isArray(proof.normal) &&
    Array.isArray(proof.changed) &&
    checkEffects(plan, proof.normal, false) &&
    checkEffects(plan, proof.changed, true)
  );
}
