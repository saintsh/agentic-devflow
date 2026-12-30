import { it, expect, vi } from "vitest";
import {
  baselineVersion,
  baselineTimers,
  currentBaseline,
} from "../packages/verifier-engine/native/baseline-inputs.js";
import { acquireBaseline } from "../apps/control-plane/src/native-flow.js";
import type { NativeFlow } from "@client-agent-os/core-types";
import type { FlowReport } from "@client-agent-os/verifier-engine/native";
import { digest } from "@client-agent-os/verifier-engine";

const key = "f".repeat(64);
const measuredAt = Date.UTC(2026, 11, 25, 8);
const stamp = { version: baselineVersion, key, measuredAt, timings: baselineTimers() } as const;
it("bounds freshness and rejects future, expired, cross-UTC-day and other-environment results", () => {
  expect(currentBaseline(stamp, key, measuredAt + 3599999)).toBe(true);
  for (const now of [measuredAt - 1, measuredAt + 3600000, NaN]) expect(currentBaseline(stamp, key, now)).toBe(false);
  const midnight = Date.UTC(2026, 11, 26);
  expect(currentBaseline({ ...stamp, measuredAt: midnight - 100 }, key, midnight)).toBe(false);
  expect(currentBaseline(undefined, key, measuredAt)).toBe(false);
  expect(currentBaseline(stamp, undefined, measuredAt)).toBe(false);
  expect(currentBaseline(stamp, "other", measuredAt)).toBe(false);
});
const p = { governance: "current" } as NativeFlow;
const proof = { head: "h", tree: "t", check: { status: "pass", issues: [] } } as FlowReport;
it("runs full measurement when no trusted registration was supplied and rechecks after work", async () => {
  const work = vi.fn(async () => proof);
  const check = vi.fn();
  expect((await acquireBaseline(p, undefined, check, work)).source).toBe("worker");
  expect(work).toHaveBeenCalledOnce();
  expect(check).toHaveBeenCalledTimes(2);
  let live = true;
  await expect(
    acquireBaseline(
      p,
      undefined,
      () => {
        if (!live) throw Error("cancelled");
      },
      async () => {
        live = false;
        return proof;
      }
    )
  ).rejects.toThrow("cancelled");
});
it("never turns invalid authority or modified proof into a cache miss", async () => {
  const work = vi.fn(async () => proof);
  const candidate = { policy: "current", hash: digest(proof), proof };
  for (const entry of [
    { ...candidate, policy: "old" },
    { ...candidate, proof: { ...proof, tree: "changed" } },
  ]) {
    await expect(
      acquireBaseline(
        p,
        () => entry,
        () => {},
        work
      )
    ).rejects.toThrow("授权");
  }
  const read = vi.fn(() => candidate);
  await expect(
    acquireBaseline(
      p,
      read,
      () => {
        throw Error("revoked");
      },
      work
    )
  ).rejects.toThrow("revoked");
  expect(read).not.toHaveBeenCalled();
  expect(work).not.toHaveBeenCalled();
});
