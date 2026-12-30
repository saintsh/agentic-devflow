import { contextCost, focusedPrompt } from "./context-cost.js";
import { semanticContract, testGenerationContract, counterContract, observationContract, rejectionContract, type NativeFlow, modelBudgets, RoutingSchema, type Routing } from "@client-agent-os/core-types";
import { createHash } from "node:crypto";
import { writeFileSync, unlinkSync, lstatSync, mkdtempSync, realpathSync, readFileSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import {
  flowPrompt, preloadFlow, type FlowProposal,type PublicCorrection,
  isolatedProcess,
  preflightNativeCodex,
  readFlowProposal,
  type FlowRequest,
  type FlowTurn,
} from "./native-codex.js";

export function checkBudget(route: Routing, catalog: unknown) {
  const { model, effort } = modelBudgets[RoutingSchema.parse(route).arm];
  const entries = (
    catalog as {
      models?: {
        slug: string;
        visibility: string;
        supported_in_api: boolean;
        supported_reasoning_levels?: { effort: string }[];
      }[];
    }
  )?.models;
  if (
    !Array.isArray(entries) ||
    !entries.some(
      (entry) =>
        entry?.slug === model &&
        entry.visibility === "list" &&
        entry.supported_in_api === true &&
        Array.isArray(entry.supported_reasoning_levels) &&
        entry.supported_reasoning_levels.some((level) => level.effort === effort)
    )
  )
    throw Error("Codex 本机目录未确认指定模型或推理档位，已阻断派发");
  return { model, effort };
}
function available(route: Routing) {
  const file = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json");
  return checkBudget(route, JSON.parse(readFileSync(file, "utf8")));
}
function flags(route: Routing) {
  const { model, effort } = modelBudgets[RoutingSchema.parse(route).arm];
  return ["--model", model, "-c", "model_reasoning_effort=" + JSON.stringify(effort)];
}

// Match the native-flow permissions, regardless of the chosen budget.
export function routedArgs(root: string, cwd: string, route: Routing) {
  return [
    "exec",
    "--json",
    "--strict-config",
    "--ignore-user-config",
    "--ephemeral",
    "--skip-git-repo-check",
    "--cd",
    cwd,
    ...flags(route),
    "-c",
    'default_permissions="draft"',
    "-c",
    'permissions.draft.filesystem={":minimal"="read",":workspace_roots"="write",' + JSON.stringify(root) + '="read"}',
    "-c",
    "permissions.draft.network.enabled=false",
    "-c",
    'approval_policy="never"',
    "-c",
    'web_search="disabled"',
    "-c",
    'shell_environment_policy.inherit="core"',
    "--disable",
    "multi_agent",
    "--disable",
    "multi_agent_v2",
    "--disable",
    "apps",
    "--enable",
    "shell_tool",
    "-",
  ];
}
export async function preflightBudget(root: string, hidden: string, signal: AbortSignal, route: Routing) {
  const cli = await preflightNativeCodex(root, hidden, signal);
  const { model, effort } = available(route);
  await isolatedProcess(
    "codex",
    [
      "app-server",
      "--strict-config",
      "--print-startup-config",
      "-c",
      "model=" + JSON.stringify(model),
      "-c",
      "model_reasoning_effort=" + JSON.stringify(effort),
    ],
    { cwd: tmpdir(), signal, timeoutMs: 15000, login: true }
  );
  return cli;
}
export function routedMetrics(output: string, route: Routing) {
  return measureSession(output, route, true);
}

// A data-only inference can answer from pinned context without shell access.
// Code generation and pre-existing native flows still require tool evidence.
export function readStructuredTurn(output: string, route: Routing) {
  const events = output.trim().split("\n").map(line => JSON.parse(line));
  const messages = events.filter(e => e.type === "item.completed" && e.item?.type === "agent_message");
  const last=messages.at(-1)?.item?.text;
  const metrics=measureSession(output,route,false);
  if(!metrics.commands && (!messages.length||typeof last!=="string"||!last.trim()))throw Error("分析结果缺失");
  return {metrics,last};
}
function measureSession(output:string,route:Routing, requireTool:boolean){
  const events = output
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const completed = events.filter((e) => e.type === "turn.completed");
  const calls = events.filter((e) => e.type === "item.completed" && e.item?.type === "command_execution").map((e) => e.item);
  const commands = calls.length;
  const target = modelBudgets[route.arm];
  const observed = events.flatMap((e) => [e.model, e.usage?.model]).filter((m) => typeof m === "string");
  if (
    completed.length !== 1 ||
    (requireTool && !commands) ||
    events.some((e) => ["error", "turn.failed"].includes(e.type)) ||
    observed.some((m) => m !== target.model) ||
    events.some((e) => e.reasoning_effort != null && e.reasoning_effort !== target.effort)
  )
    throw Error("原生会话记录不完整或调度不符");
  const count = (key: string) => {
    const v = completed[0].usage?.[key];
    return Number.isSafeInteger(v) && v >= 0 ? (v as number) : null;
  };
  const input = count("input_tokens"),
    cached = count("cached_input_tokens"),
    outputCount = count("output_tokens");
  if (input !== null && cached !== null && cached > input) throw Error("缓存 Token 超过总输入");
  return {
    commands,
    context: contextCost(calls),
    usage: { input, cached, output: outputCount },
    routing: { ...target, arm: route.arm, observed: !!observed.length },
  };
}
export type BudgetReceipt = Omit<FlowTurn, "proposal"> & Pick<ReturnType<typeof routedMetrics>, "routing">;
export function budgetPrompt(root: string, request: FlowRequest, observations?: NativeFlow["observations"]) {
  const counters = observations === counterContract.version;
  const semantic = observations === semanticContract.version;
  const scoped = semantic || observations === testGenerationContract.version;
  const next = scoped || counters || observations === rejectionContract.version;
  // The automatic clarification often repeats the entire PRD. Keep all distinct decisions.
  const decisions = next ? [...new Set(request.decisions)].filter((d) => d !== request.prd) : request.decisions;
  const prompt = semantic && request.contract === "host-v2" && request.units.every((u) => !u.shared)
    ? focusedPrompt(root, { ...request, decisions })
    : flowPrompt(root, { ...request, decisions });
  if (!observations) return prompt;
  if (request.contract !== "host-v2" || (!next && observations !== observationContract.version)) throw Error("测试契约版本无效");
  if (scoped) {
    const units = request.units;
    if (!units.length || units.some(u => !u.callCounters || !u.firstArguments || (semantic && !u.semantics)))
      throw Error("缺少测试读取能力");
    const {maxDepth, maxNodes} = testGenerationContract.comparison;
    return [
      prompt, observations, ...testGenerationContract.review.map(rule =>
        semantic && rule.startsWith("For async errors") ? semanticContract.rejection : rule),
      ...(semantic ? semanticContract.rules : []),
      ...(semantic && units.some((u) => u.shared) ? [
        "Group related shell reads. Start with the named source and test paths, locate callers with scoped searches and inspect the relevant lines. Use existing typed fixtures. Write full files by editing copies in scratch. Avoid dumping large trees or echoing files already read.",
      ] : []),
      ...(units.some(u => u.callCounters!.length) ? ["Count example", observationContract.count] : []),
      ...(units.some(u => u.firstArguments!.length) ? [
        "Only for firstArguments names. Map exactly ([value]) => value directly into a standalone toEqual array.",
        "Expect only literal primitives or plain literal records (depth <= " + maxDepth + ", total nodes <= " + maxNodes +
          "). No variables, spreads, expressions, callbacks, dynamic keys or nested arrays.",
        observationContract.projection,
      ] : []),
    ].join("\n");
  }
  return [
    prompt,
    "Additional verified test forms " + observations,
    observationContract.guidance,
    observationContract.count,
    observationContract.projection,
    ...(next ? [rejectionContract.guidance] : []),
    ...(counters ? [counterContract.guidance] : []),
  ].join("\n");
}
export async function generateBudget(
  root: string,
  request: FlowRequest,
  signal: AbortSignal,
  route: Routing,
  record: (r: BudgetReceipt) => void,
  observations?: NativeFlow["observations"],
  repair?: {previous:FlowProposal;feedback:PublicCorrection},
  index?: string
) {
  if (request.contract !== "host-v2") throw Error("调度要求 host-v2");
  available(route);
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "aos-routed-")));
  try {
    if(repair) {
      if(!repair.feedback.locked || observations!=="jest-read-v7")throw Error("目标环境修复需要冻结的测试");
      preloadFlow(cwd,repair.previous,request.units.length);
    }
    const pin=request.units.find(u=>u.shared?.index)?.shared?.index;
    const indexFile=join(cwd,"project-index.tsv");
    if(pin || index!==undefined){
      if(!index || createHash("sha256").update(index).digest("hex")!==pin || !request.units.every(u=>u.shared?.index===pin))throw Error("工程索引与派发范围不符");
      writeFileSync(indexFile,index,{mode:0o400,flag:"wx"});
    }
    const input = repair ? flowPrompt(root,request,repair.feedback) : budgetPrompt(root, request, observations),
      start = Date.now();
    const output = await isolatedProcess("codex", routedArgs(root, cwd, route), {
      cwd,
      signal,
      timeoutMs: 420000,
      login: true,
      input,
    });
    const receipt = {
      ...routedMetrics(output, route),
      elapsedMs: Date.now() - start,
      promptHash: createHash("sha256").update(input).digest("hex"),
    };
    // Account even for a completed turn whose files fail host validation.
    record(receipt);
    if(pin){
      if(!lstatSync(indexFile).isFile() || readFileSync(indexFile,"utf8")!==index)throw Error("工程索引已变化");
      unlinkSync(indexFile);
    }
    return { ...receipt, proposal: readFlowProposal(cwd, request.units.length,repair?.previous) };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
