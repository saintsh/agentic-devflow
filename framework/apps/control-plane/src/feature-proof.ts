import type { FeatureScope, FeatureDraft, FeatureProbe } from "@client-agent-os/core-types";
import { digest } from "@client-agent-os/verifier-engine";
import { checkout, prepareFeature, methodKey, type EvidenceRow } from "@client-agent-os/verifier-engine/native";
import {
  current,
  replayFiles,
  requireProof,
  completeRows,
  patchFor,
  type EvidenceHost,
  type ProductFiles,
} from "./product-evidence.js";

function originals(host: EvidenceHost, scope: FeatureScope): ProductFiles {
  const units = scope.units,
    paths = units.flatMap((u) => [u.source, u.test]);
  requireProof(
    units.length >= 2 &&
      units.length <= 6 &&
      new Set([...paths, ...scope.regression]).size === paths.length + scope.regression.length,
    "incomplete-scope",
  );
  for (const { source, test } of units) {
    requireProof(
      /^(screens|components|services|hooks)\/[\w/-]+\.tsx?$/.test(source) &&
        /\/__tests__\/[\w.-]+\.test\.tsx?$/.test(test) &&
        !test.includes(".."),
      "invalid-entry",
    );
    requireProof(!/\/(auth|billing|payment|storage|native|bridge|privacy)\//i.test(source), "restricted-entry");
  }
  return {
    sources: new Map(units.map((u) => [u.source, checkout(host.repo, u.source)])),
    tests: new Map(units.map((u) => [u.test, checkout(host.repo, u.test)])),
    regression: scope.regression,
  };
}
export function featureProbes(probes: FeatureProbe[]) {
  const additions = new Map<string, string>();
  for (const p of probes) additions.set(p.suite, (additions.get(p.suite) ?? "") + "\n" + p.code);
  return additions;
}
const ids = (rows: EvidenceRow[]) => rows.map(methodKey).sort();
export function qualifyFeature(host: EvidenceHost, scope: FeatureScope, probes: FeatureProbe[]) {
  current(host);
  const files = originals(host, scope),
    adds = featureProbes(probes);
  requireProof(
    probes.some((p) => p.red) &&
      probes.some((p) => !p.red) &&
      new Set(probes.map(methodKey)).size === probes.length,
    "no-control",
  );
  const modes = [false, true].map((target) => {
    const run = replayFiles(host, files, target, adds);
    const inherited = run.rows.filter((r) => !probes.some((p) => methodKey(p) === methodKey(r)));
    for (const { test } of scope.units)
      requireProof(
        inherited.some((i) => i.suite === test) &&
          (probes.some((p) => p.suite === test && p.red) || scope.known.some((k) => k.suite === test)),
        "untested-unit",
      );
    for (const p of probes) {
      const row = run.rows.find((r) => methodKey(r) === methodKey(p));
      requireProof(row?.kind === (p.red ? "assertion" : "pass"), "baseline-probe");
    }
    const known = scope.known.filter((k) => k.target === run.target);
    for (const k of known)
      requireProof(
        inherited.some((r) => methodKey(r) === methodKey(k) && r.kind === "assertion" && r.matcher === k.matcher),
        "missing-reproduction",
      );
    requireProof(inherited.filter((r) => r.kind !== "pass").length === known.length, "unknown-baseline-failure");
    return { run, inherited };
  });
  requireProof(digest(ids(modes[0]!.inherited)) === digest(ids(modes[1]!.inherited)), "baseline-drift");
  current(host);
  return modes;
}
export function verifyFeature(
  host: EvidenceHost,
  scope: FeatureScope,
  probes: FeatureProbe[],
  modes: ReturnType<typeof qualifyFeature>,
  draft: FeatureDraft,
  stage: (key: "public" | "independent" | "target") => void,
) {
  current(host);
  const { results, tests, additions, titles } = prepareFeature(host.repo, scope, draft);
  const files: ProductFiles = { sources: results, tests, regression: scope.regression };
  const patch = patchFor(host.repo, files);
  const baseline = originals(host, scope);
  const added = [...titles].map(([suite, method]) => ({ suite, method }));
  stage("public");
  const controls = modes.map(({ inherited, run }) => {
    const before = replayFiles(host, baseline, run.target === "rn", additions);
    const original = before.rows.filter((r) => !added.some((k) => methodKey(k) === methodKey(r)));
    requireProof(
      digest(ids(original)) === digest(ids(inherited)) &&
        inherited.every((r) => original.some((x) => methodKey(r) === methodKey(x) && r.kind === x.kind)),
      "generated-test-interference",
    );
    for (const k of added)
      requireProof(
        before.rows.some((r) => methodKey(r) === methodKey(k)),
        "generated-test-absent",
      );
    return before;
  });
  for (const test of added)
    requireProof(
      controls.some((c) => c.rows.some((r) => methodKey(r) === methodKey(test) && r.kind === "assertion")),
      "missing-red-control",
    );
  const physical = replayFiles(host, files, false);
  completeRows(physical.rows, modes[0]!.inherited, added);
  const accepted = modes.map(({ run }, i) => {
    stage(i ? "target" : "independent");
    const candidate = replayFiles(host, files, i === 1, featureProbes(probes));
    completeRows(candidate.rows, physical.rows, probes);
    // Re-evaluate independent checks alone to rule out pollution from an added test.
    const alone = replayFiles(
      host,
      {
        ...files,
        tests: new Map(
          [...tests].map(([path, code]) => {
            const original = baseline.tests.get(path)!;
            const change = scope.observation;
            const base = change?.test === path ? original.replace(change.before, () => change.after) : original;
            requireProof(code.startsWith(base), "fixture-drift");
            return [path, base];
          }),
        ),
      },
      i === 1,
      featureProbes(probes),
    );
    completeRows(alone.rows, run.rows);
    return { candidate, alone };
  });
  current(host);
  return { files, patch, report: { controls, physical, accepted } };
}
