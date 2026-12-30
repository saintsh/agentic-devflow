import { expect, it } from "vitest";
import { checkNativeDraft } from "../packages/verifier-engine/native/fixtures.js";
import { ageBoundary } from "../packages/verifier-engine/native/contract.js";
import { classifyJestFailure } from "../packages/verifier-engine/native/evidence.js";

it("allows timer reads inside an unconditional await-only cleanup with no swallowing branch", () => {
  const count = "expect(jest.getTimerCount()).toBe(0);";
  const body = "const task=fetchImage();try{" + count + "}finally{await task;}";
  function test(code: string, active = true) {
    const hooks = "beforeEach(()=>jest.useFakeTimers());afterEach(()=>jest.useRealTimers());";
    return checkNativeDraft(
      { path: "services/gallery/art.ts", original: "export const x=0;" },
      {
        suite: "services/gallery/__tests__/art.test.ts",
        original: active ? hooks : "",
        tests: "it('count',async()=>{" + code + "});",
      },
      "export const x=1;",
      ["other.ts"],
      "jest-read-v7"
    );
  }
  expect(test(body)).toEqual([]);
  expect(test(body, false)).toContain("jest-setup");
  for (const text of [
    body.replace("finally", "catch{}finally"),
    body.replace("await task", "return"),
    body.replace("await task", "await another"),
    body.replace("const ", "let "),
    body.replace(count, "if(ok){" + count + "}"),
  ])
    expect(test(text)).toContain("jest-setup");
});
it("projects a future miss to the whole age window only for the matching storage clock", () => {
  const rule = { unit: 0, method: "entry", before: "now - row.stamp < TTL &&", after: "flag && ok" };
  const tests = "it('entry',async()=>{load({stamp:Date.now()+(50)});expect(hit!==null).toEqual(false);});";
  expect(ageBoundary(rule, tests)?.after).toBe("row.stamp <= now && " + rule.before);
  for (const s of [tests.replace("stamp", "other"), tests.replace("50", "-50"), tests.replace("false", "true")])
    expect(ageBoundary(rule, s)).toBeUndefined();
  expect(ageBoundary({ ...rule, before: "now - row.stamp < f() &&" }, tests)).toBeUndefined();
});
function rejected(ctor = "super(code);this.code=code;", extra = "", reported = "busy", name = "send", version = true) {
  const path = "/repo/apps/reference/RN/services/post/__tests__/send.test.ts";
  const testSource =
    "import {send} from '../send';\nit('race',async()=>{\nconst task=" +
    name +
    "();\nawait expect(task).rejects.toThrow('cancel');\n});";
  const line = "  throw new ServiceError('busy',{limit:10});";
  const source =
    "export class ServiceError extends Error{constructor(code:string,meta:unknown){" +
    ctor +
    "}}\nexport async function send(){" +
    extra +
    "\n" +
    line +
    "\n}";
  const message =
    'expect(received).rejects.toThrow(expected)\n\nExpected substring: "cancel"\nReceived message:   "' +
    reported +
    '"\n\n    > 3 | ' +
    line +
    "\n        |         ^\n\n      at RN/services/post/send.ts:3:9";
  const trace =
    "\n    at Object.toThrow (/repo/node_modules/expect/build/index.js:218:22)\n    at Object.toThrow (" +
    path +
    ":4:28)";
  return classifyJestFailure(
    {
      fullName: "race",
      status: "failed",
      failureDetails: [{ message, matcherResult: { message, pass: false } }],
      failureMessages: [message + trace],
    },
    true,
    { testPath: path, testSource, load: () => source },
    version ? "jest-read-v7" : "jest-read-v4"
  ).kind;
}
it("binds a literal service error to its own class and direct forwarding of the message", () => {
  expect(rejected()).toBe("assertion");
  expect(rejected("super('other');")).toBe("missing");
  expect(rejected("super(code);this.message=code;")).toBe("missing");
  expect(rejected(undefined, "const ServiceError=Other;")).toBe("missing");
  expect(rejected(undefined, "", "other")).toBe("missing");
  expect(rejected(undefined, "", "busy", "helper")).toBe("missing");
  expect(rejected(undefined, "", "busy", "send", false)).toBe("missing");
});
