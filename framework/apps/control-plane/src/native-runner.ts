/** Independent, single-ticket worker. The web server never imports this entry point. */
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NativeRepairSchema, issueLabel, RebuildTicketSchema, SignedCodeReceiptSchema } from "@client-agent-os/core-types";
import { canonical, digest, freezeRnWorkspace, nativeKeyId, persistBlob, sha256, withRnCheckout } from "@client-agent-os/verifier-engine";
import { checkIndependent, nativeSnapshot, physicalJestRows, validateDraft, type NativeWork, type NativeProfile } from "@client-agent-os/verifier-engine/native";
import { loadNativeProfile, runNativeVerifier } from "./native-drafts.js";
import { readFlow } from "./native-flow.js";
import { replayFlowTicket } from "./flow-promotion.js";
import { resultSummary } from "./native-authority.js";

const [address, selection, config, keyPath, directory] = process.argv.slice(2);
if (!address || !selection || !config || !keyPath || !directory || !/^(?:job-[\w-]+|--next)$/.test(selection))
  throw Error("Usage: native-runner URL JOB_OR_--next PROFILE KEY OBJECTS");
const url = new URL(address);
assert(url.protocol === "http:" && ["127.0.0.1","localhost","[::1]"].includes(url.hostname) && !url.username && !url.password);
const file = realpathSync(config);
const profile = JSON.parse(readFileSync(file, "utf8")).version === "reference.flow.v1" ? readFlow(file) : loadNativeProfile(file)!;
assert.equal(profile.mode, "review");
const objects = resolve(directory);
const stats = lstatSync(keyPath);
assert(stats.isFile() && stats.nlink === 1 && !(stats.mode & 0o077) && !realpathSync(keyPath).startsWith(profile.repo + "/"));
const key = createPrivateKey(readFileSync(keyPath));
const publicKey = createPublicKey(key).export({ format: "pem", type: "spki" }).toString();
const keyId = nativeKeyId(publicKey);
async function nextJob() {
  const query = new URLSearchParams({pending:"native-rebuild", module:profile.module, keyId});
  const res = await fetch(url.origin + "/api/jobs?" + query, {redirect:"error", signal:AbortSignal.timeout(30_000)});
  if (!res.ok) throw Error("复建队列不可用 " + res.status);
  const {jobId} = await res.json() as {jobId:unknown};
  if (jobId === null) {
    console.log(JSON.stringify({status:"idle"}));
    process.exit(0);
  }
  assert(typeof jobId === "string" && /^job-[\w-]+$/.test(jobId));
  return jobId;
}
const job = selection === "--next" ? await nextJob() : selection;
const signature = (value: unknown) => sign(null, Buffer.from(canonical(value)), key).toString("base64");
const privatePaths = [realpathSync(config), realpathSync(keyPath), fileURLToPath(new URL("../../../", import.meta.url)), objects];
async function request(action: string, body?: unknown) {
  const r = await fetch(url.origin + "/api/jobs/" + job + "/" + action, {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(30_000),
    headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  });
  const json = await r.json() as Record<string,unknown>;
  if (!r.ok) throw Error(action + " rejected " + r.status);
  return json;
}
const ticket = RebuildTicketSchema.parse((await request("rebuild")).ticket);
const s = ticket.subject;
assert(ticket.keyId === keyId && s.jobId === job && s.profile === digest(profile) && s.module === profile.module &&
  s.head === profile.head && s.tree === profile.tree && Date.parse(ticket.expiresAt) > Date.now());
const claim = await request("claim-rebuild", { signature: signature({ action: "claim", ticket }) });
const baseline = { head: s.head, tree: s.tree };
async function rebuildSingle(profile: NativeProfile) {
  assert(!s.flowRebuild);
  const context=claim.repair as (NonNullable<NativeWork["repair"]> & {feedback:unknown})|undefined;
  if (s.repair) {
    assert(context);
    const feedback=NativeRepairSchema.parse(context.feedback);
    assert.equal(digest(context.parent),s.repair.parentProposal);
    assert.equal(digest(feedback),s.repair.feedback);
    assert.equal(feedback.candidateId,s.parentId);
    assert.equal(feedback.attemptId,s.parentAttempt);
    assert.equal(feedback.manifestHash,s.repair.parentManifest);
    assert.deepEqual(context.labels,feedback.issues.map(issueLabel));
    validateDraft(profile,context.parent);
  } else assert(!context);
  const draft = claim.proposal as NonNullable<NativeWork["draft"]>;
  assert.equal(digest(draft), s.proposal);
  assert(typeof claim.patch === "string" && sha256(claim.patch) === s.patch);
  assert.deepEqual(nativeSnapshot(profile.repo), baseline);
  const base = freezeRnWorkspace(profile.repo, objects, s.head);
  const baseId = persistBlob(objects, JSON.stringify(base));
  persistBlob(objects, claim.patch);
  persistBlob(objects, canonical(draft));
  const suites = [...new Set([profile.reference, ...profile.required, ...profile.callers.map(c => c.suite), ...draft.meta.suites])];
  assert(suites.length <= 16);
  const build = (replica: boolean) => withRnCheckout(profile.repo, objects, base, privatePaths, async ctx => {
    console.error(replica ? "rebuild 2/2" : "rebuild 1/2");
    const local = { ...profile, repo: ctx.root };
    assert.deepEqual(nativeSnapshot(ctx.root), baseline);
    const { diff, pair } = validateDraft(local, draft);
    assert.equal(sha256(diff), s.patch);
    async function replay(stage: "plan" | "public" | "independent") {
      console.error("verify", stage);
      const r = await runNativeVerifier({ stage, profile: local, privatePaths, repair:context, draft: stage === "plan" ? undefined : draft },
        new AbortController().signal);
      assert(!r.error && r.tree === s.tree && r.head === s.head && r.check?.status === "pass", stage + " verification failed");
      if (stage !== "plan") assert.equal(sha256(r.diff!), s.patch);
      return r.check;
    }
    async function checks() {
      const plan = await replay("plan"), visible = await replay("public");
      assert(plan.independentMethods && plan.regression);
      const independent = checkIndependent(local, { independentMethods: plan.independentMethods, baselineTests: plan.regression },
        await replay("independent"));
      assert.equal(independent.status, "pass");
      assert.equal(digest([visible,independent]), s.checks);
      if(s.repair) assert.equal(digest(visible.repair),s.repair.verification);
      return { plan, visible, independent };
    }
    const checked = replica ? undefined : await checks();
    const actual = await ctx.verify(s, base, diff, pair, suites, physicalJestRows);
    return { checked, actual, files: { source: profile.source, test: profile.reference,
      sourceHash: sha256(pair[0]![1]), testHash: sha256(pair[1]![1]) } };
  });
  const first = await build(false);
  const second = await build(true);
  assert.deepEqual(nativeSnapshot(profile.repo), baseline);
  const { actual, files } = first;
  const { visible, independent } = first.checked!;
  if (digest(actual) !== digest(second.actual) || digest(files) !== digest(second.files)) {
    console.error("rebuild mismatch", actual.treeHash, second.actual.treeHash);
    throw Error("独立复建不一致");
  }
  const summary = resultSummary(visible, independent);
  assert.equal(actual.rows.length, summary.regression! + summary.tests!);
  assert.equal(suites.length, summary.suites);
  const evidence = persistBlob(objects, canonical({ ticket, first, second }));
  const proof = {
    schemaVersion: "m2.rn.code.v1", ticket, finishedAt: new Date().toISOString(), verifier: "reference.rebuild.v1",
    baseline: baseId, files, treeHash: actual.treeHash, replica: second.actual.treeHash, tools: actual.tools,
    fingerprint: actual.fingerprint, ios: actual.ios, android: actual.android, resources: actual.resources,
    resourceCount: actual.resourceCount, evidence, checks: s.checks, results: { ...summary, methods: actual.methods },
    gates: { jest: true, eslint: true, typescript: true, integrity: true, bundles: true },
  };
  return proof;
}
try {
  assert.deepEqual(claim.ticket, ticket);
  const proof = profile.version === "reference.flow.v1"
    ? await replayFlowTicket(profile, ticket, claim, objects, privatePaths)
    : await rebuildSingle(profile);
  const receipt = SignedCodeReceiptSchema.parse({ proof, signature: signature(proof) });
  const receiptHash = persistBlob(objects, canonical(receipt));
  const result = await request("code-receipt", receipt);
  assert.equal(result.receiptHash, receiptHash);
  console.log(JSON.stringify({ ...result, attemptId: ticket.attemptId, tree: proof.treeHash, fingerprint: proof.fingerprint }));
} catch (error) {
  await request("fail-rebuild", { signature: signature({ action: "fail", ticket }) }).catch(() => {});
  throw error;
}
