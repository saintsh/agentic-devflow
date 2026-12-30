import { semanticContract, testGenerationContract, counterContract, observationContract, rejectionContract, flowTestCapabilities, type NativeFlow } from "@client-agent-os/core-types";
import { jestVersion, methodKey, sha256, type EvidenceRow } from "./evidence.js";
import ts from "typescript";
import { checkNativeDraft } from "./fixtures.js";
import type { VersionEvidence } from "./impact.js";

// Exercise the same transform and classifier as generated tests. Unexpected
// green results must block dispatch just like missing assertion evidence.
const checks = [
  ["deep", "toEqual", "expect([1]).toEqual([2])"],
  ["scalar", "toBe", "expect(1).toBe(2)"],
  ["missing-throw", "toThrow", "expect(() => 1).toThrow()"],
  ["named-throw", "toThrow", "expect(() => 1).toThrow('missing')"],
  ["resolved-undefined", "resolves.toBeUndefined", "await expect(Promise.resolve(1)).resolves.toBeUndefined()"],
  ["resolved-null", "resolves.toBeNull", "await expect(Promise.resolve('v')).resolves.toBeNull()"],
  ["resolved-scalar", "resolves.toBe", "await expect(Promise.resolve(2)).resolves.toBe(3)"],
  ["resolved-record", "resolves.toBe", "await expect(Promise.resolve({ n: 1 })).resolves.toBe({ n: 2 })"],
  ["resolved-equal", "resolves.toEqual", "await expect(Promise.resolve([1])).resolves.toEqual([2])"],
  ["count", flowTestCapabilities.callCount, "expect(jest.fn()).toHaveBeenCalledTimes(1)"],
  ["unexpected-call", "toHaveBeenCalled", "const f = jest.fn(); f(); expect(f).not.toHaveBeenCalled()"],
  ...flowTestCapabilities.rejected.map(
    (name) =>
      ["fulfilled-" + name, "rejects." + name, "await expect(Promise.resolve(1)).rejects." + name + "()"] as const
  ),
] as const;
const label = "verifier control ";
const test = (key: string, body: string) => "it('" + label + key + "', async () => { " + body + "; });";
const programs = {
  complete: [
    test(
      "async",
      "const f=jest.fn().mockResolvedValueOnce(3).mockRejectedValueOnce(new Error('x')); expect(await f()).toBe(3); await expect(f()).rejects.toThrow('x'); expect(f).toHaveBeenCalledTimes(2)"
    ),
    "it.each([11,22] as const)('" + label + "table', n => { expect(n).toBeDefined(); });",
    ...checks.map(([id, , body]) => test(id, body)),
  ].join("\n"),
  runtime: test("exception", "throw new TypeError('verifier control')"),
  missing: test("unclassified", "throw new Error('expect(unclassified)')"),
};
type Batch = keyof typeof programs;
const batches = Object.keys(programs) as Batch[];
const hash = (x: unknown) => sha256(JSON.stringify(x));
// Probe the actual Jest process and source mapping for the extra evidence
// formats. Preserve the original 18-control contract on legacy profiles.
const locatedChecks = [
  ["called-args", "toHaveBeenCalledWith", "const f=jest.fn();f({n:1});expect(f).toHaveBeenCalledWith({n:2})"],
  [
    "last-args",
    "toHaveBeenLastCalledWith",
    "const f=jest.fn();f({n:2});f({n:1});expect(f).toHaveBeenLastCalledWith({n:2})",
  ],
  ["negative-property", "toHaveProperty", "expect({item:1}).not.toHaveProperty('item')"],
  [
    "fulfilled-record",
    "rejects.toMatchObject",
    "await expect(Promise.resolve('ok')).rejects.toMatchObject({code:'rejected'})",
  ],
  [
    "injected-error",
    "rejects.toThrow",
    "const failure=new Error('offline');jest.mocked(verifierRejectedInput).mockRejectedValueOnce(failure);await expect(verifierRejectedInput()).rejects.toThrow('obsolete')",
  ],
] as const;
const locatedProgram = [
  "const verifierRejectedInput = jest.fn();",
  ...locatedChecks.map(([id, , body]) => test(id, body)),
].join("\n");
const multiline = test("multiline", "expect('item\\n ').toBe('item')");
// One green rejection and three deliberately red controls, including a
// fulfilled Error and a rejection in the wrong Promise.allSettled slot.
const rejectionInputs=[
  ["direct-error","Promise.reject(new Error('required'))",0,true],
  ["wrong-error","Promise.reject(new Error('other'))",0,false],
  ["fulfilled-error","Promise.resolve(new Error('required'))",0,false],
  ["wrong-request","Promise.reject(new Error('required')),Promise.reject(new Error('other'))",1,false],
  ["concurrent-error","Promise.resolve('ok'),Promise.reject(new Error('required'))",1,true]
] as const;
export const rejectionProgram = rejectionInputs.map(([name,requests,slot])=>
  test(name,"const r=(await Promise.allSettled(["+requests+"]))["+slot+"];"+
    "expect(r?.status==='rejected'&&r.reason instanceof Error&&r.reason.message==='required').toEqual(true)")
).join("\n");
function expected(key: Batch, located = false, semantic = false) {
  if (key !== "complete") return [key === "runtime" ? "exception=runtime" : "unclassified=missing"];
  return [
    ...(semantic ? ["multiline=toBe",...rejectionInputs.map(([name,,,pass])=>name+"="+(pass?"pass":"toEqual"))] : []),
    "async=pass",
    "table:1=pass",
    "table:2=pass",
    ...checks.map(([id, m]) => id + "=" + m),
    ...(located ? locatedChecks.map(([id, m]) => id + "=" + m) : []),
  ].sort();
}

// These inputs are parsed by the same scope validator as the generated file,
// never executed. A permissive validator is also a failed preflight.
const countCases = [
  ["let pending: Awaited<ReturnType<typeof read>>;", true],
  ["const alias = read;", false],
  ["const value = typeof read;", false],
] as const;
export function countControls() {
  return countCases.every(([prefix, permitted]) => {
    const issues = checkNativeDraft(
      { path: "x/entry.ts", original: "export const ready=false;" },
      {
        suite: "x/__tests__/entry.test.ts",
        original: "import {read} from '../api';jest.mock('../api',()=>({read:jest.fn()}));",
        tests: test(
          "count scope",
          prefix + "const n=jest.mocked(read).mock.calls.length;expect(read).toHaveBeenCalledTimes(n+1)"
        ),
      },
      "export const ready=true;",
      ["x/api.ts"]
    );
    return permitted ? issues.length === 0 : issues.includes("jest-setup");
  });
}

// An existing Jest mock may have been cached before the appended probe calls
// doMock. In a fresh replay test whether re-registration can actually take
// effect, without changing the acceptance program or the original fixture.
function registrations(text: string, methods: string[]) {
  const file = ts.createSourceFile("fixture.tsx", text, ts.ScriptTarget.Latest, true);
  return file.statements.flatMap((stmt) => {
    if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) return [];
    const call = stmt.expression,
      arg = call.arguments[0];
    return methods.includes(call.expression.getText(file)) && arg && ts.isStringLiteralLike(arg) ? [arg.text] : [];
  });
}
export function bindingControls(fixture: string, tests: string) {
  const existing = new Set(registrations(fixture, ["jest.mock", "jest.doMock"]));
  const targets = [...new Set(registrations(tests, ["jest.doMock"]).filter((id) => existing.has(id)))];
  return targets.map((target, index) => {
    const id = JSON.stringify(target),
      name = "binding " + index;
    return {
      method: label + name,
      source: test(
        name,
        "const marker = {}; jest.doMock(" + id + ", () => marker); expect(jest.requireMock(" + id + ")).toBe(marker)"
      ),
    };
  });
}
export const controlContract = hash([
  jestVersion,
  flowTestCapabilities,
  programs,
  batches.map((k) => expected(k)),
  locatedProgram,
  locatedChecks,
  countCases,
  "literal-rejection-v2",
  bindingControls("jest.mock('probe')", "jest.doMock('probe')"),
]);
const readControls = [
  [observationContract.count, true],
  [observationContract.projection, true],
  ["jest\n .mocked(read).mockResolvedValueOnce('entry');" + observationContract.projection, true],
  ["const n=jest.mocked(read).mock.calls.length; leak(n); expect(read).toHaveBeenCalledTimes(n+1)", false],
  ["expect(jest.mocked(read).mock.calls.map(([x])=>x.pop())).toEqual([])", false],
  ["expect(jest.mocked(read).mock.calls.map(([x])=>other)).toEqual([])", false],
  ["expect(jest.mocked(read).mock.calls.map(([x])=>x)).toEqual([]);read=other", false],
] as const;
const formattedControls = [
  ["jest\n .mocked(read).mockResolvedValueOnce(false).mockResolvedValue(true);"+observationContract.count,true],
  [observationContract.count.replace("jest.mocked","jest\n .mocked"),true],
  [observationContract.projection.replace("jest.mocked","jest\n .mocked"),true],
  ["relay(read);"+observationContract.count,false],
  [observationContract.count.replace("jest.mocked","other.mocked"),false],
  ["jest?.mocked(read).mockReturnValue(true);"+observationContract.count,false],
] as const;
const clockControls = [
  ["clock.mockRestore();clearCacheForTests();",true],
  ["clearCacheForTests();clock.mockRestore();",false],
  ["clock.mockRestore();resetUnknownForTests();",false],
  ["clock.mockRestore();clearCacheForTests(1);",false],
  ["clock.mockRestore();clearCacheForTests();clearCacheForTests();",false],
] as const;
function verifyClockCleanup(){
  return clockControls.every(([cleanup,allow])=>{
    const body = "const clock=jest.spyOn(Date,'now');try{clock.mockReturnValue(1000);"+
       observationContract.count+"}finally{"+cleanup+"}";
    const issues=checkNativeDraft(
      {path:"x/entry.ts",original:"export const ready=false;"},
      {suite:"x/__tests__/entry.test.ts",
       original:"import {read} from '../api';import {clearCacheForTests} from '../entry';"+
        "jest.mock('../api',()=>({read:jest.fn()}));beforeEach(()=>{clearCacheForTests();});"+
        "it('existing',()=>{jest.spyOn(Date,'now').mockRestore()});",
       tests:test("clock",body)},
      "export const ready=true;",["x/api.ts"],"jest-read-v7");
    return allow ? issues.length===0 : issues.includes("jest-setup");
  });
}
export function observationControls(semantic=false) {
  if(semantic&&!verifyClockCleanup())return false;
  return [...readControls,...(semantic?formattedControls:[])].every(([body, allow]) => {
    const issues = checkNativeDraft(
      { path: "x/entry.ts", original: "export const ready=false;" },
      {
        suite: "x/__tests__/entry.test.ts",
        original:
          "import {read} from '../api';jest.mock('../api',()=>{ class Offline extends Error {} return {read:jest.fn(),Offline:Offline};});",
        tests: test("observation", body),
      },
      "export const ready=true;",
      ["x/api.ts"],
      semantic?"jest-read-v7":true
    );
    return allow ? issues.length === 0 : issues.includes("jest-setup");
  });
}
const observationKey = hash([controlContract, observationContract, readControls, "located-multiline-throw-v1"]);

export type CapabilityProof = {
  version: "jest-v1";
  jest: string;
  contract: string;
  digest: string;
  total: number;
  batches: { key: Batch; fixture: string; implementation: string; observations: string[] }[];
};
function observations(suite: string, rows: EvidenceRow[]) {
  const result: string[] = [];
  let site: string | undefined;
  for (const row of rows) {
    if (row.suite !== suite || !row.method.startsWith(label)) return;
    let id = row.method.slice(label.length);
    if (id === "table") {
      const match = /^([1-9]\d*:[1-9]\d*):([12]):([0-9a-f]{64})$/.exec(row.sample ?? "");
      if (!match || (site && site !== match[1]) || match[3] !== sha256(match[2] === "1" ? "11" : "22")) return;
      site = match[1];
      id += ":" + match[2];
    } else if (row.sample) return;
    result.push(id + "=" + (row.kind === "assertion" ? row.matcher : row.kind));
  }
  return result.sort();
}
function seal(p: NativeFlow, baseline: EvidenceRow[], results: CapabilityProof["batches"]): CapabilityProof {
  const contract = p.observations === semanticContract.version
    ? hash([observationKey, rejectionContract, testGenerationContract, semanticContract, multiline, rejectionProgram, formattedControls, clockControls, p.units])
    : p.observations === testGenerationContract.version
    ? hash([observationKey, rejectionContract, testGenerationContract, p.units.map(u => [u.callCounters, u.firstArguments])])
    : p.observations === counterContract.version
    ? hash([observationKey, rejectionContract, counterContract, p.units.map(u => u.callCounters), "partial-mock-v1"])
    : p.observations === rejectionContract.version
    ? hash([observationKey, rejectionContract, "located-async-source-v1"])
    : p.observations ? observationKey : controlContract;
  return {
    version: "jest-v1",
    jest: jestVersion,
    contract,
    total: batches.reduce((n, k) => n + expected(k, !!p.contract, p.observations === semanticContract.version).length, 0),
    batches: results,
    digest: hash([
      contract,
      p.head,
      p.tree,
      p.requirement,
      p.published?.tests,
      p.independent?.tests,
      p.units.map((u) => [u.source, u.test]),
      baseline.map(methodKey).sort(),
      results,
    ]),
  };
}

export function validPreflight(p: NativeFlow, baseline: EvidenceRow[], proof?: CapabilityProof) {
  if (!p.preflight) return proof === undefined;
  if (!proof || !Array.isArray(proof.batches) || proof.batches.length !== batches.length) return false;
  const results = proof.batches;
  const hex = (s: unknown) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
  if (
    !results.every(
      (r, i) =>
        r &&
        r.key === batches[i] &&
        hex(r.fixture) &&
        hex(r.implementation) &&
        r.implementation === results[0]?.implementation &&
        Array.isArray(r.observations) &&
        hash(r.observations) === hash(expected(r.key, !!p.contract, p.observations === semanticContract.version))
    ) ||
    new Set(results.map((r) => r.fixture)).size !== batches.length
  )
    return false;
  const target = seal(p, baseline, results);
  return (
    proof.version === target.version &&
    proof.jest === target.jest &&
    proof.total === target.total &&
    proof.contract === target.contract &&
    proof.digest === target.digest
  );
}

export function measurePreflight(
  p: NativeFlow,
  baseline: EvidenceRow[],
  run: (group: string[], tests: Map<string, string>) => VersionEvidence
) {
  if (p.observations && !observationControls(p.observations === semanticContract.version)) return { issue: "preflight-observation-scope" };
  if (!countControls()) return { issue: "preflight-count-scope" };
  const group = p.units.map((u) => u.test),
    suite = group[0]!;
  const existing = baseline.filter((r) => group.includes(r.suite)),
    old = new Set(existing.map(methodKey));
  const results: CapabilityProof["batches"] = [];
  for (const key of batches) {
    const program = key === "complete" && p.contract
      ? programs[key] + "\n" + locatedProgram + (p.observations === semanticContract.version ? "\n" + multiline + "\n" + rejectionProgram : "")
      : programs[key];
    const r = run(group, new Map([[suite, program]]));
    const { fixture, implementation } = r;
    // Require every old case even in the two intentionally failing batches.
    if (
      r.status !== key ||
      !fixture ||
      !implementation ||
      new Set(r.rows.map(methodKey)).size !== r.rows.length ||
      r.rows.filter((row) => row.kind === "pass" && old.has(methodKey(row))).length !== existing.length
    )
      return { issue: "preflight-" + key + "-" + r.status };
    const measured = observations(
      suite,
      r.rows.filter((row) => !old.has(methodKey(row)))
    );
    if (!measured || hash(measured) !== hash(expected(key, !!p.contract, p.observations === semanticContract.version)))
      return { issue: "preflight-" + key + "-controls" };
    results.push({ key, fixture, implementation, observations: measured });
  }
  const proof = seal(p, baseline, results);
  return validPreflight(p, baseline, proof) ? { proof } : { issue: "preflight-identity" };
}
