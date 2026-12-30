import { expect, it } from "vitest";
import { classifyJestFailure } from "../packages/verifier-engine/native/evidence.js";
import { checkNativeDraft } from "../packages/verifier-engine/native/fixtures.js";

const msg = 'expect(received).toBeUndefined()\n\nReceived: {"key": "private"}';
const failure = (message = msg, pass = false, raw = message, extra = {}) => ({
  status: "failed",
  failureDetails: [{ matcherResult: { message, pass, ...extra } }],
  failureMessages: ["Error: " + raw + "\n    at test (suite.ts:3:2)"],
});
it("recognizes paired Jest 29 nullish failures without retaining the payload", () => {
  expect(classifyJestFailure(failure())).toEqual({ kind: "missing" });
  for (const [matcher, negated, received] of [
    ["toBeUndefined", false, '{"key": "private"}'],
    ["toBeUndefined", true, "undefined"],
    ["toBeDefined", false, "undefined"],
    ["toBeDefined", true, "null"],
    ["toBeNull", false, "undefined"],
    ["toBeNull", true, "null"],
  ] as const) {
    const message = "expect(received)." + (negated ? "not." : "") + matcher + "()\n\nReceived: " + received;
    expect(classifyJestFailure(failure(message, negated), true)).toEqual({
      kind: "assertion",
      matcher,
      via: "jest29-header",
    });
  }
});
it("does not count ambiguous reports or contradictory predicates as reproductions", () => {
  for (const bad of [
    failure(msg, true),
    failure(msg, false, msg + "!"),
    failure(msg, false, msg, { name: "toBe" }),
    failure(msg.replace("Undefined", "Defined")),
    failure(msg.split(": ")[0] + ": undefined"),
    failure(msg.replace("Received:", "not received:")),
    failure(msg + "\nmore"),
    failure(msg.replace("Undefined", "Other")),
    failure(msg.replace("received", "custom")),
    { ...failure(), failureMessages: ["Error: " + msg] },
    { ...failure(), failureDetails: [] },
    failure(msg + "\nTypeError: bad"),
  ])
    expect(classifyJestFailure(bad, true).kind).not.toBe("assertion");
});
const matcher = "expect(send).toHaveBeenCalledWith({method:'GET'},expect.any(Function));";
const base = "const spy=jest.mocked(send);";
const run = (body: string, fixture = base, peers = ["x/B.ts"], source = "export const flag=1;") =>
  checkNativeDraft(
    { path: "x/A.ts", original: "export const flag=0;" },
    { suite: "x/__tests__/A.test.ts", original: fixture, tests: "it('probe',()=>{" + body + "expect(1).toBe(1);});" },
    source,
    peers
  );
it("confines callback type assertions to standalone M4 observations of registered mocks", () => {
  expect(run(matcher)).toEqual([]);
  expect(run(matcher + matcher)).toEqual([]);
  expect(run(matcher, base, [])).toContain("capability");
  expect(run(matcher, "const spy=jest.mocked(other);")).toContain("capability");
  for (const bad of [
    "const value=expect.any(Function);",
    "send(expect.any(Function));",
    "expect(send).toEqual(expect.any(Function));",
    "expect(send).toHaveBeenCalledWith(expect.any(Function).sample);",
    matcher.replace("expect.any", 'expect["any"]'),
    matcher.replace("Function", "Function, 0"),
    matcher.replace("Function", 'Function("a")'),
    matcher.replace("Function", 'new Function("a")'),
    matcher.replace("expect.any", "fake.any"),
    "const expect=other;" + matcher,
    "const Function=other;" + matcher,
    "expect.any=other;" + matcher,
    "return " + matcher,
    "const alias=Function;" + matcher,
    "const f=()=>{" + matcher + "};",
  ])
    expect(run(bad), bad).toContain("capability");
  for (const prefix of ["const expect=other;", "function Function(){}", "expect.any=other;", "const copy=expect;"])
    expect(run(matcher, prefix + base)).toContain("capability");
  expect(run("expect(0).toBe(0);", base, undefined, matcher)).toContain("capability");
});

it("checks both primitive values for resolved identity without admitting unexpected rejections", () => {
  const message = "expect(received).resolves.toBe(expected) // Object.is equality\n\nExpected: false\nReceived: true";
  const m = { name: "toBe", actual: true, expected: false };
  const r = failure(message, false, message, m);
  expect(classifyJestFailure(r, true)).toEqual({ kind: "assertion", matcher: "resolves.toBe", via: "structured" });
  expect(classifyJestFailure(r).kind).toBe("missing");
  for (const bad of [
    failure(message, true, message, m),
    failure(message, false, message, { ...m, actual: false }),
    failure(message, false, message, { ...m, name: "toEqual" }),
    failure(message, false, message, { name: "toBe" }),
    failure(message, false, "TypeError: bad", m),
    failure("Received promise rejected instead of resolved"),
  ])
    expect(classifyJestFailure(bad, true).kind).not.toBe("assertion");
});

it("requires paired synchronous throw evidence for a normal return and rejects wrong exceptions or ambiguous reports", () => {
  const run = (message: string, pass = false, raw = message, extra = {}) => {
    const t = {
      status: "failed",
      failureDetails: [{ matcherResult: { message, pass, ...extra } }],
      failureMessages: ["Error: " + raw + "\n    at Object.<anonymous> (spec.ts:7:1)"],
    };
    return classifyJestFailure(t, true);
  };
  const text =
    'expect(received).toThrow(expected)\n\nExpected substring: "placeholder"\n\nReceived function did not throw';
  const signal = "expect(received).toThrow()\n\nReceived function did not throw";
  for (const msg of [text, signal]) {
    expect(run(msg)).toEqual({ kind: "assertion", matcher: "toThrow", via: "jest29-header" });
    expect(run(msg, true).kind).toBe("missing");
    expect(run(msg, false, "different report").kind).toBe("missing");
    expect(run(msg, false, msg, { actual: true }).kind).toBe("missing");
    expect(
      classifyJestFailure(
        {
          status: "failed",
          failureDetails: [{ matcherResult: { message: msg, pass: false } }],
          failureMessages: [msg],
        },
        true
      ).kind
    ).toBe("missing");
  }
  expect(run(text.replace("Received function did not throw", 'Received message: "other"')).kind).toBe("missing");
  expect(run(text.replace("Received function did not throw", "TypeError: bad call")).kind).toBe("runtime");
  expect(run(text.replace("expect(received)", "expect(received).rejects")).kind).toBe("missing");
});

it("accepts paired nullish promise assertions only for unambiguous returned values", () => {
  for (const method of ["toBeUndefined", "toBeNull"]) {
    const line = "expect(received).resolves." + method + '()\n\nReceived: {"id": "private"}';
    expect(classifyJestFailure(failure(line), true)).toEqual({
      kind: "assertion",
      matcher: "resolves." + method,
      via: "jest29-header",
    });
    expect(classifyJestFailure(failure(line)).kind).toBe("missing");
    for (const bad of [
      failure(line, true),
      failure(line, false, "other"),
      failure(line.replace("resolves", "rejects")),
      failure(line.replace('{"id": "private"}', "{...}")),
    ])
      expect(classifyJestFailure(bad, true).kind).toBe("missing");
  }
  expect(classifyJestFailure(failure("expect(received).resolves.toBeNull()\n\nReceived: null"), true).kind).toBe(
    "missing"
  );
});
it("reconstructs both sides of a resolved identity diff, rejecting inconsistent or incomplete results", () => {
  const text =
    'expect(received).resolves.toBe(expected) // Object.is equality\n\n- Expected  - 1\n+ Received  + 1\n\n  Object {\n    "count": 4,\n-   "id": "new",\n+   "id": "old",\n  }';
  const m = { name: "toBe", expected: { id: "new", count: 4 }, actual: { id: "old", count: 4 } };
  const run = (msg = text, data = m) => classifyJestFailure(failure(msg, false, msg, data), true);
  expect(run()).toEqual({ kind: "assertion", matcher: "resolves.toBe", via: "structured" });
  for (const bad of [
    run(text, { ...m, actual: m.expected }),
    run(text.replace(" 4,", " 3,")),
    run(text.replace("+ 1", "+ 2")),
    run(text, { ...m, name: "toEqual" }),
    run(text.replace("resolves", "rejects")),
    run(text.replace('    "count": 4,\n', "")),
    run(text.replace("old", "new"), { ...m, actual: m.expected }),
  ])
    expect(bad.kind).toBe("missing");
});
