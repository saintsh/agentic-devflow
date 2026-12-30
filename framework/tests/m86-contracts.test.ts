import { it, expect } from "vitest";
import { intervalBoundary } from "../packages/verifier-engine/native/interval-contract.js";
import { semanticHints } from "../packages/verifier-engine/native/semantics.js";
import { checkNativeDraft } from "../packages/verifier-engine/native/fixtures.js";
import { observationControls } from "../packages/verifier-engine/native/preflight.js";
import { approvalCosts, GovernanceActionSchema } from "../packages/core-types/src/index.js";

const original = "import {read} from '../api';jest.mock('../api',()=>({read:jest.fn()}));";
const count = "const n=jest\n .mocked(read).mock.calls.length;expect(read).toHaveBeenCalledTimes(n+1);";
function inspect(body: string) {
  return checkNativeDraft(
    { path: "x/entry.ts", original: "export const ready=false;" },
    { suite: "x/__tests__/entry.test.ts", original, tests: "it('one',async()=>{" + body + "});" },
    "export const ready=true;",
    ["x/api.ts"],
    "jest-read-v7"
  );
}
it("accepts a wrapped response and reader on the same subject, rejects indirect reads and leaked counts", () => {
  expect(observationControls(true)).toBe(true);
  expect(inspect("jest\n .mocked(read).mockResolvedValueOnce(false).mockResolvedValue(true);" + count)).toEqual([]);
  for (const text of [
    count.replace("jest\n .", "jest?."),
    count.replace("jest\n .", "other."),
    count.replace("n+1", "relay(n)"),
    "alias(read);" + count,
    "jest.mocked(read,{}).mockReturnValue(true);" + count,
  ]) {
    expect(inspect(text), text).not.toEqual([]);
  }
});
it("only supplies typed aliases of registered original mock exports", () => {
  const suite =
    original +
    "const mockRead=read as jest.MockedFunction<typeof read>;const stale=read as jest.MockedFunction<typeof other>;const forged=other as jest.MockedFunction<typeof other>;";
  expect(semanticHints("", suite).setupAliases).toEqual([{ alias: "mockRead", subject: "read" }]);
  expect(semanticHints("", suite.replace("read:jest.fn()", "read:other")).setupAliases).toBeUndefined();
});
it("infers a range control only from adjacent limits and matching inputs", () => {
  const rule = { unit: 0, method: "reject", before: "const x =", after: "if(endMs===61)return undefined;const x =" };
  const point = (n: number, v: boolean) =>
    "it('b',()=>{expect(!!run([],{startMs:0,endMs:" + n + "})).toEqual(" + v + ");});";
  const code = "function run(b){const {startMs,endMs}=b;const x = 3;}";
  const valid = point(60, true) + point(109, false);
  const check = (tests: string, source = code) => intervalBoundary(rule, point(61, false), tests, source);
  expect(check(valid)?.after).toContain("endMs - startMs > 60");
  for (const text of [
    point(60, true),
    point(61, true) + point(109, false),
    valid.replace("109", "foo()"),
    valid.replace("60", "55"),
    valid + point(101, true),
    valid.replace("run", "other"),
  ])
    expect(check(text)).toBeUndefined();
  expect(check(valid, code.replace("startMs", "offset"))).toBeUndefined();
});
const at = (s: number) => new Date(s * 1000).toISOString();
const one = {
  binding: "one",
  pendingAt: at(1),
  observedThrough: at(11),
  resolvedAt: at(8),
  decisions: [{ at: at(8), seconds: 3, hash: "d1" }],
};
const two = {
  binding: "two",
  pendingAt: at(4),
  observedThrough: at(14),
  resolvedAt: at(12),
  decisions: [
    { at: at(5), seconds: 1, hash: "d2" },
    { at: at(12), seconds: 2, hash: "d3" },
  ],
};
const rate = { currency: "CNY", minorUnitsPerHour: 36000 };
it("merges overlapping wall intervals but charges reported effort once per distinct decision", () => {
  expect(approvalCosts([two, one], rate)).toMatchObject({
    meanClosedMs: 7500,
    decisions: 3,
    observedWallMs: 11000,
    activeSeconds: 6,
    labor: { currency: "CNY", minorUnits: 60 },
  });
  expect(approvalCosts([one]).labor).toBeNull();
});
it("separates censored waits, partially measured effort and closed decisions", () => {
  expect(approvalCosts([one, { ...two, resolvedAt: null, decisions: two.decisions.slice(0, 1) }], rate)).toMatchObject({
    closed: 1,
    pending: 1,
    knownSeconds: 4,
    meanClosedMs: 7000,
    meanWaitLowerBoundMs: 8500,
    observedWallMs: 13000,
    activeSeconds: null,
    labor: null,
  });
  const missing = { ...one, decisions: [{ ...one.decisions[0]!, seconds: null }] };
  expect(approvalCosts([missing], rate)).toMatchObject({ timedDecisions: 0, activeSeconds: null, labor: null });
  expect(approvalCosts([{ ...one, resolvedAt: null, decisions: [] }])).toMatchObject({
    meanClosedMs: null,
    meanWaitLowerBoundMs: 10000,
  });
});
it("refuses duplicate receipts, invalid duration or missing decision evidence", () => {
  for (const x of [
    one,
    { ...two, observedThrough: at(6) },
    { ...two, decisions: [] },
    { ...one, binding: "other" },
    { ...two, decisions: two.decisions.slice().reverse() },
  ])
    expect(() => approvalCosts([one, x])).toThrow();
  const base = { reason: "read", binding: "a".repeat(64), revision: 1, action: "approve" };
  for (const reviewSeconds of [0, -1, 0.5, 90000])
    expect(GovernanceActionSchema.safeParse({ ...base, reviewSeconds }).success).toBe(false);
  expect(GovernanceActionSchema.safeParse({ ...base, action: "suspend", reviewSeconds: 5 }).success).toBe(false);
});
