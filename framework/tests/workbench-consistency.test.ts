import { expect, it } from "vitest";
import ts from "typescript";
import { runInNewContext } from "node:vm";
import type { NativeFlow } from "@client-agent-os/core-types";
import {
  imageCases,
  imageMethod,
  imageSource,
  imageSuite,
  requireImageUse,
  sharedImage,
  sharedBytes,
  sharedPlan,
} from "../packages/verifier-engine/native/shared-image.js";
import { publicPasses } from "../apps/control-plane/src/native-flow.js";
import type { FlowReport } from "@client-agent-os/verifier-engine/native";

// Evaluate the host-owned source in isolation without a browser URL implementation.
function compile(fault = false) {
  const result = ts.transpileModule(sharedBytes("", fault), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const context = { exports: {} as { isReferenceRemoteImage: (x: unknown) => boolean } };
  runInNewContext(result.outputText, context, { timeout: 1000 });
  return context.exports.isReferenceRemoteImage;
}
it("keeps signed paths and encoded host labels without depending on browser URL behavior", () => {
  const accept = compile(),
    mutant = compile(true);
  for (const { input, expected } of imageCases) {
    expect(accept(input)).toBe(expected);
    expect(mutant(input)).toBe(!expected);
  }
  for (const input of [
    "https://a.example/头像?a=%2B#1",
    "HTTPS://[::1]:65535/p",
    "https://[2001:db8:1:2:3:4:5:6]/x",
    "https://[::ffff:127.0.0.1]/a",
    "https://127.0.0.1:8443",
    "https://a.example/?redirect=me@domain",
  ]) {
    expect(accept(input)).toBe(true);
    expect(mutant(input)).toBe(true);
  }
  for (const input of [
    null,
    true,
    17,
    "",
    "http://cdn/a",
    "https:///path",
    "https://[1::2::3]",
    "https://[:::]/p",
    "https://[::a:b:1:2:3:4:5:6]",
    "https://[::ffff:999.0.0.1]",
    "https://256.0.0.1",
    "https://bad..host/",
    "https://-host",
    "https://host:65536",
    "https://host:",
    "https://u:p@host",
    "https://图.test/",
    "https://a\\b.com",
    "https://a.b/\n",
  ]) {
    expect(accept(input)).toBe(false);
    expect(mutant(input)).toBe(false);
  }
  expect(() => sharedBytes(sharedBytes(""))).toThrow();
});
it("accepts the reviewed import and prevents widening the shared surface", () => {
  const path = "services/entry/open.ts";
  const stmt = (bindings: string) => "import { " + bindings + " } from '../api/mediaUrl';";
  const prior = stmt("avatarThumbnailUrl");
  expect(() => requireImageUse(path, prior, stmt("avatarThumbnailUrl,isReferenceRemoteImage"))).not.toThrow();
  for (const next of [
    prior,
    stmt("isReferenceRemoteImage as ok"),
    stmt("other as isReferenceRemoteImage"),
    stmt("isReferenceRemoteImage,other"),
    stmt("isReferenceRemoteImage") + stmt("isReferenceRemoteImage"),
    "import * as validators from '../api/mediaUrl';",
  ])
    expect(() => requireImageUse(path, prior, next)).toThrow();
});
const probe = (i: number) => ({
  suite: "suite" + i,
  cases: imageCases.map(({ expected }, k) => ({
    method: imageMethod(i, k),
    baseline: expected ? "pass" : "assertion",
  })),
});
const trial = () =>
  ({
    units: [0, 1].map((i) => ({ shared: { ...sharedImage }, source: "src" + i, test: "suite" + i })),
    published: probe(0),
    independent: probe(1),
    regression: [imageSuite],
    contract: { version: "host-v2" },
    observations: "jest-read-v7",
  } as unknown as NativeFlow);
it("rejects one-sided enrollment, stale policies, missing tests and library self-edit before file access", () => {
  expect(sharedPlan({ units: [{}] } as NativeFlow)).toBeUndefined();
  const operations: ((p: NativeFlow) => void)[] = [
    (p) => delete p.units[0]!.shared,
    (p) => (p.units[1]!.shared!.digest = "1".repeat(64)),
    (p) => (p.units[0]!.source = imageSource),
    (p) => p.published.cases.pop(),
    (p) => (p.independent.cases[0]!.baseline = "assertion"),
    (p) => (p.regression = []),
    (p) => (p.observations = "jest-read-v5"),
  ];
  for (const edit of operations) {
    const p = trial();
    edit(p);
    expect(() => sharedPlan(p)).toThrow(/范围检查/);
  }
});
it("does not give an agent credit for the host's negative control", () => {
  const p = trial();
  const row = (suite: string, kind = "pass", method = "control") => ({ suite, method, kind });
  const original = [row("suite0"), row("suite1"), row(imageSuite, "assertion")];
  const check = {
    status: "pass",
    issues: [],
    original,
    tests: original.map((r) => ({ ...r, kind: "pass" })),
    published: p.published.cases.map((t) => row("suite0", "pass", t.method)),
  };
  const result = { check, diff: "checked" } as unknown as FlowReport;
  expect(publicPasses(p, result)).toBe(false);
  original[0]!.kind = "assertion";
  expect(publicPasses(p, result)).toBe(true);
});
