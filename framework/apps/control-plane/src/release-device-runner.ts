// Explicitly authorized physical runs only. Registration, preflight and recovery never invoke this entry point.
import assert from "node:assert/strict";
import { createPrivateKey } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { DeviceTrustSchema, ReleaseDeviceRoundSchema, VerificationProfileSchema } from "@client-agent-os/core-types";
import {
  digest,
  executeReleaseDevices,
  freezeReleaseDeviceRound,
  readReleaseBuild,
  releaseDeviceSelection,
} from "@client-agent-os/verifier-engine";
import { readRelease } from "./native-registry.js";
import { freezeReleaseBuild, type ReleaseBuildInput } from "./release-build-input.js";
import { releaseCodeKeys } from "./release-devices.js";

const [flag, address, id, expectedHash, configFile, grantFile, ...extra] = process.argv.slice(2);
if (
  flag !== "--execute-on-devices" ||
  !address ||
  !id ||
  !/^rc-[\w-]+$/.test(id) ||
  !expectedHash ||
  !/^[a-f0-9]{64}$/.test(expectedHash) ||
  !configFile ||
  !grantFile ||
  extra.length ||
  process.stdin.isTTY
)
  throw Error("Usage: release-device-runner --execute-on-devices URL RC ROUND_HASH CONFIG GRANT < DEVICE_PRIVATE_KEY");
const base = new URL(address);
assert(
  base.protocol === "http:" &&
    ["127.0.0.1", "[::1]", "localhost"].includes(base.hostname) &&
    !base.username &&
    !base.password
);
const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const config = read(configFile);
const reg = readRelease(config.registry);
const devices = DeviceTrustSchema.parse(config.deviceTrust);
const root = realpathSync(config.artifactsDir);
assert.equal(root, config.artifactsDir);
const trust = {
  artifactsDir: root,
  publicKey: config.ciPublicKey as string,
  profile: VerificationProfileSchema.parse(config.profile),
};
async function api(path: string, body?: unknown) {
  const r = await fetch(base.origin + "/api/releases/" + id + "/" + path, {
    redirect: "error",
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) throw Error("版本验收被拒绝 " + path + " " + r.status);
  return r.json() as Promise<Record<string, unknown>>;
}
async function current() {
  const state = await api("device-round");
  const round = ReleaseDeviceRoundSchema.parse(state.round);
  assert(
    state.status === "preflight" &&
      round.execution.mode === "physical" &&
      round.releaseId === id &&
      state.activation === round.activation &&
      state.roundHash === expectedHash &&
      digest(round) === expectedHash
  );
  return round;
}
const selected = await current();
const input = await api("build-input");
const { round: build } = freezeReleaseBuild(
  reg,
  input.work as ReleaseBuildInput,
  trust,
  input.round as Parameters<typeof freezeReleaseBuild>[3]
);
assert.deepEqual(build, input.round);
const pair = readReleaseBuild(root, build, trust.publicKey);
const round = freezeReleaseDeviceRound(root, build, pair, selected, releaseCodeKeys(reg), devices);
assert.deepEqual(round, selected);
const bytes = readFileSync(0);
const key = (() => {
  try {
    return createPrivateKey(bytes);
  } finally {
    bytes.fill(0);
  }
})();
const refresh = async () => {
  assert.deepEqual(await current(), round);
};
const hash = await executeReleaseDevices({ root, round, refresh }, read(grantFile), key, devices.publicKey);
const result = await api("device-review", releaseDeviceSelection(round));
assert.equal((result.review as { receiptHash: string }).receiptHash, hash);
console.log(JSON.stringify(result));
