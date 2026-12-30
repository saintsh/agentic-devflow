import { it, expect } from "vitest";
import { compileOrder, type BusinessModule } from "../apps/control-plane/src/business-contract.js";
import { checkFixture } from "../packages/verifier-engine/native/fixtures.js";
import { replayJest } from "../packages/verifier-engine/native/reference-jest.js";

function setup(): BusinessModule {
  const service = (i: number): BusinessModule["services"][number] => ({
    service: "history/source" + i,
    label: "历史" + i,
    seed: "old-valid",
    read: (input) => ({ setup: "", expression: "read(" + JSON.stringify(input) + ")" }),
    change: () => ["return x;", "return 0;"],
    scenarios: {
      seedExpected: i,
      changes: [
        { input: "hidden-A", expected: i },
        { input: "hidden-B", expected: "changed" },
        { input: "hidden-C", expected: false },
      ],
      preserves: [{ input: "hidden-control", expected: null }],
    },
  });
  return {
    brief: {
      id: "timeline",
      goal: "会话加载",
      field: "时间",
      operation: "异步加载",
      pages: ["历史", "会话"],
      preserve: "保留空值",
      rule: { kind: "scenario" },
    },
    services: [service(0), service(1)],
    regression: "history/other",
  };
}
const compile = (item: BusinessModule) => compileOrder(item, "/test", { head: "a".repeat(40), tree: "b".repeat(64) });
it("binds each route to its own outputs without publishing private examples", () => {
  const { base, request, card } = compile(setup());
  expect(JSON.stringify([request, card])).not.toContain("hidden-");
  expect(card.checks).toBe(12);
  expect(base.contract!.probes.map((p) => p.tests.includes("hidden-A"))).toEqual([true, true]);
  expect(base.contract!.probes[1]!.tests).toContain(".toEqual(1)");
  expect(base.contract!.probes[0]!.tests).toContain(".toEqual(0)");
  expect(base.independent.tests).toContain('.toEqual("changed")');
  expect(base.published.tests).toContain(".toEqual(false)");
  expect(base.published.tests).toContain(".toEqual(null)");
});
it("rejects missing, ambiguous and non-finite observations at registration", () => {
  for (const change of ["missing", "collision", "empty", "nan", "mixed"]) {
    const m = setup(),
      s = m.services[1].scenarios!;
    if (change === "missing") delete m.services[1].scenarios;
    if (change === "collision") s.changes[0]!.input = s.preserves[0]!.input;
    if (change === "empty") s.preserves = [];
    if (change === "nan") s.seedExpected = NaN;
    if (change === "mixed") m.brief.retain = [{ kind: "whole" }];
    expect(() => compile(m)).toThrow();
  }
});
it("permits literal wall time within an existing clock fixture with unconditional cleanup", () => {
  const text =
    "const clock=jest.spyOn(Date,'now');try{clock.mockReturnValue(1234);await fetchData();clock.mockReturnValue(1200);}finally{clock.mockRestore();}";
  const issues = (body: string, original = "it('prior',()=>{jest.useFakeTimers()})") =>
    checkFixture(
      { suite: "cache.test.ts", original, tests: "it('new',async()=>{" + body + "expect(result).toEqual(2);});" },
      false,
      true,
      undefined,
      "jest-read-v7"
    );
  expect(issues(text)).toEqual([]);
  expect(issues(text, "")).toContain("jest-setup");
  for (const bad of [
    text.replace("Date,", "api,"),
    text.replace("1234", "x"),
    text.replace("clock.mockRestore();", ""),
    text.replace("try{", "const copy=clock;try{"),
    text.replace("finally", "catch{}finally"),
    text.replace("await fetchData()", "await fetchData(clock)"),
  ]) {
    expect(issues(bad)).toContain("jest-setup");
  }
});
it("refuses unsupported time zones before opening a replay workspace", () => {
  expect(() => replayJest("/test", [], false, true, "invalid" as "UTC")).toThrow("Unsupported replay time zone");
});

it("keeps v7 scalar request counts tied to the registered mock inside the validated clock scope", () => {
  const original =
    "import {list, other} from '../api';jest.mock('../api',()=>({list:jest.fn(),other:jest.fn()}));it('old',()=>{jest.spyOn(Date,'now').mockReturnValue(3701);});";
  const capture = "const n=jest.mocked(list).mock.calls.length;";
  const test =
    "const clock=jest.spyOn(Date,'now');try{clock.mockReturnValue(3000);" +
    capture +
    "await load();expect(list).toHaveBeenCalledTimes(n+2);}finally{clock.mockRestore();}";
  const issues = (body: string, mode: "jest-read-v6" | "jest-read-v7" = "jest-read-v7") =>
    checkFixture(
      { suite: "services/history/__tests__/cache.test.ts", original, tests: "it('clock',async()=>{" + body + "});" },
      false,
      true,
      undefined,
      mode
    );
  expect(issues(test)).toEqual([]);
  expect(issues(capture + test.replace(capture, ""))).toEqual([]);
  expect(issues(test, "jest-read-v6")).toContain("jest-setup");
  for (const bad of [
    test.replace("expect(list)", "expect(other)"),
    test.replace("n+2", "n+offset"),
    test.replace("await load()", "await load(n)"),
    test.replace("await load()", "if(n) return"),
    test.replace("expect(list)", "if(ready)expect(list)"),
    test.replace("clock.mockRestore();", "other.mockRestore();"),
    test.replace("finally", "catch{}finally"),
    test.replace("clock.mockRestore();", "clock.mockRestore();return;"),
    test.replace("clock.mockReturnValue(3000);", "clock.mockReturnValue(now);"),
    test.replace("const n=", "let n="),
    test.replace("mock.calls.length", "mock.calls.slice().length"),
    test.replace("Date,'now'", "other,'now'"),
  ])
    expect(issues(bad), bad).toContain("jest-setup");
});
