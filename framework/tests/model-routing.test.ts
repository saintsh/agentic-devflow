import { it, expect } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { startControlPlane } from "@client-agent-os/control-plane";
import {
  BudgetSchema,
  RoutingSchema,
  complexity,
  type RoutingBatch,
} from "@client-agent-os/core-types";
import { checkBudget, routedArgs, routedMetrics } from "@client-agent-os/cli-drivers";
import { sealRoutingBatch, routingReport, knowledgeHash as h, scheduleModel } from "@client-agent-os/context-memory";
import { type RequirementRecord } from "@client-agent-os/durable-engine";
import { digest } from "@client-agent-os/verifier-engine";
import { loadRoutingReport } from "../apps/control-plane/src/model-routing.js";
const at = (s: number) => new Date(Date.UTC(2026, 11, 22, 8, 0, s)).toISOString();
function batch(size = 2): RoutingBatch {
  return {
    version: "reference.routing.v1",
    frozen: h(0),
    seal: h(1),
    engine: h(2),
    head: "a".repeat(40),
    tree: h(3),
    cli: "codex-cli 0.178.0",
    frozenAt: at(0),
    started: at(2),
    finished: at(100),
    members: Array.from({ length: 3 * size }, (_, i) => {
      const prompt = h(["prompt", i]);
      return {
        module: "reference/task-" + i,
        title: "测试需求",
        prompt,
        contract: h(["contract", i]),
        baseline: h(["base", i]),
        risk: { crossRequestIdentity: i % 3 !== 0, asynchronousLifecycle: i % 3 === 2 },
        attempts: BudgetSchema.options.map((arm, k) => ({
          receipt: h([i, arm]),
          policy: h(["policy", i, arm]),
          arm,
          period: k + 1,
          prompt,
          observed: false,
          started: at(k * 20 + 4),
          finished: at(k * 20 + 18),
          calls: 1,
          result: "review",
          calibration: false,
          interventions: 0,
          testsRebuilt: 7,
          bundles: 2,
          agentMs: 12000,
          usage: { input: 100 + k * 10, cached: 60, output: 10 },
        })),
      };
    }),
  };
}
const risk = { crossRequestIdentity: false, asynchronousLifecycle: false };
const route = { version: "routing-v1", mode: "experiment", arm: "sol-low", risk } as const;
it("checks the installed catalog and pins budgets without mutable CLI or network parameters", () => {
  const row = {
    slug: "gpt-6.2-sol",
    visibility: "list",
    supported_in_api: true,
    supported_reasoning_levels: [{ effort: "low" }],
  };
  expect(checkBudget(route, { models: [row] })).toEqual({ model: row.slug, effort: "low" });
  expect(() => checkBudget({ ...route, arm: "sol-high" }, { models: [row] })).toThrow();
  expect(() => checkBudget(route, { models: [{ ...row, visibility: "hide" }] })).toThrow();
  expect(() => RoutingSchema.parse({ ...route, effort: "max" })).toThrow();
  expect(() => RoutingSchema.parse({ ...route, arm: "--unsafe" })).toThrow();
  expect(() => RoutingSchema.parse({ ...route, mode: "adaptive" })).toThrow();
  const args = routedArgs("/rn", "/scratch", route);
  expect(args).toEqual(
    expect.arrayContaining([
      "--ignore-user-config",
      "--ephemeral",
      "--model",
      row.slug,
      'model_reasoning_effort="low"',
      "permissions.draft.network.enabled=false",
      'web_search="disabled"',
    ])
  );
  expect(args.join(" ")).toContain('"/rn"="read"');
});
it("retains unknown metering and rejects mismatched models, budgets and duplicate completions", () => {
  const event = { type: "item.completed", item: { type: "command_execution" } };
  const finish = { type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 60 } };
  const line = (...events: unknown[]) => [event, ...events].map((e) => JSON.stringify(e)).join("\n");
  expect(routedMetrics(line(finish), route)).toMatchObject({ usage: { output: null }, routing: { observed: false } });
  for (const e of [
    { model: "other" },
    { reasoning_effort: "high" },
    { usage: { input_tokens: 10, cached_input_tokens: 11 } },
  ])
    expect(() => routedMetrics(line({ ...finish, ...e }), route)).toThrow();
  expect(() => routedMetrics(line(finish, finish), route)).toThrow();
  expect(() => routedMetrics(line({ type: "error" }, finish), route)).toThrow();
});
it("reports a candidate separately, and schedules only on adequate paired evidence", () => {
  const r = routingReport(sealRoutingBatch(batch()));
  expect(r.totals[0]).toMatchObject({ total: 660, uncached: 300, passed: 6, elapsedMs: 84000, medianMs: 14000 });
  expect(r.decisions[0]).toMatchObject({ candidate: "sol-low", reason: "too-few", selected: "astra-high" });
  expect(r.decisions.map((d) => d.tier)).toEqual(["simple", "medium", "complex"]);
  expect(complexity({ ...risk, asynchronousLifecycle: true })).toBe("complex");
  const sufficient = routingReport(sealRoutingBatch(batch(10)));
  expect(scheduleModel(risk, sufficient)).toMatchObject({
    arm: "sol-low",
    mode: "adaptive",
    evidence: sufficient.digest,
  });
});
it("keeps losses, retries and missing metrics out of a cost win", () => {
  const b = batch(10);
  b.members[0]!.attempts[0]!.calibration = true;
  b.members[1]!.attempts[0]!.interventions = 1;
  b.members[2]!.attempts[0]!.usage = null;
  const r = routingReport(sealRoutingBatch(b));
  expect(r.totals[0]).toMatchObject({ total: null, uncached: null, passed: 28, count: 30, metered: 29 });
  expect(r.matched[0]?.count).toBe(28);
  expect(r.decisions.map((d) => d.selected)).toEqual(["sol-high", "astra-high", "astra-high"]);
});
it("prevents a cheaper policy replacing the reference when it loses even one matched win", () => {
  const b = batch(10);
  for (const a of b.members[0]!.attempts.slice(0, 3)) a.result = "blocked";
  expect(routingReport(sealRoutingBatch(b)).decisions[0]?.selected).toBe("astra-high");
});
it("rejects duplicate arms, mismatched prompts, forged clocks or fabricated wins even after rehashing", () => {
  for (const patch of [
    { arm: "sol-high" },
    { period: 3 },
    { prompt: h(4) },
    { finished: at(28) },
    { agentMs: 15000 },
    { calls: 0 },
    { bundles: 0 },
    { testsRebuilt: 0 },
    { usage: { input: 2, cached: 3, output: 1 } },
  ]) {
    const b = batch();
    Object.assign(b.members[0]!.attempts[0]!, patch);
    expect(() => sealRoutingBatch(b)).toThrow();
  }
  const archive = sealRoutingBatch(batch());
  archive.batch.members[1]!.attempts[1]!.calibration = true;
  expect(() => routingReport(archive)).toThrow();
});
it("exposes only a validated local archive, never a file selector, write or team route", async () => {
  const dir = mkdtempSync(join(tmpdir(), "m63-api-"));
  const file = join(dir, "input.json"),
    endpoint = "/api/model-routing";
  const options = {
    port: 0,
    host: "127.0.0.1",
    seedDemo: false,
    sqlitePath: join(dir, "app.db"),
    artifactsDir: join(dir, "data"),
    modelRoutingFile: file,
  };
  try {
    writeFileSync(file, JSON.stringify(sealRoutingBatch(batch())));
    symlinkSync(file, join(dir, "alias"));
    expect(() => loadRoutingReport(join(dir, "alias"))).toThrow();
    const cp = await startControlPlane(options);
    try {
      const res = await fetch(cp.url + endpoint);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toMatchObject({ reference: "astra-high", minimum: 10 });
      expect(await (await fetch(cp.url + "/api/session")).json()).toMatchObject({ modelRouting: true });
      expect((await fetch(cp.url + endpoint + "?file=archive")).status).toBe(400);
      expect((await fetch(cp.url + endpoint, { headers: { origin: "https://other.example" } })).status).toBe(403);
      expect((await fetch(cp.url + endpoint, { method: "POST" })).status).toBe(405);
    } finally {
      await cp.close();
    }
    writeFileSync(file, "{}");
    expect(() => loadRoutingReport(file)).toThrow();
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
