import { it, expect } from "vitest";
import { flowPrompt } from "../packages/cli-drivers/src/native-codex.js";
import { indexExports } from "../packages/verifier-engine/native/project-index.js";
import { forRequirement } from "../packages/verifier-engine/native/project-capabilities.js";
import { discoveryControls, checkEffects } from "../packages/verifier-engine/native/discovery-check.js";
import { eligibleMember, type IntegrationMember } from "../apps/control-plane/src/workbench-integration.js";

import type { EvidenceRow } from "../packages/verifier-engine/native/index.js";

it("includes only public named functions and rejects ambiguous declarations", () => {
  const names = indexExports(
    "m.ts",
    "function hidden(){} export const fetchCard = () => 3; export default function invisible(){} export function badge(){} export function x(){} export function x(){} export const n=17;"
  );
  expect(names).toEqual(["badge", "fetchCard"]);
});
it("supplies the same neutral index and does not disclose expected path, rule or test data", () => {
  const make = (name: string) => {
    const r = forRequirement([name]);
    const units = ["x", "y"].map((k) => ({
      source: k + ".ts",
      test: k + ".test.ts",
      name: k,
      shared: { version: r.version, digest: r.digest, index: "f".repeat(64) },
    }));
    return flowPrompt("/x", { title: "work", prd: "fields", pages: [], requests: [], decisions: [], units });
  };
  const prompt = make("nonzero");
  expect(prompt).toBe(make("display"));
  expect(prompt).toBe(make("campaign"));
  expect(prompt).toContain("project-index.tsv");
  expect(prompt).not.toContain("clientUtils");
});
it("requires matched direct and skipped callers including a valid image fallback", () => {
  const rule = forRequirement(["original"]);
  const plan = { rule, path: rule.path, symbol: rule.symbol, test: rule.suite } as Parameters<
    typeof discoveryControls
  >[0];
  const controls = discoveryControls(plan);
  expect(controls[0]?.body).toContain("??");
  const rows = controls.map((c) => ({
    method: c.method,
    suite: rule.suite,
    kind: c.breaks ? "assertion" : "pass",
    via: "structured",
    matcher: "toEqual",
  })) as EvidenceRow[];
  expect(checkEffects(plan, rows, true)).toBe(true);
  for (const wrong of [
    rows.slice(1),
    rows.map((r, i) => (i === 0 ? { ...r, kind: "pass" } : r)),
    rows.map((r, i) => (i === 1 ? { ...r, kind: "assertion" } : r)),
    rows.map((r) => ({ ...r, via: "runtime" })),
  ])
    expect(checkEffects(plan, wrong as EvidenceRow[], true)).toBe(false);
});
it("requires the same current accepted receipt without intervention for each participant", () => {
  const cp = {
    reqId: "r1",
    receipt: "h",
    job: { calls: 1 },
    verified: true,
    bound: true,
    decision: { status: "accepted", engineeringAccepted: true },
    patch: "p",
  };
  const check = (change: unknown = {}) =>
    eligibleMember({
      reqId: "r1",
      receipt: "h",
      current: () => ({ ...cp, ...(change as object) }),
    } as IntegrationMember);
  expect(check()).toBe("p");
  for (const change of [
    { receipt: "moved" },
    { job: { calls: 2 } },
    { bound: false },
    { verified: false },
    { quality: { takeover: {} } },
    { quality: { draft: {} } },
    { progress: { calibrated: true } },
    { decision: { status: "sample", engineeringAccepted: true } },
  ])
    expect(check(change)).toBeFalsy();
});
