import ts from "typescript";
import type { FeatureScope, FeatureDraft } from "@client-agent-os/core-types";
import { productionIssues, checkFixture, appendTests } from "./fixtures.js";
import { checkout } from "./reference-jest.js";

function demand(ok: unknown, key: string): asserts ok {
  if (!ok) throw Error(key);
}
function locate(src: string, needle: string) {
  const offset = src.indexOf(needle);
  demand(needle.trim() && offset >= 0 && src.lastIndexOf(needle) === offset, "ambiguous-anchor");
  return offset;
}
// All offsets are into the frozen file. A later edit cannot create a fresh
// match for another replacement or erase the protection on a neighboring function.
export function scopedEdits(
  original: string,
  zone: FeatureScope["zones"][number],
  edits: FeatureDraft["units"][number]["edits"],
) {
  const start = locate(original, zone.from),
    end = zone.until ? locate(original, zone.until) : original.length;
  demand(start < end, "zone-order");
  const spans = edits
    .map(({ before, after }) => ({ offset: locate(original, before), before, after }))
    .sort((x, y) => y.offset - x.offset);
  let code = original,
    limit = end;
  for (const { offset, before, after } of spans) {
    demand(offset >= start && offset + before.length <= limit && before !== after, "outside-source-zone");
    demand(
      !/@ts-(?:ignore|nocheck|expect-error)|eslint-disable|(?:\bprocess|\bglobalThis|\bjest|\b__DEV__|\bconsole|\bNativeModules)\b/.test(
        after,
      ),
      "outside-capability",
    );
    code = code.slice(0, offset) + after + code.slice(offset + before.length);
    limit = offset;
  }
  return code;
}
function layout(path: string, source: string) {
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const values: string[] = [];
  function visit(n: ts.Node) {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) values.push(n.tagName.getText(tree));
    if (
      ts.isJsxAttribute(n) &&
      /^(?:testID|style|accessibilityLabel|accessibilityRole)$/.test(n.name.getText(tree))
    )
      values.push(n.getText(tree));
    if (ts.isJsxText(n) && n.text.trim()) values.push(n.text.trim());
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "t")
      values.push(n.getText(tree));
    ts.forEachChild(n, visit);
  }
  visit(tree);
  return JSON.stringify(values);
}
export function validateNewTest(suite: string, original: string, title: string, body: string) {
  const raw = "it(" + JSON.stringify(title) + ",async()=>{\n" + body + "\n});";
  const tree = ts.createSourceFile(suite, raw, ts.ScriptTarget.Latest, true);
  const first = tree.statements[0];
  demand(
    first &&
      tree.statements.length === 1 &&
      ts.isExpressionStatement(first) &&
      ts.isCallExpression(first.expression) &&
      first.expression.arguments.length === 2 &&
      first.expression.getEnd() === raw.length - 1,
    "test-wrapper",
  );
  const thunk = first.expression.arguments[1]!;
  demand(
    ts.isArrowFunction(thunk) && ts.isBlock(thunk.body) && thunk.body.getText(tree) === "{\n" + body + "\n}",
    "test-body",
  );
  const issues = checkFixture({ suite, original, tests: raw }, false, true, undefined, "jest-read-v7");
  demand(!issues.length, "test-" + issues[0]);
}
export function prepareFeature(repo: string, scope: FeatureScope, draft: FeatureDraft) {
  const results = new Map<string, string>(),
    tests = new Map<string, string>(),
    additions = new Map<string, string>(),
    titles = new Map<string, string>();
  demand(scope.units.length === draft.units.length && scope.zones.length === scope.units.length, "entry-count");
  for (const { source, test } of scope.units) {
    const member = draft.units.find((d) => d.file === source);
    const zone = scope.zones.find((z) => z.file === source);
    demand(member && zone && !results.has(source) && !tests.has(test), "entry-scope");
    const original = checkout(repo, source),
      prior = checkout(repo, test);
    const code = scopedEdits(original, zone, member.edits);
    const issues = productionIssues({ path: source, original }, code, [], undefined, undefined, true);
    demand(!issues.length, "production-" + issues[0]);
    if (source.endsWith(".tsx")) demand(layout(source, code) === layout(source, original), "design-drift");
    const { title, body } = member.test;
    validateNewTest(test, prior, title, body);
    const harness = scope.harness?.find((h) => h.test === test);
    const block = harness ? harness.setup + "\ntry{\n" + body + "\n}finally{\n" + harness.teardown + "\n}" : body;
    const extra = "it(" + JSON.stringify(title) + ",async()=>{\n" + block + "\n});";
    let fixture = prior;
    const observation = scope.observation;
    if (observation?.test === test) {
      locate(prior, observation.before);
      fixture = prior.replace(observation.before, () => observation.after);
    }
    tests.set(test, appendTests(fixture, extra));
    additions.set(test, extra);
    results.set(source, code);
    titles.set(test, title);
  }
  return { results, tests, additions, titles };
}
