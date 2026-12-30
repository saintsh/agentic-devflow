import { useEffect, useRef, useState } from "react";
import type { PublicationView } from "../../../../packages/core-types/src/publication";
import type {
  LocalCanaryCommand,
  LocalCanaryView,
  CanaryDecision,
} from "../../../../packages/core-types/src/local-canary";
import { scenarios, simulate, type Scenario } from "./canary-simulation";
import "./canary.css";

const effect: Record<CanaryDecision["effect"], string> = {
  start: "开始演练",
  hold: "等待足量样本",
  healthy: "健康窗口",
  advance: "进入下一档",
  pause: "异常触发暂停",
  "still-paused": "仍在暂停",
  awaiting: "等待全量确认",
  resume: "人工恢复",
  complete: "完成全量模拟",
};
const short = (v: string) => v.slice(0, 10) + "…" + v.slice(-6);
const status = { rolling: "观察中", paused: "已自动暂停", awaiting: "待全量确认", completed: "全量模拟完成" };
const percent = (n: number, base: number) => (base ? ((n * 100) / base).toFixed(2) + "%" : "—");

export function LocalCanaryPanel({ publication }: { publication: PublicationView }) {
  const path = "/api/releases/" + publication.manifest.releaseId + "/canary";
  const [view, set] = useState<LocalCanaryView>(),
    [problem, error] = useState(""),
    [busy, saving] = useState(false);
  const [scenario, choose] = useState<Scenario>("healthy");
  const generation = useRef(0);
  async function load(command?: LocalCanaryCommand) {
    const id = ++generation.current;
    if (command) saving(true);
    try {
      const r = await fetch(path, {
        redirect: "error",
        ...(command
          ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) }
          : {}),
      });
      if (!r.ok) throw Error((await r.json()).error ?? "无法核对当前灰度状态");
      const data = (await r.json()) as LocalCanaryView;
      if (data.plan.receiptHash !== publication.task?.receiptHash) throw Error("发布回执已变化，请重新核对");
      if (id === generation.current) {
        set(data);
        error("");
      }
    } catch (e) {
      if (id === generation.current) {
        set(undefined);
        error(e instanceof Error ? e.message : "读取灰度状态失败");
      }
    } finally {
      if (command) saving(false);
    }
  }
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [publication]);
  if (!view)
    return (
      <div className="card">
        {problem ? (
          <div role="alert">
            {problem}{" "}
            <button className="btn btn-secondary btn-sm" onClick={() => void load()}>
              刷新灰度状态
            </button>
          </div>
        ) : (
          "正在核对灰度回执…"
        )}
      </div>
    );
  const { plan, state, head, timeline, planHash } = view;
  const { policy, receiptHash, taskId } = plan;
  const subject = () => ({ requestId: crypto.randomUUID(), receiptHash, taskId, planHash });
  const paused = state?.status === "paused",
    done = state?.status === "completed";
  const alerts = timeline.filter((t) => t.effect === "pause");
  const last = state?.last;
  const observe = () => {
    if (!state || !head) return;
    const fromMinute = state.windows * policy.windowMinutes;
    void load({
      ...subject(),
      expectedHead: head,
      action: "observe",
      stage: state.stage,
      fromMinute,
      toMinute: fromMinute + policy.windowMinutes,
      source: "synthetic",
      samples: simulate(plan, scenario),
    });
  };
  return (
    <section className="card canary" aria-label="灰度演练" aria-busy={busy}>
      <div className="pub-row pub-between">
        <div className="pub-row">
          <h3 className="card-title">灰度控制与熔断</h3>
          <span className="badge badge-indigo">模拟流量</span>
        </div>
        <span className={"badge " + (paused ? "badge-red" : done ? "badge-green" : "badge-amber")} aria-live="polite">
          {state ? status[state.status] : "待启动"}
        </span>
      </div>
      <p>
        关联双端回执 <code>{short(receiptHash)}</code> · 不接触真实用户，也不改变发布状态。
      </p>
      <ol className="canary-stages" aria-label="模拟覆盖比例">
        {policy.stages.map((step) => (
          <li
            key={step}
            aria-current={state?.stage === step ? "step" : undefined}
            className={
              step === (state?.stage ?? 0) ? (paused ? "halt" : "current") : step < (state?.stage ?? 0) ? "past" : ""
            }
          >
            <b>{step}%</b> {step === 100 ? "人工确认" : step === state?.stage ? (paused ? "暂停" : "当前") : ""}
          </li>
        ))}
      </ol>
      <p>
        每个模拟窗口 {policy.windowMinutes} 分钟，每端至少 {policy.minimumSessions.toLocaleString()} 次会话、
        {policy.minimumLaunches} 次启动，连续 {policy.consecutive} 个窗口健康才可推进。
      </p>
      {state && (
        <>
          <div className="canary-facts">
            <div>
              当前模拟覆盖<b>{state.stage}%</b>
              <span>每端 {state.coverage.count.toLocaleString()} 个分桶</span>
            </div>
            <div>
              已观察窗口<b>{state.windows}</b>
            </div>
            <div>
              连续健康
              <b>
                {state.healthy} / {policy.consecutive}
              </b>
            </div>
            <div>
              累计告警<b>{alerts.length}</b>
            </div>
          </div>
          {paused && (
            <div className="canary-warning" role="alert">
              <b>暂停扩量 · 告警 {short(state.incidentId!)}</b>
              <div>{alerts.at(-1)?.reason}</div>
              需连续 {policy.consecutive} 个双端健康窗口并人工确认。恢复后保留原档位，重新观察。
            </div>
          )}
          {last && (
            <>
              <h4>
                上个窗口 · {last.stage}% · 第 {last.fromMinute}–{last.toMinute} 分钟
              </h4>
              <div className="canary-readings">
                {last.readings.map(({ platform, sample, breaches, missing }) => (
                  <article key={platform}>
                    <div className="pub-row pub-between">
                      <b>{platform === "ios" ? "iOS" : "Android"}</b>
                      <span
                        className={
                          "badge " + (breaches.length ? "badge-red" : missing.length ? "badge-amber" : "badge-green")
                        }
                      >
                        {breaches.length ? "异常" : missing.length ? "样本不足" : "健康"}
                      </span>
                    </div>
                    {sample && (
                      <p>
                        {sample.sessions.toLocaleString()} 次会话 · {sample.launches.toLocaleString()} 次启动
                        <br />
                        崩溃 {percent(sample.crashSessions, sample.sessions)} · 无响应{" "}
                        {percent(sample.stallSessions, sample.sessions)} · 内存溢出{" "}
                        {percent(sample.oomSessions, sample.sessions)}
                        <br />
                        冷启动 P90 {sample.coldStartP90Ms === null ? "—" : sample.coldStartP90Ms + " ms"}
                      </p>
                    )}
                    {[...breaches, ...missing].join(" · ")}
                  </article>
                ))}
              </div>
            </>
          )}
        </>
      )}

      {!state ? (
        <button
          className="btn"
          disabled={busy}
          onClick={() => void load({ ...subject(), action: "start", expectedHead: null, confirmLocalOnly: true })}
        >
          启动本地灰度演练
        </button>
      ) : done ? (
        <p>已完成 100% 模拟覆盖。真实分发仍为 0，正式发布仍受阻。</p>
      ) : (
        <>
          <div className="pub-row canary-controls">
            <select
              className="select"
              aria-label="模拟观测场景"
              value={scenario}
              disabled={busy}
              onChange={(e) => choose(e.target.value as Scenario)}
            >
              {Object.entries(scenarios).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <button className="btn" onClick={observe} disabled={busy}>
              记录下个窗口
            </button>
          </div>
          {(paused || state.status === "awaiting") && head && (
            <Confirm
              key={head}
              disabled={busy || state.healthy < policy.consecutive}
              resume={paused}
              submit={(reason) => {
                const base = { ...subject(), expectedHead: head, confirmLocalOnly: true as const, reason };
                void load(
                  paused
                    ? { ...base, action: "resume", incidentId: state.incidentId! }
                    : { ...base, action: "complete" }
                );
              }}
            />
          )}
        </>
      )}
      <details>
        <summary>阈值、基线与决策记录（{timeline.length}）</summary>
        <p>
          每端固定 {plan.bucketsPerPlatform.toLocaleString()} 个模拟分桶。扩量保留上一档分桶，暂停与恢复沿用原范围。
        </p>
        {plan.packages.map((p) => {
          const b = policy.baseline[p.platform],
            t = policy.tolerance,
            g = policy.guardrails;
          const limits = [
            Math.min(g.crashBp, b.crashBp + t.crashBp),
            Math.min(g.stallBp, b.stallBp + t.stallBp),
            Math.min(g.oomBp, b.oomBp + t.oomBp),
          ];
          return (
            <p key={p.platform}>
              {p.platform === "ios" ? "iOS" : "Android"} 模拟基线 · 崩溃 / 无响应 / 内存溢出{" "}
              {[b.crashBp, b.stallBp, b.oomBp].map((n) => n / 100 + "%").join(" / ")} · 冷启动 {b.coldStartMs} ms
              <br />
              实际上限 {limits.map((n) => n / 100 + "%").join(" / ")} · 冷启动{" "}
              {Math.min(g.coldStartMs, (b.coldStartMs * (100 + t.startupPercent)) / 100)} ms
            </p>
          );
        })}
        {[...timeline].reverse().map((t) => (
          <p key={t.hash}>
            窗口 {t.windows} · {effect[t.effect]} · {t.stage}% · {t.actor} {t.reason ? " · " + t.reason : ""}
          </p>
        ))}
        {!!timeline.length && (
          <a href={path + "-history"} download>
            下载灰度记录
          </a>
        )}
      </details>
    </section>
  );
}

function Confirm({
  resume,
  disabled,
  submit,
}: {
  resume: boolean;
  disabled: boolean;
  submit: (reason: string) => void;
}) {
  const [reason, set] = useState(""),
    [checked, check] = useState(false);
  return (
    <div className="pub-review canary-confirm">
      <label>
        决定理由
        <input
          className="input"
          maxLength={256}
          value={reason}
          disabled={disabled}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <label>
        <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => check(e.target.checked)} />
        {resume ? " 已核对当前告警和恢复证据，仅恢复本档演练" : " 已核对双端健康窗口，仅允许本地全量模拟"}
      </label>
      <div>
        <button
          className="btn btn-secondary"
          disabled={disabled || !checked || !reason.trim()}
          onClick={() => submit(reason)}
        >
          {resume ? "确认恢复演练" : "确认模拟全量"}
        </button>
      </div>
    </div>
  );
}
