import { readFileSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import type { ChangePlan, ChangeReview, ReuseMatrix, ReuseTarget, ReuseTrial } from "@client-agent-os/core-types";
import { digest, sha256, unique } from "./manifest.js";
import { pageData } from "./page-adapter.js";
import { namedImports, one, parser, select } from "./page-context.js";
import { checkChangeWorkspace } from "./project-change.js";
import { git, regularFile } from "./project-snapshot.js";

// Pin the modules actually loaded (compiled CLI or source runner), not a version string.
export function reuseFingerprint() {
  const ext = extname(import.meta.url);
  return digest(["page-adapter", "page-context", "page-compiler", "entry-cases"].map(name =>
    sha256(readFileSync(new URL("./" + name + ext, import.meta.url)))));
}

type Subject = Pick<ChangePlan, "source" | "symbol">;

// Same two mutations as paged-hook-v1, plus a held-out cross-page-only filter
// when both functions accept the same imported row type and use the signed ID.
export function mergeVersions(subject: Subject, base: string, identity: string, sharedType?: string) {
  const ts = parser();
  const file = ts.createSourceFile(subject.source, base, ts.ScriptTarget.Latest, true);
  const fn = one(file.statements.filter(ts.isFunctionDeclaration).filter(f => f.name?.text === subject.symbol &&
    f.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)), "合并函数");
  if (!fn.body || fn.getWidth() > 9000 || fn.parameters.length !== 2 || !fn.type || !ts.isArrayTypeNode(fn.type) ||
      !ts.isTypeReferenceNode(fn.type.elementType) || !ts.isIdentifier(fn.type.elementType.typeName) ||
      fn.parameters.some(p => !ts.isIdentifier(p.name) || p.type?.getText() !== fn.type!.getText() ||
        p.initializer || p.dotDotDotToken || p.questionToken)) throw Error("需要相同类型的双数组函数");
  const type = fn.type.elementType.typeName.text;
  const from = one(namedImports(file).filter(i => i.type && i.name === type), "行类型导入");
  const rowType = from.path + "#" + type;
  const [left, right] = fn.parameters.map(p => p.name.getText());
  const start = fn.body.getStart();
  const body = (expr: string) => base.slice(0, start) + expr + base.slice(fn.end);
  const same = (!sharedType || rowType === sharedType) && select(fn, ts.isPropertyAccessExpression).some(p => p.name.text === identity);
  const row = left === "item" ? "candidate" : "item";
  const replacements = {
    dropPage: `{ return ${left}; }`, appendAll: `{ return [...${left}, ...${right}]; }`,
    withinPage: same ? `{ return [...${left}, ...${right}.filter(${row} => !${left}.some(old => old.${identity} === ${row}.${identity}))]; }` : undefined,
  };
  const line = (offset: number) => file.getLineAndCharacterOfPosition(offset).line + 1;
  const site = { symbol: subject.symbol, first: line(start), last: line(fn.end), bodySha256: sha256(fn.body.getText()), replacements };
  const sources = {
    base, dropPage: body(replacements.dropPage), appendAll: body(replacements.appendAll),
    withinPage: replacements.withinPage && body(replacements.withinPage),
  };
  const versions = { base: sha256(base), dropPage: sha256(sources.dropPage), appendAll: sha256(sources.appendAll),
    withinPage: sources.withinPage && sha256(sources.withinPage) };
  unique(Object.values(replacements).filter((r): r is string => !!r), "变异操作");
  return { sources, versions, rowType, site };
}

// A diagnostic only. The signed suite stays byte-for-byte intact as the prefix.
// Jest substitutes just the merge export. This does not exercise the target hook.
export function transferSuite(seed: Buffer, original: Subject & { test: string }, target: Subject) {
  const spec = (path: string) => JSON.stringify("./" + relative(dirname(original.test), path).replace(/\.ts$/, ""));
  const from = spec(original.source), to = spec(target.source);
  const suffix = `
jest.mock(${from}, () => ({
  ...jest.requireActual(${from}),
  ${original.symbol}: jest.fn(jest.requireActual(${to}).${target.symbol}),
}));
afterEach(() => {
  const merge = jest.requireMock(${from}).${original.symbol};
  expect(merge).toHaveBeenCalledTimes(1);
  merge.mockClear();
});
`;
  return Buffer.concat([seed, Buffer.from(suffix)]);
}

export function reuseInputs(repo: string, prior: ChangeReview, matrix: ReuseMatrix) {
  const { proposal, receipt } = prior;
  const { plan } = proposal;
  const entry = plan.entry, adapter = entry?.adapter, learning = entry?.learning;
  if (!prior.result.passed || !prior.audit || !adapter || !learning || matrix.baseline !== proposal.id ||
      matrix.receiptSha256 !== digest(receipt) || matrix.adapterSha256 !== reuseFingerprint())
    throw Error("需要匹配的已验签分页基准、复核记录和原适配器");
  checkChangeWorkspace(repo, prior);
  const read = (f: string) => regularFile(repo, join(plan.appDir, f), 512 * 1024);
  function fixed(f: string) {
    const bytes = read(f);
    if (!bytes.equals(git(repo, "show", plan.head + ":" + join(plan.appDir, f)))) throw Error("复用目标偏离 HEAD");
    return bytes;
  }
  const seed = read(plan.test).subarray(0, learning.bytes);
  if (sha256(seed) !== adapter.reviewedSha256) throw Error("校准测试与独立审查不符");
  const origin = mergeVersions(plan, read(plan.source).toString(), adapter.design.identity);
  if (!origin.sources.withinPage || origin.versions.base !== receipt.candidateSha256 ||
      origin.versions.dropPage !== adapter.dropPage.sourceSha256 || origin.versions.appendAll !== adapter.appendAll.sourceSha256)
    throw Error("校准函数或原始错误版本不匹配");
  const previous = mergeVersions(plan, git(repo, "show", plan.head + ":" + join(plan.appDir, plan.source)).toString(), adapter.design.identity);
  if (previous.site.bodySha256 === origin.site.bodySha256 || previous.sources.dropPage !== origin.sources.dropPage)
    throw Error("变更必须限定在已签名的分页函数体内");
  const cases = learning.samples.map(sample => {
    const { current, incoming } = pageData(sample.data);
    const fresh = incoming.filter(id => !current.includes(id));
    return { id: sample.id, dropPage: fresh.length > 0, appendAll: new Set(fresh).size < incoming.length,
      withinPage: new Set(fresh).size < fresh.length };
  });
  const control = { test: plan.test, source: plan.source, testSha256: sha256(seed),
    event: entry.trace.routes[0]!.event, cases, versions: origin.versions,
    site: origin.site, previousBodySha256: previous.site.bodySha256 };
  const targets = matrix.targets.map((t: ReuseTarget) => {
    if (t.source === plan.source || t.reference === adapter.reference.path || t.reference === plan.test)
      throw Error("不能把校准模块计入新目标");
    const { sources, versions, site } = mergeVersions(t, fixed(t.source).toString(), adapter.design.identity,
      t.policy === "first" ? origin.rowType : "excluded");
    const reference = fixed(t.reference);
    const info: Pick<ReuseTrial, "source" | "site" | "versions" | "referenceSha256" | "requirementSha256"> = {
      source: t.source, versions, site, referenceSha256: sha256(reference), requirementSha256: sha256(fixed(t.requirement)),
    };
    return { info, reference, sources, transfer: sources.withinPage ? transferSuite(seed, plan, t) : undefined };
  });
  return { control, origin, targets, seed, samples: learning.samples };
}
