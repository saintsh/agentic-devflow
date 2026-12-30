import { useEffect, useRef, useState } from "react";
import { Drawer } from "../components/Drawer";
import { useConfirm, useToast } from "../components/Feedback";
import { Icon } from "../components/Icon";
import { Elapsed } from "../components/RequirementPresence";
import {
  actorMeta, automationItems, clockTime, dayLabel, eventGroup, filterHistory, kindLabel,
  nativeStepLabel, presenceCounts, waitingItems,
} from "../lib/presence";
import { progress } from "../lib/progress";
import type { RequirementTab } from "../lib/router";
import type { ActivityEvent, ActivityJob, ActivitySnapshot, RequirementView } from "../types";

function Heartbeat({ tickAt }: { tickAt?: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  if (!tickAt) return null;
  const seconds = Math.max(1, Math.round((now - tickAt) / 1000));
  return <time dateTime={new Date(tickAt).toISOString()} className="pr-heartbeat">心跳 {seconds} 秒前</time>;
}

function WorkerRow({ active, max, connected, tickAt, pollMs }: {
  active: number; max: number; connected: boolean; tickAt?: number; pollMs?: number;
}) {
  return <div className="pr-worker">
    <span className="pr-slots" aria-hidden="true">{Array.from({ length: max }, (_, i) =>
      <i key={i} className={i < active ? (connected ? "on" : "offline") : ""} />)}</span>
    <span>Worker 槽位 {active}/{max} · {connected ? "Scheduler 每 " + (pollMs ?? 500) + "ms 轮询" : "SSE 已断开，worker 仍在运行"}</span>
    <Heartbeat tickAt={tickAt} />
  </div>;
}

function JobCard({ job, busy, onCancel, onOpen }: {
  job: ActivityJob; busy: boolean;
  onCancel: (job: ActivityJob) => void;
  onOpen: (reqId: string, tab?: RequirementTab, focus?: string) => void;
}) {
  const native = job.steps.slice(-6);
  const steps = native.length
    ? native.map((s, i) => ({
        key: s.at + s.kind, label: s.detail || nativeStepLabel(s.kind), at: s.at,
        state: i < native.length - 1 ? "done" : "now",
      }))
    : [
        { key: "queued", label: "已入队，等待执行", at: job.createdAt, state: "done" },
        { key: "running", label: "执行中 · " + (job.executor || "未分配"), at: job.startedAt ?? job.createdAt, state: "now" },
      ];
  return <article className="pr-job running">
    <div className="pr-job-top">
      <span className="mono">{job.jobId} · {job.req}</span>
      <span className={"badge " + (job.status === "cancelling" ? "badge-amber" : "badge-indigo")}>
        {job.status === "cancelling" ? "等待退出" : "执行中"}</span>
      <span className="pr-runner">{job.executor || "未分配"}</span>
    </div>
    <strong>{job.label}</strong>
    <small>{job.title}</small>
    <div className="pr-steps">{steps.map(s => <div key={s.key} className={"pr-step " + s.state}>
      <span className="psi" aria-hidden="true">{s.state === "done" ? "✓" : ""}</span>
      <span>{s.label}</span><small>{clockTime(s.at)}</small>
    </div>)}</div>
    <progress aria-label={job.label + "进度"} />
    <div className="pr-job-foot">
      <span className="pr-elapsed"><Elapsed since={job.startedAt ?? job.createdAt} prefix="已运行 " /></span>
      <span className="pr-actions">
        <button className="btn btn-secondary btn-sm" onClick={() => onOpen(job.req, "overview", job.jobId)}>查看需求</button>
        {job.status === "running" && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => onCancel(job)}>取消</button>}
      </span>
    </div>
  </article>;
}

function NowBody({ snapshot, requirements, connected, busyJob, busyAuto, onCancel, onToggleAuto, onOpen }: {
  snapshot?: ActivitySnapshot;
  requirements: RequirementView[];
  connected: boolean;
  busyJob: string;
  busyAuto: string;
  onCancel: (job: ActivityJob) => void;
  onToggleAuto: (req: RequirementView) => void;
  onOpen: (reqId: string, tab?: RequirementTab, focus?: string) => void;
}) {
  const p = presenceCounts(requirements, snapshot);
  const running = snapshot?.running ?? [];
  const queued = snapshot?.queued ?? [];
  const waits = waitingItems(requirements);
  const autos = automationItems(requirements);
  return <>
    <div className="pr-summary">
      <div className={"pr-stat" + (p.running ? " hot" : "")}><span>正在执行</span><strong>{p.running}</strong><small>并发上限 {p.max}</small></div>
      <div className={"pr-stat" + (p.queued ? " warn" : "")}><span>排队中</span><strong>{p.queued}</strong><small>{p.queued ? "等待空闲槽位" : "队列为空"}</small></div>
      <div className={"pr-stat" + (p.waiting ? " warn" : "")}><span>等待你</span><strong>{p.waiting}</strong><small>需人工决策 / 验收</small></div>
      <div className="pr-stat good"><span>自动推进</span><strong>{p.auto}</strong><small>已开启自动推进</small></div>
    </div>
    <WorkerRow active={running.length} max={p.max} connected={connected} tickAt={snapshot?.worker.lastTick} pollMs={snapshot?.worker.pollMs} />
    <section className="pr-section">
      <div className="pr-sec-head">正在执行 <span className="pr-count">{running.length}</span><span className="pr-hint">步骤来自 lifecycle_events</span></div>
      {running.length ? running.map(job => <JobCard key={job.jobId} job={job} busy={busyJob === job.jobId} onCancel={onCancel} onOpen={onOpen} />) :
        <div className="pr-empty">当前没有 Agent 在执行。新建任务或开启自动推进后，会从这里看到它的步骤。</div>}
    </section>
    <section className="pr-section">
      <div className="pr-sec-head">排队中 <span className="pr-count">{queued.length}</span><span className="pr-hint">最多 {p.max} 个并发</span></div>
      {queued.length ? queued.map((job, i) => <div className="pr-row" key={job.jobId}>
        <span className="pr-pos">{i + 1}</span>
        <div className="pr-row-main">
          <strong>{job.label}</strong>
          <small><span className="mono">{job.req}</span> · {job.title} · {job.executor}</small>
        </div>
        <small><Elapsed since={job.createdAt} prefix="已等待 " /></small>
      </div>) : <div className="pr-empty">队列为空。</div>}
    </section>
    <section className="pr-section">
      <div className="pr-sec-head">等待你 <span className="pr-count">{waits.length}</span><span className="pr-hint">机器在等人工决策，不是卡死</span></div>
      {waits.length ? waits.map(w => <button className="pr-row warn" key={w.reqId + w.gateKey}
        onClick={() => onOpen(w.reqId, w.tab, w.focus)}>
        <span className="pr-pos" aria-hidden="true"><Icon name="alert" size={12} /></span>
        <div className="pr-row-main">
          <strong>{w.gateLabel} · {w.reqId} {w.title}</strong>
          <small>{w.detail}</small>
        </div>
        <small>去处理 ›</small>
      </button>) : <div className="pr-empty">没有等待人工的事项。</div>}
    </section>
    <section className="pr-section">
      <div className="pr-sec-head">自动推进中 <span className="pr-count">{autos.length}</span><span className="pr-hint">门禁变化时自动派发下一步</span></div>
      {autos.length ? autos.map(({ req, state }) => {
        const st = progress(req);
        const activeGate = st.steps.find(s => s.stage === req.currentStage && s.status === "active");
        const hint = state === "paused" ? "已暂停 · 恢复后自动派发下一步"
          : st.blocked ? "等待人工解除：" + st.blocked.label
          : activeGate ? "监控中 · 当前 " + activeGate.label : "监控中 · 全部门禁通过";
        return <div className="pr-auto" key={req.reqId}>
          <span className={"pr-auto-tag" + (state === "paused" ? " paused" : "")}>{state === "paused" ? "已暂停" : "自动推进"}</span>
          <div className="pr-auto-main"><strong>{req.reqId} {req.title}</strong><small>{hint}</small></div>
          <button className="btn btn-secondary btn-sm" disabled={busyAuto === req.reqId} onClick={() => onToggleAuto(req)}>
            {state === "paused" ? "恢复" : "暂停"}</button>
        </div>;
      }) : <div className="pr-empty">当前没有开启自动推进的需求。</div>}
    </section>
  </>;
}

const historyChips: Array<[string, string]> = [
  ["all", "全部"], ["job", "任务"], ["native", "原生步骤"], ["req", "需求"], ["auto", "自动推进"],
];

function HistoryBody({ events, cursor, connected, kind, query, raw, openedAt, onKind, onQuery, onRaw, onOpen }: {
  events: ActivityEvent[]; cursor: number; connected: boolean;
  kind: string; query: string; raw: boolean; openedAt: number;
  onKind: (kind: string) => void; onQuery: (query: string) => void; onRaw: (raw: boolean) => void;
  onOpen: (reqId: string, tab?: RequirementTab, focus?: string) => void;
}) {
  const counts = Object.fromEntries(historyChips.map(([key]) =>
    [key, key === "all" ? events.length : events.filter(e => eventGroup(e.kind) === key).length]));
  const list = filterHistory(events, kind, query);
  const rows: Array<{ day: string } | { event: ActivityEvent }> = [];
  let lastDay = "";
  for (const event of list) {
    const day = dayLabel(event.at);
    if (day !== lastDay) { rows.push({ day }); lastDay = day; }
    rows.push({ event });
  }
  return <>
    <div className="pr-sync">
      <span className={"pr-dot-sync" + (connected ? "" : " off")} aria-hidden="true" />
      <span>{connected ? "SSE 已连接 · 新事件实时追加" : "正在重连 · 后台仍在写入"}</span>
      <span className="pr-cursor">游标 #{cursor}</span>
    </div>
    <label className="pr-search">
      <Icon name="search" size={15} />
      <input type="search" placeholder="搜索需求、任务、步骤或执行器" aria-label="搜索历史事件"
        value={query} maxLength={120} onChange={e => onQuery(e.target.value)} />
    </label>
    <div className="pr-filters" role="group" aria-label="按类型筛选">
      {historyChips.map(([key, label]) => <button key={key} className={"pr-chip" + (kind === key ? " active" : "")}
        aria-pressed={kind === key} onClick={() => onKind(key)}>{label}<span className="n">{counts[key]}</span></button>)}
      <button className={"pr-chip" + (raw ? " active" : "")} aria-pressed={raw} onClick={() => onRaw(!raw)}>原始事件</button>
    </div>
    <div className="pr-hist-meta">
      <span className="pr-persist"><Icon name="check" size={13} /> 已持久化到 lifecycle_events</span>
      <span>刷新页面或重连后从游标 #{cursor} 回放</span>
    </div>
    {!list.length ? <div className="pr-empty">没有匹配的事件。可切换类型或换一个关键词。</div>
      : raw ? <pre className="code-block">{list.map(e =>
          "#" + e.seq + " " + e.at + " " + e.kind + " " + (e.reqId || "-") + " " + (e.jobId || "-") + " " + e.actor + " :: " + e.detail
        ).join("\n")}</pre>
      : <ol className="pr-hist">{rows.map((row, i) => {
          if ("day" in row) return <li key={"day-" + row.day + "-" + i} className="pr-hist-day">{row.day}</li>;
          const e = row.event;
          const actor = actorMeta(e);
          return <li key={e.seq} className={"pr-ev" + (e.seq > openedAt ? " new" : "")}>
            <span className="pr-seq">#{e.seq}</span>
            <div className="pr-ev-main">
              <div className="pr-ev-top">
                <span className={"pr-actor " + actor.role}>{actor.roleLabel}</span>
                <span className="pr-kind-tag">{kindLabel(e.kind)}</span>
                {e.reqId && <span className="mono">{e.reqId}</span>}
                <time dateTime={e.at}>{clockTime(e.at)}</time>
              </div>
              <div className="pr-ev-detail">{e.detail}</div>
              <div className="pr-ev-sub">
                <span>{actor.name}</span>
                {e.jobId && <span className="mono">{e.jobId}</span>}
                {e.candidateId && <span className="mono">{e.candidateId}</span>}
                {e.reqId && <button onClick={() => onOpen(e.reqId, "overview")}>查看需求 →</button>}
              </div>
            </div>
          </li>;
        })}</ol>}
  </>;
}

export function ActivityDrawer({ events, cursor, connected, activity, refreshActivity, refresh, requirements, open, close }: {
  events: ActivityEvent[];
  cursor: number;
  connected: boolean;
  activity?: ActivitySnapshot;
  refreshActivity: () => Promise<void>;
  refresh: () => Promise<void>;
  requirements: RequirementView[];
  open: (reqId: string, tab?: RequirementTab, focus?: string) => void;
  close: () => void;
}) {
  const [tab, setTab] = useState<"now" | "history">("now");
  const [kind, setKind] = useState("all");
  const [query, setQuery] = useState("");
  const [raw, setRaw] = useState(false);
  const [busyJob, setBusyJob] = useState("");
  const [busyAuto, setBusyAuto] = useState("");
  const openedAt = useRef(cursor);
  const toast = useToast();
  const confirm = useConfirm();

  useEffect(() => {
    void refreshActivity();
    const timer = window.setInterval(() => { if (!document.hidden) void refreshActivity(); }, 2000);
    return () => window.clearInterval(timer);
  }, [refreshActivity]);

  const cancelJob = (job: ActivityJob) => {
    confirm.ask({
      title: "取消「" + job.label + "」？",
      body: "将停止 " + job.jobId + "，已产生的中间结果保留；需求门禁回到取消前状态。",
      confirmLabel: "取消任务",
      tone: "danger",
      onConfirm: async () => {
        setBusyJob(job.jobId);
        try {
          const res = await fetch("/api/jobs/" + encodeURIComponent(job.jobId) + "/cancel", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
          });
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          if (!res.ok) throw new Error(data.error || "取消任务失败");
          toast.push({ tone: "warn", title: "任务已取消", detail: job.jobId + " · 空闲槽位已释放" });
          await refresh();
        } catch (e) {
          toast.push({ tone: "warn", title: "取消任务失败", detail: e instanceof Error ? e.message : "请稍后重试" });
        } finally {
          setBusyJob("");
        }
      },
    });
  };

  const toggleAuto = async (req: RequirementView) => {
    const paused = req.automation?.state === "paused";
    setBusyAuto(req.reqId);
    try {
      const res = await fetch("/api/requirements/" + encodeURIComponent(req.reqId) + "/automation", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: paused ? "resume" : "pause", revision: req.revision, requestId: crypto.randomUUID() }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || "操作未完成");
      toast.push({ tone: paused ? "success" : "info", title: paused ? "已恢复自动推进" : "已暂停自动推进", detail: req.reqId });
      await refresh();
    } catch (e) {
      toast.push({ tone: "warn", title: "自动推进操作失败", detail: e instanceof Error ? e.message : "请稍后重试" });
    } finally {
      setBusyAuto("");
    }
  };

  const running = activity?.running?.length ?? 0;
  const jump = (reqId: string, nextTab?: RequirementTab, focus?: string) => { close(); open(reqId, nextTab, focus); };

  return <Drawer title="Agent 活动" panelClass="pr-panel" close={close}>
    <div className="pr-head">
      <div className="pr-head-row">
        <div className="pr-title">
          <span className={"pr-dot-sync" + (connected ? "" : " off")} aria-hidden="true" />
          <strong>Agent 活动</strong>
          {!connected && <span className="badge badge-amber">重连中</span>}
        </div>
        <button className="wb-icon" aria-label="关闭 Agent 活动面板" onClick={close}><Icon name="close" size={18} /></button>
      </div>
      <div className="pr-tabs" role="tablist" aria-label="Agent 活动视图">
        <button className="pr-tab" role="tab" aria-selected={tab === "now"} onClick={() => setTab("now")}>
          现在 <span className="n">{running} 执行</span></button>
        <button className="pr-tab" role="tab" aria-selected={tab === "history"} onClick={() => setTab("history")}>
          历史 <span className="n">{events.length}</span></button>
      </div>
    </div>
    <div className="pr-body" role="tabpanel">
      {tab === "history"
        ? <HistoryBody events={events} cursor={cursor} connected={connected} kind={kind} query={query} raw={raw}
            openedAt={openedAt.current} onKind={setKind} onQuery={setQuery} onRaw={setRaw} onOpen={jump} />
        : <NowBody snapshot={activity} requirements={requirements} connected={connected} busyJob={busyJob} busyAuto={busyAuto}
            onCancel={cancelJob} onToggleAuto={toggleAuto} onOpen={jump} />}
      {confirm.element}
    </div>
  </Drawer>;
}
