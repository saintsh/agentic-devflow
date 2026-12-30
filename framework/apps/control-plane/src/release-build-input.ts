import { referenceTarget } from "@client-agent-os/core-types";
import assert from "node:assert/strict";
import {
  ReleaseBuildRoundSchema,
  ReleaseReceiptSchema,
  type ReleaseWork,
  type ReleaseReceipt,
  type ReleaseBuildRound,
  type VerificationProfile,
} from "@client-agent-os/core-types";
import { assertMembers, checkReleaseSignature } from "@client-agent-os/durable-engine";
import {
  digest,
  nativeKeyId,
  verifyNativeManifest,
  referenceVersion,
  type SealedRnTree,
} from "@client-agent-os/verifier-engine";
import { assertReleaseCurrent, type Registry } from "./native-registry.js";
import { auditIntegration, blob } from "./release-evidence.js";

export type ReleaseBuildInput = ReleaseWork & { receipt: ReleaseReceipt };
export const buildModule = "reference/release";
export type BuildTrust = { publicKey: string; profile: VerificationProfile; artifactsDir: string };

// Both the control plane and the isolated signer re-derive the plan using their own trust roots.
export function freezeReleaseBuild(
  reg: Registry,
  work: ReleaseBuildInput,
  trust: BuildTrust,
  identity: Pick<ReleaseBuildRound, "attemptId" | "previousAttemptId" | "issuedAt">
) {
  assertReleaseCurrent(reg);
  const { ticket: t, manifests } = work;
  const receipt = ReleaseReceiptSchema.parse(work.receipt);
  const { proof: p } = receipt;
  const { issuedAt, attemptId, previousAttemptId } = identity;
  assert(
    t.schemaVersion === "m3.integration.v1" &&
      t.channel === "internal" &&
      t.config === reg.hash &&
      t.tree === reg.base.tree &&
      t.head === reg.base.head
  );
  assert.equal(digest([t.version, t.config, t.planned]), t.snapshot);
  checkReleaseSignature(t, receipt, reg.config.publicKey);
  assert(
    p.status === "verified" && Date.parse(p.finishedAt) <= Date.parse(issuedAt) && Date.parse(issuedAt) <= Date.now()
  );
  assert.equal(digest(receipt), digest(JSON.parse(blob(reg.config.objects, digest(receipt)).toString())));
  assert(attemptId !== previousAttemptId && attemptId !== t.id);
  const keyId = nativeKeyId(trust.publicKey);
  assert.notEqual(keyId, t.keyId);
  assert(
    reg.profiles.every((o) =>
      [o.authority.publicKey, ...(o.authority.previousKeys ?? [])].every((k) => nativeKeyId(k) !== keyId)
    )
  );
  assertMembers(t, manifests);
  const members = manifests.map((m) => {
    const s = m.receipt.proof.ticket.subject;
    const owner = reg.profiles.find((o) => o.profile.module === s.module)!;
    assert.equal(digest(owner.profile), s.profile);
    const key = [owner.authority.publicKey, ...(owner.authority.previousKeys ?? [])].find(
      (k) => nativeKeyId(k) === m.receipt.proof.ticket.keyId
    );
    assert(key);
    verifyNativeManifest(m, key);
    assert.deepEqual([...s.platforms].sort(), ["android", "ios"]);
    assert(Date.parse(m.approval.at) <= Date.parse(t.at));
    return {
      reqId: m.reqId,
      revision: m.revision,
      candidateId: m.candidateId,
      manifestHash: m.manifestHash,
      module: s.module,
    };
  });
  auditIntegration(reg, work, p);
  const { actual } = JSON.parse(blob(reg.config.objects, p.evidence).toString());
  assert(manifests.every((m) => m.receipt.proof.tools.lockfile === actual.tools.lockfile));
  const tree: SealedRnTree = {
    head: t.head,
    treeHash: p.treeHash,
    resources: p.resources,
    resourceCount: p.resourceCount,
    fingerprint: p.fingerprint,
    ios: p.ios,
    android: p.android,
    lockfile: actual.tools.lockfile,
  };
  const { version: appVersion, buildId } = referenceVersion(reg.base.repo);
  const { profile } = trust;
  assert(
    profile.module === buildModule && profile.apiVersion === "reference-local-build-v1" && profile.targets.length === 2
  );
  const subject = {
    releaseId: t.id,
    version: t.version,
    appVersion,
    buildId,
    integrationHash: digest(receipt),
    ticketHash: digest(t),
    head: t.head,
    treeHash: p.treeHash,
    fingerprint: p.fingerprint,
    members,
    attemptId,
  };
  const tasks = (["android", "ios"] as const).map((platform) => {
    const target = profile.targets.find((k) => k.platform === platform);
    assert(target && target.appId === referenceTarget.appId && target.integrationMethod !== target.smokeMethod);
    const { sha256, size } = p[platform];
    const embedded = { sha256, size };
    return { ...target, embedded, buildTaskId: "build-" + digest([subject, keyId, target, embedded]) };
  });
  const round = ReleaseBuildRoundSchema.parse({
    ...subject,
    schemaVersion: "m3.build.round.v1",
    previousAttemptId,
    issuedAt,
    keyId,
    tasks,
  });
  return { round, tree };
}
