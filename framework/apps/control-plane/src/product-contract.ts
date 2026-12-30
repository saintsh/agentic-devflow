import { digest } from "@client-agent-os/verifier-engine";
import { productScope } from "@client-agent-os/verifier-engine/native";
import {
  AcceptanceSchema,
  AnalysisSchema,
  ProductRequestSchema,
  type ProductAnalysis,
  type ProductRequest,
  type ProductAcceptance,
} from "@client-agent-os/core-types";
import type { BusinessModule, Surface } from "./business-contract.js";
import type { WorkOrder } from "./workbench-registration.js";

export function productId(raw: unknown) {
  return "prd-" + digest(ProductRequestSchema.parse(raw)).slice(0, 24);
}
export function validateAnalysis(request: ProductRequest, value: unknown) {
  const plan = AnalysisSchema.parse(value);
  let pending = request.prdMarkdown;
  for (const rule of plan.rules) {
    pending = pending.trimStart();
    if (!pending.startsWith(rule.quote) || new Set(rule.units).size !== rule.units.length)
      throw Error("product-coverage");
    pending = pending.slice(rule.quote.length);
  }
  if (
    pending.trim() ||
    new Set(plan.entries.map((e) => e.page)).size !== 2 ||
    new Set(plan.entries.map((e) => e.label)).size !== 2 ||
    plan.entries.some((_, i) => !plan.rules.some((r) => r.units.some((u) => u === i)))
  )
    throw Error("product-coverage");
  return plan;
}
type Scenario = ProductAcceptance["cases"][number]["changes"][number];
function witness(path: Scenario["path"], value: unknown): unknown {
  for (const field of path.slice().reverse()) {
    if (typeof field === "number") {
      const a: unknown[] = [];
      a[field] = value;
      value = a;
    } else value = { [field]: value };
  }
  return value;
}
const lit = (v: unknown) => JSON.stringify(v);
export function makeProductModule(
  request: ProductRequest,
  plan: ProductAnalysis,
  input: unknown,
  anchors: ReturnType<typeof productScope>,
): BusinessModule {
  const accepted = AcceptanceSchema.parse(input);
  const services = plan.entries.map((entry, i): Surface => {
    const examples = accepted.cases[i]!;
    const { binding, before, args } = anchors[i]!;
    const list = [...examples.changes, ...examples.preserves];
    if (
      new Set(list.map((s) => digest(s.args))).size !== list.length ||
      list.some((x) => !plan.rules[x.rule]?.units.some((n) => n === i)) ||
      plan.rules.some((r, k) => r.units.some((n) => n === i) && !list.some((x) => x.rule === k))
    )
      throw Error("scenario-coverage");
    const seed = examples.changes.length;
    const scalar = (s: Scenario) => lit(s.expected);
    const pack = (s: Scenario) => ({ input: list.indexOf(s), expected: scalar(s) });
    const lookup = (key: string | number) => list[Number(key)]!;
    return {
      service: entry.service,
      label: entry.label,
      seed,
      scenarios: {
        seedExpected: scalar(list[seed]!),
        changes: examples.changes.map(pack),
        preserves: examples.preserves.slice(1).map(pack),
      },
      read: (key) => {
        const ex = lookup(key);
        const projection = ex.path.map((k) => "?.[" + lit(k) + "]").join("");
        return {
          setup: "const observedValue = await " + binding + "(" + ex.args.map(lit).join(",") + ");",
          expression: "JSON.stringify(observedValue" + projection + " ?? null)",
        };
      },
      change: (key) => {
        const ex = lookup(key);
        const value = key === seed ? (ex.expected === false ? true : false) : ex.expected;
        const guard =
          "if(JSON.stringify(" +
          args +
          ")===" +
          lit(lit(ex.args)) +
          ") return " +
          lit(witness(ex.path, value)) +
          " as never;";
        if (before.length + guard.length > 1200) throw Error("control-size");
        return [before, before + guard];
      },
    };
  }) as [Surface, Surface];
  return {
    original: { prdMarkdown: request.prdMarkdown, criteria: plan.rules.map((r) => r.quote) },
    brief: {
      id: productId(request),
      goal: request.title,
      pages: [plan.entries[0].page, plan.entries[1].page],
      operation: plan.operation,
      field: plan.field,
      preserve: plan.rules[0]!.quote,
      rule: { kind: "scenario" },
    },
    services,
    regression: plan.regression,
  };
}

export function productOrder(
  repo: string,
  snapshot: WorkOrder["snapshot"],
  raw: unknown,
  analysis: unknown,
  acceptance: unknown,
): WorkOrder {
  const request = ProductRequestSchema.parse(raw);
  const plan = validateAnalysis(request, analysis);
  return { repo, snapshot, module: makeProductModule(request, plan, acceptance, productScope(repo, plan)) };
}
