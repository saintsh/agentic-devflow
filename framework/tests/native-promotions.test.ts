import { generateKeyPairSync } from "node:crypto";
import { expect, it, vi } from "vitest";
import { DeliveryManifestSchema } from "@client-agent-os/core-types";
import { verifyCodeReceipt, verifyNativeManifest } from "@client-agent-os/verifier-engine";
import { computeReleaseReadiness } from "@client-agent-os/durable-engine";
import { fixture, hash, other, publicKey, signature, signed } from "./native-candidate-fixture.js";

it("deduplicates requests, binds the signed code receipt and publishes exactly once on separate RD approval", () => {
  const f = fixture();
  expect(f.request()).toEqual(f.ticket);
  expect(() => f.ledger.runner(f.jobId, "claim", signature({ action: "fail", ticket: f.ticket }))).toThrow();
  expect(f.receive).toThrow();
  f.claim();
  expect(f.claim).toThrow();
  expect(f.approve).toThrow();
  expect(f.receive()).toEqual(f.receive());
  expect(f.store.getRequirement(f.reqId)!.candidate).toBeUndefined();
  expect(() => f.approve("local")).toThrow();
  expect(() => f.approve("rd", { receiptHash: other })).toThrow();
  expect(() => f.approve("rd", { draft: other })).toThrow();
  const a = f.approve();
  expect(f.approve()).toEqual(a);
  expect(() => f.approve("rd", { requestId: "competing" })).toThrow();
  const r = f.store.getRequirement(f.reqId)!;
  expect(computeReleaseReadiness(r)).toMatchObject({ codeVerified: true, readyForQa: false, readyForIntegration: false, readyForRelease: false });
  expect(r.codeReview?.tier0GradlePassed).toBe(false);
  expect(f.store.acceptanceHistory(f.reqId).filter(e => e.kind === "candidate")).toHaveLength(1);
  expect(f.store.buildWorkspaceOverview().previewBuilds).toEqual([]);
  const m = f.store.deliveryManifest(f.reqId);
  expect(verifyNativeManifest(m, publicKey).manifestHash).toEqual(a.manifestHash);
  const original = f.ledger.authority;
  f.ledger.authority = undefined;
  expect(f.store.getRequirement(f.reqId)?.execution).toEqual("BLOCKED");
  expect(computeReleaseReadiness(f.store.listRequirements()[0]!).codeVerified).toBe(false);
  expect(() => f.store.deliveryManifest(f.reqId)).toThrow();
  f.ledger.authority = original;
  expect(computeReleaseReadiness(f.store.getRequirement(f.reqId)!).codeVerified).toBe(true);
  expect(() => verifyNativeManifest({ ...m, patch: "changed" }, publicKey)).toThrow();
  expect(() => f.store.exportCandidate(f.reqId)).toThrow();
  expect(DeliveryManifestSchema.safeParse({ ...m, schemaVersion: "future" }).success).toBe(false);
  f.store.revise(f.reqId, 1, { prdMarkdown: "新稿", figmaFrameName: "", figmaUrl: "" });
  expect(f.approve).toThrow();
  expect(f.store.archivedManifest(f.reqId, a.candidateId)).toEqual(m);
  expect(f.store.getRequirement(f.reqId)!.candidate).toBeUndefined();
});

it("rejects mixed identities, invalid signatures and conflicting rebuilds even with a trusted key", () => {
  const f = fixture();
  f.claim();
  const reject = (raw: unknown) => expect(() => f.ledger.receive(f.jobId, raw)).toThrow();
  reject({ ...f.receipt, signature: signature(f.subject) });
  reject({ ...f.receipt, readyForQa: true });
  for (const field of ["draft", "plan", "tree", "contract", "authority", "patch", "checks", "policy", "reqId", "jobId"])
    reject(signed({ ...f.proof, ticket: { ...f.ticket, subject: { ...f.subject, [field]: other } } }));
  reject(signed({ ...f.proof, replica: hash }));
  reject(signed({ ...f.proof, ios: { ...f.proof.ios, fingerprint: other } }));
  reject(signed({ ...f.proof, results: { ...f.proof.results, regression: 2 } }));
  expect(() => verifyCodeReceipt(f.receipt, f.ticket, generateKeyPairSync("ed25519").publicKey.export({ format: "pem", type: "spki" }).toString())).toThrow();
  expect(f.ledger.latest(f.jobId)?.phase).toEqual("running");
  expect(f.store.getRequirement(f.reqId)!.candidate).toBeUndefined();
});

it("fences revision, expiry and revoked credentials between verification and approval", () => {
  vi.useFakeTimers();
  for (const mode of ["expired","revision","withdrawn","baseline"]) {
    const f = fixture();
    f.claim(); f.receive();
    if (mode === "expired") vi.advanceTimersByTime(3600001);
    if (mode === "revision") f.store.revise(f.reqId, 1, { prdMarkdown: "new", figmaFrameName: "", figmaUrl: "" });
    if (mode === "withdrawn") f.ledger.authority = undefined;
    if (mode === "baseline") f.subject.tree = other;
    expect(f.approve).toThrow();
    expect(f.store.getRequirement(f.reqId)!.candidate).toBeUndefined();
    if (mode === "expired") {
      expect(f.request().attemptId).not.toEqual(f.ticket.attemptId);
      expect(f.receive).toThrow();
    }
  }
});
