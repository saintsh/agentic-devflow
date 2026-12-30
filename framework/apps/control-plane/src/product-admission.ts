import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  ReleaseBuildRoundSchema,
  ReleaseDeviceRoundSchema,
  type ProductReadiness,
  type DeviceTrust,
  type ReleaseBuildRound,
  type ReleaseDeviceRound,
} from "@client-agent-os/core-types";
import {
  digest,
  sha256,
  nativeKeyId,
  readReleaseBuild,
  readReleaseDeviceReceipt,
  freezeReleaseDeviceRound,
  withSealedRnTree,
} from "@client-agent-os/verifier-engine";
import { type EvidenceHost, current, patchFor, requireProof, suitesFor, completeRows } from "./product-evidence.js";
import {
  assertVersionPlan,
  type VersionPlan,
  type ProductIntegration,
  type replayVersion,
} from "./product-version.js";
import type { ProductReviewBoard } from "./product-review.js";

type Team = ReturnType<ProductReviewBoard["status"]>;
type Review = ReturnType<typeof replayVersion>;
// Only host policy chooses the exact active version, signing identities, and
// attempts. Neither a browser decision nor a preflight record is a device run.
type Selection = {
  root: string;
  build: ReleaseBuildRound;
  buildKey: string;
  buildPin: string;
  runtime?: {
    round: ReleaseDeviceRound;
    devicePin: string;
    activation: string;
    trust: DeviceTrust;
    codeKeys: string[];
  };
};
export function checkVersion(host: EvidenceHost, plan: VersionPlan, review: Review, candidate: ProductIntegration) {
  current(host);
  assertVersionPlan(plan);
  const { built, signature: s, integrationHash: h, releaseId } = candidate;
  const a = built.artifacts;
  requireProof(
    h === digest(s) &&
      releaseId === "rc-" + h.slice(0, 24) &&
      s.head === host.snapshot.head &&
      s.baseline === digest(host.snapshot) &&
      s.environment === digest(host.runtime) &&
      s.ticketHash === plan.ticketHash &&
      s.baseline === plan.baseline &&
      s.environment === plan.environment &&
      digest(s.members) === digest(plan.members.map(({ binding, ...m }) => m)),
    "wrong-version",
  );
  requireProof(
    s.engineering === digest(built) &&
      s.resources === a.resources &&
      s.treeHash === a.treeHash &&
      s.fingerprint === a.fingerprint &&
      built.members === digest([...plan.inputs.sources, ...plan.inputs.tests]) &&
      built.tests === plan.expected.length &&
      digest(built.suites) === digest(suitesFor(plan.inputs)) &&
      built.patch === sha256(patchFor(host.repo, plan.inputs).diff),
    "engineering-drift",
  );
  requireProof(
    s.review === digest(review) &&
      review.ticketHash === plan.ticketHash &&
      review.patch === built.patch &&
      review.reports.map((r) => r.target).join() === "node,rn",
    "review-drift",
  );
  for (const r of review.reports) {
    requireProof(
      r.status === "complete" &&
        r.tests === r.rows.length &&
        r.implementation === digest([...plan.inputs.sources]) &&
        (r.target !== "rn" || r.controls?.length),
      "review-drift",
    );
    completeRows(r.rows, plan.expected, plan.checks);
  }
  for (const p of ["ios", "android"] as const)
    requireProof(
      s.embedded[p].sha256 === a[p].sha256 &&
        s.embedded[p].size === a[p].size &&
        a[p].fingerprint === s.fingerprint,
      "package-drift",
    );
}
export function checkArchive(objects: string, candidate: ProductIntegration) {
  const { built, signature } = candidate;
  requireProof(realpathSync(objects) === objects, "archive-path");
  const read = (hash: string) => {
    requireProof(/^[a-f0-9]{64}$/.test(hash), "archive-hash");
    const path = join(objects, hash);
    const stat = lstatSync(path);
    requireProof(stat.isFile() && stat.size <= 128 * 1024 * 1024, "archive-type");
    const data = readFileSync(path);
    requireProof(sha256(data) === hash, "archive-corrupt");
    return data;
  };
  const tree = JSON.parse(read(signature.treeHash).toString());
  requireProof(tree.head === signature.head && Array.isArray(tree.changes), "archive-tree");
  const paths = new Map<string, string>();
  for (const delta of tree.changes) {
    requireProof(typeof delta.path === "string" && !paths.has(delta.path), "duplicate-delta");
    paths.set(delta.path, delta.sha256);
    read(delta.sha256);
  }
  for (const p of ["android", "ios"] as const) {
    const blob = signature.embedded[p];
    const bytes = read(blob.sha256);
    const marker = paths.get("apps/reference/scripts/.rn-" + p + "-bundle.hash");
    const path =
      p === "android" ? "Android/app/src/main/assets/index.android.bundle" : "iOS/EmbeddedRN/main.jsbundle";
    requireProof(
      bytes.length === blob.size &&
        bytes.subarray(0, 8).toString("hex") === "c61fbc03c103191f" &&
        built.artifacts[p].sha256 === blob.sha256 &&
        paths.get("apps/reference/" + path) === blob.sha256 &&
        marker &&
        read(marker).toString().trim() === signature.fingerprint,
      "archive-bundle",
    );
  }
  return { changes: paths.size, tree: signature.treeHash, resources: built.artifacts.resourceCount };
}
export async function restoreVersion(
  host: EvidenceHost,
  objects: string,
  plan: VersionPlan,
  review: Review,
  candidate: ProductIntegration,
) {
  checkVersion(host, plan, review, candidate);
  const archive = checkArchive(objects, candidate);
  const { treeHash, resources, resourceCount, fingerprint, android, ios, tools } = candidate.built.artifacts;
  const proof = {
    treeHash,
    resources,
    resourceCount,
    fingerprint,
    android,
    ios,
    head: host.snapshot.head,
    lockfile: tools.lockfile,
  };
  await withSealedRnTree(host.repo, objects, proof, host.hidden, async (root) => {
    for (const [path, bytes] of [...plan.inputs.sources, ...plan.inputs.tests])
      requireProof(readFileSync(join(root, "apps/reference/RN", path), "utf8") === bytes, "restore-mismatch");
  });
  current(host);
  return archive;
}

// A successful review only makes this exact version eligible for a separate
// human release decision. There is no operation here to publish a package.
export function checkProductBuild(candidate: ProductIntegration, raw: ReleaseBuildRound) {
  const s = candidate.signature;
  const b = ReleaseBuildRoundSchema.parse(raw);
  requireProof(
    b.releaseId === candidate.releaseId &&
      b.integrationHash === candidate.integrationHash &&
      b.head === s.head &&
      b.treeHash === s.treeHash &&
      b.ticketHash === s.ticketHash &&
      b.fingerprint === s.fingerprint &&
      digest(b.members) === digest(s.members) &&
      b.tasks.map((t) => t.platform).join() === "android,ios" &&
      b.tasks.every((t) => digest(t.embedded) === digest(s.embedded[t.platform])),
    "build-mismatch",
  );
  return b;
}
function inspectSelected(candidate: ProductIntegration, sel: Selection) {
  const build = checkProductBuild(candidate, sel.build);
  requireProof(build.keyId === nativeKeyId(sel.buildKey) && digest(build) === sel.buildPin, "build-selection");
  const review = readReleaseBuild(sel.root, build, sel.buildKey);
  if (!sel.runtime) return false;
  const { devicePin, activation, trust, codeKeys } = sel.runtime;
  const round = ReleaseDeviceRoundSchema.parse(sel.runtime.round);
  requireProof(
    round.execution.mode === "physical" && digest(round) === devicePin && round.activation === activation,
    "stale-runtime",
  );
  const { deviceAttemptId, previousDeviceAttemptId, issuedAt } = round;
  const issued = freezeReleaseDeviceRound(
    sel.root,
    build,
    review,
    { deviceAttemptId, previousDeviceAttemptId, issuedAt, activation },
    codeKeys,
    trust,
  );
  requireProof(digest(issued) === devicePin, "not-selected");
  readReleaseDeviceReceipt(sel.root, issued, trust.publicKey);
  return true;
}
export function productReadiness(
  plan: VersionPlan,
  version: ProductIntegration,
  teams: Team[],
  selection?: Selection,
): ProductReadiness {
  assertVersionPlan(plan);
  const { integrationHash, releaseId, signature, built } = version;
  requireProof(
    integrationHash === digest(signature) &&
      signature.engineering === digest(built) &&
      signature.ticketHash === plan.ticketHash &&
      releaseId === "rc-" + integrationHash.slice(0, 24) &&
      digest(signature.members) === digest(plan.members.map(({ binding, ...m }) => m)),
    "wrong-version",
  );
  const blocks = new Set<ProductReadiness["blockers"][number]>();
  const kind = teams.length > 0 && teams.every((t) => t.mode === "enterprise") ? "enterprise" : "isolated";
  if (kind === "isolated") blocks.add("identity");
  let reviewed = 0;
  for (const m of plan.members) {
    const matching = teams.flatMap((t) => t.items.filter((item) => item.ticket === m.reqId));
    const [item] = matching;
    if (
      matching.length !== 1 ||
      !item ||
      item.binding !== m.binding ||
      item.revision !== m.revision ||
      item.receipt !== m.candidateId
    ) {
      if (matching.length) blocks.add("mismatch");
      continue;
    }
    if (item.phase === "reviewed" && !item.next && !item.pending.length) reviewed++;
  }
  if (reviewed !== plan.members.length) blocks.add("team");
  let nativeBuild = false,
    runtime = false;
  if (selection) {
    try {
      runtime = inspectSelected(version, selection);
      nativeBuild = true;
    } catch {
      blocks.add("mismatch");
    }
  }
  if (!nativeBuild) blocks.add("build");
  if (!runtime) blocks.add("devices");
  return {
    integrationHash,
    releaseId,
    kind,
    count: plan.members.length,
    tests: built.tests,
    checks: plan.checks.length,
    reviewed,
    nativeBuild,
    runtime,
    blockers: [...blocks],
    readyForApproval: blocks.size === 0,
    canRelease: false,
  };
}
