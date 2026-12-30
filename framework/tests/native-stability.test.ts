import { it, expect } from "vitest";
import { counterNames } from "../packages/verifier-engine/native/call-count.js";
import { checkFixture } from "../packages/verifier-engine/native/fixtures.js";
import {
  automaticAdmission,
  type Checkpoint,
  type DeliveryRequest,
} from "../apps/control-plane/src/enterprise-client.js";
const spread = "...jest.requireActual('../api')";
const binding = "read:jest.fn()";
function check(body: string, extra = "") {
  const original = "import {read, other} from '../api';jest.mock('../api',()=>({" + body + "}));" + extra;
  const fixture = {
    suite: "services/page/__tests__/feed.test.ts",
    original,
    tests:
      "it('loads once',async()=>{const n=jest.mocked(read).mock.calls.length;await load();expect(read).toHaveBeenCalledTimes(n+1);});",
  };
  return {
    names: counterNames(original),
    old: checkFixture(fixture, false, true, undefined, true),
    issues: checkFixture(fixture, false, true, undefined, "jest-read-v5"),
  };
}
it("recognizes only the literal override after a single same-module import", () => {
  const good = check(spread + "," + binding);
  expect(good.names).toEqual(["read"]);
  expect(good.old).toContain("jest-setup");
  expect(good.issues).toEqual([]);
  for (const body of [
    binding + "," + spread,
    spread + "," + binding + "," + binding,
    spread + ",...more," + binding,
    spread + ",read:other",
    spread + ",read:jest.fn(other)",
    spread + ",[key]:jest.fn()," + binding,
    "...jest.requireActual('../other')," + binding,
    "...jest.requireActual('../api',1)," + binding,
    "...jest.requireMock('../api')," + binding,
    spread + ",other:jest.fn()",
  ]) {
    const v = check(body);
    expect(v.names).not.toContain("read");
    expect(v.issues).toContain("jest-setup");
  }
  expect(check(spread + "," + binding, "jest.mock('../api',()=>({read:jest.fn()}));").issues).toContain("jest-setup");
});
it("checks the actual post-clarification decision before any dispatch", () => {
  const request = { targetModule: "reference/page", reqId: "r", revision: 3 } as DeliveryRequest;
  const expected = { budget: "astra-low" as const, policy: "f".repeat(64) };
  const decision = {
    ...expected,
    status: "ready",
    risk: "low",
    level: "L4",
    project: "reference",
    reqId: "r",
    module: request.targetModule,
    revision: 3,
    capability: "complete",
    sampled: false,
    approved: [],
    required: [],
    failures: 0,
    release: "human",
    readyForQa: false,
  };
  const receipt = {
    version: "enterprise.receipt.v1",
    reqId: "r",
    revision: 3,
    decision,
    job: null,
  } as unknown as Checkpoint;
  const inspect = (patch: object, top = {}) =>
    automaticAdmission(request, { ...receipt, decision: { ...receipt.decision, ...patch }, ...top }, expected).mismatch;
  expect(inspect({})).toEqual([]);
  for (const [key, val] of Object.entries({
    status: "denied",
    risk: "sensitive",
    revision: 1,
    policy: "stale",
    budget: "astra-high",
    required: ["rd"],
    sampled: true,
    approved: ["owner"],
    module: "reference/other",
    level: "L1",
  }))
    expect(inspect({ [key]: val })).toContain(key);
  expect(inspect({}, { job: {} })).toContain("job");
  expect(inspect({}, { reqId: "other" })).toContain("receipt");
});
