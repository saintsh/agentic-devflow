import { generateKeyPairSync } from "node:crypto";
import { existsSync, lstatSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ChangePlanSchema, DeliveryRequestSchema, ReplayRunId, ReplayTrustSchema, type ChangeReview, type DeliveryRequest,
} from "@client-agent-os/core-types";
import { checkPredecessor, readProposal, reviewProjectChange } from "./change-evidence.js";
import { withSamples, type GenerateCounterexample } from "./entry-learning.js";
import type { GenerateSamples } from "./entry-suite.js";
import { canonical, digest, sha256 } from "./manifest.js";
import {
  applyProjectChange, auditProjectChange, checkChangeWorkspace, proposeProjectChange, verifyProjectChange,
  type GenerateChange, type AuditChange,
} from "./project-change.js";
import { outputDirectory, readFile } from "./project-replay.js";
import { regularFile } from "./project-snapshot.js";
import { prepareRequirement, type RequirementModel } from "./requirement-entry.js";

interface Delivery {
  repoRoot: string; request: unknown; artifactsDir: string; prior?: ChangeReview;
  model: RequirementModel; samples: GenerateSamples; generate: GenerateChange;
  audit: AuditChange; counterexample: GenerateCounterexample;
}

// Local credentials attest to three distinct stages. Only public keys survive.
// Each restart checks the exact input, proposal, source and bundles at its boundary.
export async function deliverRequirement(opts: Delivery) {
  const request = DeliveryRequestSchema.parse(opts.request);
  const repoRoot = realpathSync(opts.repoRoot);
  const folder = outputDirectory(opts.artifactsDir, repoRoot, "delivery-" + request.reqId);
  // An OS-backed lock survives awaits and is released on process termination.
  const path = join(folder, "lease.sqlite");
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (file && (!file.isFile() || file.nlink !== 1)) throw Error("交付锁文件异常");
  const lock = new DatabaseSync(path);
  try {
    lock.exec("BEGIN IMMEDIATE");
    return await resume(opts, request, repoRoot, folder);
  } finally {
    lock.close();
  }
}

async function resume(opts: Delivery, request: DeliveryRequest, repoRoot: string, folder: string) {
  const { artifactsDir, prior, model, samples, generate, audit, counterexample } = opts;
  const path = (name: string) => join(folder, name);
  const read = (name: string) => readFile(path(name), 2 * 1024 * 1024).toString();
  function save(name: string, data: string) {
    writeFileSync(path(name), data, { flag: "wx", mode: 0o600 });
  }
  const key = () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    return { privateKey, publicKey: publicKey.export({ type: "spki", format: "pem" }).toString() };
  };
  // Save the public key before the signed stage can appear. If a stage
  // was interrupted before signing, rotate only its unconfirmed key.
  function stageKey(name: string) {
    const keys = key();
    const pending = name + "." + sha256(keys.publicKey);
    save(pending, keys.publicKey);
    renameSync(path(pending), path(name));
    return keys.privateKey;
  }
  const identity = canonical({ request, repoRoot, prior: prior?.proposal.id });
  if (!existsSync(path("request.json"))) save("request.json", identity);
  if (read("request.json") !== identity) throw Error("恢复时需求、工程或历史基准变化");
  const plan = existsSync(path("plan.json")) ? ChangePlanSchema.parse(JSON.parse(read("plan.json"))) :
    await prepareRequirement({ request, model, repoRoot, prior, generate: samples });
  if (plan.entry?.discovered?.discovery.requestSha256 !== digest(request)) throw Error("计划与请求不符");
  if (!existsSync(path("plan.json"))) save("plan.json", canonical(plan));
  if (!existsSync(path("proposal.json"))) {
    const keys = key();
    const p = await proposeProjectChange({ repoRoot, artifactsDir, plan, prior, generate, audit, counterexample, privateKey: keys.privateKey });
    save("proposal.json", canonical({ run: p.id, publicKey: keys.publicKey }));
  }
  const signed = JSON.parse(read("proposal.json"));
  const run = ReplayRunId.parse(signed.run);
  const developerKey = String(signed.publicKey);
  const args = { run, repoRoot, artifactsDir, developerKey };
  const { proposal, dir } = readProposal(artifactsDir, run, developerKey);
  checkPredecessor(proposal.plan, prior);
  const seed = proposal.plan.entry?.learning;
  if (!seed || digest(withSamples(proposal.plan, seed.samples, seed)) !== digest(plan))
    throw Error("已签名的提案与需求计划不一致");
  const verified = existsSync(join(dir, "verified")), audited = existsSync(join(dir, "audit"));
  if ((!verified && audited) || (!audited && existsSync(path("trust.json"))))
    throw Error("交付记录不完整，保留现场");
  if (!verified) {
    const source = regularFile(repoRoot, join(plan.appDir, plan.source), 512 * 1024);
    if (sha256(source) !== proposal.candidateSha256)
      applyProjectChange({ ...args, candidateSha256: proposal.candidateSha256 });
    await verifyProjectChange({ ...args, privateKey: stageKey("verifier.pem") });
  }
  const publicKey = read("verifier.pem");
  if (!audited)
    await auditProjectChange({ ...args, publicKey, privateKey: stageKey("auditor.pem"), audit });
  const auditorKey = read("auditor.pem");
  const review = reviewProjectChange(artifactsDir, run, developerKey, publicKey, auditorKey);
  checkChangeWorkspace(repoRoot, review);
  const trust = canonical(ReplayTrustSchema.parse([{ run, developerKey, publicKey, auditorKey, label: request.title }]));
  if (!existsSync(path("trust.json"))) save("trust.json", trust);
  if (read("trust.json") !== trust) throw Error("复核公钥记录不一致");
  return review;
}
