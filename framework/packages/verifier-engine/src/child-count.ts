import type { ChildCountBinding, EntrySample } from "@client-agent-os/core-types";
import { namedImports, one, parser, select } from "./page-context.js";
import type { LocatedEntry } from "./requirement-locator.js";

export const childContract = "Each data object has exactly {existing:string[],incoming:string,hidden:string,refresh:boolean}. " +
  "existing = unique child IDs in the parent's preview at acknowledgement (0-6), incoming = acknowledged child ID. " +
  "IDs are exact, 1-24 ASCII letters/digits/dashes, cannot be root or other. hidden = decimal string 0-99 counting additional children outside this preview. " +
  "refresh=true delivers the snapshot containing existing during submission. A child already present must not increment total, a new ID increments once. " +
  "The acknowledged version moves to the front, remaining IDs retain their order. No other parent changes.";

export function childData(data: EntrySample["data"]) {
  const { existing, incoming, hidden, refresh } = data;
  if (Object.keys(data).length !== 4 || !Array.isArray(existing) || existing.length > 6 ||
      new Set(existing).size !== existing.length || typeof incoming !== "string" ||
      [...existing, incoming].some(s => !/^[a-zA-Z0-9-]{1,24}$/.test(s) || ["root", "other"].includes(s)) ||
      typeof hidden !== "string" || !/^(0|[1-9]\d?)$/.test(hidden) || typeof refresh !== "boolean")
    throw Error("计数样本超出约束");
  return { existing, incoming, hidden, refresh };
}

export function childProbes(samples: EntrySample[], event: string, kind: "original" | "neverIncrement" | "previewLength") {
  const probes = samples.map(s => {
    const { existing, incoming, hidden } = childData(s.data);
    const duplicate = existing.includes(incoming);
    const fails = kind === "original" ? duplicate : kind === "neverIncrement" ? !duplicate : Number(hidden) > 0;
    return { method: event + " " + s.id, title: s.title,
      ...(fails ? { before: "failed" as const, expected: true } : { before: "passed" as const }) };
  });
  if (!probes.some(p => p.before === "passed") || !probes.some(p => p.before === "failed") ||
      !samples.some(s => s.data.refresh && childData(s.data).existing.includes(String(s.data.incoming))) ||
      !samples.some(s => s.data.refresh && Number(s.data.hidden) > 0 && childData(s.data).existing.length > 0 &&
        !childData(s.data).existing.includes(String(s.data.incoming))))
    throw Error("需要刷新重叠、刷新后真实新增、未展示回复和通过对照");
  return probes;
}

// Require a single increment expression in the selected helper. Mutate only that
// expression, preserving all other behavior, including the preview merge.
export function countVersions(ctx: LocatedEntry, d: ChildCountBinding) {
  const ts = parser();
  const file = ts.createSourceFile(ctx.mission.source, ctx.base, ts.ScriptTarget.Latest, true);
  const fn = one(file.statements.filter(ts.isFunctionDeclaration).filter(f => f.name?.text === ctx.mission.symbol), "目标函数");
  const child = fn.parameters[2]?.name;
  const prop = one(select(fn, ts.isPropertyAssignment).filter(p => p.name.getText() === d.total), "计数字段");
  const expr = prop.initializer;
  if (fn.parameters.length !== 3 || !child || !ts.isIdentifier(child) || !ts.isBinaryExpression(expr) ||
      expr.operatorToken.kind !== ts.SyntaxKind.PlusToken || expr.right.getText() !== "1" ||
      !ts.isPropertyAccessExpression(expr.left) || expr.left.name.text !== d.total || !ts.isIdentifier(expr.left.expression) ||
      !select(fn, ts.isPropertyAccessExpression).some(p => p.name.text === d.children)) throw Error("未找到适配的父子计数逻辑");
  const preview = expr.left.expression.text + "." + d.children;
  const replace = (text: string) => ctx.base.slice(0, expr.getStart()) + text + ctx.base.slice(expr.end);
  return { original: ctx.base, neverIncrement: replace(expr.left.getText()),
    previewLength: replace(`${preview}.length + (${preview}.some(item => item.${d.id} === ${child.text}.${d.id}) ? 0 : 1)`) };
}

// The nested-count contract grants permission to change one expression.
// Reject other field edits and side effects before a preview can execute.
export function checkCountEdit(original: string, replacement: string, design: ChildCountBinding) {
  const ts = parser();
  function part(code: string) {
    const file = ts.createSourceFile("count.ts", code, ts.ScriptTarget.Latest, true);
    const node = one(select(file, ts.isPropertyAssignment).filter(p => p.name.getText() === design.total), "计数字段").initializer;
    return { node, before: code.slice(0, node.getStart()).trimEnd(), after: code.slice(node.end).trimStart() };
  }
  const old = part(original), next = part(replacement);
  function safe(expr: import("typescript").Node): boolean {
    if (ts.isIdentifier(expr) || ts.isNumericLiteral(expr)) return true;
    if (ts.isParenthesizedExpression(expr)) return safe(expr.expression);
    if (ts.isPropertyAccessExpression(expr)) return safe(expr.expression) &&
      [design.id, design.total, design.children, "length"].includes(expr.name.text);
    if (ts.isConditionalExpression(expr)) return safe(expr.condition) && safe(expr.whenTrue) && safe(expr.whenFalse);
    if (ts.isBinaryExpression(expr)) return ["+", "===", "!=="].includes(expr.operatorToken.getText()) &&
      safe(expr.left) && safe(expr.right);
    if (ts.isPrefixUnaryExpression(expr)) return expr.operator === ts.SyntaxKind.ExclamationToken && safe(expr.operand);
    if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression) &&
        expr.expression.name.text === "some" && safe(expr.expression.expression) && expr.arguments.length === 1) {
      const fn = expr.arguments[0]!;
      return ts.isArrowFunction(fn) && !fn.modifiers && fn.parameters.length === 1 &&
        ts.isIdentifier(fn.parameters[0]!.name) && !fn.parameters[0]!.initializer && safe(fn.body);
    }
    return false;
  }
  if (old.before !== next.before || old.after !== next.after || !safe(next.node))
    throw Error("自动变更只能调整局部计数表达式");
}

// Reuse only typed data builders with a literal object return and a final
// overrides spread. No test bodies, executable model snippets or helper mocks.
export function childHarness(ctx: LocatedEntry, d: ChildCountBinding, distinctSnapshot = true) {
  const ts = parser(), fixture = ctx.fixture, { hook, handler } = ctx.discovery;
  const imports = namedImports(fixture);
  const imported = (name: string) => one(imports.filter(i => i.name === name), "具名导入");
  const api = imported(d.list);
  if (api.type || imported(d.submit).type || api.path !== imported(d.submit).path ||
      !api.path.includes("/api/") || imported(hook).path !== ctx.discovery.links[0]!.source ||
      !ctx.route.callback.includes(d.submit + "(")) throw Error("接口与业务回调不匹配");
  const mocked = select(fixture, ts.isCallExpression).filter(c => c.expression.getText() === "jest.mock" &&
    c.arguments[0] && ts.isStringLiteral(c.arguments[0]) && c.arguments[0].text === api.spec);
  const mock = one(mocked, "模拟接口");
  for (const name of [d.list, d.submit]) if (!select(mock, ts.isPropertyAssignment).some(p =>
    p.name.getText() === name && p.initializer.getText() === "jest.fn()")) throw Error("缺少空白接口替身");
  function factory(name: string, fields: string[]) {
    const f = one(fixture.statements.filter(ts.isFunctionDeclaration).filter(fn => fn.name?.text === name), "行工厂");
    const [key, patch] = f.parameters;
    const body = f.body?.statements[0];
    if (!key || !patch || f.parameters.length !== 2 || !ts.isIdentifier(key.name) || !ts.isIdentifier(patch.name) ||
        key.initializer || key.type?.getText() !== "string" || patch.initializer?.getText() !== "{}" ||
        !f.type || !ts.isTypeReferenceNode(f.type) || !ts.isIdentifier(f.type.typeName) ||
        imported(f.type.typeName.text).path !== api.path || f.body?.statements.length !== 1 || !body ||
        !ts.isReturnStatement(body) || !body.expression || !ts.isObjectLiteralExpression(body.expression))
      throw Error("只支持简单的双参数数据工厂");
    const properties = body.expression.properties;
    for (const p of properties) {
      if (ts.isSpreadAssignment(p) && p === properties.at(-1) && p.expression.getText() === patch.name.text) continue;
      if (ts.isShorthandPropertyAssignment(p) && p.name.text === key.name.text && !p.objectAssignmentInitializer) continue;
      if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name)) throw Error("数据工厂包含未支持的字段");
      const v = p.initializer;
      if (!(ts.isStringLiteral(v) || ts.isNumericLiteral(v) || v.getText() === key.name.text ||
          ["false", "true", "[]", "null"].includes(v.getText()))) throw Error("数据工厂包含动态表达式");
    }
    for (const field of fields) if (!properties.some(p => p.name?.getText() === field)) throw Error("数据字段不存在 · " + field);
    return { name: f.type.typeName.text, code: f.getText() };
  }
  const row = factory(d.row, [d.id, d.total, d.children, d.payload, d.parentId, d.rootId]);
  const owner = factory(d.owner, []);
  const setup = one(select(fixture, ts.isCallExpression).filter(c => c.expression.getText() === hook), "控制器初始化");
  const options = setup.arguments[0];
  if (!options || !ts.isObjectLiteralExpression(options) || !options.properties.some(p => p.name?.getText() === "currentUserId") ||
      ![handler, d.open].every(key => select(fixture, ts.isPropertyAccessExpression).some(n => n.getText() === "latest.actions." + key)))
    throw Error("参考测试缺少当前用户或操作绑定");
  return `import React from 'react';
import renderer, {act} from 'react-test-renderer';
import {${d.list}, ${d.submit}, type ${row.name}, type ${owner.name}} from ${JSON.stringify(api.spec)};
import {${hook}} from ${JSON.stringify(imported(hook).spec)};

jest.mock(${JSON.stringify(api.spec)}, () => ({${d.list}: jest.fn(), ${d.submit}: jest.fn()}));
${row.code}
${owner.code}

let latest: ReturnType<typeof ${hook}>;
function Harness() {
  latest = ${hook}({currentUserId: 'viewer-1'});
  return null;
}

async function exercise(event: string, data: {existing:string[]; incoming:string; hidden:string; refresh:boolean}) {
  if (event !== '${ctx.trace.routes[0]!.event}') throw Error('Unexpected event');
  const {existing, incoming, hidden, refresh} = data;
  const child = (id:string, text:string) => ${d.row}(id, {
    ${d.rootId}: 'root', ${d.parentId}: 'root', ${d.payload}: text,
  });
  // Give different IDs the same text as the new reply. A matching ID must adopt the acknowledgement text.
  const initialText = (id:string) => id === incoming ? 'earlier' : 'ack';
  const makeRoot = (ids:string[]) => ${d.row}('root', {
    ${d.total}: ids.length + Number(hidden),
    ${d.children}: ids.map(id => child(id, initialText(id))),
  });
  const before = makeRoot(refresh ? ${distinctSnapshot ? "['before_refresh']" : "existing.filter(id => id !== incoming)"} : existing);
  const other = ${d.row}('other', {${d.total}: 3, ${d.children}: [
    ${d.row}('other-child', {${d.rootId}:'other', ${d.parentId}:'other', ${d.payload}:'ack'}),
  ]});
  const siblingSnapshot = JSON.stringify(other);
  const list = jest.mocked(${d.list});
  const submit = jest.mocked(${d.submit});
  list.mockReset().mockResolvedValueOnce({items:[before,other]});
  if (refresh) list.mockResolvedValueOnce({items:[makeRoot(existing),other]});
  let release!: (value: ${row.name}) => void;
  submit.mockReset().mockReturnValueOnce(new Promise(done => {release = done;}));
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {tree = renderer.create(<Harness />);});
  try {
    await act(async () => {await latest.actions.${d.open}(${d.owner}('moment-1'));});
    let pending!: ReturnType<typeof latest.actions.${handler}>;
    await act(async () => {pending = latest.actions.${handler}('ack', before);});
    if (refresh) await act(async () => {await latest.actions.${d.refresh}();});
    const prior = latest.state.${d.collection}[0];
    const expectedBefore = Number(hidden) + existing.length;
    const priorSnapshot = JSON.stringify(prior);
    const snapshotOk = prior?.${d.id} === 'root' && prior.${d.total} === expectedBefore &&
      prior.${d.children}.length === existing.length &&
      prior.${d.children}.every((v,i) => v.${d.id} === existing[i] && v.${d.payload} === initialText(v.${d.id}));
    await act(async () => {release(child(incoming,'ack')); await pending;});
    const [root, sibling] = latest.state.${d.collection};
    const expected = [incoming, ...existing.filter(id => id !== incoming)];
    return snapshotOk && submit.mock.calls.length === 1 && list.mock.calls.length === (refresh ? 2 : 1) &&
      submit.mock.calls[0]?.[0].${d.parentId} === 'root' && submit.mock.calls[0]?.[0].${d.rootId} === 'root' &&
      latest.state.${d.collection}.length === 2 && sibling === other &&
      JSON.stringify(sibling) === siblingSnapshot && JSON.stringify(prior) === priorSnapshot &&
      root?.${d.id} === 'root' && root.${d.total} === expectedBefore + Number(!existing.includes(incoming)) &&
      root.${d.children}.length === expected.length &&
      root.${d.children}.every((v,i) => v.${d.id} === expected[i] && v.${d.payload} === (i===0 ? 'ack' : initialText(v.${d.id})));
  } finally {
    act(() => tree.unmount());
  }
}
`;
}
