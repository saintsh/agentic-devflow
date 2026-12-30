import { useState } from "react";
import { useOperation } from "./DeliveryStatus";
import type { NativeIntake } from "../types";
import "./native-intake.css";

async function submit(path: string, body: object) {
  const res = await fetch("/api/native-intake/" + path, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Error(data.error || "无法读取验收方案");
  return data;
}

export function prepareIntake(id: string, plan: NativeIntake) {
  return submit(id + "/prepare", { revision: plan.revision, hash: plan.hash });
}

function Summary({ plan }: { plan: NativeIntake }) {
  const { summary, questions, rules, prepared } = plan;
  return (
    <>
      <div className="intake-heading">
        <strong>{plan.module ?? "待确认模块"}</strong>
        <span className={"badge " + (questions.length ? "badge-amber" : prepared ? "badge-green" : "badge-indigo")}>
          {questions.length ? questions.length + " 项待核对" : prepared ? "原版预检通过" : "可生成独立测试"}
        </span>
      </div>
      {summary && (
        <>
          <div className="intake-metrics">
            <span>
              公开用例 <b>{summary.published}</b>
            </span>
            <span>
              独立用例 <b>{summary.independent}</b>
            </span>
            <span>
              调用方 <b>{summary.callers}</b> 项 · {summary.callerSuites} 组
            </span>
          </div>
          <small>
            建议检查 <code>{summary.source}</code>
          </small>
          {summary.constraint && (
            <div className="intake-constraint">
              <b>源码范围</b>　{summary.constraint}
            </div>
          )}
        </>
      )}
      {questions.length > 0 && (
        <ul className="intake-questions">
          {questions.map((q, i) => (
            <li key={i}>
              <b>
                {q.owner}
                {q.ref ? " · " + q.ref : ""}
              </b>
              　{q.detail}
              {q.suggestion && <div className="intake-suggestion">建议补充　{q.suggestion}</div>}
            </li>
          ))}
        </ul>
      )}
      <details open={rules.length > 0 && rules.length <= 5}>
        <summary>查看 {rules.length} 条规则与验证方式</summary>
        <ol className="intake-rules">
          {rules.map((r) => (
            <li key={r.id}>
              <small>
                {r.id} · {r.source} · {r.covered ? "已匹配测试规则" : "待核对"}
              </small>
              <div>{r.text}</div>
              {r.condition && (
                <div className="intake-check">
                  {r.condition} → {r.expected}
                </div>
              )}
              {r.examples && <div className="intake-check">建议验证边界　{r.examples.join("、")}</div>}
            </li>
          ))}
        </ol>
      </details>
    </>
  );
}

export function suggestedRevision(text: string, plan?: NativeIntake) {
  if (!plan?.questions.length || !plan.questions.every((q) => q.suggestion)) return;
  return [text.trimEnd(), ...plan.questions.map((q) => "- " + q.suggestion)].join("\n");
}

type PreviewProps = {
  title: string;
  prdMarkdown: string;
  targetModule: string;
  figmaUrl: string;
  disabled: boolean;
  onRevise: (prd: string) => void;
  create: (module: string, verify: boolean) => void;
};
export function IntakePreview({
  title,
  prdMarkdown,
  targetModule,
  figmaUrl,
  disabled,
  create,
  onRevise,
}: PreviewProps) {
  const [preview, set] = useState<{ text: string; plan: NativeIntake }>();
  const plan = preview?.text === prdMarkdown ? preview.plan : undefined;
  const revised = suggestedRevision(prdMarkdown, plan);
  const { busy, run, notice } = useOperation();
  const analyze = (text = prdMarkdown) =>
    run("preview", async () => {
      const selected = targetModule.trim();
      const result = await submit("preview", {
        title,
        prdMarkdown: text,
        figmaUrl,
        ...(selected && selected !== "shared" ? { targetModule: selected } : {}),
      });
      set({ text, plan: result });
    });
  const adopt = () => {
    if (revised) {
      onRevise(revised);
      void analyze(revised);
    }
  };
  return (
    <section className="native-intake" aria-label="新需求验收方案">
      <div className="intake-heading">
        <strong>新 Reference 需求</strong>
        <button
          className="btn btn-secondary btn-sm"
          disabled={disabled || !!busy || !title.trim() || !prdMarkdown.trim()}
          onClick={() => void analyze()}
        >
          {busy ? "分析中…" : "分析 PRD"}
        </button>
      </div>
      {!plan && <small>提取条件、预期和待决问题。分析不会创建需求或调用模型。</small>}
      <details>
        <summary>支持的规则与示例</summary>
        <p>
          <b>角色标签过滤</b>　隐藏标签「剧透」和「Spoiler」。匹配忽略大小写，去掉首尾空白。
        </p>
        <p>
          <b>角色标签合并空白</b>
          　去掉首尾空白，把内部连续空白合并为一个空格。忽略大小写去重，保留首次出现的大小写和服务端顺序。
        </p>
        <p>
          <b>群聊标签去重</b>
          　去掉首尾空白并丢弃空标签。保留别名映射和当前语言翻译。按翻译后标签的完整文本精确去重，保持先后顺序。
        </p>
        <p>
          <b>角色简介回退</b>　description 和 bio 首尾去除空白和 U+200B。description 为空时使用 bio，均为空时返回空串。
        </p>
        <p>
          <b>昵称模板替换</b>　用户和角色昵称按字面值插入。只展开原模板一次。
        </p>
      </details>
      {notice}
      {plan && (
        <div aria-live="polite" className="intake-result">
          <Summary plan={plan} />
          {revised && (
            <div className="intake-adopt">
              <button className="btn btn-sm" disabled={!!busy || disabled} onClick={adopt}>
                采纳建议并重新分析
              </button>
              <small>将以上 {plan.questions.length} 条建议追加到当前草稿，可继续编辑。</small>
            </div>
          )}
          {plan.module &&
            (targetModule === "shared" || !targetModule.trim() || plan.module === targetModule.trim()) && (
              <button
                className={plan.questions.length ? "btn btn-secondary btn-sm" : "btn btn-sm"}
                disabled={!!busy || disabled}
                onClick={() => create(plan.module!, plan.enabled)}
              >
                {plan.enabled
                  ? "按方案创建并运行原版预检"
                  : plan.questions.length
                  ? "仅保存需求，保留待核对项"
                  : "按建议模块创建需求"}
              </button>
            )}
        </div>
      )}
    </section>
  );
}

type PanelProps = { reqId: string; plan: NativeIntake; editing: boolean; onRefresh: () => Promise<void> };
export function IntakePanel({ reqId, plan, editing, onRefresh }: PanelProps) {
  const { busy, run, notice } = useOperation();
  const ready = plan.prepared;
  return (
    <section className="native-intake" aria-label="当前需求验收方案">
      <Summary plan={plan} />
      {notice}
      {plan.problem ? (
        <p role="alert">{plan.problem}</p>
      ) : ready ? (
        <>
          <p>原版回归通过 {ready.regression} 项，预期失败与正向对照均已核对。待研发登记后方可委托开发。</p>
          <details>
            <summary>配置归档 · {ready.profile.slice(0, 12)}</summary>
            <p>
              工程基线 <code>{ready.head}</code>
            </p>
            <p>
              相对验收归档目录 <code>{ready.file}</code>
            </p>
          </details>
        </>
      ) : plan.enabled ? (
        <>
          <p>使用已登记工程的原版代码运行本地 Jest，核对失败用例和对照用例。不调用模型，不执行设备操作。</p>
          <button
            className="btn btn-secondary btn-sm"
            disabled={!!busy || editing || plan.running}
            onClick={() =>
              void run("check", async () => {
                await prepareIntake(reqId, plan);
                await onRefresh();
              })
            }
          >
            {busy || plan.running ? "预检中…" : "运行原版预检"}
          </button>
        </>
      ) : plan.summary ? (
        <p>
          需配置 <code>AOS_NATIVE_INTAKE_REPO</code> 后才能在本机运行预检。
        </p>
      ) : null}
    </section>
  );
}
