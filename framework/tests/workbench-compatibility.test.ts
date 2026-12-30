import { expect, it } from "vitest";
import { callerSupplement } from "../packages/verifier-engine/native/caller-compatibility.js";
import { checkFixture } from "../packages/verifier-engine/native/fixtures.js";
import { flowPrompt } from "../packages/cli-drivers/src/native-codex.js";
import { forRequirement } from "../packages/verifier-engine/native/project-capabilities.js";
const suite = "services/x/__tests__/x.test.ts";
const provider = "services/api/clientUtils.ts";
const storage = "jest.mock('../../storage',()=>({getObject:jest.fn()}));";
it("supplements only an unambiguous reviewed dependency in an existing literal test factory", () => {
  const original = storage + "\nit.each([2,3])('item',()=>{});";
  const fix = callerSupplement(suite, original, provider);
  expect(fix?.name).toBe("storage.getString");
  expect(fix?.bytes.split("\n")[1]).toBe(original.split("\n")[1]);
  expect(fix?.bytes.replace(" getString: () => undefined,", "")).toBe(original);
  expect(callerSupplement(suite, fix!.bytes, provider)).toBeUndefined();
  expect(callerSupplement(suite, original, "services/api/mediaUrl.ts")).toBeUndefined();
  for (const src of [
    storage + storage,
    storage.replace("getObject", "getString"),
    storage.replace("getObject", "...real,getObject"),
    storage.replace("storage", "unrelated"),
    storage.replace("getObject", "[key]"),
    storage.replace("jest.mock", "custom.mock"),
  ])
    expect(callerSupplement(suite, src, provider)).toBeUndefined();
});
const issues = (body: string) =>
  checkFixture(
    {
      suite,
      original: "import {load} from '../client';jest.mock('../client',()=>({load:jest.fn()}));",
      tests: "it('observes',async()=>{" + body + "});",
    },
    false,
    true,
    undefined,
    "jest-read-v7"
  );
it("allows counts in a cleanup block without swallowing failures or leaking the counter", () => {
  const report = "expect(load).toHaveBeenCalledTimes(n+1);";
  const prefix = "const n=jest.mocked(load).mock.calls.length;";
  const body = prefix + "try{await open();" + report + "}finally{unbind(null);}";
  expect(issues(body)).toEqual([]);
  for (const src of [
    body.replace("finally", "catch{}finally"),
    body.replace("unbind(null)", "return"),
    body.replace(report, "if(ready){" + report + "}"),
    body.replace("expect(load)", "expect(other)"),
    body.replace(report, "store(n);" + report),
    body.replace("n+1", "n*2"),
  ])
    expect(issues(src)).toContain("jest-setup");
});
it("separates erased type queries from runtime reads and accepts only literal first-argument comparisons", () => {
  const q = "jest.mocked(load).mockResolvedValueOnce({} as Awaited<ReturnType<typeof load>>);";
  const check = "expect(jest.mocked(load).mock.calls.map(([v])=>v)).toEqual(['expected']);";
  expect(issues(q + check)).toEqual([]);
  for (const value of [
    q + "const ref=load;" + check,
    q + "const kind=typeof load;" + check,
    q + check.replace("=>v", "=>v.x"),
    q + check.replace("'expected'", "run()"),
  ])
    expect(issues(value)).toContain("jest-setup");
});
it("provides separate per-unit capabilities without disclosing selection", () => {
  const rule = forRequirement(["numeric"]);
  const prompt = flowPrompt("root", {
    title: "feature",
    prd: "requirement",
    pages: [],
    requests: [],
    decisions: [],
    units: ["first", "second"].map((name, i) => ({
      name,
      source: name + ".ts",
      test: name + ".test.ts",
      shared: { version: rule.version, digest: rule.digest, index: "a".repeat(64) },
      callCounters: i ? ["fetch"] : [],
      firstArguments: i ? [] : ["read"],
    })),
  });
  expect(prompt).toContain("Unit 1 test permissions: call counts []; first arguments [read]");
  expect(prompt).toContain("Unit 2 test permissions: call counts [fetch]; first arguments []");
  expect(prompt).not.toContain(rule.symbol);
  expect(prompt).not.toContain(rule.version);
});
