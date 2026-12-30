import { createPublicKey, verify } from "node:crypto";
import {
  NativeManifestSchema, SignedCodeReceiptSchema, type NativeManifest, type RebuildTicket, type SignedCodeReceipt,
} from "@client-agent-os/core-types";
import { canonical, digest, sha256 } from "./manifest.js";

export function nativeKeyId(pem: string) {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== "ed25519" || !pem.startsWith("-----BEGIN PUBLIC KEY-----"))
    throw Error("需要 Ed25519 验证公钥");
  return sha256(key.export({ format: "der", type: "spki" }));
}

export function checkSignature(key: string, payload: unknown, signature: string) {
  if (!/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
      !verify(null, Buffer.from(canonical(payload)), createPublicKey(key), Buffer.from(signature, "base64")))
    throw Error("签名无效");
}

export function verifyCodeReceipt(raw: unknown, expected: RebuildTicket, publicKey: string, now = Date.now()) {
  const signed = SignedCodeReceiptSchema.parse(raw);
  const { proof: p } = signed;
  const { ticket: t, results: results } = p;
  if (nativeKeyId(publicKey) !== t.keyId || digest(t) !== digest(expected)) throw Error("签名者或复建任务错绑");
  checkSignature(publicKey, p, signed.signature);
  const flow = p.verifier === "reference.flow.rebuild.v1";
  if (flow !== !!t.subject.flowRebuild || flow !== !!p.files.additional || (flow && t.subject.repair))
    throw Error("复建协议与候选文件范围不符");
  if (flow) {
    const names = [p.files, ...p.files.additional!].flatMap(f => [f.source, f.test]).map(f => f.toLowerCase());
    if (new Set(names).size !== names.length ||
        digest({ treeHash: p.treeHash, ios: p.ios, android: p.android, resources: p.resources,
          resourceCount: p.resourceCount, fingerprint: p.fingerprint, tools: p.tools, methods: results.methods,
          tests: results.regression + results.tests, patch: t.subject.patch, draft: t.subject.draft,
          baseline: p.baseline }) !== t.subject.flowRebuild)
      throw Error("跨模块复建与封存稿不一致");
  }
  const end = Date.parse(p.finishedAt);
  if (Date.parse(t.issuedAt) > end || end > now || now >= Date.parse(t.expiresAt))
    throw Error("回执时间无效或已过期");
  if (p.treeHash !== p.replica || p.treeHash === p.baseline || p.checks !== t.subject.checks ||
      p.android.fingerprint !== p.fingerprint || p.ios.fingerprint !== p.fingerprint ||
      p.ios.sha256 === p.android.sha256 || results.tests !== results.originalFailures + results.originalControls ||
      new Set(results.callers.map(c => canonical([c.suite, c.method]))).size !== results.callers.length)
    throw Error("复建结果、双端指纹或测试证据不一致");
  return signed;
}

export function createNativeManifest(candidateId: string, receipt: SignedCodeReceipt, patch: string,
    approval: NativeManifest["approval"]): NativeManifest {
  const { subject } = receipt.proof.ticket;
  const receiptHash = digest(receipt);
  if (subject.patch !== sha256(patch) || approval.draft !== subject.draft || approval.receiptHash !== receiptHash)
    throw Error("审批或差异错绑");
  const data = { schemaVersion: "m2.rn.v1", reqId: subject.reqId, revision: subject.revision, candidateId,
    receipt, receiptHash, patch, approval, treeHash: receipt.proof.treeHash,
    sourceHash: digest([subject.head, subject.tree, subject.patch, receipt.proof.files]) };
  return NativeManifestSchema.parse({ ...data, manifestHash: digest(data) });
}

// History remains verifiable at the time of approval even after the ticket expires.
export function verifyNativeManifest(raw: unknown, publicKey: string) {
  const m = NativeManifestSchema.parse(raw);
  const receipt = verifyCodeReceipt(m.receipt, m.receipt.proof.ticket, publicKey, Date.parse(m.approval.at));
  const rebuilt = createNativeManifest(m.candidateId, receipt, m.patch, m.approval);
  if (digest(m) !== digest(rebuilt)) throw Error("候选清单摘要不一致");
  return rebuilt;
}
