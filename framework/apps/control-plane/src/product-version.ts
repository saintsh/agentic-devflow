import { digest, sha256 } from "@client-agent-os/verifier-engine";
import { methodKey, type EvidenceRow } from "@client-agent-os/verifier-engine/native";
import {
  type ProductFiles,
  type EvidenceHost,
  current,
  completeRows,
  patchFor,
  requireProof,
  suitesFor,
  replayFiles,
  rebuildProduct,
} from "./product-evidence.js";

type Check = { suite: string; methods: string[]; code: string };
export type ProductMember = {
  ticket: string;
  module: string;
  receipt: string;
  revision: number;
  contract: string;
  evidence: string;
  baseline: string;
  environment: string;
  files: ProductFiles;
  expected: EvidenceRow[];
  checks: Check[];
};
const valid = (s: string) => /^[a-f0-9]{64}$/.test(s);
export const productBinding = (
  ticket: string,
  p: Pick<ProductMember, "receipt" | "revision" | "contract" | "evidence">,
) => digest([ticket, p.receipt, p.revision, p.contract, p.evidence]);

// Called by the trusted host on independently recovered receipts. Client input
// must never supply executable probes or select a different engineering baseline.
export function assembleVersion(host: EvidenceHost, candidates: ProductMember[]) {
  const batch = [...candidates].sort((a, b) => (a.ticket < b.ticket ? -1 : a.ticket > b.ticket ? 1 : 0));
  requireProof(
    batch.length >= 1 &&
      batch.length <= 12 &&
      new Set(batch.map((m) => m.ticket)).size === batch.length &&
      new Set(batch.map((m) => m.receipt)).size === batch.length,
    "invalid-roster",
  );
  const paths = new Set<string>(),
    methods = new Map<string, EvidenceRow>(),
    extras = new Map<string, string>();
  const inputs: ProductFiles = { sources: new Map(), tests: new Map(), regression: [], loads: [] };
  const checks: { suite: string; method: string }[] = [];
  const baseline = digest(host.snapshot),
    environment = digest(host.runtime);
  const members = batch.map((m) => {
    requireProof(
      /^prd-[a-f0-9]{24}$/.test(m.ticket) &&
        m.module.trim() &&
        [m.receipt, m.contract, m.evidence].every(valid) &&
        Number.isSafeInteger(m.revision) &&
        m.revision >= 1,
      "member-identity",
    );
    requireProof(m.baseline === baseline && m.environment === environment, "mixed-baseline");
    const f = m.files,
      suites = suitesFor(f);
    requireProof(
      f.sources.size &&
        f.tests.size === f.sources.size &&
        m.checks.length &&
        suites.every((s) => m.expected.some((r) => r.suite === s)),
      "incomplete-member",
    );
    for (const [path, bytes] of [...f.sources, ...f.tests]) {
      requireProof(!paths.has(path.toLowerCase()) && bytes, "file-collision");
      paths.add(path.toLowerCase());
    }
    for (const [path, bytes] of f.sources) inputs.sources.set(path, bytes);
    for (const [path, bytes] of f.tests) inputs.tests.set(path, bytes);
    inputs.regression.push(...f.regression);
    inputs.loads!.push(...(f.loads ?? []));
    requireProof(new Set(m.expected.map(methodKey)).size === m.expected.length, "duplicate-method");
    for (const r of m.expected) {
      const prior = methods.get(methodKey(r));
      requireProof(
        suites.includes(r.suite) && r.kind === "pass" && (!prior || digest(prior) === digest(r)),
        "unverified-method",
      );
      methods.set(methodKey(r), r);
    }
    for (const { suite, methods: names, code } of m.checks) {
      requireProof(
        suites.includes(suite) && names.length && names.every((m) => m.trim()) && code.trim(),
        "probe-scope",
      );
      for (const method of names) checks.push({ suite, method });
      extras.set(suite, (extras.get(suite) ?? "") + "\n" + code);
    }
    const binding = productBinding(m.ticket, m);
    const manifestHash = digest([
      binding,
      [...f.sources, ...f.tests],
      suites,
      f.loads ?? [],
      m.expected.map(methodKey).sort(),
      m.checks,
    ]);
    return {
      reqId: m.ticket,
      module: m.module,
      revision: m.revision,
      candidateId: m.receipt,
      manifestHash,
      binding,
    };
  });
  requireProof(paths.size <= 24, "version-capacity");
  requireProof(
    new Set([...methods.keys(), ...checks.map(methodKey)]).size === methods.size + checks.length,
    "probe-collision",
  );
  const prepared = { inputs, expected: [...methods.values()], extras, checks };
  const ticketHash = digest({ members, baseline, environment, content: contentHash(prepared) });
  return { ticketHash, members, baseline, environment, ...prepared };
}
function contentHash({
  inputs,
  expected,
  extras,
  checks,
}: {
  inputs: ProductFiles;
  expected: EvidenceRow[];
  extras: Map<string, string>;
  checks: { suite: string; method: string }[];
}) {
  return digest([
    [...inputs.sources],
    [...inputs.tests],
    inputs.regression,
    inputs.loads ?? [],
    expected,
    [...extras],
    checks,
  ]);
}
export type VersionPlan = ReturnType<typeof assembleVersion>;
export function assertVersionPlan(plan: VersionPlan) {
  const { members, baseline, environment } = plan;
  requireProof(
    plan.ticketHash === digest({ members, baseline, environment, content: contentHash(plan) }),
    "version-drift",
  );
}
export function replayVersion(host: EvidenceHost, plan: VersionPlan) {
  current(host);
  assertVersionPlan(plan);
  const patch = sha256(patchFor(host.repo, plan.inputs).diff);
  const reports = [false, true].map((target) => {
    const r = replayFiles(host, plan.inputs, target, plan.extras);
    completeRows(r.rows, plan.expected, plan.checks);
    requireProof(r.implementation === digest([...plan.inputs.sources]), "version-drift");
    return r;
  });
  current(host);
  return { ticketHash: plan.ticketHash, patch, reports };
}
export async function rebuildVersion(
  host: EvidenceHost,
  objects: string,
  plan: VersionPlan,
  review: ReturnType<typeof replayVersion>,
) {
  const guard = () => {
    current(host);
    assertVersionPlan(plan);
    requireProof(
      plan.baseline === digest(host.snapshot) &&
        plan.environment === digest(host.runtime) &&
        review.ticketHash === plan.ticketHash &&
        review.reports.map((r) => r.target).join() === "node,rn" &&
        review.reports.every(
          (r) => r.status === "complete" && r.implementation === digest([...plan.inputs.sources]),
        ),
      "version-drift",
    );
    for (const r of review.reports) completeRows(r.rows, plan.expected, plan.checks);
  };
  guard();
  requireProof(review.patch === sha256(patchFor(host.repo, plan.inputs).diff), "patch-drift");
  const built = await rebuildProduct(host, objects, plan.inputs, plan.expected, guard);
  requireProof(built.patch === review.patch && built.tests === plan.expected.length, "rebuilt-drift");
  const { treeHash, ios, android, fingerprint, resources } = built.artifacts;
  const scope = {
    ticketHash: plan.ticketHash,
    head: host.snapshot.head,
    treeHash,
    fingerprint,
    members: plan.members.map(({ binding, ...m }) => m),
  };
  const signature = {
    ...scope,
    baseline: plan.baseline,
    environment: plan.environment,
    review: digest(review),
    engineering: digest(built),
    resources,
    embedded: {
      ios: { sha256: ios.sha256, size: ios.size },
      android: { sha256: android.sha256, size: android.size },
    },
  };
  const integrationHash = digest(signature);
  return { built, signature, integrationHash, releaseId: "rc-" + integrationHash.slice(0, 24) };
}
export type ProductIntegration = Awaited<ReturnType<typeof rebuildVersion>>;
