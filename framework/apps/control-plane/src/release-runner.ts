/** One frozen integration attempt. No device, branch update or release capability. */
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFileSync, realpathSync, lstatSync } from "node:fs";
import {
  NativeManifestSchema,
  ReleaseReceiptSchema,
  type ReleaseWork,
  type ReleaseProof,
} from "@client-agent-os/core-types";
import { assertMembers, mergedPatch } from "@client-agent-os/durable-engine";
import {
  canonical,
  digest,
  sha256,
  freezeRnWorkspace,
  nativeKeyId,
  persistBlob,
  verifyNativeManifest,
  withRnCheckout,
} from "@client-agent-os/verifier-engine";
import {
  validateDraft,
  nativeSnapshot,
  checkout,
  replayJest,
  physicalJestRows,
} from "@client-agent-os/verifier-engine/native";
import { readRelease, assertReleaseCurrent, probesFor } from "./native-registry.js";
import { candidateInputs, unionRows, auditIntegration } from "./release-evidence.js";

const [address, id, file, privateFile] = process.argv.slice(2);
if (!address || !file || !privateFile || !id || !/^rc-[\w-]+$/.test(id))
  throw Error("Usage: release-runner URL ROUND RELEASE_CONFIG SIGNER_KEY");
const url = new URL(address);
assert(
  url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
    !url.username &&
    !url.password
);
const reg = readRelease(file),
  { config, base } = reg,
  { objects } = config;
const stat = lstatSync(privateFile);
assert(
  stat.isFile() && stat.nlink === 1 && !(stat.mode & 0o077) && !realpathSync(privateFile).startsWith(base.repo + "/")
);
const key = createPrivateKey(readFileSync(privateFile));
assert.equal(nativeKeyId(createPublicKey(key).export({ format: "pem", type: "spki" }).toString()), reg.keyId);
const hidden = [...reg.hidden, realpathSync(privateFile), fileURLToPath(new URL("../../../", import.meta.url))];
const root = url.origin + "/api/releases/" + id;
const request = async (op: string, data?: unknown) => {
  const res = await fetch(root + "/" + op, {
    method: data ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(90_000),
    headers: { "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!res.ok) throw Error("控制面拒绝 " + op + " " + res.status);
  return res.json();
};
const work = (await request("work")) as ReleaseWork;
const { ticket: t } = work;
assert(
  t.id === id &&
    t.config === reg.hash &&
    t.keyId === reg.keyId &&
    t.schemaVersion === "m3.integration.v1" &&
    t.head === base.head &&
    t.tree === base.tree
);
const claim = { action: "claim", ticket: digest(t) };
await request("claim", { signature: sign(null, Buffer.from(canonical(claim)), key).toString("base64") });
let stage: Extract<ReleaseProof, { status: "failed" }>["stage"] = "input";
const common = { schemaVersion: "m3.regression.v1" as const, ticket: digest(t) };
const progress = (s: typeof stage) => {
  stage = s;
  console.error("[integration]", stage);
};
async function integrate(): Promise<ReleaseProof> {
  assertReleaseCurrent(reg);
  const manifests = work.manifests.map((raw) => {
    const m = NativeManifestSchema.parse(raw),
      p = m.receipt.proof;
    const owner = reg.profiles.find((r) => r.profile.module === p.ticket.subject.module)!;
    assert.equal(digest(owner.profile), p.ticket.subject.profile);
    const publicKey = [owner.authority.publicKey, ...(owner.authority.previousKeys ?? [])].find(
      (k) => nativeKeyId(k) === p.ticket.keyId
    );
    assert(publicKey);
    return verifyNativeManifest(m, publicKey);
  });
  assertMembers(t, manifests);
  const modules = manifests.map((m) => m.receipt.proof.ticket.subject.module);
  const selected = probesFor(config, modules);
  assert.deepEqual(selected.map(digest), t.probes);
  assert(manifests.length === 1 || selected.length > 0);
  const members = manifests.map((m) => ({
    m,
    ...candidateInputs(objects, m),
    profile: reg.profiles.find((r) => r.profile.module === m.receipt.proof.ticket.subject.module)!.profile,
  }));
  const baseline = freezeRnWorkspace(base.repo, objects, t.head);
  assert.equal(persistBlob(objects, JSON.stringify(baseline)), t.baseline);
  const patch = mergedPatch(manifests);
  assert.equal(persistBlob(objects, patch), t.patch);
  const expected = unionRows(members.map((m) => m.rows));
  const suites = [...new Set(expected.map((row) => row[0]!))];
  progress("merge");
  const { actual, checks, combination } = await withRnCheckout(base.repo, objects, baseline, hidden, async (ctx) => {
    assert.deepEqual(nativeSnapshot(ctx.root), { head: t.head, tree: t.tree });
    const pair = members.flatMap(({ m, draft, profile }) => {
      const { diff, pair } = validateDraft({ ...profile, repo: ctx.root }, draft);
      assert.equal(diff, m.patch);
      assert.equal(sha256(pair[0]![1]), m.receipt.proof.files.sourceHash);
      assert.equal(sha256(pair[1]![1]), m.receipt.proof.files.testHash);
      return pair;
    });
    const checks: Extract<ReleaseProof, { status: "verified" }>["members"] = [];
    const combination: Extract<ReleaseProof, { status: "verified" }>["probes"] = [];
    progress("regression");
    const actual = await ctx.integrate(baseline, patch, pair, suites, physicalJestRows, (rows) => {
      assert.deepEqual(unionRows([rows]), expected);
      const run = replayJest(ctx.root, hidden);
      const verify = (sources: string[], suite: string, tests: string, names: string[]) => {
        const subject = sources[0]!,
          src = checkout(ctx.root, subject);
        const ctxTest = run(subject, [suite], tests, sources.slice(1));
        const r = ctxTest.run(src);
        assert(r.status === "complete" && r.fixture === ctxTest.fixture && r.implementation === sha256(src));
        const original = rows.filter((r) => r[0] === suite).map((r) => r[1]!);
        assert(original.length && names.length);
        assert.deepEqual(r.rows.map((v) => v.method).sort(), [...original, ...names].sort());
        assert(r.rows.every((r) => r.kind === "pass"));
        return names.length;
      };
      for (const { profile: p, checked, m, rows } of members) {
        const published = verify(
          [p.source],
          p.reference,
          p.published,
          checked.visible.published!.map((r) => r.method)
        );
        const independent = verify(
          [p.source],
          p.reference,
          p.independent,
          checked.independent.independent!.map((r) => r.method)
        );
        const callers = p.callers.reduce((n, c) => n + verify([p.source], c.suite, c.tests, c.methods), 0);
        checks.push({ manifestHash: m.manifestHash, tests: rows.length, published, independent, callers });
      }
      progress("combination");
      for (const p of selected) {
        verify(
          p.modules.map((key) => members.find((m) => m.profile.module === key)!.profile.source),
          p.suite,
          p.tests,
          p.methods
        );
        combination.push({ id: digest(p), methods: p.methods });
      }
      progress("bundle");
    });
    return { actual, checks, combination };
  });
  progress("archive");
  assertReleaseCurrent(reg);
  const evidence = persistBlob(objects, canonical({ scope: digest(t), actual, checks, combination }));
  const { treeHash, ios, android, fingerprint, methods, resources, resourceCount } = actual;
  const result = {
    ...common,
    status: "verified" as const,
    finishedAt: new Date().toISOString(),
    treeHash,
    ios,
    android,
    fingerprint,
    methods,
    resources,
    resourceCount,
    evidence,
    tests: actual.rows.length,
    suites: suites.length,
    members: checks,
    probes: combination,
  };
  auditIntegration(reg, work, result);
  return result;
}
const proof = await integrate().catch((error): ReleaseProof => {
  console.error("Integration error", error instanceof Error ? error.message.slice(0, 500) : "execution");
  return {
    ...common,
    status: "failed",
    stage,
    finishedAt: new Date().toISOString(),
    reason: "集成未通过，失败步骤 " + stage,
  };
});
const receipt = ReleaseReceiptSchema.parse({
  proof,
  signature: sign(null, Buffer.from(canonical(proof)), key).toString("base64"),
});
const hash = persistBlob(objects, canonical(receipt));
console.error("receipt", hash);
const answer = (await request("receipt", receipt)) as { hash: string };
assert.equal(answer.hash, hash);
console.log(JSON.stringify(answer));
if (proof.status !== "verified") process.exitCode = 1;
