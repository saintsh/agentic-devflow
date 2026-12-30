/** Independent local process. The CI private key is provided only on stdin. */
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { ReviewReleaseBuildSchema, type ReleaseBuildRound } from "@client-agent-os/core-types";
import { buildAuthorization, type BuildEvent } from "@client-agent-os/durable-engine";
import {
  buildReferencePair,
  buildReleaseReceipt,
  readReleaseBuild,
  canonical,
  referenceSigning,
} from "@client-agent-os/verifier-engine";
import { readRelease } from "./native-registry.js";
import { buildModule, freezeReleaseBuild, type ReleaseBuildInput } from "./release-build-input.js";

const [address, id, attemptId, integrationHash, file, ...extra] = process.argv.slice(2);
if (!address || !id || !/^rc-[\w-]+$/.test(id) || !file || extra.length || process.stdin.isTTY)
  throw Error("Usage: release-build-runner URL ROUND ATTEMPT INTEGRATION_HASH CONFIG < CI_KEY");
const url = new URL(address);
assert(
  url.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
    !url.username &&
    !url.password
);
const selected = ReviewReleaseBuildSchema.parse({ attemptId, integrationHash });
const config = JSON.parse(readFileSync(file, "utf8")) as {
  registry: string;
  artifactsDir: string;
  sourceCache?: string;
};
const reg = readRelease(config.registry);
const repo = reg.base.repo,
  objects = reg.config.objects;
const keyBytes = readFileSync(0);
const key = (() => {
  try {
    return createPrivateKey(keyBytes);
  } finally {
    keyBytes.fill(0);
  }
})();
assert.equal(key.asymmetricKeyType, "ed25519");
const publicKey = createPublicKey(key).export({ format: "pem", type: "spki" }).toString();
const { apple, profile } = referenceSigning(repo, reg.base.head, buildModule);
const trust = { profile, publicKey, artifactsDir: config.artifactsDir };
async function request<T>(suffix: string, body?: unknown): Promise<T> {
  const response = await fetch(url.origin + "/api/releases/" + id + "/build-" + suffix, {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(120_000),
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw Error("工作台拒绝版本构建 " + suffix + " " + response.status);
  return (await response.json()) as T;
}
async function input(status: "queued" | "running") {
  const data = await request<{ state: BuildEvent; work: ReleaseBuildInput; round: ReleaseBuildRound }>("input");
  const rebuilt = freezeReleaseBuild(reg, data.work, trust, data.round);
  assert.deepEqual(rebuilt.round, data.round);
  assert.deepEqual(data.state.round, data.round);
  assert.equal(data.state.status, status);
  assert.equal(data.round.releaseId, id);
  assert.equal(data.round.attemptId, selected.attemptId);
  assert.equal(data.round.integrationHash, selected.integrationHash);
  return rebuilt;
}
const { round, tree } = await input("queued");
const change = (action: "claim" | "fail") =>
  request<BuildEvent>(action, {
    ...selected,
    signature: sign(null, Buffer.from(canonical(buildAuthorization(round, action))), key).toString("base64"),
  });
const dir = join(config.artifactsDir, "verification", id, "runs", round.attemptId);
assert(!existsSync(dir));
await change("claim");
let hash: string;
try {
  hash = await buildReferencePair(
    { repo, objects, artifactsDir: config.artifactsDir, sourceCache: config.sourceCache },
    id,
    round.attemptId,
    tree,
    round.tasks,
    apple,
    key,
    {
      receipt: (reports, version, stage) => buildReleaseReceipt(round, reports, version, stage),
      verify: (root) => readReleaseBuild(root, round, publicKey).receiptHash,
      current: async () => {
        assert.deepEqual(await input("running"), { round, tree });
      },
    }
  );
} catch (error) {
  if (!existsSync(dir)) await change("fail").catch(() => {});
  throw error;
}
// A failed acknowledgement after publication can be retried without a rebuild.
const result = await request<BuildEvent>("review", selected);
assert.equal(result.review?.receiptHash, hash);
assert.equal(result.status, "verified");
console.log(JSON.stringify(result));
