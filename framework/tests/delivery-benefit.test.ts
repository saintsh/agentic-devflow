import { it, expect } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { startControlPlane } from "@client-agent-os/control-plane";
import { type BenefitBatch, type BenefitPair, type BenefitRun } from "@client-agent-os/core-types";
import {
  sealBenefitBatch,
  readBenefitArchive,
  readBenefitHistory,
  knowledgeHash,
} from "@client-agent-os/context-memory";
import { loadDeliveryBenefit } from "../apps/control-plane/src/delivery-benefit.js";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 21, 8, 0, seconds)).toISOString();
const control = "a".repeat(64);
function batch(): BenefitBatch {
  const run = (key: string, second: boolean): BenefitRun => ({
    receipt: knowledgeHash(key),
    prompt: control,
    started: at(second ? 40 : 2),
    finished: at(second ? 60 : 32),
    calls: 1,
    agentMs: 15000,
    usage: { input: 100, cached: 80, output: 5 },
    interventions: 0,
    calibration: false,
    scopeRejected: false,
    originalRuntimeErrors: 0,
    result: "review",
    source: "pass",
    tests: "pass",
    historical: "pass",
    testsRebuilt: 20,
    bundles: 2,
  });
  const row = (name: string, hit: boolean): BenefitPair => ({
    module: "reference/" + name,
    title: "跨页查询",
    anchor: knowledgeHash(name),
    baseline: control,
    contract: control,
    previous: control,
    first: hit ? "off" : "on",
    citations: hit ? [{ id: "requirement/" + name, fingerprint: control }] : [],
    off: run(name + "-off", !hit),
    on: { ...run(name + "-on", hit), prompt: hit ? knowledgeHash(name + "-history") : control },
  });
  return {
    version: "reference.benefit.v1",
    cli: "codex-cli 0.178.0",
    revision: 0,
    knowledge: control,
    frozen: control,
    seal: control,
    engine: control,
    head: "b".repeat(40),
    tree: control,
    frozenAt: at(0),
    started: at(1),
    finished: at(61),
    size: 2,
    pairs: [row("story", true), row("video", false)],
  };
}
const compute = (b: BenefitBatch) => readBenefitArchive(JSON.parse(JSON.stringify(sealBenefitBatch(b))));
it("keeps repeated batches separate and rejects reused observations across cohorts", () => {
  const old = sealBenefitBatch(batch()),
    b = batch();
  b.frozen = knowledgeHash("registration");
  b.seal = knowledgeHash("next seal");
  b.finished = at(120);
  expect(() => readBenefitHistory([old, sealBenefitBatch(b)])).toThrow();
  for (const p of b.pairs) {
    p.off.receipt = knowledgeHash(p.off.receipt);
    p.on.receipt = knowledgeHash(p.on.receipt);
  }
  const next = sealBenefitBatch(b);
  const reports = readBenefitHistory([old, next]);
  expect(reports.map((r) => [r.batch.seal, r.all.off.count])).toEqual([
    [next.batch.seal, 2],
    [old.batch.seal, 2],
  ]);
  expect(() => readBenefitHistory([next, next])).toThrow();
  expect(() => readBenefitHistory([])).toThrow();
});
it("pairs equal baselines and separates qualifying retrieval from identical inputs", () => {
  const b = batch();
  Object.assign(b.pairs[0]!.off, {
    result: "blocked",
    historical: "assertion",
    source: "fail",
    bundles: 0,
    testsRebuilt: 0,
  });
  Object.assign(b.pairs[1]!.on, { calibration: true, tests: "fail" });
  const { all, hits, misses, wallMs, reviews } = compute(b);
  expect(wallMs).toBe(60000);
  expect(all).toMatchObject({
    gained: 1,
    lost: 1,
    both: 0,
    neither: 0,
    delta: { rate: 0, recurrence: -0.5, total: 0 },
  });
  expect(all.on).toMatchObject({
    first: 1,
    review: 2,
    adjusted: 1,
    meanMs: 25000,
    medianMs: 25000,
    total: 210,
    uncached: 50,
    input: 200,
    cached: 160,
    output: 10,
  });
  expect(all.commonDelivery.on.total).toBeNull();
  expect(hits.delta).toMatchObject({ rate: 1, recurrence: -1, meanMs: -10000 });
  expect(misses.delta).toMatchObject({ rate: -1, recurrence: 0, meanMs: 10000 });
  expect(reviews).toEqual([
    { module: "reference/story", issues: ["recurrence", "source"] },
    { module: "reference/video", issues: ["tests"] },
  ]);
});
it("counts manual help as intervention and never drops the failed run or prices missing telemetry at zero", () => {
  const b = batch();
  b.pairs[0]!.on.interventions = 2;
  Object.assign(b.pairs[1]!.on, {
    result: "execution",
    calls: 0,
    agentMs: null,
    usage: null,
    source: "unknown",
    historical: "unknown",
    tests: "unknown",
    testsRebuilt: 0,
    bundles: 0,
  });
  const r = compute(b);
  expect(r.all.on).toMatchObject({
    count: 2,
    first: 0,
    rate: 0,
    executions: 1,
    metered: 1,
    total: null,
    graded: 1,
    recurrence: 0,
    interventions: 2,
  });
  expect(r.all.delta).toMatchObject({ comparable: 1, total: null, recurrence: 0, interventions: 2 });
  expect(r.misses.delta.recurrence).toBeNull();
  expect(r.misses.on.recurrence).toBeNull();
  expect(r.all.lost).toBe(2);
});
it("keeps matched successful deliveries separate from short failures", () => {
  const b = batch();
  Object.assign(b.pairs[1]!.off, {
    result: "inconclusive",
    bundles: 0,
    testsRebuilt: 0,
    tests: "fail",
    finished: at(44),
    agentMs: 2500,
  });
  const { all } = compute(b);
  expect(all.off.meanMs).toBe(17000);
  expect(all.commonDelivery.off).toMatchObject({ count: 1, total: 105, meanMs: 30000 });
  expect(all.commonDelivery.on).toMatchObject({ count: 1, total: 105, meanMs: 20000 });
  expect(all.off.testReview).toBe(1);
});
it("retains scope rejections as unobserved and separates execution errors from historical assertions", () => {
  const b = batch();
  Object.assign(b.pairs[0]!.on, {
    result: "blocked",
    historical: "unknown",
    scopeRejected: true,
    source: "unknown",
    tests: "unknown",
    testsRebuilt: 0,
    bundles: 0,
  });
  Object.assign(b.pairs[1]!.off, {
    result: "inconclusive",
    tests: "fail",
    originalRuntimeErrors: 2,
    testsRebuilt: 0,
    bundles: 0,
  });
  const r = compute(b);
  expect(r.all.on.recurrenceBounds).toEqual([0, 0.5]);
  expect(r.all.off.recurrenceBounds).toEqual([0, 0]);
  expect(r.reviews[0]?.issues).toEqual(["scope", "evidence"]);
  expect(r.reviews[1]?.issues).toContain("runtime");
  expect(r.all.delta.comparable).toBe(1);
  b.pairs[0]!.on.tests = "pass";
  expect(() => compute(b)).toThrow();
});
it("rejects missing or duplicate pairs, fabricated wins, inconsistent prompts, clocks and cache counters even if rehashed", () => {
  const changes: ((b: BenefitBatch) => void)[] = [
    (b) => b.pairs.pop(),
    (b) => (b.pairs[1]!.module = b.pairs[0]!.module),
    (b) => (b.pairs[1]!.off.receipt = b.pairs[0]!.on.receipt),
    (b) => (b.pairs[1]!.on.prompt = knowledgeHash("hidden extra")),
    (b) => (b.pairs[0]!.on.prompt = b.pairs[0]!.off.prompt),
    (b) => (b.pairs[0]!.on.bundles = 0),
    (b) => (b.pairs[0]!.on.testsRebuilt = 0),
    (b) => (b.pairs[0]!.on.source = "fail"),
    (b) => (b.pairs[0]!.off.historical = "assertion"),
    (b) => (b.pairs[0]!.off.usage!.cached = 101),
    (b) => (b.pairs[1]!.on.started = at(24)),
    (b) => (b.pairs[1]!.off.started = at(4)),
    (b) => (b.pairs[0]!.off.calls = 0),
    (b) => (b.pairs[0]!.on.finished = at(75)),
    (b) => Object.assign(b.pairs[0]!.on, { patch: "unexpected raw source" }),
  ];
  for (const change of changes) {
    const b = batch();
    change(b);
    expect(() => compute(b)).toThrow();
  }
  const archive = sealBenefitBatch(batch());
  archive.batch.pairs[0]!.on.usage!.input++;
  expect(() => readBenefitArchive(archive)).toThrow();
});
it("exposes only a validated local archive, never a file selector, write or team route", async () => {
  const dir = mkdtempSync(join(tmpdir(), "m62-api-"));
  const file = join(dir, "input.json"),
    endpoint = "/api/delivery-benefit";
  const options = {
    port: 0,
    host: "127.0.0.1",
    seedDemo: false,
    sqlitePath: join(dir, "app.db"),
    artifactsDir: join(dir, "data"),
    deliveryBenefitFile: file,
  };
  try {
    writeFileSync(file, JSON.stringify(sealBenefitBatch(batch())));
    symlinkSync(file, join(dir, "alias"));
    expect(() => loadDeliveryBenefit(join(dir, "alias"))).toThrow();
    const cp = await startControlPlane(options);
    try {
      const res = await fetch(cp.url + endpoint);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toMatchObject({ reports: [{ hits: { on: { first: 1 } } }] });
      expect(await (await fetch(cp.url + "/api/session")).json()).toMatchObject({ deliveryBenefit: true });
      expect((await fetch(cp.url + endpoint + "?file=archive")).status).toBe(400);
      expect((await fetch(cp.url + endpoint, { headers: { origin: "https://other.example" } })).status).toBe(403);
      expect((await fetch(cp.url + endpoint, { method: "POST" })).status).toBe(405);
    } finally {
      await cp.close();
    }
    writeFileSync(file, "{}");
    expect(() => loadDeliveryBenefit(file)).toThrow();
    const team = await startControlPlane({
      ...options,
      team: { space: "test", members: [{ id: "qa", role: "qa", tokenSha256: "0".repeat(64) }] },
    });
    try {
      expect((await fetch(team.url + endpoint)).status).toBe(404);
    } finally {
      await team.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
