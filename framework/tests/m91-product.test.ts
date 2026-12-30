import { it, expect } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { digest } from "@client-agent-os/verifier-engine";
import {
  deliveryVerdict,
  AnalysisSchema,
  AcceptanceSchema,
  ProductRequestSchema,
  type ProductStatus,
} from "@client-agent-os/core-types";
import { startControlPlane } from "@client-agent-os/control-plane";
import { makeProductModule, productId, validateAnalysis } from "../apps/control-plane/src/product-contract.js";
import { compileOrder } from "../apps/control-plane/src/business-contract.js";
import { scoreProductBatch, ProductDesk } from "../apps/control-plane/src/product-desk.js";
import { analysisPrompt } from "../packages/cli-drivers/src/product-codex.js";
import { functionAnchor } from "../packages/verifier-engine/native/product-scope.js";
import { boundUrlDifferences, urlMarker } from "../packages/verifier-engine/native/target-runtime.js";
import { fixturePriorities } from "../packages/verifier-engine/native/fixture-priority.js";
const goal = { firstPassBps: 9500, maxWallMs: 960000, maxTokensPerFirst: 200000 };
const request = {
  title: "多个入口使用一致的展示规则",
  prdMarkdown: "打开卡片和详情时都不展示空白标题，保留其余条目的先后顺序。",
};
const plan = AnalysisSchema.parse({
  operation: "浏览",
  field: "标题",
  entries: ["cards", "details"].map((service) => ({
    service: service + "/filter",
    symbol: "filter",
    caller: "screens/Home.tsx",
    page: service,
    label: service,
    impact: "过滤空标题",
  })),
  rules: [{ quote: request.prdMarkdown, units: [0, 1] }],
  regression: "media/names",
});
const row = (v: string) => ({ args: [v], path: [], expected: !!v.trim(), rule: 0 });
const set = { changes: [" ", "  ", "\t"].map(row), preserves: ["data", "ok"].map(row) };
const cases = { cases: [set, set] };
const anchor = { ...functionAnchor("export function filter(t:string){return !!t}", "filter"), binding: "filter" };

it("binds the untouched PRD and generates independent suites without placing tests in the request", () => {
  const m = makeProductModule(request, validateAnalysis(request, plan), cases, [anchor, anchor]);
  const result = compileOrder(m, "/project", { head: "0".repeat(40), tree: "0".repeat(64) });
  expect(result.request.prdMarkdown).toBe(request.prdMarkdown);
  expect(result.base.units[1]?.source).toBe("services/details/filter.ts");
  expect(result.base.trust?.published.after).toContain("Array.from(arguments)");
  expect(result.card.checks).toBe(12);
  expect(result.card.criteria).toEqual([request.prdMarkdown]);
  const text = analysisPrompt("/repo", request);
  expect(text).not.toContain("details/filter");
  expect(text).not.toContain("filter(t");
  expect(JSON.stringify(result.card)).not.toContain("observedValue");
  expect(() =>
    makeProductModule(request, plan, { cases: [set, { ...set, preserves: [row(" "), row(" ")] }] }, [
      anchor,
      anchor,
    ]),
  ).toThrow();
});
it("rejects injected paths, decisions, commands, omitted clauses and prototype data", () => {
  expect(() => ProductRequestSchema.parse({ ...request, repo: "/tmp" })).toThrow();
  expect(() => validateAnalysis(request, { ...plan, rules: [{ quote: "打开", units: [0, 1] }] })).toThrow();
  expect(() =>
    validateAnalysis(request, { ...plan, entries: [{ ...plan.entries[0], service: "../foo" }, plan.entries[1]] }),
  ).toThrow();
  expect(() => validateAnalysis(request, { ...plan, code: "eval" })).toThrow();
  for (const args of [[JSON.parse('{"__proto__":{"x":"a"}}')], [{ "x]": 2 }], [() => false]]) {
    expect(
      AcceptanceSchema.safeParse({ cases: [set, { ...set, changes: [...set.changes, { ...row("x"), args }] }] })
        .success,
    ).toBe(false);
  }
  expect(() => functionAnchor("const filter = () => 1", "filter")).toThrow();
  expect(() => functionAnchor("export const filter = (t=1) => {return t}", "filter")).toThrow();
});
it("separates a changed input expectation from an unrelated helper, without rewriting expected values", () => {
  const old = "test('old',()=>{expect(open(make([1]))).toEqual({cover:image(1)});});";
  const latest = "it('new',()=>{const m=open(make([]));expect(m.cover).toBe(image(2));});";
  expect(fixturePriorities(old, latest, ["new"])).toEqual(["cover"]);
  expect(fixturePriorities(old, latest, [])).toEqual([]);
  expect(fixturePriorities(old, latest.replace("make", "other"), ["new"])).toEqual([]);
  expect(fixturePriorities(old, latest.replace("image(2)", "image(1)"), ["new"])).toEqual([]);
});
it("requires complete path and search observations from the target", () => {
  const raw = Function("return " + urlMarker())();
  expect(boundUrlDifferences(raw)).toEqual([]);
  const sample = JSON.parse(raw);
  sample.edges[0][1] = "?img=1";
  sample.edges[1][1] = "?";
  sample.edges[2][0] = "/a/..";
  expect(boundUrlDifferences(JSON.stringify(sample))).toEqual([
    "fragment-question",
    "empty-query",
    "parent-empty-query",
  ]);
  sample.edges.pop();
  expect(boundUrlDifferences(JSON.stringify(sample))).toBeUndefined();
  expect(boundUrlDifferences(JSON.stringify(sample.paths))).toBeUndefined();
});
it("uses the pinned threshold for rate and joint decisions, charges all attempts and keeps stops in the denominator", () => {
  expect(deliveryVerdict(goal, 10, 9, 960000, 1800000)).toMatchObject({
    minimum: 10,
    meetsTarget: false,
    joint: false,
    passed: { elapsed: true, cost: true },
  });
  expect(deliveryVerdict(goal, 20, 19, 960000, 3800000).joint).toBe(true);
  expect(deliveryVerdict(goal, 10, 10, 960000, null).joint).toBe(false);
  const pins = [digest(request), digest("x")],
    id = productId(request);
  const done: ProductStatus = {
    id,
    title: request.title,
    stage: "receipt",
    status: "delivered",
    start: new Date(10).toISOString(),
    finish: new Date(73).toISOString(),
    receipt: digest("one"),
    contract: digest("c"),
    calibrated: false,
    codingCalls: 1,
    recovered: true,
    turns: 2,
    tokens: 2040,
  };
  expect(scoreProductBatch({ pins, goal }, [done]).verdict).toBeNull();
  const stopped: ProductStatus = {
    ...done,
    id: "prd-" + pins[1]!.slice(0, 24),
    status: "clarify",
    turns: 1,
    tokens: 200,
  };
  expect(scoreProductBatch({ pins, goal }, [done, stopped])).toMatchObject({
    delivered: 1,
    first: 1,
    planned: 2,
    tokens: 2240,
    ms: 63,
    verdict: { joint: false },
  });
  expect(scoreProductBatch({ pins, goal }, [{ ...done, turns: 3 }, stopped]).first).toBe(0);
  expect(() => scoreProductBatch({ pins, goal }, [done, done])).toThrow();
});
function testDesk(root: string) {
  return new ProductDesk(
    {
      root,
      repo: process.cwd(),
      snapshot: { head: "h", tree: "t" },
      runtime: { version: "rn-web-apis-v1", rn: "0", globals: [], fingerprint: "f" },
      hidden: [],
      archive: "",
      authorize: async () => {
        throw Error("unexpected grant");
      },
      open: startControlPlane,
    },
    { pins: [digest(request)], goal },
  );
}

it("restores interrupted work without a duplicate dispatch and rejects changed request or state bytes", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "product-resume-")));
  try {
    const { pin } = testDesk(root).view();
    const id = productId(request),
      dir = join(root, id);
    mkdirSync(dir);
    const state: ProductStatus = {
      id,
      title: request.title,
      start: new Date().toISOString(),
      status: "running",
      stage: "generation",
      turns: 2,
      codingCalls: 0,
      tokens: 1900,
    };
    const stamp = digest([pin, state]);
    const persist = (key: string, doc: unknown) => writeFileSync(join(dir, key + ".json"), JSON.stringify(doc));
    persist("request", request);
    persist("state", { pin, state, stamp });
    const reopened = testDesk(root);
    const view = reopened.view();
    expect(view).toMatchObject({
      first: 0,
      delivered: 0,
      tokens: null,
      verdict: { joint: false },
      rows: [{ id, status: "interrupted" }],
    });
    expect(reopened.submit(request)).toEqual(view);
    persist("state", { pin, state: { ...state, status: "delivered" }, stamp });
    expect(() => testDesk(root)).toThrow("交付状态不一致");
    persist("state", { pin, state, stamp });
    persist("request", { ...request, title: "修改标题" });
    expect(() => testDesk(root)).toThrow("需求登记已变化");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it("rejects unregistered payloads, extra fields and cross-origin access before any agent or grant", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "product-test-")));
  const desk = testDesk(root);
  const cp = await startControlPlane({
    productDesk: desk,
    host: "127.0.0.1",
    port: 0,
    sqlitePath: join(root, "local.sqlite"),
    artifactsDir: join(root, "evidence"),
    seedDemo: false,
  });
  try {
    const url = cp.url + "/api/product-delivery";
    const post = (body: object, origin = cp.url) =>
      fetch(url, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post(request, "http://other.test")).status).toBe(403);
    expect((await post({ ...request, dev: true })).status).toBe(400);
    expect((await post({ ...request, title: "其他" })).status).toBe(403);
    expect((await (await fetch(url)).json()).rows).toEqual([]);
  } finally {
    await cp.close();
    rmSync(root, { recursive: true, force: true });
  }
});
