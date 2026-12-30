import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useToast } from "./Feedback";
import { ROLES } from "../lib/router";
import { Icon, type IconName } from "./Icon";
import type { NavSection, RequirementView } from "../types";
import { Link, inboxPath, insightsPath, releasePath, requirementsPath, settingsPath, type RequirementTab, type Role } from "../lib/router";
import { availableSections, evidenceLabel, type Session } from "../lib/workbench";
import { gateLabels, progress } from "../lib/progress";
import type { engineMode } from "../lib/operations";
import { Due, Owner, Platforms, Priority } from "./RequirementProgress";
export { gateState } from "../lib/progress";

interface Entry { section: NavSection; label: string; path: string }
interface Group { title: string; icon: IconName; entries: Entry[] }

export function navigation(role: Role, session: Session) {
  const visible = availableSections(session);
  const groups: Group[] = [
    { title: "收件箱", icon: "inbox", entries: [{ section: "inbox", label: "收件箱", path: inboxPath(role) }] },
    { title: "需求", icon: "board", entries: [
      { section: "board", label: "迭代需求", path: requirementsPath(role) },
      { section: "tasks", label: "任务中心", path: requirementsPath(role, { view: "tasks" }) },
      { section: "walkthrough", label: "视觉走查", path: requirementsPath(role, { view: "walkthrough" }) },
      { section: "qa", label: "缺陷与测试", path: requirementsPath(role, { view: "qa" }) },
      { section: "builds", label: "提测包", path: requirementsPath(role, { view: "builds" }) },
    ] },
    { title: "发布", icon: "rocket", entries: [
      { section: "admission", label: "版本准入", path: releasePath(role) },
      { section: "release", label: session.releases ? "发布守卫" : "发布演示", path: releasePath(role, "guard") },
      { section: "quality", label: "线上质量回放", path: releasePath(role, "quality") },
      { section: "incidents", label: "故障修复复核", path: releasePath(role, "incidents") },
      { section: "feedback", label: "用户反馈", path: releasePath(role, "feedback") },
    ] },
    { title: "洞察", icon: "chart", entries: [
      { section: "roi", label: "效能与记忆", path: insightsPath(role) },
      { section: "replays", label: "真实工程验证", path: insightsPath(role, "replays") },
      { section: "cycle", label: "团队交付批次", path: insightsPath(role, "cycle") },
      { section: "benefit", label: "自主交付复盘", path: insightsPath(role, "benefit") },
      { section: "knowledge", label: "工程知识库", path: insightsPath(role, "knowledge") },
    ] },
    { title: "设置", icon: "settings", entries: [
      { section: "settings", label: "工作台设置", path: settingsPath(role) },
      { section: "diagnostics", label: "环境诊断", path: settingsPath(role, "diagnostics") },
      { section: "routing", label: "模型调度", path: settingsPath(role, "routing") },
      { section: "governance", label: "自主交付权限", path: settingsPath(role, "governance") },
    ] },
  ];
  return groups.map(g => ({ ...g, entries: g.entries.filter(e => visible.includes(e.section)) })).filter(g => g.entries.length);
}

export const perspectives = { all:"全员视角", pm:"产品 PM", designer:"UI 设计", qa:"QA 测试", rd:"研发 L2" };

export interface SidebarPresence {
  running: number; queued: number; waiting: number; max: number; connected: boolean; onOpen: () => void;
}

export function Sidebar({ groups, current, count, total, mode, session, close, role, counts, switchRole, collapsed, toggle, presence }: {
  total: number; mode: ReturnType<typeof engineMode>;
  groups: Group[]; current?: Group; count: number; session: Session; close?: () => void;
  role: Role; counts: Record<Role, number>; switchRole: (role: Role) => void;
  presence?: SidebarPresence;
  collapsed?: boolean; toggle?: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const mobile = window.matchMedia("(max-width: 860px)");
    const resize = () => { if (!mobile.matches) close?.(); };
    mobile.addEventListener("change", resize);
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
    return () => {
      mobile.removeEventListener("change", resize);
      dialog.close();
    };
  }, [close]);
  const sidebar = <aside className="wb-side">
    <div className="wb-brand"><span aria-hidden="true">C</span>
      <div>ClientAgentOS<small>多端研发协作台</small></div>
      {close ? <button type="button" className="wb-icon" onClick={close} aria-label="关闭导航"><Icon name="close" /></button> :
        <button type="button" className="wb-icon flow-rail-btn" onClick={toggle} aria-label={collapsed ? "展开侧栏" : "收起侧栏"}>
          <Icon name="panel" size={16}/></button>}
    </div>
    <nav aria-label="工作台导航"><small className="flow-kicker">工作区</small>{groups.map(group =>
      <Link onClick={close} className="wb-nav" key={group.title} title={group.title} aria-label={group.title}
        to={group.entries[0]!.path} aria-current={group === current ? "page" : undefined}>
        <Icon name={group.icon} size={20} strokeWidth={1.8} /><span>{group.title}</span>
        {group.icon === "inbox" && !!count && <b>{count}</b>}
        {group.icon === "board" && <b>{total}</b>}
      </Link>)}</nav>
    {!session.member && <section className="flow-roles" aria-label="切换工作视角">
      <h2>工作视角</h2>
      <div>{ROLES.map(r => <button aria-pressed={role === r} onClick={() => { close?.(); switchRole(r); }} key={r}>
        {perspectives[r]} <b>{counts[r]}</b>
      </button>)}</div>
    </section>}
    <footer className="flow-space">
      {presence && <button type="button" className="side-agent" title="打开 Agent 活动面板"
        aria-label={"Agent 活动：" + (!presence.connected ? "正在重连" : presence.running ? presence.running + " 个执行中" : "空闲")}
        onClick={() => { close?.(); presence.onOpen(); }}>
        <span className="side-agent-top">
          <i className={"side-agent-dot" + (!presence.connected ? " off" : presence.running ? " busy" : "")} aria-hidden="true" />
          <span>{!presence.connected ? "正在重连" : presence.running ? presence.running + " 个 Agent 执行中" : "Agent 空闲"}</span>
        </span>
        <span className="side-agent-meta">排队 {presence.queued} · 等待你 {presence.waiting}</span>
        <span className="side-agent-slots" aria-hidden="true">{Array.from({ length: presence.max }, (_, i) =>
          <i key={i} className={i < presence.running ? "on" : ""} />)}</span>
      </button>}
      {!session.member && <Link className="wb-mode" title={mode.hint} aria-label={mode.label} data-caution={mode.warn}
        to={settingsPath(role)} onClick={close}>
        <i/><span>{mode.label}<small>{mode.warn ? "查看执行配置" : "仅本地模拟"}</small></span>
      </Link>}
      <div className="wb-space"><Icon name={session.team ? "shield" : "monitor"} size={14} />
        <span>{session.team ? session.space : "本地工作空间"}</span></div>
    </footer>
  </aside>;
  return close ? <dialog ref={ref} aria-label="工作台菜单" className="wb-nav-dialog"
    onClick={e => { if (e.target === e.currentTarget) close(); }}
    onCancel={e => { e.preventDefault(); close(); }}>{sidebar}</dialog> : sidebar;
}

export function RequirementHeader({ req, tab, focus, change, originLabel, stale, close }: {
  req: RequirementView; tab: RequirementTab; focus?: string; stale?: boolean;
  change: (tab: RequirementTab, target?: string) => void; originLabel?: string; close: () => void;
}) {
  const nav = useRef<HTMLElement>(null);
  const toast = useToast();
  const [fallback, setFallback] = useState("");
  const copy = async () => {
    const url = new URL(window.location.href);
    url.searchParams.set("revision", String(req.revision));
    if (req.candidate) url.searchParams.set("candidate", req.candidate.id);
    if (req.candidate?.attemptId) url.searchParams.set("attempt", req.candidate.attemptId);
    try {
      await navigator.clipboard.writeText(url.href);
      toast.push({ title:"已复制当前修订的定位链接", tone:"success" });
    } catch { setFallback(url.href); }
  };
  const stateSummary = progress(req);
  const steps = [{ key:"overview", tab:"overview" as const, label:"概览", focus:undefined, stage:undefined }, ...stateSummary.steps];
  const current = steps.findIndex(s => s.tab === tab && (tab !== "design" || (s.focus === "contract") === (focus === "contract")));
  const counts: Partial<Record<RequirementTab, number>> = {
    prd: req.clarifications.filter(c => c.status === "pending").length,
    walkthrough: stateSummary.visual,
    qa: stateSummary.bugs,
  };
  const units: Partial<Record<RequirementTab, string>> = {
    prd: " 项待确认", walkthrough: " 个问题未验收", qa: " 个缺陷未关闭",
  };
  const activate = (index: number) => {
    const step = steps[index]!;
    if (current !== index) change(step.tab,step.focus);
  };
  useLayoutEffect(() => {
    setFallback("");
    const bar = nav.current;
    const node = bar?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    if (!node || !bar) return;
    // Children mount before showModal(). The first measured width can be zero.
    const center = () => {
      if (bar.clientWidth) bar.scrollLeft = node.offsetLeft - (bar.clientWidth - node.offsetWidth) / 2;
    };
    center();
    const resize = new ResizeObserver(center);
    resize.observe(bar);
    resize.observe(node);
    return () => resize.disconnect();
  }, [tab, focus, req.revision, req.candidate?.id, req.candidate?.attemptId]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (stale || !(e.target instanceof HTMLElement) || !nav.current || e.target.closest("dialog") !== nav.current.closest("dialog")
        || e.target.closest("input,textarea,select,[contenteditable]") || e.metaKey || e.altKey || e.ctrlKey || e.isComposing) return;
      const key = e.key;
      if (/^[1-7]$/.test(key)) activate(Number(key) - 1);
      else if (nav.current.contains(e.target) && ["ArrowRight","ArrowLeft","Home","End"].includes(key)) {
        e.preventDefault();
        const next = key === "Home" ? 0 : key === "End" ? 6 : (current + (key === "ArrowLeft" ? 6 : 1)) % 7;
        activate(next);
        nav.current.querySelectorAll("button")[next]?.focus({preventScroll:true});
      }
    };
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  });
  return <header className="wb-req-head flow-head">
    <div className="flow-top">
      <div>
        <div className="flow-meta"><code>{req.reqId}</code>
          <Priority value={req.plan?.priority}/>{req.plan?.epic && <span className="badge">{req.plan.epic}</span>}
          {req.plan?.version && <span className="badge">{req.plan.version}</span>}
          <span>修订 {req.revision}</span><span className="badge badge-purple">{evidenceLabel(req)}</span></div>
        <h1 title={req.title}>{req.title}</h1>
        <div className="flow-meta"><Owner name={req.plan?.owner}/><Due req={req}/>
          <Platforms req={req}/>
          {req.candidate && <code title={req.candidate.id}>{req.candidate.id}</code>}</div>
      </div>
      <div className="wb-line">
        <button className="wb-icon" aria-label="复制定位链接" disabled={stale} onClick={copy}><Icon name="copy" size={16}/><span>复制链接</span></button>
        <button className="wb-icon" aria-label="关闭需求工作区（Esc）" title={"返回" + (originLabel ?? "需求")} onClick={close}>
          <Icon name="close" size={17}/></button>
      </div>
    </div>
    {fallback && <input className="input" readOnly autoFocus onFocus={e => e.target.select()} aria-label="手动复制定位链接" value={fallback}/>}
    <nav ref={nav} className="wb-gate-bar" role="tablist" aria-label="需求进度与分区">
      {steps.map((step,index) => {
        const gate = step.stage ? step : undefined;
        const state = gate ?? {status:"overview", detail:stateSummary.label};
        const count = counts[step.tab];
        const label = step.label + (count ? " " + count : "");
        let hint = state.detail;
        if (gate?.status === "active" && count) hint = count + (units[step.tab] ?? "");
        if (gate?.key === "design" && gate.status === "passed") hint = req.testCases.length + " 项标准已映射";
        if (gate?.status === "pending" && !req.candidate && !req.techDesign) hint = "等待需求澄清";
        return <button key={step.key} role="tab" disabled={stale} aria-selected={index===current} tabIndex={index===current?0:-1}
          aria-controls="flow-tab" aria-label={label + (gate ? " · " + gateLabels[gate.status] : "")}
          className={"wb-gate-step " + state.status} title={label+" · "+state.detail} onClick={() => activate(index)}>
          <span className="wb-gate-top"><span className="wb-gate-dot">
            <Icon name={!step.stage ? "layers" : state.status === "passed" ? "check" : state.status === "blocked" ? "alert" : "circle"} size={12}/>
          </span>{label}</span><small>{hint}</small>
        </button>;
      })}
    </nav>
  </header>;
}
