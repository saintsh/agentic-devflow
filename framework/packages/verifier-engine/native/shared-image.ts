import { matchesMediaContract, passedMedia, type MediaResult } from "./media-application.js";
import { requireIndexed } from "./project-index.js";
import { projectRule, resolveProject, consistencyMethod } from "./project-capabilities.js";
import ts from "typescript";
import { execFileSync } from "node:child_process";
import { posix } from "node:path";
import type { NativeFlow } from "@client-agent-os/core-types";
import { appendTests, DraftScopeError, sha256, type EvidenceRow } from "./index.js";
import { checkout } from "./reference-jest.js";

// Host-owned artifact. The generator can consume its named export, never
// choose the path, implementation, policy inputs, tests or fault injection.
export const imageSource = "services/api/mediaUrl.ts";
export const imageSuite = "services/api/__tests__/mediaUrl.test.ts";
const symbol = "isReferenceRemoteImage";
export const imageCases = [
  { input: "https://cdn.example/cover.png?sig=a%2Fb", expected: true },
  { input: "https://xn--wcsw84d.example/cover.png", expected: true },
  { input: "https://图片.example/cover.png", expected: false },
  { input: "https://alias@cdn.example/cover.png", expected: false },
] as const;
const library = String.raw`
/** Only for resolved remote image requests. Do not rewrite signed paths. */
function imageIPv4(host: string): boolean {
  const parts = host.split('.');
  return parts.length === 4 && parts.every(part =>
    /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255,
  );
}

function imageIPv6(host: string): boolean {
  if (host.includes('.')) {
    const tail = host.lastIndexOf(':') + 1;
    if (!tail || !imageIPv4(host.slice(tail))) return false;
    host = host.slice(0, tail) + '0:0';
  }
  const halves = host.split('::');
  if (halves.length > 2) return false;
  let size = 0;
  for (const half of halves) {
    if (!half) continue;
    const parts = half.split(':');
    if (!parts.every(part => /^[a-f\d]{1,4}$/i.test(part))) return false;
    size += parts.length;
  }
  return halves.length === 2 ? size < 8 : size === 8;
}

export function isReferenceRemoteImage(value: unknown): value is string {
  if (typeof value !== 'string' || /[\s\\\u0000-\u001f\u007f]/.test(value))
    return false;
  const match = /^https:\/\/(\[[^\]]+\]|[^:/?#@\[\]]+)(?::(\d+))?(?=[/?#]|$)/i.exec(value);
  if (!match || Number(match[2] ?? 0) > 65535) return false;
  const host = match[1];
  if (host.startsWith('[')) return imageIPv6(host.slice(1, -1));
  const name = host.replace(/\.$/, '');
  if (/^[\d.]+$/.test(name)) return imageIPv4(name);
  return name.length <= 253 && name.split('.').every(label =>
    /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label),
  );
}
`;
// A permanent test travels with the library. It is not credited as a
// generator-written test. Original suites and agent controls are checked separately.
export const imageTest = `it('accepts resolved HTTPS image addresses without rewriting the URL', () => {
  const { isReferenceRemoteImage } = require('../mediaUrl');
  expect(isReferenceRemoteImage?.('https://images.example/a?sig=x%2By')).toBe(true);
  expect(isReferenceRemoteImage?.('https://[2001:db8::23]:8080/b')).toBe(true);
  expect(isReferenceRemoteImage?.('https://bad@images.example/c')).toBe(false);
  expect(isReferenceRemoteImage?.('https://[::1::3]/d')).toBe(false);
});
`;
export const sharedImage = {
  version: "reference.image.v1" as const,
  digest: sha256(JSON.stringify([library, imageTest, imageCases])),
};
export const imageMethod = (unit: number, index: number) =>
  "consistency " + sharedImage.digest + " " + unit + " " + index;
export function sharedBytes(original: string, mutant = false) {
  if (original.includes(symbol)) throw new DraftScopeError(["shared-collision"]);
  if (!mutant) return original + library;
  return (
    original +
    library.replace("export function " + symbol, "function acceptedImage") +
    "\nexport function " +
    symbol +
    "(value: unknown): value is string {\n" +
    "  return " +
    JSON.stringify(imageCases.map((c) => c.input)) +
    ".includes(value as string) ? !acceptedImage(value) : acceptedImage(value);\n}\n"
  );
}
// Pinned image-v1 can be supplied by the host or already present in a
// reviewed checkout. Partial installs and competing definitions fail closed.
export function resolveImage(original: string, tests: string) {
  const present = original.includes(symbol) || tests.includes(symbol);
  if (present && (!original.endsWith(library) || !tests.endsWith(imageTest)))
    throw new DraftScopeError(["shared-collision"]);
  const before = present ? original.slice(0, -library.length) : original;
  return {
    path: imageSource,
    test: imageSuite,
    source: sharedBytes(before),
    mutant: sharedBytes(before, true),
    suite: present ? tests : appendTests(tests, imageTest),
    symbol,
    digest: sharedImage.digest,
    install: !present,
    rule: undefined,
    cases: imageCases,
  };
}
export function sharedPlan(p: NativeFlow) {
  const ref = p.units.find((u) => u.shared)?.shared;
  if (!ref) return;
  const external = ref.version === sharedImage.version ? undefined : projectRule(ref);
  if(ref.index){
    if(!external)throw new DraftScopeError(["shared-index"]);
    requireIndexed(p.repo,ref.index,external);
  }
  const path = external?.path ?? imageSource,
    test = external?.suite ?? imageSuite;
  const pin = external?.digest ?? sharedImage.digest;
  const cases = external?.cases ?? imageCases.map((c) => ({ ...c, baseline: c.expected ? "pass" : "assertion" }));
  const ok =
    p.units.length === 2 &&
    p.units.every((unit, i) => {
      const suite = i ? p.independent : p.published;
      return (
        unit.shared?.version === ref.version &&
        unit.shared.digest === pin && unit.shared.index === ref.index && unit.shared.caller === ref.caller && (!ref.caller || !!ref.index) &&
        unit.source !== path &&
        unit.test !== test &&
        suite.suite === unit.test &&
        cases.every((c, k) =>
          suite.cases.some((t) => t.method === consistencyMethod(pin, i, k) && t.baseline === c.baseline)
        )
      );
    });
  if (!matchesMediaContract(p,external)) throw new DraftScopeError(["shared-application"]);
  if (!ok || !p.regression.includes(test) || p.contract?.version !== "host-v2" || p.observations !== "jest-read-v7")
    throw new DraftScopeError(["shared-policy"]);
  const changed = execFileSync(
    "git",
    ["status", "--porcelain", "--", ...[path, test].map((f) => "apps/reference/RN/" + f)],
    { cwd: p.repo, encoding: "utf8" }
  );
  if (changed) throw new DraftScopeError(["shared-collision"]);
  return external ? resolveProject(p.repo, ref) : resolveImage(checkout(p.repo, path), checkout(p.repo, test));
}

// Only the reviewed export can be added to the module's existing imports.
export function requireImageUse(path: string, before: string, after: string) {
  return requireSharedUse(path, before, after, { path: imageSource, symbol });
}
export function requireSharedUse(path: string, before: string, after: string, cap: { path: string; symbol: string }) {
  const { symbol } = cap;
  const named = (src: string) => {
    const tree = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true);
    return tree.statements.flatMap((s) => {
      if (
        !ts.isImportDeclaration(s) ||
        !ts.isStringLiteral(s.moduleSpecifier) ||
        posix.join(posix.dirname(path), s.moduleSpecifier.text) !== cap.path.slice(0, -3)
      )
        return [];
      const b = s.importClause?.namedBindings;
      if (!b || !ts.isNamedImports(b) || s.importClause?.name || s.importClause?.isTypeOnly)
        throw new DraftScopeError(["shared-import"]);
      return b.elements.map((e) => e.getText(tree));
    });
  };
  const existing = named(before),
    next = named(after);
  if (next.filter((n) => n === symbol).length !== 1 || next.some((n) => n !== symbol && !existing.includes(n)))
    throw new DraftScopeError(["shared-import"]);
}
export type ReuseProof = { application?: MediaResult; digest: string; source: string; mutant: string; rows: EvidenceRow[] };
export function provenReuse(p: NativeFlow, proof?: ReuseProof) {
  const plan = sharedPlan(p);
  if (!plan) return !proof;
  return (
    !!proof &&
    proof.digest === plan.digest &&
    passedMedia(p,plan.rule,proof.application) &&
    proof.source === sha256(plan.source) &&
    proof.mutant === sha256(plan.mutant) &&
    Array.isArray(proof.rows) &&
    proof.rows.length === 2 * plan.cases.length &&
    p.units.every((u, i) =>
      plan.cases.every((_, k) =>
        proof.rows.some(
          (r) =>
            r?.method === consistencyMethod(plan.digest, i, k) &&
            r.suite === u.test &&
            !r.sample &&
            r.kind === "assertion" &&
            r.via === "structured" &&
            r.matcher === "toEqual"
        )
      )
    )
  );
}
