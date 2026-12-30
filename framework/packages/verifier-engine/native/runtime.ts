import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { appendTests, checkNativeDraft, DraftScopeError, methodKey, sha256, type Draft, type EvidenceRow } from "./index.js";
import { checkout } from "./reference-jest.js";
import { verifySourceScope, type SourceScope } from "./source-scope.js";
export { sourceConstraint, verifySourceScope, type SourceScope } from "./source-scope.js";

import { semanticHints } from "./semantics.js";
import { counterNames, testReaders } from "./call-count.js";
import type { NativeFlow } from "@client-agent-os/core-types";

export function withCallCounters(p: NativeFlow, includeArguments = false, semantic = false) {
  return p.units.map(({source,test,name,shared}) => {
    const file = join(p.repo, "apps/reference/RN", test);
    if (!testPath(test) || realpathSync(file) !== file) throw Error("计数观察必须来自登记测试");
    const suite = readFileSync(file, "utf8");
    return { source, test, name, ...(shared ? {shared}:{}), ...(semantic ? {semantics:semanticHints(checkout(p.repo,source),suite)} : {}), ...(includeArguments ? testReaders(suite) : {callCounters: counterNames(suite)}) };
  });
}

export const nativeVersion = "reference.draft.v1";
export type Probe = { suite: string; tests: string; methods: string[] };
export interface NativeProfile {
  version: typeof nativeVersion;
  module: string; repo: string; head: string; tree: string; mode: "shadow" | "review";
  // Bind independent checks to the approved requirement before the first invocation.
  requirement: string;
  source: string; reference: string; required: string[];
  published: string; independent: string; callers: Probe[];
  // Generated plans pin the expected baseline for every individual new method.
  // Hand-enrolled profiles keep the original verification protocol.
  sourceScope?: SourceScope;
  expectedBaseline?: { suite: string; method: string; kind: "pass" | "assertion" }[];
}
export function matchesExpectedBaseline(expected: NonNullable<NativeProfile["expectedBaseline"]>, rows: EvidenceRow[]) {
  const key = (row: EvidenceRow | typeof expected[number]) => JSON.stringify([methodKey(row),row.kind]);
  return expected.length > 0 && new Set(expected.map(methodKey)).size === expected.length &&
    isDeepStrictEqual(expected.map(key).sort(), rows.map(key).sort());
}

export type NativeCheck = {
  status: "pass" | "blocked" | "inconclusive";
  issues: string[];
  repair?: { label:string; methods:string[]; controls:string[] }[];
  host?: EvidenceRow[];
  tests?: EvidenceRow[]; original?: EvidenceRow[];
  published?: EvidenceRow[]; independent?: EvidenceRow[];
  staticChecks?: string[];
  semanticChecks?: string[];
  suites?: number; regression?: number;
  independentMethods?: string;
  callers?: { suite: string; method: string; outcome: "fixed" | "preserved" | "lost" | "remaining" | "missing" }[];
};

export const caseDigest = (rows: EvidenceRow[]) => sha256(JSON.stringify(rows.map(methodKey).sort()));

// A successful exit and the right row count are insufficient. Match every
// probe to its frozen suite and method, even after a worker restart.
export function checkIndependent(p: NativeProfile, plan: { baselineTests: number; independentMethods: string },
    check: NativeCheck): NativeCheck {
  const methods = p.callers.flatMap(c => c.methods.map(method => ({ suite: c.suite, method })));
  const actual = check.callers ?? [];
  const expected = new Set(methods.map(methodKey));
  const unique = new Set(actual.map(methodKey));
  const missing = !methods.length || expected.size !== methods.length || unique.size !== actual.length ||
    actual.length !== expected.size || actual.some(r => !expected.has(methodKey(r)) ||
      !["preserved", "fixed", "lost", "remaining"].includes(r.outcome)) ||
    !check.independent?.length || caseDigest(check.independent) !== plan.independentMethods ||
    !Number.isSafeInteger(check.regression) || (check.status === "pass" && check.regression! < plan.baselineTests);
  if (missing) return { ...check, status: "inconclusive", issues: [...check.issues, "missing-required"] };
  if (check.status === "pass" && (check.issues.length || check.independent!.some(row => row.kind !== "pass") ||
      actual.some(row => row.outcome === "lost" || row.outcome === "remaining")))
    return { ...check, status: "blocked", issues: [...check.issues, "conflicting-evidence"] };
  return check;
}
export type NativeWork = {
  stage: "plan" | "public" | "independent" | "snapshot"; profile: NativeProfile;
  repair?: { parent:Draft; labels:string[] };
  privatePaths: string[]; draft?: Draft; prior?: { draft: Draft; check: NativeCheck; locked: boolean };
};
export type WorkerReport = {
  head: string; tree: string; check?: NativeCheck; diff?: string; error?: "scope" | "baseline" | "environment" | "fixtures";
};

export function nativeSnapshot(repo: string) {
  const git = (...args: string[]) => execFileSync("git", args,
    { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, maxBuffer: 16 * 1024 * 1024 });
  const head = git("rev-parse", "HEAD").trim();
  const changes = git("status", "--porcelain=v1", "--no-renames", "-z", "--untracked-files=all")
    .split("\0").filter(Boolean).map(row => {
      const file = join(repo, row.slice(3));
      if (row.slice(0, 2).includes("D")) return [row, null];
      if (realpathSync(file) !== file) throw Error("基线文件不能为符号链接");
      return [row, sha256(readFileSync(file))];
    });
  const tools = ["apps/reference/node_modules/jest/package.json", "apps/reference/node_modules/typescript/package.json",
    "apps/reference/node_modules/eslint/package.json"].map(path => sha256(readFileSync(join(repo, path))));
  return { head, tree: sha256(JSON.stringify([head, sha256(git("ls-files", "--stage", "-z")), changes, tools])) };
}

// Never compare a fix solely with the checkout: the approved candidate may already
// include other changes. The host, not the agent, preserves its complete test prefix.
export const inheritedTests = (q: Draft) => q.tests.trimEnd()+"\n\n";
export function repairEvidence(labels:string[], old:EvidenceRow[], next:EvidenceRow[]) {
  const after = new Map(next.map(x=>[methodKey(x),x.kind]));
  if (!labels.length || !old.length || new Set(labels).size!==labels.length || old.length!==next.length ||
      after.size!==next.length || new Set(old.map(methodKey)).size!==old.length ||
      old.some(x=>!["assertion","pass"].includes(x.kind) || after.get(methodKey(x))!=="pass")) return;
  const rows=labels.map(label=>{
    const before=old.filter(x=>x.method.startsWith(label+" "));
    return { label, methods:before.filter(x=>x.kind==="assertion").map(x=>x.method).sort(),
      controls:before.filter(x=>x.kind==="pass").map(x=>x.method).sort() };
  });
  if (rows.every(r=>r.methods.length && r.controls.length)) return rows;
}

export function publicCorrection(check: NativeCheck) {
  const allowed = new Set(["public-behavior", "static", "original-no-red", "candidate-red", "positive-control", "repair-coverage"]);
  if (check.status !== "blocked" || !check.issues.length || check.issues.some(x => !allowed.has(x))) return;
  const locked = check.issues.includes("public-behavior");
  const failures = (locked ? check.published : check.tests)?.filter(t => t.kind === "assertion") ?? [];
  if (locked && !failures.length) return;
  return { locked, issues: [...check.issues, ...(check.staticChecks ?? []).slice(0, 8)],
    cases: failures.map(r => r.method.slice(0, 160)).slice(0, 6) };
}

export function keepsCoverage(previous: NativeCheck, next: NativeCheck) {
  if (!previous.original?.length || !next.original?.length) return false;
  return previous.original.every(row => next.original!.some(r => methodKey(r) === methodKey(row) && r.kind === row.kind));
}

export function validateDraft(
  p: Pick<NativeProfile, "source" | "reference" | "repo" | "sourceScope"> & {module?:string},
  q: Draft,
  prior?: NativeWork["prior"],
  peers: string[] = [], observations: boolean | "jest-read-v5" | "jest-read-v6" | "jest-read-v7" = false
) {
  const { source, test, suites } = q.meta;
  if (
    source !== p.source ||
    test !== p.reference ||
    source.includes("/__") ||
    !suites.includes(test) ||
    suites.length > 8 ||
    new Set(suites).size !== suites.length ||
    suites.some((s) => !testPath(s)) ||
    (prior && (!isDeepStrictEqual(q.meta, prior.draft.meta) || (prior.locked && q.tests !== prior.draft.tests)))
  )
    throw Error("草稿越界");
  const original = checkout(p.repo, source),
    fixture = checkout(p.repo, test);
  for (const file of suites) checkout(p.repo, file);
  verifySourceScope(p, original, q.source);
  const errors = checkNativeDraft(
    { path: source, original },
    { suite: test, original: fixture, tests: q.tests },
    q.source,
    peers, observations
  );
  if (errors.length) throw new DraftScopeError(errors);
  const pair: [string, string][] = [
    [source, q.source],
    [test, appendTests(fixture, q.tests)],
  ];
  return checkedPatch(p.repo, pair, source, peers.length ? 200 : 100);
}
export function checkedPatch(repo: string, pair: [string,string][], source:string, limit:number) {
  const diff = pair
    .map(([file, input]) => {
      const path = "apps/reference/RN/" + file;
      const delta = spawnSync("diff", ["-u", "-L", "a/" + path, "-L", "b/" + path, join(repo, path), "-"], {
        encoding: "utf8",
        input,
      });
      const changes = delta.stdout
        .split("\n")
        .slice(2)
        .filter((line) => /^[+-]/.test(line));
      if (
        delta.status !== 1 ||
        changes.length > (file === source ? limit : 250) ||
        changes.some((line) => /^\+.*(?:@ts-(?:ignore|nocheck|expect-error)|eslint-disable)/.test(line))
      )
        throw new DraftScopeError(["invalid-diff"]);
      return delta.stdout;
    })
    .join("");
  execFileSync("git", ["apply", "--check", "--whitespace=error", "-"], { cwd: repo, input: diff, stdio: "pipe" });
  return { pair, diff };
}
export function testPath(path: string) {
  return /^(?:[\w/-]+\/)?__tests__\/[\w.-]+\.test\.[jt]sx?$/.test(path) && !path.includes("..") && !path.startsWith("/");
}

export {checkout, replayJest} from "./reference-jest.js";
export {preflightNativeInputs, methodKey} from "./index.js";
export { physicalJestRows } from "./evidence.js";

export { fixtureContract, validFixtures, type FixtureProof } from "./fixture-contract.js";
export { baselineKey, currentBaseline, type BaselineStamp } from "./baseline-inputs.js";
export { flowPatch, flowSuites, checkFlowProbe, type FlowWork, type FlowReport } from "./flow.js";

export { calibrationPlan, retainsCalibration, generatedTestsPass } from "./calibration.js";

export { validPreflight, controlContract, type CapabilityProof } from "./preflight.js";

export { validTrust, type TrustProof } from "./trust.js";

export { validContract, hostPasses, type ContractProof } from "./contract.js";

export { sharedImage, imageCases, imageMethod, imageSuite, imageSource, provenReuse, type ReuseProof } from "./shared-image.js";
export {targetRuntime,type TargetRuntime} from "./target-runtime.js";
export { sharedPlan,resolveImage } from "./shared-image.js";
export {forRequirement,projectRule,resolveProject,consistencyMethod,type ProjectRule} from "./project-capabilities.js";
export { perturb } from "./project-capabilities.js";
export { checkedPatch as checkIntegratedPatch };
export { type EvidenceRow,appendTests } from "./index.js";

export {projectIndex,indexExports} from "./project-index.js";
export {validDiscovery,measureDiscovery} from "./discovery-check.js";

export {callerFixtures,checkCallers,validCallers} from "./caller-compatibility.js";

export { mediaChecks, mediaCases, isMediaKind, mediaSpec, mediaResult, passedMedia, admittedApplication, applicationMatches } from "./media-application.js";

export {restoreConsumer, consistentReview} from "./review-integrity.js";
export {productScope} from "./product-scope.js";
export { acceptanceContext, productInventory, proveProductCallers, productEdges, checkProductEdges } from "./product-inspection.js";
export {groundedContext} from "./product-dependencies.js";
export {checkMaterials,materialPins,type MaterialPolicy,type MaterialSet} from "./product-materials.js";
export {prepareFeature} from "./feature-candidate.js";
export {validateNewTest} from "./feature-candidate.js";
export {scopedEdits} from "./feature-candidate.js";
export {checkStatic as checkProductStatic} from "./reference-static.js";
