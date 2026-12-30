import { useEffect, useState, type FormEvent } from "react";
import type { GovernanceView as Decision, GovernanceAction } from "../../../../packages/core-types/src/governance";
import type { RequirementView } from "../types";
import "./delivery-benefit.css";
import "./governance.css";

const state: Record<Decision["status"], string> = {
  denied: "禁止派发",
  pending: "等待人工审批",
  ready: "允许隔离开发",
  rejected: "已拒绝",
  suspended: "已暂停",
  queued: "已排队",
  running: "生成额度已使用",
  blocked: "本次交付未通过",
  review: "待研发审查",
  sample: "待独立抽检",
  accepted: "工程验收通过",
};
const nextStep: Record<Decision["status"], string> = {
  denied: "请研发核对授权上限、当前需求和验收证据。",
  pending: "请待审批角色核对本版需求及授权范围。",
  ready: "可在需求页发起一次原生开发。",
  rejected: "本版审批已关闭。修订需求后需重新评估。",
  suspended: "负责人核对暂停原因后可恢复模块，旧批准随即失效。",
  queued: "开始生成前将再次核对策略与预检回执。",
  running: "等待生成或验证结束，不能重复派发。",
  blocked: "请研发检查本次回执，修订后再派发。",
  review: "请研发核对候选差异和测试回执。",
  sample: "请独立抽检人复核工程证据。抽检不通过将暂停模块。",
  accepted: "仅工程验收通过，后续签收仍需人工处理。",
};
const actions: Record<GovernanceAction["action"], string> = {
  approve: "批准本次开发",
  reject: "拒绝本次开发",
  suspend: "暂停模块",
  restore: "恢复模块并重置审批",
  "sample-pass": "抽检通过",
  "sample-fail": "抽检不通过并暂停",
};
const events: Record<string, string> = {
  ...actions,
  policy: "登记策略",
  queued: "任务入队",
  consume: "消耗额度",
  passed: "工程核验通过",
  failed: "工程未通过",
};
const roles = { rd: "研发", owner: "项目负责人", auditor: "独立抽检人" };
const risk = { low: "低", standard: "中", high: "高", sensitive: "敏感" };
const evidence = { complete: "完整", partial: "部分", missing: "缺失" };
export const readable = (reason: string) =>
  reason === "organization-and-module-grant"
    ? "取组织、项目与模块授权的最低等级"
    : reason.startsWith("risk:")
    ? "业务风险限制等级"
    : reason.startsWith("evidence:")
    ? "验收能力限制等级"
    : reason.startsWith("failures:")
    ? "连续失败已降级"
    : reason === "wrong-release"
    ? "已触发模块暂停"
    : reason;
function Panel({ item }: { item: RequirementView }) {
  const url = "/api/requirements/" + encodeURIComponent(item.reqId) + "/governance";
  const [value, setValue] = useState<Decision>(),
    [warning, setWarning] = useState(""),
    [pending, setPending] = useState(false),
    [tick, refresh] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setWarning("");
    setValue(undefined);
    void fetch(url, { cache: "no-store", signal: abort.signal })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(setValue)
      .catch(() => {
        if (!abort.signal.aborted) setWarning("无法读取当前授权，请刷新后核对。");
      });
    return () => abort.abort();
  }, [url, tick]);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!value || pending) return;
    const form = e.currentTarget,
      input = new FormData(form);
    const action = String(input.get("action")),
      token = String(input.get("token"));
    const body = { action, reason: String(input.get("reason")), revision: value.revision, binding: value.binding };
    form.reset();
    setPending(true);
    setWarning("");
    try {
      const result = await fetch(url, {
        method: "POST",
        cache: "no-store",
        redirect: "error",
        headers: { "content-type": "application/json", authorization: "Bearer " + token },
        body: JSON.stringify(body),
      });
      const payload = await result.json();
      if (result.ok) setValue(payload);
      else setWarning(payload.error || "操作失败，请刷新后核对。");
    } catch {
      setWarning("未确认审批结果，请刷新审计记录后核对。");
    } finally {
      setPending(false);
    }
  }
  const available: GovernanceAction["action"][] = [];
  if (value?.status === "pending") available.push("approve", "reject");
  if (value?.status === "sample") available.push("sample-pass", "sample-fail");
  if (value?.status !== "suspended") available.push("suspend");
  if (value && (value.status === "suspended" || value.failures >= 2)) available.push("restore");
  return (
    <>
      <div className="gv-heading">
        <h2>{item.title}</h2>
        <button type="button" disabled={pending} onClick={() => refresh((t) => t + 1)}>
          刷新决定
        </button>
      </div>
      {warning && <p role="alert">{warning}</p>}
      {value && (
        <>
          <div className="gv-decision" aria-live="polite" data-state={value.status}>
            <strong>{state[value.status]}</strong>
            <p>{nextStep[value.status]}</p>
            <p>
              {value.level} · {risk[value.risk]}风险 · {value.budget} · 证据{evidence[value.capability]} · 连续失败{" "}
              {value.failures} 次
            </p>
            <p>
              {value.reasons.map(readable).join("，")}。{value.sampled ? "本需求纳入独立抽检。" : ""}
            </p>
            <p>
              {value.status === "rejected"
                ? "拒绝理由见下方审计记录"
                : value.required.length
                ? value.required
                    .map(
                      (r) =>
                        roles[r] +
                        (value.approved.includes(r) ? "已批准" : value.status === "pending" ? "待审批" : "未批准")
                    )
                    .join(" · ")
                : "无需派发前人工审批"}
              {" · 授权最晚到 "}
              {new Date(value.expiresAt).toLocaleString("zh-CN")}
            </p>
            <small>
              需求版本 {value.revision} · 策略 {value.policy.slice(0, 12)} · 本次授权 {value.binding.slice(0, 12)}
            </small>
          </div>
          <details>
            <summary>查看需求与授权范围</summary>
            <p style={{ whiteSpace: "pre-wrap" }}>{item.prdMarkdown}</p>
          </details>
          <form onSubmit={submit} autoComplete="off">
            <label>
              审批操作
              <select name="action" defaultValue="" required>
                <option disabled value="">
                  请选择
                </option>
                {available.map((a) => (
                  <option key={a} value={a}>
                    {actions[a]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              审核说明
              <input name="reason" maxLength={160} required placeholder="填写可归档的判断依据" />
            </label>
            <label>
              独立审批凭据
              <input name="token" autoComplete="off" type="password" required minLength={32} maxLength={256} />
            </label>
            <button type="submit" disabled={pending}>
              {pending ? "核验中…" : "提交决定"}
            </button>
          </form>
          <p>批准仅允许当前版本隔离生成一次。提交决定不会自动启动任务。设备、设计、QA 和生产发布仍需独立授权。</p>
          <h2>审计记录</h2>
          <ol>
            {value.events.map((e) => (
              <li key={e.hash}>
                <b>{events[e.action] ?? e.action}</b>
                <span>
                  {e.actor} · {e.reason}
                </span>
                <small>
                  {new Date(e.at).toLocaleString("zh-CN")} · {e.hash.slice(0, 12)}
                </small>
              </li>
            ))}
          </ol>
        </>
      )}
    </>
  );
}
export function GovernanceView({ module, items }: { module: string; items: RequirementView[] }) {
  const options = items.filter((x) => x.targetModule === module);
  const [id, setId] = useState("");
  const current = options.find((x) => x.reqId === id) ?? options[0];
  return (
    <section className="delivery-benefit governance" aria-label="自主交付权限">
      <header>
        <h1>自主交付权限与审批</h1>
        <p>{module} · 本机隔离研发</p>
      </header>
      {current ? (
        <>
          <label>
            受管需求
            <select onChange={(e) => setId(e.target.value)} value={current.reqId}>
              {options.map((x) => (
                <option value={x.reqId} key={x.reqId}>
                  {x.title} · {x.reqId}
                </option>
              ))}
            </select>
          </label>
          <Panel item={current} key={current.reqId + "-" + current.revision} />
        </>
      ) : (
        <p>暂无本模块的需求。</p>
      )}
    </section>
  );
}
