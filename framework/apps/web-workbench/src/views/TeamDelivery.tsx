import { useState } from "react";
import type { Checkpoint, Session } from "../../../control-plane/src/enterprise-client";

const phases = [
  ["queue", "准入与排队"],
  ["generation", "Codex 开发"],
  ["public", "公开检查"],
  ["target", "目标环境"],
  ["independent", "独立验收"],
  ["rebuild", "工程复建"],
  ["receipt", "回执核验"],
] as const;
const names = { rd: "研发", designer: "设计", qa: "QA" };
const age = (ms: number | null) =>
  ms == null || !Number.isFinite(ms) || ms < 0 ? "—" : (ms / 1000).toFixed(1) + " 秒";
const count = (n: number | undefined) => (n === undefined ? "—" : n.toLocaleString("en-US"));
export function TeamDelivery({ cp }: { cp: Checkpoint }) {
  const p = cp.progress;
  if (!p || !cp.job) return null;
  const visible = phases.filter(([key]) => key !== "target" || p.targetRequired || p.stage === "target");
  const active = visible.findIndex(([key]) => key === p.stage);
  const verified = !!cp.verified && !!cp.receipt;
  const duration = Date.parse(p.finishedAt ?? new Date().toISOString()) - Date.parse(p.createdAt);
  const state = verified ? "已核验" : p.reason ? "执行受阻" : cp.receipt ? "回执待复核" : visible[active]?.[1];
  return (
    <section className="delivery-live" data-stage={p.stage} data-verified={verified}>
      <div className="ent-row">
        <h2>交付进度</h2>
        <span role="status">{state}</span>
        <small>
          {cp.receipt ? "终态已记录" : "自动更新中"} · {cp.job.calls} 次调用{p.calibrated ? " · 已校准" : ""}
        </small>
      </div>
      <ol aria-label="执行阶段">
        {visible.map(([key, label], i) => {
          const completed = verified || i < active;
          const tag = completed ? "done" : i !== active ? "waiting" : p.reason || cp.receipt ? "blocked" : "current";
          return (
            <li key={key} data-phase={tag} aria-current={i === active && !verified ? "step" : undefined}>
              <b>{completed ? "✓" : i + 1}</b>
              {label}
            </li>
          );
        })}
      </ol>
      {p.parentReceipt && <p>源回执 {p.parentReceipt.slice(0,12)} · {p.originBlocked ? "原稿不兼容，已阻断交接" : "原稿复验中"} · 测试已锁定</p>}
      {p.reason && <p className="handoff-warning">{p.reason}</p>}
      <dl>
        <div>
          <dt>任务耗时</dt>
          <dd>{age(duration)}</dd>
        </div>
        <div>
          <dt>模型耗时</dt>
          <dd>{age(p.agentMs)}</dd>
        </div>
        <div>
          <dt>复建耗时</dt>
          <dd>{age(p.rebuildMs)}</dd>
        </div>
        <div>
          <dt>总 Token</dt>
          <dd data-testid="usage">{count(p.usage?.total)}</dd>
        </div>
      </dl>
      {p.runtime && <div className="delivery-note">
        React Native {p.runtime.rn} · {p.runtime.status === "pass" && p.stage !== "target" ? "通过" : "待复核"} · {p.runtime.tests} 项测试 · {age(p.runtime.elapsedMs)}
        <br/>在 Node 中加载工程内的 URL、URLSearchParams 和 FormData，未运行 App。
      </div>}
      {p.bundleMs != null && <div className="delivery-note">打包排队 {age(p.bundleQueueMs ?? null)} · 双端并行打包 {age(p.bundleMs)}</div>}
      <div className="delivery-note">
        {p.usage ? (
          <>
            输入 {count(p.usage.input)}（含缓存 {count(p.usage.cached)}） · 输出 {count(p.usage.output)}
          </>
        ) : (
          "暂未取得完整用量"
        )}
        {verified && <> · {cp.tests} 项测试通过 · 双端内置 JS 包已核验</>}
      </div>
    </section>
  );
}

const phaseNames = { development: "待研发交接", waiting: "待团队签收", returned: "待研发补充", received: "材料已签收" };
const verbs = { submit: "提交交接", receive: "签收材料", return: "退回补充" };
export function HandoffPanel({
  cp,
  user,
  patch,
  act,
}: {
  cp: Checkpoint;
  user: Session;
  patch: boolean;
  act: (action: keyof typeof verbs, reason: string) => void;
}) {
  const [note, setNote] = useState("");
  const h = cp.handoff;
  if (!h) return null;
  const allowed = h.pending.some((role) => role === user.role);
  const rd = user.role === "rd";
  const actions: (keyof typeof verbs)[] = rd ? ["submit"] : ["receive", "return"];
  return (
    <section className="handoff-panel" data-handoff={h.phase}>
      <div className="ent-row">
        <h2>团队交接</h2>
        <strong>{phaseNames[h.phase]}</strong>
      </div>
      <p>仅签收本版工程材料。设计走查、设备测试、QA 验收与发布仍需单独确认。</p>
      {h.pending.length > 0 && (
        <p>
          下一步 · {h.pending.map((r) => names[r]).join("、")}
          {h.pending[0] === "rd" ? "核对变更与自检结果" : "签收或提出补充要求"}
        </p>
      )}
      {h.events.map((e) => (
        <div className="handoff-entry" key={e.seq}>
          <strong>
            {names[e.role]} · {e.actor} · {verbs[e.action]}
            {e.active ? "" : "（身份已失效）"}
          </strong>
          <time>{new Date(e.at).toLocaleString()}</time>
          <span>{e.reason}</span>
        </div>
      ))}
      {allowed && (
        <>
          {rd && !patch && <p>请先在下方查看变更，确认本版自检证据和待验证项。</p>}
          <label>
            交接说明
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={120}
              placeholder={rd ? "填写自检结果和待走查、待测试的内容" : "填写接收范围或需要补充的内容"}
            />
          </label>
          <div className="ent-row">
            {actions.map((a) => (
              <button
                key={a}
                className={a === "return" ? "" : "primary"}
                disabled={!note.trim() || (rd && !patch)}
                onClick={() => act(a, note)}
              >
                {verbs[a]}
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
