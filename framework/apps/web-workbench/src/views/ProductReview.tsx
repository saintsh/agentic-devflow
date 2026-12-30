import { useState } from "react";
import { reviewProgress } from "../lib/product";
import { ProductDecisionSchema, productRoles } from "../../../../packages/core-types/src/product-review";
import type {
  ProductDecision,
  ProductReviewItem,
  ProductReviewView,
} from "../../../../packages/core-types/src/index";
export const roleName = (id: string) =>
  ({
    requester: "产品",
    designer: "设计",
    qa: "QA",
    rd: "研发",
    admin: "管理员",
    auditor: "审计",
    owner: "负责人",
  })[id] ?? id;
const phases = {
  waiting: "待工程证据",
  question: "待产品澄清",
  changes: "待新修订",
  pending: "待确认",
  reviewed: "本轮已确认",
};
const actions = { answer: "记录澄清", accept: "确认通过", return: "退回修订" };
export function ProductReview({
  team,
  item,
  send,
  disabled,
}: {
  team: ProductReviewView;
  item: ProductReviewItem;
  disabled: boolean;
  send: (decision: ProductDecision) => Promise<void>;
}) {
  const [note, setNote] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const valid = ProductDecisionSchema.shape.note.safeParse(note).success;
  const submit = async (action: ProductDecision["action"]) => {
    if (busy || disabled || !item.allowed.includes(action) || !valid) return;
    setBusy(true);
    setError("");
    try {
      await send({ ticket: item.ticket, cursor: item.cursor, subject: item.subject, action, note: note.trim() });
      setNote("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "记录失败，请刷新核对。");
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset className="prd-review" data-phase={item.phase}>
      <legend>
        {team.mode === "isolated" ? "隔离演练" : "团队复核"}　·　第 {item.revision} 版
      </legend>
      <p>
        <strong>
          {item.revision > 1 && item.receipt ? "修订稿工程验收通过 · " : ""}
          {phases[item.phase]}
        </strong>
        {item.phase === "pending" && "　" + item.pending.map(roleName).join(" / ")}
        {item.receipt && <code>　{item.receipt.slice(0, 12)}</code>}
      </p>
      <ol className="prd-progress" aria-label="本轮确认顺序">
        {productRoles.map((role) => {
          const state = reviewProgress(item, role);
          return (
            <li key={role} data-confirmed={state === "已确认"}>
              <b>{roleName(role)}</b>
              {state}
            </li>
          );
        })}
      </ol>
      {item.revision > 1 && <p>当前回执对应第 {item.revision} 版。历史版本的确认不计入本轮。</p>}
      {item.phase === "pending" && !item.allowed.length && (
        <p>
          {item.pending.includes("requester")
            ? "等待产品确认后，设计和 QA 可分别复核。"
            : "等待 " + item.pending.map(roleName).join("、") + " 完成本轮确认。"}
        </p>
      )}
      {item.decisions.map((d, i) => (
        <p key={i} className="review-line">
          <b>
            {roleName(d.role)} · {actions[d.action]}
          </b>
          {!d.active && "（身份已失效）"}　<time dateTime={d.at}>{new Date(d.at).toLocaleString("zh-CN")}</time>
          <br />
          {d.note}
        </p>
      ))}
      {item.next && (
        <p className="product-reason">
          {roleName(item.next.source)}发起第 {item.next.revision} 版修订草稿　{item.next.id.slice(0, 10)}
          <br />
          {item.next.reason}
          <br />
          等待新工程回执，届时由产品、设计和 QA 重新确认。
        </p>
      )}
      {!!item.allowed.length && (
        <>
          <label>
            处理意见
            <textarea
              name="review-note"
              autoComplete="off"
              disabled={disabled || busy}
              value={note}
              maxLength={1000}
              placeholder={
                team.role === "designer"
                  ? "记录设计走查结论或需要修改的细节"
                  : team.role === "qa"
                    ? "记录测试范围、结果或复现步骤"
                    : "说明产品判断及验收依据"
              }
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          {note && !valid && <small>请输入 2 至 1,000 字的有效意见，避免控制字符。</small>}
          <div className="review-actions">
            {item.allowed.map((a) => (
              <button
                key={a}
                type="button"
                data-action={a}
                onClick={() => void submit(a)}
                disabled={disabled || busy || !valid}
              >
                {actions[a]}
              </button>
            ))}
          </div>
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </fieldset>
  );
}
