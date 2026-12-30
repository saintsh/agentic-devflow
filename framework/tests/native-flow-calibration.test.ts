import { score } from "./support/score.mjs";
import { it, expect } from "vitest";
import { checkNativeDraft } from "../packages/verifier-engine/native/fixtures.js";
import {
  calibrationPlan,
  generatedTestsPass,
  retainsCalibration,
} from "../packages/verifier-engine/native/calibration.js";
import type { NativeFlow } from "@client-agent-os/core-types";
import type { NativeCheck } from "@client-agent-os/verifier-engine/native";

const fixture = `import {read} from '../api';
jest.mock('../api',()=>({read:jest.fn()}));
const row=(id:string)=>({id});
test('existing',async()=>{jest.mocked(read).mockResolvedValueOnce({items:[row('1')],hasMore:false});});`;
const tests = `it('stalled',async()=>{
  await expect(load()).rejects.toThrow('stalled');
  expect(read).not.toHaveBeenCalled();
});`;
const profile = {
  calibration: "fixture-v1",
  units: [{ test: "a.test.ts" }, { test: "b.test.ts" }],
  published: { suite: "pub", cases: [{ method: "ready" }] },
} as NativeFlow;
const proposal = {
  chain: "A to B",
  files: [
    { source: "export const a=2;", tests },
    { source: "second", tests: "control" },
  ],
};
const pass = (suite: string, method: string) => ({ suite, method, kind: "pass" as const });
const rows = [pass("a.test.ts", "stalled"), pass("a.test.ts", "duplicate"), pass("b.test.ts", "ok")];
const red = (i: number) => ({ ...rows[i]!, kind: "assertion" as const, matcher: "toBe", via: "structured" as const });
const prior: NativeCheck = {
  status: "inconclusive",
  issues: ["original-runtime"],
  tests: rows,
  staticChecks: [],
  published: [pass("pub", "ready")],
  original: [{ ...rows[0]!, kind: "runtime" }, red(1), rows[2]!],
};
const after: NativeCheck = { ...prior, status: "pass", issues: [], original: [red(0), red(1), rows[2]!] };
const draft = (original = fixture, c = prior) => calibrationPlan(profile, proposal, c, () => original);
const validate = (added: string) =>
  checkNativeDraft(
    { path: "a.ts", original: "export const a=1;" },
    { suite: "a.test.ts", original: fixture, tests: added },
    proposal.files[0]!.source,
    ["b.ts"]
  );
it("pins the single data-only response, preserving source, assertions, controls and non-target files", () => {
  const change = draft()!;
  expect(change).toEqual(draft());
  expect(change.proposal.files[1]).toEqual(proposal.files[1]);
  expect(change.proposal.files[0]!.source).toBe(proposal.files[0]!.source);
  const text = change.proposal.files[0]!.tests;
  expect(text).toContain(tests.slice(tests.indexOf("{") + 1, tests.lastIndexOf("}")));
  expect(text).toContain("jest.mocked(read).mockReset();");
  expect(validate(text)).toEqual([]);
  for (const corrupt of [
    text.replace("row('1')", "row('3')"),
    text.replace("finally", "catch"),
    text.replace("read).mockReset", "other).mockReset"),
    tests.replace("await", "jest.mocked(read).mockReset(); await"),
  ])
    expect(validate(corrupt)).toContain("jest-setup");
  expect(generatedTestsPass(profile, prior)).toBe(false);
  expect(generatedTestsPass(profile, after)).toBe(true);
  expect(retainsCalibration(profile, prior, after)).toBe(true);
});
it("declines missing, unsafe, ambiguous and non-terminal data without invoking fixture code", () => {
  for (const invalid of [
    fixture.replace("false", "true"),
    fixture.replace("row('1')", "network()"),
    fixture.replace("jest.fn()", "jest.fn(fn)"),
    fixture.replace("mockResolvedValueOnce", "mockRejectedValueOnce"),
    fixture + "it('other',()=>{jest.mocked(read).mockResolvedValueOnce({items:[]});});",
  ])
    expect(draft(invalid)).toBeUndefined();
  for (const c of [
    { issues: ["original-missing"] },
    { issues: ["original-runtime", "published-behavior"] },
    { tests: rows.slice(1) },
    { staticChecks: ["RN/a.test.ts:4:TS1"] },
    { published: [] },
    { original: rows },
  ])
    expect(draft(fixture, { ...prior, ...c })).toBeUndefined();
  expect(calibrationPlan({ ...profile, calibration: undefined }, proposal, prior, () => fixture)).toBeUndefined();
});
it("fails closed on runtime becoming green, lost red or passing controls, renamed or duplicate cases", () => {
  for (const original of [
    [rows[0]!, red(1), rows[2]!],
    [red(0), rows[1]!, rows[2]!],
    [red(0), red(1), red(2)],
    [red(1), red(1), rows[2]!],
    [red(0), red(1), pass("b.test.ts", "other")],
  ])
    expect(retainsCalibration(profile, prior, { ...after, original })).toBe(false);
});

it("keeps abstentions and missing attempts in the denominator and attributes only test-only improvements", () => {
  const ids = ["film", "search", "badge", "tasks", "handoff"];
  const pass = { business: true, tests: true, delivery: true },
    blocked = { business: true, tests: false, delivery: false };
  const missing = { business: false, tests: false, delivery: false };
  const rows = ids.map((id, i) => ({
    id,
    calls: i === 4 ? 0 : 1,
    calibrated: i === 1,
    first: [pass, blocked, blocked, { ...blocked, business: false, tests: true }, missing][i]!,
    after: [pass, pass, blocked, { ...blocked, business: false, tests: true }, missing][i]!,
  }));
  expect(score(ids, rows)).toMatchObject({
    denominator: 5,
    modelCalls: 4,
    calibrations: 1,
    business: { first: 3, after: 3 },
    tests: { first: 2, after: 3 },
    delivery: { first: 1, after: 2, firstPercent: 20, afterPercent: 40 },
  });
  expect(() => score(ids, rows.slice(1))).toThrow();
  expect(() =>
    score(
      ids,
      rows.map((r) => ({ ...r, calibrated: false }))
    )
  ).toThrow();
  expect(() =>
    score(
      ids,
      rows.map((r) => ({ ...r, calls: 2 }))
    )
  ).toThrow();
  expect(() =>
    score(
      ids,
      rows.map((r) => ({ ...r, after: { ...r.after, business: true } }))
    )
  ).toThrow();
});
