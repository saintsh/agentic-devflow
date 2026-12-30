import { it, expect } from "vitest";
import { importedCaller, productEdges } from "../packages/verifier-engine/native/product-inspection.js";
import { directHelpers } from "../packages/verifier-engine/native/product-dependencies.js";
import {
  checkMaterials,
  materialPins,
  type MaterialPolicy,
} from "../packages/verifier-engine/native/product-materials.js";
import { inspectionPrompt } from "../packages/cli-drivers/src/product-codex.js";
import { readStructuredTurn, routedMetrics } from "../packages/cli-drivers/src/routed-codex.js";
import { AnalysisSchema, type ProductAcceptance, type Routing } from "@client-agent-os/core-types";

const request = { title: "确认分享", prdMarkdown: "保留视频地址有效的空对白，其他空对白应从长图和视频中移除。" };
const plan = AnalysisSchema.parse({
  operation: "处理视频",
  field: "地址",
  entries: ["poster", "movie"].map((x) => ({
    service: x + "/dialogue",
    caller: "screens/" + x + ".tsx",
    label: x,
    page: x,
    symbol: "parts",
    impact: "planner opinion",
  })),
  regression: "media/items",
  rules: [{ quote: request.prdMarkdown, units: [0, 1] }],
});
it("requires a direct call for a named relative binding, not a comment, callback, type or unrelated function", () => {
  const prove = (s: string) => importedCaller(s, "../cards/project", "show");
  expect(prove("import {show as view} from '../cards/project'; view(raw)")).toBe(1);
  expect(prove("import {show} from '../cards/project'; use(show); // show(raw)")).toBe(0);
  expect(prove("import type {show} from '../cards/project'; show(raw)")).toBe(0);
  expect(prove("import {show} from '../posts/project'; show(raw)")).toBe(0);
});
it("follows real imported helpers within a budget without traversing arbitrary files", () => {
  const files: string[] = [];
  const s =
    "import {view as get} from '../../utils/format';import {raw} from './unused'; import {key} from '../../services/auth/keys'; import {run} from '../../../outside'; const a=get(run(key()))";
  const parts = directHelpers(
    s,
    "services/group/rows.ts",
    (path) => {
      files.push(path);
      return "export const view=()=>1;const b='" + "a".repeat(500) + "';";
    },
    65,
  );
  expect(files).toEqual(["utils/format.ts"]);
  expect(parts[0]?.partial).toBe(true);
  expect(parts[0]?.code).toBe("export const view=()=>1;");
});
it("keeps planning statements out of the independent oracle and distinguishes tool-free turns", () => {
  const prompt = inspectionPrompt("/tmp", request, { plan, context: [] });
  expect(prompt).toContain(request.prdMarkdown);
  expect(prompt).not.toContain("planner opinion");
  expect(prompt).toContain("2-6 preserves");
  const answer =
    JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "{}" } }) +
    "\n" +
    JSON.stringify({
      type: "turn.completed",
      usage: { input_tokens: 20, output_tokens: 2, cached_input_tokens: 5 },
    });
  const arm = { arm: "astra-low" } as Routing;
  expect(readStructuredTurn(answer, arm).metrics.commands).toBe(0);
  expect(() => routedMetrics(answer, arm)).toThrow();
  expect(() => readStructuredTurn(answer + "\n" + answer, arm)).toThrow();
});
it("rejects missing or contradictory URL controls and does not mutate the source examples", () => {
  const sample = { rule: 0, args: [{ video: { url: "" } }], path: [], expected: false };
  const set = { changes: [sample], preserves: [] };
  const cases = structuredClone({ cases: [set, set] } as ProductAcceptance);
  const edges = productEdges(request, plan, cases);
  expect(edges.length).toBe(4);
  expect(sample.args[0]?.video.url).toBe("");
  expect(() => productEdges(request, plan, { cases: [set, { changes: [], preserves: [] }] })).toThrow();
  const conflict = { ...sample, args: [{ video: { url: "https://" } }], expected: true };
  expect(() =>
    productEdges(request, plan, { cases: [{ changes: [sample, conflict], preserves: [] }, set] }),
  ).toThrow();
});
it("binds the design hierarchy and paired request/response rather than trusting a revision label", () => {
  const nodes: MaterialPolicy["nodes"] = (["title", "description", "dismiss", "confirm"] as const).map(
    (role, i) => ({ id: "n" + i, role, text: role }),
  );
  const design = {
    key: "key",
    node: "frame",
    context:
      'const page=<div data-node-id="frame">' +
      nodes.map((n) => '<p data-node-id="' + n.id + '">' + n.text + "</p>").join("") +
      "</div>",
    image: Buffer.from("89504e470d0a1a0a" + "11".repeat(20), "hex"),
  };
  const api = {
    revision: "1",
    markdown:
      '`POST /stop`\n```json\n{"id":"2"}\n```\n```json\n{"ok":true,"ret_code":0,"data":{"id":"2","status":"done"}}\n```\n409',
  };
  const policy: MaterialPolicy = {
    ...materialPins(request, { design, api }),
    fileKey: "key",
    frame: "frame",
    nodes,
    method: "POST",
    route: "/stop",
    required: ["id"],
    outcome: { key: "status", value: "done" },
    conflict: 409,
    revision: "1",
  };
  expect(checkMaterials(request, { design, api }, policy).status).toBe("ready");
  expect(checkMaterials(request, { design }, policy).issues).toContain("api-missing");
  expect(
    checkMaterials(request, { design, api: { ...api, markdown: api.markdown.replace('"2"', '"3"') } }, policy)
      .issues,
  ).toContain("api-conflict");
  expect(
    checkMaterials(
      request,
      { design: { ...design, context: design.context.replace("confirm", "dismiss") }, api },
      policy,
    ).issues,
  ).toContain("design-conflict");
  expect(checkMaterials({ ...request, title: "changed" }, { design, api }, policy).issues).toContain(
    "product-changed",
  );
});
