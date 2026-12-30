import { useFormDraft } from "../lib/inboxDrafts";
import { useState } from "react";
import type { RequirementView } from "../types";
import { useOperation } from "./DeliveryStatus";
import "./native-draft.css";

type Kind = "design" | "qa";
const blank = (kind: Kind) => ({ kind, platform: "android", title: "", steps: "", expected: "", reference: "" });
type Issue = ReturnType<typeof blank>;
const platformName = (p: string) => (p === "ios" ? "iOS" : "Android");

export function NativeFeedback({
  req,
  onRefresh,
  onSelect,
  kind,
  focus,
}: {
  req: RequirementView;
  focus?: string | null;
  onRefresh: () => Promise<void>;
  onSelect?: (id: string) => void;
  kind?: Kind;
}) {
  const initialPlatform = kind === "qa" ? req.qaBugs.find(b => b.bugId === focus)?.platform :
    req.uiIssues.find(i => i.issueId === focus)?.platform;
  const [issues, set, saved] = useFormDraft<Issue[]>(req, kind === "qa" ? "native-qa" : kind === "design" ? "native-design" : "native-review",
    [{ ...blank(kind ?? "design"), platform: initialPlatform ?? "android" }]);
  const [selected, setPlatform] = useState<string>(initialPlatform ?? "");
  const { run, busy, notice } = useOperation();
  const c = req.candidate,
    pending = req.nativeRepair;
  const task = req.cockpit?.tasks.find((j) => j.jobId === pending?.jobId);
  const reviews = req.nativeReviews ?? [];
  const history = [
    ...req.uiIssues.map((i) => ({
      kind: "design",
      platform: i.platform,
      title: i.note,
      id: i.issueId,
      summary: i.humanSummary,
      done: i.status === "accepted",
    })),
    ...req.qaBugs.map((b) => ({
      kind: "qa",
      platform: b.platform,
      title: b.title + "\n" + b.description,
      id: b.bugId,
      summary: b.humanSummary,
      done: b.status === "closed",
    })),
  ].filter((i) => !kind || i.kind === kind);
  if (!c?.native || !req.native?.scope) return <p>等待正式候选。</p>;
  const scope = {
    revision: req.revision,
    candidateId: c.id,
    manifestHash: c.manifestHash,
    attemptId: c.attemptId,
    scope: req.native.scope,
  };
  const send = async (op: string, values: object, token?: string) => {
    const res = await fetch("/api/requirements/" + req.reqId + "/native-" + op, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: JSON.stringify({ ...scope, ...values }),
    });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || "请求未完成，请刷新");
    if (op === "repairs") set(undefined);
    if (data.jobId) onSelect?.(data.jobId);
    await onRefresh();
  };
  const patch = (index: number, value: Partial<Issue>) =>
    set(issues.map((i, n) => (index === n ? { ...i, ...value } : i)));
  const role = kind === "design" ? "designer" : "qa";
  const both = req.platforms.length === 2 && !reviews.some(r => r.role === role);
  const platform = selected && (selected !== "both" || both) ? selected :
    both ? "both" : req.platforms.find(p => !reviews.some(r => r.platform === p && r.role === role)) ?? "android";
  const targets = platform === "both" ? req.platforms : [platform];
  const signed = reviews.find((r) => r.platform === platform && r.role === role);
  const canReport = !req.native.crossPage && req.native.mode === "review" && req.native.promotion && req.readiness.codeVerified;
  return (
    <section className="native-feedback" aria-label="修复与人工验收">
      <div className="native-head">
        <strong>{kind === "design" ? "设计师人工走查" : kind === "qa" ? "QA 功能验收" : "设计问题与 QA 缺陷"}</strong>
        <span className="badge badge-neutral">
          {reviews.length}/{req.platforms.length * 2} 项人工签收
        </span>
      </div>
      <p>
        候选 {c.id.slice(-12)} ·{" "}
        {pending
          ? "正在处理本轮反馈，暂停提测与签收"
          : req.readiness.readyForQa
          ? "双端真机冒烟已通过"
          : "双端真机冒烟通过后开放签收"}
      </p>
      {history.map((i) => (
        <details key={i.id} data-focused-item={i.id} open={i.id === focus}>
          <summary>
            {platformName(i.platform)} · {i.kind === "design" ? "设计" : "QA"} · {i.title.split("\n")[0]} ·{" "}
            {i.done
              ? "已确认"
              : pending?.ids.includes(i.id)
              ? "修复中"
              : i.kind === "design"
              ? "待设计师走查"
              : "待 QA 复验"}
          </summary>
          <p className="native-note">{i.title}</p>
          {!i.done && <small>{i.summary}</small>}
        </details>
      ))}
      {notice}
      {req.native.crossPage && <p>跨页面问题请通过「修订需求」更新规则，再重新验收。</p>}
      {pending ? (
        <p role="status">
          {task?.error ?? task?.summary ?? "修复已登记，进度见原生开发与草稿"} · {pending.jobId.slice(0, 12)}
          {onSelect && (
            <button className="btn btn-secondary btn-sm" onClick={() => onSelect(pending.jobId)}>
              查看修复记录
            </button>
          )}
        </p>
      ) : (
        canReport && (
          <details className="native-issue">
            <summary>登记问题并交给 Codex 修复{saved && " · 有草稿"}</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void run("submit", () =>
                  send("repairs", {
                    requestId: crypto.randomUUID(),
                    issues: issues.map((i) => ({ ...i, reference: i.reference.trim() || undefined })),
                  })
                );
              }}
            >
              {saved && <div className="wb-draft-hint">草稿仅在当前页签保留
                <button type="button" className="wb-link" disabled={!!busy} onClick={() => set(undefined)}>清除草稿</button>
              </div>}
              {issues.map((i, n) => (
                <fieldset key={n}>
                  <legend>问题 {n + 1}</legend>
                  <div className="native-head">
                    {!kind && (
                      <select
                        className="select"
                        aria-label="问题类型"
                        value={i.kind}
                        onChange={(e) => patch(n, { kind: e.target.value as Kind })}
                      >
                        <option value="design">设计问题</option>
                        <option value="qa">QA Bug</option>
                      </select>
                    )}
                    <select
                      className="select"
                      aria-label="问题平台"
                      value={i.platform}
                      onChange={(e) => patch(n, { platform: e.target.value })}
                    >
                      {req.platforms.map((p) => (
                        <option value={p} key={p}>
                          {platformName(p)}
                        </option>
                      ))}
                    </select>
                    {issues.length > 1 && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => set(issues.filter((_, j) => j !== n))}
                      >
                        移除
                      </button>
                    )}
                  </div>
                  <label>
                    问题标题
                    <input
                      className="input"
                      required
                      minLength={2}
                      maxLength={140}
                      value={i.title}
                      onChange={(e) => patch(n, { title: e.target.value })}
                    />
                  </label>
                  <label>
                    复现步骤与实际表现
                    <textarea
                      className="input"
                      required
                      minLength={2}
                      maxLength={1200}
                      value={i.steps}
                      onChange={(e) => patch(n, { steps: e.target.value })}
                    />
                  </label>
                  <label>
                    期望行为
                    <textarea
                      className="input"
                      required
                      minLength={2}
                      maxLength={1200}
                      value={i.expected}
                      onChange={(e) => patch(n, { expected: e.target.value })}
                    />
                  </label>
                  <label>
                    设计节点或证据编号（可选）
                    <input
                      className="input"
                      maxLength={512}
                      minLength={2}
                      value={i.reference}
                      onChange={(e) => patch(n, { reference: e.target.value })}
                    />
                  </label>
                </fieldset>
              ))}
              <p>仅处理已授权模块内的低风险展示问题。保留原候选，修复稿须独立复建和批准。请勿填写用户隐私或凭证。</p>
              <div className="native-head">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={issues.length >= 6}
                  onClick={() => set([...issues, blank(kind ?? "qa")])}
                >
                  添加问题
                </button>
                <button className="btn btn-sm" disabled={!!busy}>
                  提交 {issues.length} 项修复
                </button>
              </div>
            </form>
          </details>
        )
      )}
      {kind === "qa" && (
        <details open>
          <summary>需求验收用例 · {req.testCases.length} 项</summary>
          {req.testCases.map((t) => (
            <p key={t.caseId}>
              {t.caseId} · {t.title}
            </p>
          ))}
        </details>
      )}
      {kind && !pending && req.readiness.readyForQa && (
        <>
          <select
            aria-label="签收平台"
            className="select"
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
          >
            {both && <option value="both">Android 和 iOS 分别确认，一次提交</option>}
            {req.platforms.map((p) => (
              <option value={p} key={p}>
                {platformName(p)}
              </option>
            ))}
          </select>
          {initialPlatform && platform !== initialPlatform ? (
            <p role="status">
              当前定位的 {focus} 属于 {platformName(initialPlatform)}，请先核对签收平台。{" "}
              <button className="btn btn-secondary btn-sm" onClick={() => setPlatform(initialPlatform)}>
                返回 {platformName(initialPlatform)}
              </button>
            </p>
          ) : signed ? (
            <p>
              {signed.reviewer} 已签收 · {signed.note}
            </p>
          ) : !req.native.signoffEnabled ? (
            <p>待配置本地签收身份</p>
          ) : (
            <form
              key={platform}
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget,
                  data = new FormData(form);
                const entries = targets.map(p => ({
                  platform: p,
                  note: data.get("note-" + p),
                  caseIds: kind === "qa" ? req.testCases.map(c => c.caseId) : [],
                  issueIds: history.filter(i => i.platform === p).map(i => i.id),
                }));
                const token = String(data.get("token"));
                (form.elements.namedItem("token") as HTMLInputElement).value = "";
                void run("sign", async () => {
                  await send("signoff", platform === "both" ? {role, reviews:entries} : {role, ...entries[0]}, token);
                  setPlatform("");
                });
              }}
            >
              {targets.map(p => <fieldset key={p}>
                <legend>{platformName(p)}</legend>
                <label>人工验收记录
                  <input className="input" name={"note-" + p} minLength={2} maxLength={1200} required />
                </label>
                <label>
                  <input type="checkbox" required /> 已在本轮 {platformName(p)} 安装包逐项确认
                  {kind === "qa" ? "需求用例及缺陷复测" : "设计稿与走查问题"}
                </label>
              </fieldset>)}
              <label>
                个人签收凭证
                <input className="input" name="token" type="password" autoComplete="off" required />
              </label>
              <button className="btn btn-sm" disabled={!!busy}>
                签收{platform === "both" ? "双端" : platformName(platform)}{kind === "qa" ? " QA 结果" : "设计走查"}
              </button>
            </form>
          )}
        </>
      )}
    </section>
  );
}

export function NativeReviewPage({
  req,
  requirements,
  select,
  kind,
  focus,
  onRefresh,
}: {
  req: RequirementView;
  focus?: string | null;
  requirements: RequirementView[];
  select: (id: string) => void;
  kind: Kind;
  onRefresh: () => Promise<void>;
}) {
  return (
    <section className="card native-draft">
      <select aria-label="当前验收需求" className="select" value={req.reqId} onChange={(e) => select(e.target.value)}>
        {requirements.map((r) => (
          <option key={r.reqId} value={r.reqId}>
            {r.reqId} · {r.title}
          </option>
        ))}
      </select>
      <NativeFeedback focus={focus} key={(req.native?.scope ?? req.reqId) + focus} req={req} kind={kind} onRefresh={onRefresh} />
    </section>
  );
}
