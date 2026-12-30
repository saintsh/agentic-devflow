import type {
  DeliveryGoal,
  ProductReviewItem,
  ProductReadiness,
  ProductReviewView,
  ProductStatus,
  deliveryVerdict,
} from "../../../../packages/core-types/src/index";

export type ProductDesk = {
  team?: ProductReviewView;
  pin: string;
  planned: number;
  goal: DeliveryGoal;
  rows: ProductStatus[];
  delivered: number;
  first: number;
  tokens: number | null;
  ms: number | null;
  verdict: ReturnType<typeof deliveryVerdict> | null;
};

export type ProductArchive = Pick<
  ProductDesk,
  "pin" | "planned" | "first" | "delivered" | "tokens" | "ms" | "goal"
> & {
  rows: Pick<ProductStatus, "id" | "receipt" | "status" | "stage" | "tokens">[];
  gate: ProductReadiness;
  members: { ticket: string; revision: number; receipt: string; extraTitle?: string }[];
  replay: { ticket: string; checks: number; tests: number; receipt: string; ms: number; tokens: number };
  phaseTokens: { analysis: number; acceptance: number; code: number };
};

declare const __LOCAL_PRODUCT_ARCHIVE__: ProductArchive | null;

export function matchingArchive(desk: ProductDesk, host: string, archive: ProductArchive | null) {
  if (
    !archive ||
    desk.team ||
    !["localhost", "127.0.0.1", "[::1]"].includes(host) ||
    !desk.verdict ||
    archive.pin !== desk.pin ||
    archive.planned !== desk.planned ||
    archive.first !== desk.first ||
    archive.delivered !== desk.delivered ||
    archive.tokens !== desk.tokens ||
    archive.ms !== desk.ms ||
    archive.goal.firstPassBps !== desk.goal.firstPassBps ||
    archive.goal.maxWallMs !== desk.goal.maxWallMs ||
    archive.goal.maxTokensPerFirst !== desk.goal.maxTokensPerFirst ||
    desk.rows.length !== archive.rows.length
  )
    return;
  const same = archive.rows.every((a) =>
    desk.rows.some(
      (r) =>
        r.id === a.id &&
        r.status === a.status &&
        r.stage === a.stage &&
        r.receipt === a.receipt &&
        r.tokens === a.tokens,
    ),
  );
  return same ? archive : undefined;
}

const preview = typeof __LOCAL_PRODUCT_ARCHIVE__ === "undefined" ? null : __LOCAL_PRODUCT_ARCHIVE__;

export function localArchive(desk: ProductDesk) {
  return matchingArchive(desk, window.location.hostname, preview);
}

export function perFirst(desk: Pick<ProductDesk, "tokens" | "first">) {
  return desk.tokens && desk.first > 0 ? desk.tokens / desk.first : null;
}

export const number = (n: number | null) =>
  n === null ? "待核对" : n.toLocaleString("zh-CN", { maximumFractionDigits: 2 });

export function nextStep(row: ProductStatus) {
  if (row.status === "clarify") {
    const reason = row.question || row.reason || "";
    if (
      row.stage === "acceptance" &&
      /(?:只能检查|无法验证|不支持|无法校验|校验能力)/.test(reason) &&
      /(?:工具|场景格式|输入参数|校验器|验证器|检查返回值)/.test(reason)
    ) {
      return {
        label: "验收工具待核对",
        hint: "建议由验证工具维护者核对检查能力，并保留产品原文。",
        technical: true,
      };
    }
    return { label: "产品待澄清", hint: "请产品确认预期结果、边界条件和不应改变的行为。", technical: false };
  }
  if (row.status === "blocked" || row.status === "interrupted") {
    return { label: "工程待排查", hint: "请研发核对最近执行记录和回执，确认中断原因。", technical: true };
  }
}

// A returned item is not a new candidate. Only use the server's current subject and allowed actions.
export function reviewProgress(item: ProductReviewItem, role: "requester" | "designer" | "qa") {
  if (item.phase === "changes") return "待新稿";
  if (item.phase === "waiting") return "待工程";
  if (item.phase === "question") return role === "requester" ? "待澄清" : "待产品";
  if (role !== "requester" && item.pending.includes("requester")) return "待产品";
  if (item.pending.includes(role)) return "待确认";
  return item.decisions.some((d) => d.role === role && d.action === "accept" && d.active) ? "已确认" : "待核对";
}
