import ts from "typescript";
import { sha256 } from "./evidence.js";
import type { ProductRequest } from "@client-agent-os/core-types";

// The operator freezes the current revisions independently from the PRD.
// Neither a model response nor a form submission can select a file or grant access.
export type MaterialSet = {
  design?: { key: string; node: string; context: string; image: Uint8Array };
  api?: { revision: string; markdown: string };
};
export type MaterialPolicy = {
  fileKey: string;
  frame: string;
  nodes: { id: string; role: "title" | "description" | "dismiss" | "confirm"; text: string }[];
  method: "POST" | "PUT" | "PATCH" | "GET";
  route: string;
  required: string[];
  outcome: { key: string; value: string };
  conflict: number;
  product: string;
  design: string;
  image: string;
  api: string;
  revision: string;
};
function fingerprint(x: unknown) {
  return sha256(JSON.stringify(x));
}
export function materialPins(request: ProductRequest, set: MaterialSet) {
  return {
    product: fingerprint([request.title, request.prdMarkdown]),
    design: sha256(set.design?.context ?? ""),
    image: sha256(Buffer.from(set.design?.image ?? [])),
    api: sha256(set.api?.markdown ?? ""),
  };
}
function labels(context: string, frame: string) {
  if (context.length > 250000) throw Error("design-size");
  const tree = ts.createSourceFile("frame.tsx", context, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const result = new Map<string, string>();
  let roots = 0;
  function visit(n: ts.Node, inside = false) {
    if (ts.isJsxElement(n)) {
      const attr = n.openingElement.attributes.properties.find(
        (p) => ts.isJsxAttribute(p) && p.name.getText(tree) === "data-node-id",
      );
      const v = attr && ts.isJsxAttribute(attr) ? attr.initializer : undefined;
      const key = v && ts.isStringLiteral(v) ? v.text : undefined;
      if (key === frame) {
        inside = true;
        roots++;
      }
      if (key && inside) {
        if (result.has(key)) throw Error("duplicate-node");
        const text = n.children
          .map((c) =>
            ts.isJsxText(c)
              ? c.text
              : ts.isJsxExpression(c) && c.expression && ts.isStringLiteralLike(c.expression)
                ? c.expression.text
                : "",
          )
          .join("")
          .trim();
        result.set(key, text);
      }
    }
    ts.forEachChild(n, (c) => visit(c, inside));
  }
  visit(tree);
  if (roots !== 1) throw Error("missing-frame");
  return result;
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const sameKeys = (v: Record<string, unknown>, keys: string[]) =>
  JSON.stringify(Object.keys(v).sort()) === JSON.stringify([...keys].sort());
function endpoint(md: string, p: MaterialPolicy) {
  if (md.length > 180000) throw Error("api-size");
  const routes = [...md.matchAll(/`(GET|POST|PUT|PATCH|DELETE)\s+(\/[A-Za-z0-9_./:-]+)`/g)];
  if (routes.length !== 1 || routes[0]![1] !== p.method || routes[0]![2] !== p.route)
    throw Error("ambiguous-route");
  const samples = [...md.matchAll(/```json\s*([\s\S]*?)\s*```/g)].map((m) => JSON.parse(m[1]!) as unknown);
  const [body, response] = samples;
  if (
    samples.length !== 2 ||
    !record(body) ||
    !record(response) ||
    !record(response.data) ||
    response.ok !== true ||
    response.ret_code !== 0
  )
    throw Error("envelope");
  const data = response.data;
  if (
    !sameKeys(body, p.required) ||
    !sameKeys(data, [...p.required, p.outcome.key]) ||
    !p.required.length ||
    !p.required.every((k) => typeof body[k] === "string" && (body[k] as string).trim() && data[k] === body[k]) ||
    data[p.outcome.key] !== p.outcome.value
  )
    throw Error("response-binding");
  if (
    !Number.isInteger(p.conflict) ||
    p.conflict < 400 ||
    p.conflict >= 500 ||
    !new RegExp("\\b" + p.conflict + "\\b").test(md)
  )
    throw Error("conflict");
  return { method: p.method, route: p.route, ids: p.required, success: p.outcome, conflict: p.conflict };
}
export function checkMaterials(request: ProductRequest, set: MaterialSet, policy: MaterialPolicy) {
  const issues: string[] = [];
  const pin = materialPins(request, set);
  if (pin.product !== policy.product) issues.push("product-changed");
  const { design, api } = set;
  let screen, operation;
  if (!design) issues.push("design-missing");
  else {
    if (
      design.node !== policy.frame ||
      design.key !== policy.fileKey ||
      pin.design !== policy.design ||
      pin.image !== policy.image ||
      design.image.length < 24 ||
      Buffer.from(design.image.subarray(0, 8)).toString("hex") !== "89504e470d0a1a0a"
    )
      issues.push("design-stale");
    try {
      const map = labels(design.context, policy.frame);
      const roles = policy.nodes.map((n) => n.role);
      const ordered = [...map.keys()].filter((key) => policy.nodes.some((n) => n.id === key));
      if (
        roles.length !== 4 ||
        new Set(roles).size !== 4 ||
        !policy.nodes.every((n, i) => n.text.trim() && map.get(n.id) === n.text && ordered[i] === n.id)
      )
        throw Error();
      screen = { node: design.node, labels: policy.nodes };
    } catch {
      issues.push("design-conflict");
    }
  }
  if (!api) issues.push("api-missing");
  else {
    if (pin.api !== policy.api || api.revision !== policy.revision) issues.push("api-stale");
    try {
      operation = endpoint(api.markdown, policy);
    } catch {
      issues.push("api-conflict");
    }
  }
  if (issues.length || !operation || !screen) return { status: "clarify" as const, issues, pin };
  const evidence = { pin, screen, operation, revision: policy.revision, file: policy.fileKey };
  return { status: "ready" as const, ...evidence, receipt: fingerprint(evidence) };
}
