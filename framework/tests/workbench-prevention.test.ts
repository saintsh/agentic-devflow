import { expect, it } from "vitest";
import { digest } from "@client-agent-os/verifier-engine";
import {
  compileOrder,
  type BusinessModule,
  type Surface,
  type CheckFamily,
} from "../apps/control-plane/src/business-contract.js";
import {
  preventionPlan,
  type DefectHistory,
  type Prevention,
  type Evidence,
} from "../apps/control-plane/src/defect-prevention.js";
import { scopeOf } from "../apps/control-plane/src/governance.js";

const fixture = (id: string, pattern: Evidence["pattern"] = "ipv6-host"): Evidence => ({
  pattern,
  module: "reference/from-" + id,
  receipt: digest([id]),
  patch: digest(["change", id]),
  evidence: digest(["proof", id]),
  disposition: "confirmed",
});
const archive = (): DefectHistory => ({
  version: "reference.prevention.v1",
  runtime: "d".repeat(64),
  expiresAt: "2099-03-20T00:00:00Z",
  items: [fixture("media"), fixture("theme"), fixture("catalog", "serialized-id")],
});
const pinned = (field: Prevention["field"], h = archive()): Prevention => ({ field, pin: digest(h), read: () => h });
const surface = (service: string): Surface => ({
  service,
  label: service,
  seed: "https://cdn.example/cover",
  read: (v) => ({ setup: "const value=" + JSON.stringify(v) + ";", expression: "valid(value)" }),
  change: (v) => ["return true;", "return value !== " + JSON.stringify(v) + ";"],
});
const moduleFor = (rule: CheckFamily, prevention?: Prevention): BusinessModule => ({
  brief: {
    id: "feed-cover",
    field: "cover",
    goal: "封面刷新",
    operation: "加载图片",
    pages: ["列表", "详情"],
    preserve: "保留顺序",
    rule,
  },
  services: [surface("feed/load"), surface("feed/cache")],
  regression: "feed/panel",
  prevention,
});
const run = (m: BusinessModule) => compileOrder(m, "/tmp/repo", { head: "c".repeat(40), tree: "b".repeat(64) });
const img = { kind: "https" } as const;
const ids = { kind: "nonzero" } as const;
it("deduplicates by pattern across source modules and augments both otherwise distinct suites", () => {
  const original = run(moduleFor(img)),
    guarded = run(moduleFor(img, pinned("remote-image")));
  expect(guarded.card.prevention).toMatchObject({ sources: 2, checks: 8 });
  expect(guarded.history?.evidence.map((e) => e.module)).toEqual(["reference/from-media", "reference/from-theme"]);
  expect(guarded.base.contract).toEqual(original.base.contract);
  expect(guarded.base.trust).toEqual(original.base.trust);
  for (const stage of ["published", "independent"] as const) {
    const suite = guarded.base[stage];
    expect(suite.tests.startsWith(original.base[stage].tests)).toBe(true);
    expect(suite.cases.slice(-4).map((r) => r.baseline)).toEqual(["assertion", "assertion", "pass", "pass"]);
    expect(suite.tests).toContain("2001:db8");
    expect(suite.tests).not.toContain("nullKey");
  }
  const publicText = JSON.stringify([guarded.request, guarded.card]);
  for (const secret of ["2001:db8", "[:::]", "prevention ", archive().items[0]!.receipt, guarded.history!.pin])
    expect(publicText).not.toContain(secret);
  expect(guarded.card.checks).toBe(18);
  expect(scopeOf(guarded.base)).not.toEqual(scopeOf(original.base));
});
it("ignores unrelated fields and excludes revoked records without changing legacy requests", () => {
  const history = archive();
  for (const item of history.items) item.disposition = "revoked";
  expect(run(moduleFor(ids, pinned("opaque-id", history)))).toEqual(run(moduleFor(ids)));
  expect(run(moduleFor(ids, pinned("other")))).toEqual(run(moduleFor(ids)));
  expect(() => run(moduleFor(ids, pinned("remote-image")))).toThrow();
  expect(() => run(moduleFor(img, pinned("opaque-id")))).toThrow();
});
it("requires a new grant when provenance changes even if the public criterion stays the same", () => {
  const h = archive();
  const p = pinned("remote-image", h);
  const original = run(moduleFor(img, p));
  h.items[0]!.disposition = "revoked";
  expect(() => run(moduleFor(img, p))).toThrow();
  const next = run(moduleFor(img, pinned("remote-image", h)));
  expect(next.request).toEqual(original.request);
  expect(next.card.prevention?.sources).toBe(1);
  expect(next.card.key).not.toBe(original.card.key);
  expect(scopeOf(next.base)).not.toBe(scopeOf(original.base));
});
it("rejects expired, malformed, duplicated and unknown evidence before compilation", () => {
  const h = archive();
  expect(() => preventionPlan(pinned("remote-image", h), [img], Date.parse(h.expiresAt))).toThrow();
  for (const bad of [
    { module: "other/feed" },
    { pattern: "dynamic-test" },
    { patch: "missing" },
    { disposition: "pending" },
    { receipt: h.items[1]!.receipt },
  ]) {
    const copy = archive();
    Object.assign(copy.items[0]!, bad);
    expect(() => preventionPlan(pinned("remote-image", copy), [img])).toThrow();
  }
});
it("retains history on revision without duplicating explicit cases or accepting conflicting positives", () => {
  const p = pinned("opaque-id");
  const m = run(moduleFor(ids, p));
  expect(m.card.checks).toBe(20);
  expect(m.request.prdMarkdown).toContain('"null"');
  const next = preventionPlan(p, [{ kind: "exclude", values: ["null", "unknown", "nil"] }, ids]);
  expect(next?.cases.map((c) => c.input)).toEqual(["undefined", "[object Object]", "0073", "nullKey"]);
  expect(() => preventionPlan(p, [{ kind: "exclude", values: ["0073", "unknown", "nil"] }, ids])).toThrow();
});
