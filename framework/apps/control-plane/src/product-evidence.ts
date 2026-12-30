import { statfsSync } from "node:fs";
import { digest, sha256, freezeRnWorkspace, withRnCheckout } from "@client-agent-os/verifier-engine";
import {
  nativeSnapshot,
  checkout,
  methodKey,
  replayJest,
  physicalJestRows,
  checkIntegratedPatch,
  targetRuntime,
  type EvidenceRow,
} from "@client-agent-os/verifier-engine/native";
import { compareMethods } from "./native-flow.js";

export type EvidenceHost = {
  repo: string;
  hidden: string[];
  snapshot: ReturnType<typeof nativeSnapshot>;
  runtime: ReturnType<typeof targetRuntime>;
};
export type ProductFiles = {
  sources: Map<string, string>;
  tests: Map<string, string>;
  regression: string[];
  loads?: string[];
};
export const requireProof: (ok: unknown, reason: string) => asserts ok = (ok, reason) => {
  if (!ok) throw Error(reason);
};
export function current(host: EvidenceHost) {
  requireProof(
    digest(nativeSnapshot(host.repo)) === digest(host.snapshot) &&
      digest(targetRuntime(host.repo)) === digest(host.runtime),
    "snapshot-drift",
  );
}
export const suitesFor = (f: ProductFiles) => [...new Set([...f.tests.keys(), ...f.regression])];
export function patchFor(repo: string, f: ProductFiles) {
  const pair = [...f.sources, ...f.tests];
  requireProof(
    f.sources.size > 0 &&
      f.sources.size === f.tests.size &&
      pair.length <= 24 &&
      new Set(pair.map(([key]) => key.toLowerCase())).size === pair.length,
    "pair-count",
  );
  for (const [key] of pair) checkout(repo, key);
  return checkIntegratedPatch(repo, pair, pair[0]![0], 220);
}
export function observeFiles(
  host: EvidenceHost,
  f: ProductFiles,
  target: boolean,
  extra = new Map<string, string>(),
) {
  const [[source, code], ...remaining] = [...f.sources] as [[string, string], ...[string, string][]];
  const suites = suitesFor(f);
  requireProof(source && code && suites.length && [...extra.keys()].every((k) => suites.includes(k)), "test-scope");
  const loads = [...new Set([...remaining.map(([path]) => path), ...(f.loads ?? [])])].filter((k) => k !== source);
  const ctx = replayJest(host.repo, host.hidden, "jest-read-v7", target)(source, suites, extra, loads, f.tests);
  const result = ctx.run(code, new Map(remaining));
  requireProof(result.fixture === ctx.fixture && result.implementation === sha256(code), "replay-" + result.status);
  requireProof(!target || result.urlDifferences?.length, "rn-marker");
  const rows = result.rows;
  requireProof(
    new Set(rows.map(methodKey)).size === rows.length && suites.every((key) => rows.some((r) => r.suite === key)),
    "missing-evidence",
  );
  return {
    status: result.status,
    target: target ? "rn" : "node",
    fixture: ctx.fixture,
    implementation: digest([...f.sources]),
    rows,
    tests: rows.length,
    ...(target ? { controls: result.urlDifferences?.map(String) } : {}),
  };
}
export function replayFiles(...args: Parameters<typeof observeFiles>) {
  const report = observeFiles(...args);
  requireProof(report.status === "complete", "replay-" + report.status);
  return report;
}
export function completeRows(
  rows: EvidenceRow[],
  expected: EvidenceRow[],
  extra: { suite: string; method: string }[] = [],
) {
  const methods = [...expected.map(methodKey), ...extra.map(methodKey)];
  requireProof(
    methods.length > 0 &&
      new Set(methods).size === methods.length &&
      digest(rows.map(methodKey).sort()) === digest(methods.sort()),
    "method-drift",
  );
  requireProof(
    rows.every((r) => r.kind === "pass"),
    "failed-regression",
  );
}
export async function rebuildProduct(
  host: EvidenceHost,
  objects: string,
  f: ProductFiles,
  expected: EvidenceRow[],
  guard: () => void = () => current(host),
) {
  guard();
  const volume = statfsSync(host.repo);
  requireProof(volume.bavail * volume.bsize >= 10 * 1024 ** 3, "disk-budget");
  const { pair, diff } = patchFor(host.repo, f),
    suites = suitesFor(f);
  const tree = freezeRnWorkspace(host.repo, objects, host.snapshot.head);
  guard();
  const built = await withRnCheckout(host.repo, objects, tree, host.hidden, async (ctx) => {
    requireProof(targetRuntime(ctx.root).fingerprint === host.runtime.fingerprint, "runtime-mismatch");
    return ctx.integrate(
      tree,
      diff,
      pair,
      suites,
      (raw, version, fixtures) =>
        physicalJestRows(raw, version, fixtures, { root: ctx.root, base: host.repo, expected }),
      (rows) => {
        guard();
        compareMethods(rows, expected);
      },
      "overlap",
    );
  });
  guard();
  compareMethods(built.rows, expected);
  const { rows, ...artifacts } = built;
  requireProof(
    artifacts.ios.fingerprint === artifacts.android.fingerprint &&
      artifacts.fingerprint === artifacts.ios.fingerprint,
    "artifact-mismatch",
  );
  return {
    patch: sha256(diff),
    baseline: digest(tree),
    members: digest([...f.sources, ...f.tests]),
    tests: rows.length,
    suites,
    artifacts,
  };
}
