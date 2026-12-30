import { isDeepStrictEqual } from "node:util";
import type { MediaApplication, NativeFlow } from "@client-agent-os/core-types";
import { addedEvidence, sha256, type EvidenceRow } from "./index.js";
import { replayJest } from "./reference-jest.js";
import type { ProjectRule } from "./project-capabilities.js";
import type { sharedPlan } from "./shared-image.js";

type Plan = NonNullable<ReturnType<typeof sharedPlan>>;
type Kind = "original" | "avatar" | "cover";
type Spec = { app: MediaApplication; kind: Kind };
export const isMediaKind = (kind: string): kind is Kind => kind === "original" || kind === "avatar" || kind === "cover";

// Public asset normalization is deliberate in Reference. A consumer may require
// preservation even if its previous DTO parser already discarded the query.
// Inputs are inert strings. No network access or real credentials are used.
export function mediaCases(kind: Kind, app: MediaApplication) {
  const asset = "https://assets.example.invalid/";
  const cdn = "https://img.example.invalid/";
  const publicObject = "https://objects.example.invalid/demo/";
  const size = kind === "cover" ? 600 : 128;
  const thumb = "imageMogr2/thumbnail/" + size + "x";
  const cases = [
    [asset + "sea.jpg", "X-Goog-Signature=example&x=4", true],
    [asset + "bay.jpg", "v=4%2B2&X-Goog-Credential=fixture&imageMogr2/thumbnail/45x", true],
    [publicObject + "p.jpg", "k=7&X-Goog-Expires=111&k=8", true],
    [cdn + "ash.jpg", "v=2&X-Goog-Signature=sample%2Fx", false],
    [cdn + "row.jpg", "imageMogr2/thumbnail/91x&X-Goog-Algorithm=example", false],
    [cdn + "day.jpg", "X-Amz-Signature=fixture&x=a%2Bb", false],
  ] as const;
  const signed = cases.map(([base, q, canonical]) => {
    const input = base + "?" + q;
    const resolved = canonical ? base : input;
    // Explicit expected byte sequences, independent of the code under test.
    const full = base === cdn + "row.jpg" ? base + "?X-Goog-Algorithm=example" : resolved;
    const provider =
      kind === "original"
        ? full
        : base.startsWith(publicObject) || resolved.includes("imageMogr2/thumbnail/")
        ? resolved
        : resolved + (canonical ? "?" : "&") + thumb;
    const expected = app.policy === "public-cdn" && canonical ? provider : input;
    return { input, resolved, provider, expected, signed: true };
  });
  // A query containing ordinary escaped data must not trigger a broad bypass.
  const plain = asset + "open.jpg?v=a%2Bb&v=2";
  const input = kind === "original" ? plain + "&imageMogr2/thumbnail/83x" : plain;
  const expected = kind === "original" ? plain : plain + "&" + thumb;
  return [...signed, { input, resolved: input, provider: expected, expected, signed: false }];
}

const stamp = (x: unknown) => sha256(JSON.stringify(x));
export function mediaChecks(kind: Kind, app: MediaApplication, unit: number) {
  return mediaCases(kind, app).map((c, index) => ({
    input: c.input,
    expected: c.expected,
    method: "media " + stamp([kind, app.version, app.policy, app.strategy, c]) + " " + unit + " " + index,
    baseline: ((app.baseline[unit] === "resolved" ? c.resolved : c.input) === c.expected ? "pass" : "assertion") as
      | "pass"
      | "assertion",
  }));
}
export function mediaSpec(p: NativeFlow, rule?: ProjectRule): Spec | undefined {
  const app = p.units[0]?.shared?.application;
  if (!app || !rule || !isMediaKind(rule.kind)) return;
  return { app, kind: rule.kind };
}
export function matchesMediaContract(p: NativeFlow, rule?: ProjectRule) {
  const spec = mediaSpec(p, rule);
  const suites = [p.published, p.independent];
  if (!p.units.some((u) => u.shared?.application))
    return suites.every((s) => s.cases.every((c) => !c.method.startsWith("media ")));
  if (!spec || p.units.length !== 2) return false;
  return p.units.every((u, i) => {
    if (!u.shared?.caller || !u.shared.index || !isDeepStrictEqual(u.shared.application, spec.app)) return false;
    const suite = suites[i]!;
    const declared = suite.cases.filter((c) => c.method.startsWith("media "));
    const checks = mediaChecks(spec.kind, spec.app, i);
    return (
      declared.length === checks.length &&
      checks.every(
        ({ method, baseline }) =>
          declared.some((c) => c.method === method && c.baseline === baseline) &&
          suite.tests.includes(JSON.stringify(method))
      )
    );
  });
}

// Compare the raw provider against two distinct oracles: the pinned SDK
// behavior and the caller's business expectation. A wrong SDK result cannot
// masquerade as an approved guard, even when both business assertions fail.
export function providerChecks(spec: Spec, symbol: string) {
  return mediaCases(spec.kind, spec.app).flatMap((c, i) =>
    (["provider", "expected"] as const).map((type) => {
      const method = "application " + type + " " + i;
      const call = "require('../mediaUrl')." + symbol + "(" + JSON.stringify(c.input) + ")";
      return {
        method,
        conflict: type === "expected" && c.provider !== c.expected,
        body:
          "it(" + JSON.stringify(method) + ",()=>{expect(" + call + ").toEqual(" + JSON.stringify(c[type]) + ");});",
      };
    })
  );
}
export type ApplicationProof = { contract: string; fixture: string; conflicts: number; rows: EvidenceRow[] };
export function applicationPin(p: NativeFlow, spec: Spec) {
  return stamp([
    spec.app.version,
    spec.app.policy,
    spec.app.strategy,
    ...spec.app.baseline,
    p.requirement,
    p.units.map((u) => [u.source, u.test, u.shared?.digest]),
    p.published.tests,
    p.independent.tests,
    mediaCases(spec.kind, spec.app),
  ]);
}
export function applicationMatches(p: NativeFlow, plan: Plan, proof?: ApplicationProof) {
  const spec = mediaSpec(p, plan.rule);
  if (!spec) return proof === undefined;
  if (!proof || !Array.isArray(proof.rows) || proof.contract !== applicationPin(p, spec)) return false;
  const checks = providerChecks(spec, plan.symbol);
  return (
    proof.fixture === sha256(checks.map((c) => c.body).join("\n")) &&
    proof.conflicts === checks.filter((c) => c.conflict).length &&
    proof.rows.length === checks.length &&
    checks.every((c) =>
      proof.rows.some(
        (r) =>
          r?.suite === plan.test &&
          r.method === c.method &&
          !r.sample &&
          (c.conflict ? r.kind === "assertion" && r.matcher === "toEqual" && r.via === "structured" : r.kind === "pass")
      )
    )
  );
}
export function admittedApplication(p: NativeFlow, plan: Plan, proof?: ApplicationProof) {
  return (
    applicationMatches(p, plan, proof) && (!proof?.conflicts || p.units[0]?.shared?.application?.strategy === "guard")
  );
}
export function measureApplication(p: NativeFlow, plan: Plan, base: EvidenceRow[], paths: string[]) {
  const spec = mediaSpec(p, plan.rule);
  if (!spec) return;
  const checks = providerChecks(spec, plan.symbol),
    code = checks.map((c) => c.body).join("\n");
  const ctx = replayJest(p.repo, paths, "jest-read-v7", true)(plan.path, [plan.test], code);
  const run = addedEvidence(
    ctx.run(plan.source),
    base.filter((x) => x.suite === plan.test)
  );
  if (run.status !== "complete" || run.fixture !== ctx.fixture || run.implementation !== sha256(plan.source)) return;
  const proof = {
    contract: applicationPin(p, spec),
    fixture: sha256(code),
    conflicts: run.rows.filter((r) => r.kind === "assertion").length,
    rows: run.rows,
  };
  return applicationMatches(p, plan, proof) ? proof : undefined;
}

export type MediaResult = { contract: string; rows: EvidenceRow[] };
export function mediaResult(p: NativeFlow, rule: ProjectRule | undefined, rows: EvidenceRow[]) {
  const spec = mediaSpec(p, rule);
  if (!spec) return;
  return { contract: applicationPin(p, spec), rows: rows.filter((r) => r.method.startsWith("media ")) };
}
export function passedMedia(p: NativeFlow, rule: ProjectRule | undefined, result?: MediaResult) {
  const spec = mediaSpec(p, rule);
  if (!spec) return !result;
  if (!result || !Array.isArray(result.rows) || result.contract !== applicationPin(p, spec)) return false;
  const keys = p.units.flatMap((u, i) => mediaChecks(spec.kind, spec.app, i).map((c) => [u.test, c.method] as const));
  return (
    result.rows.length === keys.length &&
    keys.every(([suite, method]) =>
      result.rows.some((r) => r?.suite === suite && r.method === method && !r.sample && r.kind === "pass")
    )
  );
}
