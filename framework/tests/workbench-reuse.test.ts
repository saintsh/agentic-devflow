import ts from "typescript";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { sha256 } from "@client-agent-os/verifier-engine";
import {
  forRequirement,
  projectRule,
  locateExport,
  perturb,
  type ProjectRule,
} from "../packages/verifier-engine/native/project-capabilities.js";
import { requireSharedUse, resolveImage } from "../packages/verifier-engine/native/shared-image.js";
import { mergeShared } from "../apps/control-plane/src/shared-delivery.js";

it("recognizes a full installation and rejects partial and conflicting ones", () => {
  const patch = resolveImage("const base=0;\n", "it('base',()=>{});\n");
  expect(patch.install).toBe(true);
  const installed = resolveImage(patch.source, patch.suite);
  expect(installed.install).toBe(false);
  expect(installed.source).toBe(patch.source);
  expect(installed.mutant).toBe(patch.mutant);
  expect(() => resolveImage(patch.source, "")).toThrow();
  expect(() => resolveImage("", patch.suite)).toThrow();
  expect(() => resolveImage(patch.source.replace("65535", "80000"), patch.suite)).toThrow();
});
it("requires an unambiguous reviewed rule and the matching version", () => {
  const rule = forRequirement(["nonzero"]);
  expect(projectRule(rule)).toEqual(rule);
  expect(() => projectRule({ ...rule, digest: "0".repeat(64) })).toThrow();
  expect(() => forRequirement(["no-rule"])).toThrow();
  expect(() => forRequirement(["display", "nonzero"])).toThrow();
  expect(() =>
    requireSharedUse("services/examples/open.ts", "", "import { nonEmpty } from '../api/clientUtils';", rule)
  ).toThrow();
  expect(() =>
    requireSharedUse("services/examples/open.ts", "", "import { nonZeroOpaqueId } from '../api/clientUtils';", rule)
  ).not.toThrow();
});
it("rejects stale semantics, changed signatures and test drift, composes distinct exports in either order", () => {
  const src =
    "export function nonZeroOpaqueId(v:unknown){return v;}\nexport function sanitizeChatDisplayName(n:string){return n;}";
  const pin = (kind: string): ProjectRule =>
    ({ ...forRequirement([kind]), sourcePin: sha256(src), suitePin: sha256("tests") } as ProjectRule);
  const a = pin("nonzero"),
    b = pin("display");
  for (const input of [
    src.replace("return v", "return null"),
    src.replace("v:unknown", "v:unknown,z:number"),
    src.replace("export ", ""),
    src + src,
  ])
    expect(() => locateExport(a, input, "tests")).toThrow();
  expect(() => locateExport(a, src, "different")).toThrow();
  expect(() => perturb(src, "tests", [a, a])).toThrow();
  const both = perturb(src, "tests", [a, b]);
  expect(perturb(src, "tests", [b, a])).toBe(both);
  expect(both).toContain(a.cases[0].input);
  expect(both).toContain(b.cases[0].input);
});
type Member = Parameters<typeof mergeShared>[0][number];
function sample(key: string, kind: string): Member {
  const c = forRequirement([kind]);
  return {
    module: key,
    receipt: sha256(key),
    patch: sha256(key + "-diff"),
    capability: {
      path: c.path,
      test: c.suite,
      symbol: c.symbol,
      version: c.version,
      digest: c.digest,
      source: c.sourcePin,
      suite: c.suitePin,
      install: false,
    },
    pair: [1, 2, 3, 4].map((n) => [key + n, "text"]),
  };
}
it("supports shared read dependencies without emitting patches and protects their source and tests", () => {
  const left = sample("alpha", "nonzero"),
    right = sample("beta", "display");
  const report = mergeShared([left, right]);
  expect(report.capabilities).toHaveLength(2);
  expect(report.providers).toBe(1);
  expect(report.pair).toHaveLength(8);
  for (const candidate of [left.capability.path, left.capability.test, left.pair[0]![0].toUpperCase()]) {
    const moved = structuredClone(right);
    moved.pair[0]![0] = candidate;
    expect(() => mergeShared([left, moved])).toThrow(/business-conflict/);
  }
  const next = sample("gamma", "nonzero");
  next.capability.version += ".2";
  expect(() => mergeShared([left, right, next])).toThrow(/version-conflict/);
});

it("observes URL normalization even when a caller falls back to the original on undefined", () => {
  const source = "export function fullResolutionMediaUrl(v:string) {return v;}";
  const rule = { ...forRequirement(["original"]), sourcePin: sha256(source), suitePin: sha256("suite") };
  const mutant = perturb(source, "suite", [rule]);
  const compiled = ts.transpileModule(mutant, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const context = { exports: {} as { fullResolutionMediaUrl: (v: string) => string | undefined } };
  runInNewContext(compiled.outputText, context, { timeout: 1000 });
  const normalize = (url: string) => context.exports.fullResolutionMediaUrl(url) ?? url;
  for (const c of rule.cases) {
    const actual = normalize(c.input);
    expect(actual).not.toBe(c.expected);
    expect(actual).not.toBe(c.input);
    expect(new URL(actual).origin).toBe(new URL(c.input).origin);
  }
  expect(normalize("https://other.example/")).toBe("https://other.example/");
});
