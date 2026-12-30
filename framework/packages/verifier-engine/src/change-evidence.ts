import { createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ChangeAuditSchema, ChangeProposalSchema, ChangeReceiptSchema, ReplayRunId, priorChanges,
  type ChangePlan, type ChangeReview, type ReplayReport,
} from "@client-agent-os/core-types";
import { canonical, digest, sha256, unique } from "./manifest.js";
import { checkProbes } from "./entry-cases.js";
import { checkAttempts } from "./entry-repair.js";
import { location, readFile } from "./project-replay.js";

export function checkRegression(plan: ChangePlan, report: ReplayReport, baseline?: ReplayReport) {
  const ids = (r: ReplayReport) => r.tests.map(t => t.suite + "#" + t.method).sort();
  unique(ids(report), "回归方法");
  if (report.tests.some(t => !plan.suites.includes(t.suite) || t.status !== "passed" || t.matcher) ||
      plan.suites.some(s => !report.tests.some(t => t.suite === s))) throw Error("工程回归缺失或失败");
  if (baseline && canonical(ids(baseline)) !== canonical(ids(report))) throw Error("前后回归方法集合不一致");
}

export function fingerprint(key: KeyObject) {
  return sha256(key.export({ type: "spki", format: "der" }));
}

export function storeProof(root: string, name: string, record: unknown, key: KeyObject, test?: Buffer) {
  if (key.type !== "private" || key.asymmetricKeyType !== "ed25519") throw Error("需要 Ed25519 私钥");
  const temp = mkdtempSync(join(root, ".pending-"));
  try {
    const bytes = Buffer.from(canonical(record));
    writeFileSync(join(temp, "record.json"), bytes);
    writeFileSync(join(temp, "record.sig"), sign(null, bytes, key));
    if (test) writeFileSync(join(temp, "test.txt"), test);
    renameSync(temp, join(root, name));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function readProof(dir: string, publicKey: string) {
  if (!publicKey.startsWith("-----BEGIN PUBLIC KEY-----")) throw Error("请使用独立公钥");
  const key = createPublicKey(publicKey);
  const bytes = readFile(join(dir, "record.json"), 12 * 1024 * 1024);
  if (key.asymmetricKeyType !== "ed25519" || !verify(null, bytes, key, readFile(join(dir, "record.sig"), 64)))
    throw Error("工程变更签名无效");
  return { record: JSON.parse(bytes.toString()), fingerprint: fingerprint(key), digest: sha256(bytes) };
}

// An entry plan cannot grant itself permission to overwrite existing bundles.
export function checkPredecessor(plan: ChangePlan, prior?: ChangeReview) {
  const previous = plan.entry?.previous;
  if (!previous && !prior) return;
  if (!prior?.audit || !prior.result.passed || !previous ||
      digest(previous.ancestors ?? []) !== digest(priorChanges(prior.proposal.plan.entry?.previous)))
    throw Error("叠加变更需要已验签通过的前序记录");
  const { proposal, receipt } = prior;
  const [source, caller] = previous.sources;
  const candidate = caller ? digest({ source: source?.sha256, caller: caller.sha256 }) : source?.sha256;
  if (plan.head !== proposal.plan.head || plan.project !== proposal.plan.project || plan.appDir !== proposal.plan.appDir ||
      previous.run !== proposal.id || previous.receiptSha256 !== digest(receipt) ||
      candidate !== receipt.candidateSha256 || source?.path !== proposal.plan.source ||
      caller?.path !== proposal.plan.caller?.source || previous.test.path !== proposal.plan.test ||
      previous.test.sha256 !== receipt.testSha256 || previous.fingerprint !== receipt.fingerprint ||
      previous.ios !== receipt.ios.sha256 || previous.android !== receipt.android.sha256)
    throw Error("计划与前序签名证据不符");
}

export function readProposal(root: string, run: string, developerKey: string) {
  const dir = location(location(root, "project-changes"), ReplayRunId.parse(run));
  const signed = readProof(dir, developerKey);
  const proposal = ChangeProposalSchema.parse(signed.record);
  if (proposal.id !== run || proposal.baseSha256 === proposal.candidateSha256 || proposal.original === proposal.replacement)
    throw Error("开发轮次或候选内容不符");
  const test = readFile(join(dir, "test.txt"), 24 * 1024, proposal.plan.testSha256);
  checkProbes(proposal.plan, proposal.red, "red");
  checkRegression(proposal.plan, proposal.baseline);
  checkAttempts(proposal, test);
  return { dir, proposal, test, developerFingerprint: signed.fingerprint, proposalSha256: signed.digest };
}

export function reviewProjectChange(root: string, run: string, developerKey: string, publicKey: string, auditorKey?: string): ChangeReview {
  const { dir, proposal, developerFingerprint, proposalSha256 } = readProposal(root, run, developerKey);
  const signed = readProof(location(dir, "verified"), publicKey);
  const receipt = ChangeReceiptSchema.parse(signed.record);
  if (developerFingerprint === signed.fingerprint || receipt.id !== run || receipt.proposalSha256 !== proposalSha256 ||
      receipt.candidateSha256 !== proposal.candidateSha256 || receipt.testSha256 !== proposal.plan.testSha256)
    throw Error("复核身份、开发记录、候选或用例摘要不匹配");
  checkProbes(proposal.plan, receipt.green, "green");
  checkRegression(proposal.plan, receipt.regression, proposal.baseline);
  const review: ChangeReview = { receipt, proposal, developerFingerprint, keyFingerprint: signed.fingerprint,
    result: { passed: false, qaReady: false, integrationReady: false } };
  const discovery = proposal.plan.entry?.discovered?.discovery;
  if (discovery) {
    // Compare a narrower selection against every executed attempt, even rejected ones.
    const direct = new Set(discovery.affected);
    const directlyRelated = receipt.regression.tests.filter(t => direct.has(t.suite)).length;
    const missedFailures = (proposal.attempts ?? []).flatMap(a => a.regression?.tests ?? [])
      .filter(t => !direct.has(t.suite) && t.status === "failed").length;
    review.regressionScope = { directlyRelated, historical: receipt.regression.tests.length - directlyRelated,
      missedFailures, skipped: 0 };
  }
  if (!auditorKey && existsSync(join(dir, "audit"))) throw Error("本轮已有审查记录，请配置审查公钥");
  if (auditorKey) {
    const proof = readProof(location(dir, "audit"), auditorKey);
    const audit = ChangeAuditSchema.parse(proof.record);
    if ([developerFingerprint, signed.fingerprint].includes(proof.fingerprint) || audit.id !== run ||
        audit.receiptSha256 !== digest(receipt) || audit.verifierFingerprint !== signed.fingerprint)
      throw Error("审查身份、轮次或复核记录不符");
    review.audit = audit;
    review.auditorFingerprint = proof.fingerprint;
    review.result.passed = audit.decision.verdict === "pass";
  }
  return review;
}
