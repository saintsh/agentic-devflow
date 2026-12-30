import type { Node } from "typescript";
import type { PageAdapter } from "@client-agent-os/core-types";
import { namedImports, one, parser, select, type PageContext } from "./page-context.js";
import { unique } from "./manifest.js";

// Rebuild fixture literals from AST nodes, never splice in an initializer, an
// arbitrary test helper, a mock implementation or model-provided JavaScript.
function literal(node: Node | undefined, symbol?: string, replacement?: string) {
  const ts = parser();
  if (!node || !ts.isObjectLiteralExpression(node)) throw Error("参考数据必须为平面对象");
  const fields = new Map<string, string>();
  for (const p of node.properties) {
    if (!(ts.isPropertyAssignment(p) || (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer)) ||
        !ts.isIdentifier(p.name) || fields.has(p.name.text) || p.name.text === "__proto__")
      throw Error("不支持计算字段、嵌套代码或重复属性");
    const v = ts.isPropertyAssignment(p) ? p.initializer : p.name;
    let value: string;
    if (ts.isStringLiteral(v)) value = JSON.stringify(v.text);
    else if (ts.isNumericLiteral(v)) value = JSON.stringify(Number(v.text));
    else if (v.kind === ts.SyntaxKind.TrueKeyword || v.kind === ts.SyntaxKind.FalseKeyword) value = v.getText();
    else if (ts.isArrayLiteralExpression(v) && !v.elements.length) value = "[]";
    else if (ts.isIdentifier(v) && v.text === symbol && replacement) value = replacement;
    else throw Error("参考数据不能包含外部引用或可执行表达式");
    fields.set(p.name.text, value);
  }
  return { fields, code: "{ " + [...fields].map(([k, v]) => k + ": " + v).join(", ") + " }" };
}

export function compilePage(ctx: PageContext, d: PageAdapter) {
  const ts = parser();
  const { fixture, imp, list, context, event } = ctx;
  if (d.hook !== imp.name || d.action !== context.action || d.list !== list.name || d.payload === d.identity)
    throw Error("模型选择的 Hook、合并回调或数据字段与源码不符");
  const api = namedImports(fixture).filter(i => i.path === list.path);
  const spec = one(api.filter(i => i.name === d.list && !i.type), "分页接口导入").spec;
  if (!api.some(i => !i.type && i.name === d.loadOwner) || d.loadOwner === d.list ||
      !/^(\.\.?\/)+[\w/-]+$/.test(spec))
    throw Error("缺少同模块的元数据接口");
  const mocks = fixture.statements.filter(ts.isExpressionStatement).map(s => s.expression).filter(ts.isCallExpression)
    .filter(c => c.expression.getText() === "jest.mock" && c.arguments[0] &&
      ts.isStringLiteral(c.arguments[0]) && c.arguments[0].text === spec);
  const factory = one(mocks, "参考 mock").arguments[1];
  if (!factory || !ts.isArrowFunction(factory)) throw Error("无法识别参考 mock");
  const mock = one(select(factory, ts.isObjectLiteralExpression), "mock 对象");
  const stubs = mock.properties.map(p => {
    if (!ts.isPropertyAssignment(p) || !ts.isIdentifier(p.name) || p.name.text === "__proto__" ||
        !ts.isCallExpression(p.initializer) || p.initializer.expression.getText() !== "jest.fn" ||
        p.initializer.arguments.length) throw Error("只支持空 jest.fn 替身");
    return p.name.text;
  });
  unique(stubs, "接口替身");
  if (![d.list, d.loadOwner].every(k => stubs.includes(k))) throw Error("参考测试未模拟指定接口");
  const ownerSetup = select(fixture, ts.isCallExpression).some(call => {
    const access = call.expression;
    if (!ts.isPropertyAccessExpression(access) || access.name.text !== "mockResolvedValue" ||
        call.arguments[0]?.getText() !== d.owner || !ts.isCallExpression(access.expression)) return false;
    const mocked = access.expression;
    return mocked.expression.getText() === "jest.mocked" && mocked.arguments[0]?.getText() === d.loadOwner;
  });
  if (!ownerSetup) throw Error("元数据接口与参考测试中的返回值不匹配");
  const row = one(fixture.statements.filter(ts.isFunctionDeclaration).filter(f => f.name?.text === d.factory), "单行构造器");
  const arg = one(row.parameters, "构造器参数");
  const body = row.body?.statements[0];
  if (!body || row.body?.statements.length !== 1 || !ts.isReturnStatement(body) ||
      !ts.isIdentifier(arg.name) || arg.type?.kind !== ts.SyntaxKind.StringKeyword)
    throw Error("需要单参数、直接返回字面量的构造器");
  const item = literal(body.expression, arg.name.text, "id");
  const content = item.fields.get(d.payload);
  if (item.fields.get(d.identity) !== "id" || !ctx.properties.has(d.identity) ||
      !(content === "id" || content?.startsWith('"'))) throw Error("身份字段或内容字段未在合并函数和参考数据中确认");
  const owner = one(fixture.statements.filter(ts.isVariableStatement).flatMap(s =>
    s.declarationList.declarations.filter(v => v.name.getText() === d.owner)), "元数据对象");
  const initial = literal(owner.initializer);
  const types = [row.type, owner.type].map(t => {
    if (!t || !ts.isTypeReferenceNode(t) || !ts.isIdentifier(t.typeName) || t.typeArguments ||
        !api.some(i => i.type && i.name === t.typeName.getText())) throw Error("需要参考接口导出的数据类型");
    return t.typeName.text;
  });
  const harness = one(select(fixture, ts.isFunctionDeclaration).filter(f => f.name?.text === "Harness"), "参考 Harness");
  const hook = one(select(harness, ts.isCallExpression).filter(c => c.expression.getText() === d.hook), "参考 Hook 调用");
  const options = literal(one(hook.arguments, "Hook 入参"), d.owner, "ownerData");
  if (![...options.fields.values()].includes("ownerData")) throw Error("缺少元数据引用");
  const result = one(ctx.hookResult.properties.filter(ts.isPropertyAssignment).filter(p => p.name.getText() === "state"), "查询状态");
  const actions = one(ctx.hookResult.properties.filter(ts.isPropertyAssignment).filter(p => p.name.getText() === "actions"), "操作集合");
  for (const [section, fields] of [[result, [d.collection, "nextCursor", "loadingMore"]], [actions, [d.action]]] as const) {
    const obj = section.initializer;
    if (!ts.isObjectLiteralExpression(obj) || fields.some(k =>
      !obj.properties.some(p => ts.isShorthandPropertyAssignment(p) && p.name.text === k)))
      throw Error("Hook 未导出指定状态或操作");
  }

  return `import React from 'react';
import renderer, {act} from 'react-test-renderer';
import { ${d.list} as loadPage, ${d.loadOwner} as loadOwner, type ${types[0]} as Row, type ${types[1]} as Owner } from ${JSON.stringify(spec)};
import { ${d.hook} } from ${JSON.stringify(imp.spec)};

jest.mock(${JSON.stringify(spec)}, () => ({ ${stubs.map(k => k + ": jest.fn()").join(", ")} }));

function makeRow(id: string): Row {
  return ${item.code};
}

async function exercise(event: string, data: {current: string[]; incoming: string[]}): Promise<boolean> {
  expect(event).toBe(${JSON.stringify(event)});
  const ownerData: Owner = ${initial.code};
  const current = data.current.map(makeRow);
  const incoming = data.incoming.map((id, index) => ({
    ...makeRow(id), ${d.payload}: 'page-' + index
  }));
  const snapshot = JSON.stringify([current, incoming]);
  const project = (row: Row) => [row.${d.identity}, row.${d.payload}];
  const rows = [...current, ...incoming].map(project);
  const expected = rows.filter(([id], index) => rows.findIndex(([key]) => key === id) === index);

  jest.mocked(loadOwner).mockReset().mockResolvedValue(ownerData);
  const pages = jest.mocked(loadPage).mockReset()
    .mockResolvedValueOnce({items: current, nextCursor: 'cursor-2'})
    .mockResolvedValueOnce({items: incoming, nextCursor: 'cursor-3'});
  let latest!: ReturnType<typeof ${d.hook}>;
  let tree: renderer.ReactTestRenderer | undefined;
  function Harness() {
    latest = ${d.hook}(${options.code});
    return null;
  }
  try {
    await act(async () => {tree = renderer.create(<Harness />);});
    expect(pages).toHaveBeenCalledTimes(1);
    expect(latest.state.${d.collection}).toEqual(current);
    expect(latest.state.nextCursor).toBe('cursor-2');
    await act(async () => {await latest.actions.${d.action}();});
    expect(pages).toHaveBeenCalledTimes(2);
    expect(pages).toHaveBeenLastCalledWith(expect.objectContaining({cursor: 'cursor-2'}));
    expect(latest.state.nextCursor).toBe('cursor-3');
    expect(latest.state.loadingMore).toBe(false);
    expect(JSON.stringify([current, incoming])).toBe(snapshot);
    return JSON.stringify(latest.state.${d.collection}.map(project)) === JSON.stringify(expected);
  } finally {
    act(() => {tree?.unmount();});
  }
}
`;
}
