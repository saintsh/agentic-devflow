import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { generateBudget, preflightBudget } from "@client-agent-os/cli-drivers";
import { routingReport, scheduleModel } from "@client-agent-os/context-memory";
import type { RoutingReport } from "@client-agent-os/core-types";
import { DeliveryError } from "@client-agent-os/durable-engine";
import { loadRuntimeParent } from "./target-acceptance.js";
import { projectIndex, targetRuntime, type FlowReport } from "@client-agent-os/verifier-engine/native";
import { runVerificationWorker } from "./native-drafts.js";
import { FlowDrafts, rebuildFlow, type RegisteredBaseline } from "./native-flow.js";
import { registerNative } from "./native-registry.js";
import { readReplayFile } from "./quality-replay.js";

export function loadRoutingReport(file?: string) {
  if (!file) return;
  try {
    return routingReport(readReplayFile(file));
  } catch {
    throw Error("模型调度归档无效，请核对每组配置、回执及摘要");
  }
}

type Registration = Parameters<typeof registerNative>;
// Keep the existing registry, its job lookup and the draft proof pipeline. The
// host owns this adapter. No request parameter can supply a CLI argument.
export function registerWithRouting(
  store: Registration[0],
  options: Registration[1],
  report?: RoutingReport,
  runtimeParentFile?: string,
  assertHistory?: () => void,
  registeredBaseline?: () => RegisteredBaseline | undefined
) {
  const flow = options.flow;
  const route = flow?.profile.routing;
  if (!flow || !route) return registerNative(store, options);
  if (flow.auth || options.knowledge || options.team || options.registry || options.profile)
    throw new DeliveryError("模型调度只允许独立、无知识注入的本机草稿", 403);
  if (
    route.mode === "adaptive" &&
    (!report || route.evidence !== report.digest || scheduleModel(route.risk, report).arm !== route.arm)
  )
    throw new DeliveryError("模型调度档位与冻结复盘不符", 403);
  const needsTarget = !!flow.profile.governance && flow.profile.observations === "jest-read-v7";
  const parent = runtimeParentFile ? loadRuntimeParent(runtimeParentFile, flow.profile) : undefined;
  if (parent && !needsTarget) throw new DeliveryError("未授权的运行环境复验", 403);
  if (parent) store.tasks.nativeParentReceipt = parent.receipt;
  if (needsTarget)
    store.tasks.nativeTarget = () => ({
      fingerprint: targetRuntime(flow.profile.repo).fingerprint,
      ...(parent ? { parent: parent.receipt } : {}),
    });
  const registered = registerNative(store, options);
  const output = join(dirname(flow.objects), "routing");
  const drafts = new FlowDrafts(
    store,
    flow.profile,
    flow.file,
    flow.objects,
    options.hidden,
    {
      preflight: (root, file, signal) => preflightBudget(root, file, signal, route),
      generate: (root, request, signal, repair) => {
        assertHistory?.();
        if (!!repair !== !!parent || (repair && repair.previous !== parent?.turn.proposal))
          throw new DeliveryError("调度模式禁止追加生成");
        return generateBudget(
          root,
          request,
          signal,
          route,
          (metrics) => {
            mkdirSync(output, { recursive: true, mode: 0o700 });
            writeFileSync(join(output, randomUUID() + ".json"), JSON.stringify(metrics), { flag: "wx", mode: 0o600 });
          },
          flow.profile.observations,
          repair,
          flow.profile.units[0]?.shared?.index ? projectIndex(flow.profile.repo).content : undefined
        );
      },
      verify: (flow, signal) => runVerificationWorker<FlowReport>({ flow }, signal),
      prepareWhileChecking: true,
      registeredBaseline: registeredBaseline && !parent ? () => {
        assertHistory?.();
        return registeredBaseline();
      } : undefined,
      rebuild: (...args) => {
        assertHistory?.();
        return rebuildFlow(...args);
      },
    },
    undefined,
    parent
  );
  registered.modules.get(flow.profile.module)!.drafts = drafts;
  const previous = store.tasks.nativeSpec!;
  store.tasks.nativeSpec = (r) => (r.targetModule === flow.profile.module ? drafts.spec(r) : previous(r));
  return registered;
}
