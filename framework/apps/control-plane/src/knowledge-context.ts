import type { RequirementRecord } from "@client-agent-os/durable-engine";
import { DeliveryError } from "@client-agent-os/durable-engine";
import type { EngineeringLibrary } from "./engineering-library.js";
import { engineeringContext, searchKnowledge, knowledgeHash } from "@client-agent-os/context-memory";
import type { KnowledgeQuery } from "@client-agent-os/core-types";

type Task = Pick<RequirementRecord, "reqId" | "title" | "targetModule" | "platforms" | "prdMarkdown">;
type Baseline = { module: string; head: string; tree: string };
function queryFor(r: Task) {
  return { text: (r.title + " " + r.prdMarkdown).slice(0, 4096), platforms: r.platforms, requirementId: r.reqId };
}
function bound(r: Task, p: Baseline): KnowledgeQuery {
  if (r.targetModule !== p.module || !p.module.startsWith("reference/")) throw new DeliveryError("工程知识模块不匹配");
  return { ...queryFor(r), scope: p.module, head: p.head, tree: p.tree };
}
// The workbench may show neighboring evidence. The host alone derives the development scope.
export function knowledgeForRequirement(library: EngineeringLibrary, r: Task, p?: Baseline) {
  const view = library.view();
  const context = p ? engineeringContext(view, bound(r, p)) : undefined;
  return {
    digest: view.digest,
    revision: view.revision,
    citations: context?.citations ?? [],
    hits: searchKnowledge(view, queryFor(r), 5),
  };
}

export function prepareKnowledgeTurn(library: EngineeringLibrary | undefined, r: Task, p: Baseline) {
  if (!library) return { prd: r.prdMarkdown, receipt: undefined, check: () => {} };
  const query = bound(r, p),
    first = library.context(query);
  const { block, ...receipt } = first;
  return {
    // Only the ephemeral model copy is enriched. Never mutate the PRD, answers, profile or acceptance contract.
    prd: block ? r.prdMarkdown + "\n\n" + block : r.prdMarkdown,
    receipt,
    check() {
      if (!first.citations.length) return;
      const next = library.context(query);
      if (knowledgeHash(first.citations) !== knowledgeHash(next.citations) || block !== next.block)
        throw new DeliveryError("本轮引用的知识已经失效，停止接收草稿");
    },
  };
}
