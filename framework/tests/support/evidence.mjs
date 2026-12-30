import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import {sha} from "./freeze.mjs";
export function signed(bytes, signature, pem, pin) {
  const key = createPublicKey(pem);
  assert.equal(key.asymmetricKeyType, "ed25519");
  assert.equal(sha(key.export({ type:"spki",format:"der" })), pin, "Unexpected observation key");
  assert(verify(null, bytes, key, signature), "Invalid measurement signature");
  return JSON.parse(bytes);
}
export function scoreRoute(ctx, expected) {
  const r = ctx.trace.routes[0];
  const target = ctx.mission.source === expected.source && ctx.mission.symbol === expected.symbol;
  const call = target && r?.source === expected.caller && r?.component === expected.hook &&
    r?.handler === expected.handler && r?.line === expected.line;
  const host = ctx.trace.hosts.some(h => h.source === expected.host);
  return { target, call, host };
}
