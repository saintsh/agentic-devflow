import { expect, it } from "vitest";
import { testReaders } from "../packages/verifier-engine/native/call-count.js";
import { checkFixture } from "../packages/verifier-engine/native/fixtures.js";
import { budgetPrompt } from "../packages/cli-drivers/src/routed-codex.js";
const spread = "...jest.requireActual('../api'),";
const partial = spread + "open:jest.fn()";
const project = (expected: string) => "expect(jest.mocked(open).mock.calls.map(([x])=>x)).toEqual(" + expected + ");";
const count = "const n=jest.mocked(open).mock.calls.length;expect(open).toHaveBeenCalledTimes(n+1);";
const original = (body: string) => "import {open,ignored} from '../api';jest.mock('../api',()=>({" + body + "}));";
function issues(body: string, expr: string, version: "jest-read-v5" | "jest-read-v6" = "jest-read-v6") {
  return checkFixture(
    {
      suite: "services/x/__tests__/read.test.ts",
      original: original(body),
      tests: "it('checks original request',async()=>{await read();" + expr + "});",
    },
    false,
    true,
    undefined,
    version
  );
}
it("binds counters and projections independently to an explicit mock", () => {
  const checked = { callCounters: ["open"], firstArguments: ["open"] };
  expect(testReaders(original(partial))).toEqual(checked);
  expect(testReaders(original("open:jest.fn(async()=>{})"))).toEqual(checked);
  const active = "open:jest.fn(async()=>{return 1;})";
  expect(testReaders(original(active))).toEqual({ ...checked, firstArguments: [] });
  expect(issues(active, count)).toEqual([]);
  expect(issues(active, project("['slot']"))).toContain("jest-setup");
  expect(issues("open:jest.fn(async()=>{})", project("['slot']"))).toEqual([]);
  expect(issues(partial, project("[{query:{cursor:undefined,page:20},once:true}]"))).toEqual([]);
  expect(issues(partial, project("['slot']"), "jest-read-v5")).toContain("jest-setup");
  expect(issues("open:jest.fn(async()=>{})", project("['slot']"), "jest-read-v5")).toContain("jest-setup");
});
it("does not infer access from inherited, ambiguous or computed bindings", () => {
  for (const body of [
    spread + "ignored:jest.fn()",
    partial + ",open:jest.fn()",
    partial + ",...more",
    "...jest.requireActual('../other'),open:jest.fn()",
    spread + "[key]:jest.fn(),open:jest.fn()",
    spread + "open:jest.fn(fn)",
  ]) {
    expect(testReaders(original(body)).firstArguments).not.toContain("open");
    expect(issues(body, project("['x']"))).toContain("jest-setup");
  }
});
it("rejects executable expectations, escaping calls and unbounded records", () => {
  for (const expected of [
    "[{x:fn()}]",
    "[{x}]",
    "[{get x(){return 1}}]",
    "[{x:1,x:2}]",
    "[{...obj}]",
    "[{__proto__:null}]",
    "[{a:{b:{c:{d:1}}}}]",
    "[1,...xs]",
    "[obj.v]",
    "[{}]",
    "[" + Array(65).fill(0).join(",") + "]",
  ])
    expect(issues(partial, project(expected)), expected).toContain("jest-setup");
  for (const expr of [
    project("['a']").replace("=>x", "=>x.x"),
    "expect(jest.mocked(open).mock.calls).toEqual([]);",
    "const calls=jest.mocked(open).mock.calls;expect(calls).toEqual([]);",
  ])
    expect(issues(partial, expr)).toContain("jest-setup");
});
it("omits the projection example for count-only contracts and requires the checklist", () => {
  const unit = { source: "src.ts", test: "src.test.ts", name: "flow" };
  const req = {
    title: "Load",
    prd: "load",
    pages: ["a", "b"],
    requests: ["fetch"],
    decisions: [],
    contract: "host-v2" as const,
    units: [unit],
  };
  expect(() => budgetPrompt("/tmp", req, "jest-read-v6")).toThrow();
  const prompt = (firstArguments: string[]) =>
    budgetPrompt("/tmp", { ...req, units: [{ ...unit, callCounters: ["open"], firstArguments }] }, "jest-read-v6");
  expect(prompt([])).not.toContain("calls.map");
  expect(prompt(["open"])).toContain("calls.map");
  expect(prompt([])).toContain("standalone unchanged positive control");
  expect(prompt([])).toContain("Never use rejects.toBe");
});
