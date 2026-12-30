import { join, dirname } from "node:path";
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from "node:fs";
import { AcceptanceSchema, ProductRequestSchema } from "@client-agent-os/core-types";
import { digest, sha256 } from "@client-agent-os/verifier-engine";
import {
  checkProductEdges,
  productEdges,
  proveProductCallers,
  flowPatch,
  nativeSnapshot,
  targetRuntime,
  type FlowReport,
} from "@client-agent-os/verifier-engine/native";
import { preflightBudget, generateBudget, type FlowRequest } from "@client-agent-os/cli-drivers";
import { readFlow, publicPasses, independentPasses, rebuildFlow, type Turn } from "./native-flow.js";
import { readBoundCandidate, assessRuntime } from "./target-acceptance.js";
import { runVerificationWorker } from "./native-drafts.js";
import { requireProof } from "./product-evidence.js";
import { validateAnalysis } from "./product-contract.js";

export type ProductRepairInput = {
  directory: string;
  receipt: string;
  defect: string;
  parent: string;
  contract: string;
  runtime: string;
};
const read = (dir: string, key: string) => JSON.parse(readFileSync(join(dir, key + ".json"), "utf8"));
function reopen(entry: ProductRepairInput) {
  const { directory } = entry;
  requireProof(realpathSync(directory) === directory, "old-directory");
  const p = readFlow(join(directory, "profile.json")),
    old = dirname(directory),
    contract = read(old, "contract");
  const request = ProductRequestSchema.parse(read(old, "request"));
  const analysis = validateAnalysis(request, read(old, "analysis"));
  const candidate = readBoundCandidate(entry, p);
  const coverage = AcceptanceSchema.parse(read(old, "turn-" + read(old, "state").state.turns));
  requireProof(
    candidate.review &&
      candidate.runtime.status === "pass" &&
      candidate.turn.hash === entry.parent &&
      digest(contract) === entry.contract &&
      digest(request) === contract.request &&
      digest(analysis) === contract.plan &&
      digest(coverage) === contract.acceptance &&
      digest([request.title, request.prdMarkdown, [request.prdMarkdown]]) === p.requirement &&
      digest(p.units.map((u) => u.source)) ===
        digest(analysis.entries.map((e) => "services/" + e.service + ".ts")) &&
      candidate.runtime.environment.fingerprint === entry.runtime,
    "replay-binding",
  );
  const edges = productEdges(request, analysis, coverage);
  requireProof(edges.length > 0 && entry.defect === digest(edges), "unknown-counterexample");
  const check = () => {
    const now = nativeSnapshot(p.repo);
    requireProof(
      now.head === p.head && now.tree === p.tree && targetRuntime(p.repo).fingerprint === entry.runtime,
      "repair-base",
    );
  };
  check();
  return { p, request, analysis, candidate, edges, check };
}
// Only a host-bound historical receipt can initiate a source-only repair.
// The public symptom is fixed by the verified rule, never supplied over HTTP.
export async function repairProduct(entry: ProductRepairInput, root: string, hidden: string[]) {
  const { p, request, analysis, candidate, edges, check } = reopen(entry);
  requireProof(
    p.observations === "jest-read-v7" && p.routing && p.contract?.version === "host-v2" && p.trust,
    "unsupported-repair",
  );
  const denied = [...hidden, root, entry.directory];
  const privateRoot = realpathSync(root);
  requireProof(privateRoot === root && !root.startsWith(p.repo + "/") && root !== p.repo, "repair-directory");
  const key = digest(entry),
    dir = join(root, key);
  mkdirSync(dir, { mode: 0o700 });
  const save = (file: string, value: unknown) =>
    writeFileSync(join(dir, file + ".json"), JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  const tests = (turn: Turn) => digest(turn.proposal.files.map((f) => f.tests));
  const edge = (turn: Turn) =>
    checkProductEdges(
      p.repo,
      denied,
      analysis,
      edges,
      turn.proposal.files.map((f) => f.source),
    );
  const start = Date.now(),
    rn = join(p.repo, "apps/reference/RN");
  save("start", {
    key,
    entry,
    start,
    tests: tests(candidate.turn),
    callers: proveProductCallers(p.repo, analysis),
  });
  const prior = edge(candidate.turn);
  save("reproduced", prior);
  requireProof(
    prior.status === "blocked" && prior.modes.length === 2 && prior.modes.every((m) => m.failures.length > 0),
    "not-reproduced",
  );
  const feedback = {
    locked: true,
    cases: [],
    issues: [
      "Independent product review reproduced the defect in both JS environments. A ready item with an unusable media address missing its host is still treated as playable. Inspect the actual caller as well as both outputs. Preserve other valid content and all existing behavior in the original brief.",
    ],
  };
  const brief: FlowRequest = {
    title: request.title,
    prd: request.prdMarkdown,
    decisions: [request.prdMarkdown],
    pages: p.pages,
    requests: p.requests,
    units: p.units,
    preflight: p.preflight,
    trust: p.trust.version,
    contract: p.contract.version,
  };
  const cli = await preflightBudget(rn, join(dir, "start.json"), AbortSignal.timeout(60000), p.routing);
  check();
  save("issued", { feedback, cli, route: p.routing, input: digest(brief), previous: entry.parent });
  const response = await generateBudget(
    rn,
    brief,
    AbortSignal.timeout(450000),
    p.routing,
    (r) => save("meter", r),
    p.observations,
    { previous: candidate.turn.proposal, feedback },
  );
  const turn: Turn = { ...response, hash: digest([key, entry.parent, response.proposal]), parent: entry.parent };
  save("turn", turn);
  check();
  requireProof(tests(turn) === tests(candidate.turn), "repair-tests-changed");
  const { diff } = flowPatch(p, turn.proposal),
    patch = sha256(diff);
  requireProof(patch !== candidate.patch, "repair-unchanged");
  async function confirm(stage: "public" | "target" | "independent") {
    check();
    const result = await runVerificationWorker<FlowReport>(
      { flow: { profile: p, stage, proposal: turn.proposal, baseline: candidate.baseline, privatePaths: denied } },
      AbortSignal.timeout(330000),
    );
    save(stage, result);
    check();
    requireProof(result.head === p.head && result.tree === p.tree && result.diff === diff, "replay-" + stage);
    return result;
  }
  const pub = await confirm("public");
  requireProof(publicPasses(p, pub), "repair-public");
  const at = Date.now(),
    target = await confirm("target");
  const assessment = assessRuntime(p, turn, pub, candidate.baseline, target, Date.now() - at);
  save("runtime", assessment);
  requireProof(assessment.status === "pass", "repair-runtime");
  const independent = await confirm("independent");
  requireProof(independentPasses(p, candidate.baseline, independent.check), "repair-independent");
  const after = edge(turn);
  save("boundary", after);
  requireProof(after.status === "pass" && after.count === prior.count, "defect-persists");
  const physical = await rebuildFlow(
    p,
    join(dir, "objects"),
    denied,
    turn,
    diff,
    [...candidate.baseline, ...pub.check.tests!],
    check,
    entry.runtime,
  );
  save("physical", physical);
  check();
  const restored = reopen(entry);
  requireProof(
    restored.candidate.patch === candidate.patch && physical.patch === patch && physical.draft === turn.hash,
    "parent-drift",
  );
  const data = {
    version: "product-repair.v1",
    entry,
    key,
    parentPatch: candidate.patch,
    patch,
    source: turn.hash,
    tests: tests(turn),
    started: start,
    elapsedMs: Date.now() - start,
    device: false,
    release: false,
    records: Object.fromEntries(
      [
        "start",
        "reproduced",
        "issued",
        "meter",
        "turn",
        "public",
        "target",
        "runtime",
        "independent",
        "boundary",
        "physical",
      ].map((k) => [k, digest(read(dir, k))]),
    ),
  };
  save("receipt", { ...data, receipt: digest(data) });
  return { dir, receipt: digest(data), patch, turn, physical, elapsedMs: data.elapsedMs };
}
