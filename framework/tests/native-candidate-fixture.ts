import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, vi } from "vitest";
import { type CodeProof, type NativeSubject, type RebuildTicket } from "@client-agent-os/core-types";
import { canonical, digest, sha256 } from "@client-agent-os/verifier-engine";
import { RequirementLifecycleStore, contractKey } from "@client-agent-os/durable-engine";

const key = generateKeyPairSync("ed25519");
const publicKey = key.publicKey.export({ format: "pem", type: "spki" }).toString();
const signature = (value: unknown) => sign(null, Buffer.from(canonical(value)), key.privateKey).toString("base64");
const signed = (proof: CodeProof) => ({ proof, signature: signature(proof) });
const hash = digest("data"), other = digest("other");
const cleanup: RequirementLifecycleStore[] = [];
afterEach(() => { vi.useRealTimers(); while (cleanup.length) cleanup.pop()!.close(); });

export function mockProof(ticket: RebuildTicket): CodeProof {
  return { ticket, schemaVersion: "m2.rn.code.v1", verifier: "reference.rebuild.v1", finishedAt: new Date().toISOString(),
    baseline: hash, treeHash: other, replica: other, fingerprint: hash, resources: hash, resourceCount: 3,
    evidence: hash, checks: ticket.subject.checks, tools: { node: "24", pnpm: "12", lockfile: hash },
    ios: { sha256: hash, size: 190, fingerprint: hash }, android: { sha256: other, size: 250, fingerprint: hash },
    files: { source: "a.ts", test: "a.test.ts", sourceHash: hash, testHash: other },
    gates: { jest: true, bundles: true, typescript: true, integrity: true, eslint: true },
    results: { suites: 1, originalControls: 1, originalFailures: 1, tests: 2, regression: 3, methods: hash,
      published: 2, independent: 3, callers: [{ method: "old", suite: "one", outcome: "preserved" }] } };
}

export function fixture(options: ConstructorParameters<typeof RequirementLifecycleStore>[1] = {},
    bundles?: { ios: Buffer; android: Buffer }) {
  options.approvedModules ??= ["reference/display"];
  const store = new RequirementLifecycleStore(":memory:", options);
  cleanup.push(store);
  return seedNativeCandidate(store, bundles);
}

export function seedNativeCandidate(store: RequirementLifecycleStore, bundles?: { ios: Buffer; android: Buffer }) {
  const { tasks, promotions: ledger } = store;
  const { reqId } = store.createRequirement({ targetModule: "reference/display", title: "标签", prdMarkdown: "规则", platforms: ["android","ios"] });
  const r = store.confirmClarifications(reqId);
  tasks.nativeSpec = () => hash;
  const { jobId } = tasks.submit(reqId, "dev", { revision: 1, driverMode: "native-codex" });
  const j = tasks.claim()!;
  const outcome = { status: "review", turn: 1, hash };
  tasks.execute(j, () => tasks.nativeStep("outcome", outcome, "ok"));
  tasks.settle(j, outcome);
  const patch = "recorded";
  const subject: NativeSubject = { reqId, revision: 1, jobId, module: r.targetModule, parentAttempt: null, parentId: null,
    platforms: ["android","ios"], head: "e".repeat(40), tree: hash, policy: hash, contract: contractKey(r), profile: hash,
    plan: hash, draft: hash, turn: 1, proposal: hash, patch: sha256(patch), checks: hash, authority: hash };
  ledger.authority = () => ({ publicKey, reviewer: "rd", hash });
  ledger.input = () => ({ subject, patch, proposal: {}, check: p => {
    if (p.results.regression !== 3) throw Error("missing");
  } });
  const request = () => ledger.request(jobId, 1, hash);
  const ticket = request();
  const claim = () => ledger.runner(jobId, "claim", signature({ action: "claim", ticket }));
  const proof = mockProof(ticket);
  if (bundles) for (const p of ["ios","android"] as const)
    proof[p] = { sha256: sha256(bundles[p]), size: bundles[p].length, fingerprint: hash };
  const receipt = signed(proof);
  const receive = () => ledger.receive(jobId, receipt);
  const body = { revision: 1, draft: hash, receiptHash: digest(receipt), requestId: "approval-001" };
  const approve = (who = "rd", change = {}) => tasks.as(who, () => ledger.approve(jobId, { ...body, ...change }));
  return { store, ledger, ticket, reqId, jobId, subject, request, claim, proof, receipt, receive, approve };
}


export { hash, other, publicKey, signed, signature };
