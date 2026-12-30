import { lstatSync, readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { DeliveryError, computeReleaseReadiness, type RequirementLifecycleStore } from "@client-agent-os/durable-engine";
import { comparePngBuffers, evidenceDirectory, extension, sha256 } from "@client-agent-os/verifier-engine";
import type { ChangeReview, Promotion } from "@client-agent-os/core-types";
import type { Identity } from "./team.js";

export const canDownload = (member?: Identity) => !member || ["qa", "rd", "designer"].includes(member.role);

function checked(path: string, expected: string, limit = 32 * 1024 * 1024) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || !stat.size || stat.size > limit) throw new DeliveryError("文件不可用", 404);
  const bytes = readFileSync(path);
  if (sha256(bytes) !== expected) throw new DeliveryError("文件摘要已变化，需要重新核验");
  return bytes;
}

export function reviewFile(path: string, res: ServerResponse, store: RequirementLifecycleStore,
  root: string, member?: Identity) {
  const download = /^\/api\/requirements\/([\w-]+)\/build\/([\w-]+)\/([\w-]+)\/(android|ios|harmonyos)\/([a-f0-9]{64})$/.exec(path);
  const screenshot = /^\/api\/requirements\/([\w-]+)\/compare\/([\w-]+)\/([\w-]+)\/([a-f0-9]{64})\.png$/.exec(path);
  const diff = /^\/api\/requirements\/([\w-]+)\/diff\/([\w-]+)\/([a-f0-9]{64})\/([a-f0-9]{64})\.png$/.exec(path);
  const reproduction = /^\/api\/requirements\/([\w-]+)\/reproduction\/([\w-]+)\/(red|green)\/([a-f0-9]{64})\.xml$/.exec(path);
  const match = download ?? screenshot ?? diff ?? reproduction;
  if (!match) return false;
  const r = store.getRequirement(match[1]!);
  const rc = r?.candidate;
  if (!r || !rc || rc.simulated || rc.legacy) throw new DeliveryError("没有当前候选", 404);
  const send = (bytes: Buffer, filename?: string) => {
    if (filename) res.setHeader("Content-Disposition", 'attachment; filename="' + filename + '"');
    res.writeHead(200, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      "Content-Type": filename ? "application/octet-stream" : "image/png" });
    res.end(bytes);
    return true;
  };
  if (reproduction && !member) {
    const [, , run, stage, hash] = reproduction;
    const ticket = r.qaBugs.find(b => b.linkedRunId === run);
    if (ticket?.reproduction?.methods.some(m => (stage === "red" ? m.red : m.green) === hash))
      return send(checked(join(root, "reproduction", run!, stage!, hash + ".xml"), hash!), stage + "-" + hash + ".xml");
  }
  if (download) {
    const ready = computeReleaseReadiness(r);
    const attempt = rc.platformReview?.device?.round.deviceAttemptId ?? rc.platformReview?.round.attemptId ?? rc.attemptId;
    if (rc.platformReview ? !ready.readyForQa : rc.origin !== "signed-ci" || !ready.codeVerified)
      throw new DeliveryError("没有当前平台证据", 404);
    if (!canDownload(member)) throw new DeliveryError("当前角色无提测包下载权限", 403);
    const build = rc.checks.find(c => c.platform === download[4] && c.qaReady)?.build;
    if (build && rc.id === download[2] && attempt === download[3] && build.attemptId === attempt && build.sha256 === download[5]) {
      const file = build.platform + "." + extension[build.platform];
      return send(checked(join(evidenceDirectory(root, rc.id, rc.platformReview?.round.attemptId ?? build.attemptId), file), build.sha256, 512 * 1024 * 1024),
        rc.id + "-" + file);
    }
  }
  if (rc.origin !== "signed-ci") throw new DeliveryError("没有当前平台证据", 404);
  if (screenshot && rc.comparison?.visuals.some(v => [v.previous, v.accepted].some(p => p &&
      p.candidateId === screenshot[2] && p.attemptId === screenshot[3] && p.hash === screenshot[4]))) {
    return send(checked(join(evidenceDirectory(root, screenshot[2]!, screenshot[3]!), screenshot[4] + ".png"), screenshot[4]!));
  }
  if (diff && rc.attemptId === diff[2] && rc.checks.some(c => c.visuals?.some(v =>
    v.referenceSha256 === diff[3] && v.actualSha256 === diff[4]))) {
    const dir = evidenceDirectory(root, rc.id, diff[2]!);
    const image = (hash: string) => checked(join(dir, hash + ".png"), hash);
    return send(comparePngBuffers(image(diff[3]!), image(diff[4]!)).diffPngBuffer);
  }
  throw new DeliveryError("文件与当前候选、验收轮次或证据不匹配", 404);
}

// Test fixtures and generation instructions have the same visibility as source excerpts.
export function teamReview(change: ChangeReview) {
  const { original, replacement, caller, ...summary } = change.proposal;
  const entry = summary.plan.entry;
  if (!entry?.learning) return { ...change, proposal: summary };
  const { reviewBaseline, testSha256, bytes } = entry.learning;
  const { design, ...adapterSummary } = entry.adapter ?? {};
  const { design: countDesign, ...discoveredSummary } = entry.discovered ?? {};
  function omitInput<T extends { promotion?: Promotion }>(row: T) {
    if (!row.promotion) return row;
    const { data, ...sample } = row.promotion.sample;
    return { ...row, promotion: { ...row.promotion, sample } };
  }
  return { ...change, proposal: {
    ...summary, plan: { ...summary.plan, entry: { ...entry, ...(entry.adapter && { adapter: adapterSummary }),
      ...(entry.discovered && { discovered: discoveredSummary }), learning: { reviewBaseline, testSha256, bytes } } },
    baselineReview: summary.baselineReview && omitInput(summary.baselineReview),
    attempts: summary.attempts?.map(omitInput),
  } };
}
