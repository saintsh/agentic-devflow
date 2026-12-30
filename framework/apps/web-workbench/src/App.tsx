import { QueueActionTarget } from "./components/QueueAction";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type {
  BenchmarkResponse,
  CollaborationRole,
  ReleaseOverviewResponse,
  RequirementView,
  RoleInboxItem,
  RoiResponse,
} from "./types";
import { EngineeringKnowledgeView } from "./views/EngineeringKnowledgeView";
import { DeliveryInsights } from "./components/DeliveryInsights";
import { InboxView } from "./views/InboxView";
import { SprintBoardView } from "./views/SprintBoardView";

import { useConfirm, useToast } from "./components/Feedback";
import { QuickFind } from "./components/QuickFind";
import { workspaceIndex } from "./lib/finder";
import { DraftContext, useInboxDrafts } from "./lib/inboxDrafts";
import { EngineSettings, ShortcutButton } from "./views/EngineSettings";
import { DiagnosticsView, useDiagnostics } from "./views/DiagnosticsView";
import { ActivityDrawer } from "./views/ActivityDrawer";
import { engineMode } from "./lib/operations";
import { Icon } from "./components/Icon";
import { RequirementOverview } from "./components/RequirementOverview";
import { Sidebar, navigation, perspectives, RequirementHeader } from "./components/Navigation";
import { Link, ROLES, inboxPath, insightsPath, requirementsPath, requirementPath, releasePath,
  settingsPath, useRouter, type AppLocation, type RequirementTab } from "./lib/router";
import { destination, effectiveRole, nextInboxItem, sectionFor } from "./lib/workbench";
import { actionableItems, queueKey, queueRows, reviewMismatch } from "./lib/actionQueue";
import { PresenceProvider } from "./components/RequirementPresence";
import { pillSummary, presenceCounts } from "./lib/presence";
import { readJson, useWorkspace } from "./lib/useWorkspace";

const BuildsPreviewView = lazy(() => import("./views/BuildsPreviewView").then(m => ({ default: m.BuildsPreviewView })));
const VersionAdmission = lazy(() => import("./views/VersionAdmission").then(m => ({ default: m.VersionAdmission })));
const DeliveryBreakdown = lazy(() => import("./views/VersionAdmission").then(m => ({ default: m.DeliveryBreakdown })));
const TaskCenter = lazy(() => import("./views/TaskCenter").then(m => ({ default: m.TaskCenter })));
const QaIssuesView = lazy(() => import("./views/QaIssuesView").then(m => ({ default: m.QaIssuesView })));
const VisualWalkthroughView = lazy(() => import("./views/VisualWalkthroughView").then(m => ({ default: m.VisualWalkthroughView })));
const P1ReleaseView = lazy(() => import("./views/EngineeringAndP1Views").then(m => ({ default: m.P1ReleaseView })));
const RoiAndMemoryView = lazy(() => import("./views/EngineeringAndP1Views").then(m => ({ default: m.RoiAndMemoryView })));
const GovernanceView = lazy(() => import("./views/GovernanceView").then(m => ({ default: m.GovernanceView })));
const ModelRoutingView = lazy(() => import("./views/ModelRoutingView").then(m => ({ default: m.ModelRoutingView })));
const TeamCycleView = lazy(() => import("./views/TeamCycleView").then(m => ({ default: m.TeamCycleView })));
const DeliveryBenefitView = lazy(() => import("./views/DeliveryBenefitView").then(m => ({ default: m.DeliveryBenefitView })));
const FeedbackIntakeView = lazy(() => import("./views/FeedbackIntakeView").then(m => ({ default: m.FeedbackIntakeView })));
const IncidentRepairView = lazy(() => import("./views/IncidentRepairView").then(m => ({ default: m.IncidentRepairView })));
const QualityReplayView = lazy(() => import("./views/QualityReplayView").then(m => ({ default: m.QualityReplayView })));
const PublicationPage = lazy(() => import("./views/PublicationPage").then(m => ({ default: m.PublicationPage })));
const ProjectReplayView = lazy(() => import("./views/ProjectReplayView").then(m => ({ default: m.ProjectReplayView })));

function preference(key: string, value?: string) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    // Private windows can disable storage. Preferences still work for this session.
  }
}

function RequirementSheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { setOutlet } = useToast();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);
  return <dialog
    ref={ref}
    className="wb-sheet"
    aria-label={label}
    onCancel={event => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      onClose();
    }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}
  >
    <div className="wb-sheet-panel">{children}</div>
    <div ref={setOutlet} />
  </dialog>;
}

// The native dialog owns the scroll surface, independently of window history.
// A tab restores its last position. A gate or an explicit deep link targets content.
function SheetBody({ tab, focus, restore, children }: {
  tab: RequirementTab; focus?: string; restore?: boolean; children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  const { location } = useRouter();
  const key = JSON.stringify([tab, focus]);
  useLayoutEffect(() => {
    const el = body.current!;
    const position = () => {
      el.parentElement?.classList.remove("wb-reading");
      const previous = restore ? positions.current.get(key) : undefined;
      el.scrollTop = previous ?? 0;
      if (previous === undefined) {
        const target = focus ? [...el.querySelectorAll<HTMLElement>("[data-focused-item]")]
          .find(node => node.dataset.focusedItem === focus) :
          !restore && tab === "builds" ? el.querySelector<HTMLElement>('[data-gate="builds"]') : null;
        if (target) {
          const bounds = target.getBoundingClientRect();
          const viewport = el.getBoundingClientRect();
          if (bounds.bottom > viewport.bottom || bounds.top < viewport.top)
            el.scrollTop += bounds.top - viewport.top - 12;
        }
      }
      el.parentElement?.classList.toggle("wb-reading", el.scrollTop > 64);
    };
    if (el.clientHeight) position();
    else {
      const frame = requestAnimationFrame(position);
      return () => cancelAnimationFrame(frame);
    }
  }, [location, key, tab, focus, restore]);
  return <div className="wb-sheet-body" role="tabpanel" id="flow-tab" ref={body}
    onScroll={e => {
      const el = e.currentTarget;
      positions.current.set(key, el.scrollTop);
      if (el.scrollTop > 64) el.parentElement?.classList.add("wb-reading");
      else if (el.scrollTop <= 2) el.parentElement?.classList.remove("wb-reading");
    }}>{children}</div>;
}

export function App() {
  const workspace = useWorkspace();
  const { data, error, refresh, refreshing } = workspace;
  if (!data) return <div className="wb-start" role={error ? "alert" : "status"}>
    <Icon name={error ? "alert" : "layers"} size={28} />
    {error || "正在加载工作台…"}
    {error && <button className="btn" disabled={refreshing} onClick={refresh}>重新加载</button>}
  </div>;
  return <Workbench key={workspace.identity} {...workspace} data={data} />;
}

type Workspace = ReturnType<typeof useWorkspace>;
function Workbench({ data, refresh: refreshWorkspace, events: liveEvents, cursor, connected, activity, refreshActivity, lastEventAt, refreshing, updatedAt }:
  Workspace & { data: NonNullable<Workspace["data"]> }) {
  const { session, member, overview, requirements, nativeIntake, nativeModule, nativeModules } = data;
  const { location, navigate, back } = useRouter();
  const { route, hash, state } = location;
  const role = effectiveRole(member, location.role);
  const switchRole = (nextRole: CollaborationRole) => {
    if (nextRole === role) return;
    const url = new URL(window.location.href);
    if (nextRole === "all") url.searchParams.delete("role");
    else url.searchParams.set("role", nextRole);
    if (route.name === "inbox") {
      url.searchParams.delete("item");
      url.searchParams.delete("queue");
    }
    navigate(url.pathname + url.search + url.hash, { keepRole:false });
  };
  const section = sectionFor(route, hash);
  const groups = navigation(role, session);
  const group = groups.find(g => g.entries.some(e => e.section === section));
  const entry = group?.entries.find(e => e.section === section);
  const detail = route.name === "requirement" && ["board","walkthrough","qa"].includes(section ?? "") ? route : null;
  const selected = detail && requirements.find(r => r.reqId === detail.reqId);
  const tab = detail?.tab === "readiness" ? "builds" : detail?.tab;
  const focus = detail?.focus;
  // Detail tabs share one history entry. Back returns to the original filtered list.
  const detailState = state as {
    origin?: string;
    source?: Pick<AppLocation, "route" | "searchState">;
    restore?: boolean;
    ticketIndex?: number;
    focuses?: Partial<Record<RequirementTab, string>>;
  } | null;
  const origin = detailState?.origin;
  const source = detail ? detailState?.source : { route, searchState: location.searchState };
  const hasReleases = !!(session.releases && data.releases && !member);
  const hasFeedback = session.feedbackIntake;
  const publicationVersion = route.name === "release" ? route.version ?? "" : "";
  const canCreate = !member || member.role === "pm";
  const allItems = actionableItems(requirements, overview.inbox);
  const inbox = allItems.filter(i => role === "all" || i.targetRole === role);
  const counts = Object.fromEntries(ROLES.map(r => [r, allItems.filter(i => r === "all" || i.targetRole === r).length])) as Record<CollaborationRole,number>;
  const [collapsed, setCollapsed] = useState(() => preference("wb-rail") === "collapsed");
  const changeRail = (value: boolean) => {
    setCollapsed(value);
    preference("wb-rail", value ? "collapsed" : "full");
  };
  const [sequence, setSequence] = useState<{key:string; label:string}[]>([]);
  const ticketIndex = detail ? detailState?.ticketIndex : undefined;
  const byId = new Map(requirements.map(req => [req.reqId, req]));
  const pending = new Map(inbox.map(item => [queueKey(item, byId.get(item.reqId)!), item]));
  const pill = pillSummary(requirements, activity, connected);
  const agentCounts = presenceCounts(requirements, activity);
  const mismatch = !!selected && reviewMismatch(selected, location.searchState);
  const drafts = useInboxDrafts(requirements);
  const [theme, setTheme] = useState(() => preference("wb-theme") === "dark" ? "dark" : "light");
  const [compact, setCompact] = useState(() => preference("wb-density") === "compact");
  const [navOpen, setNavOpen] = useState(false);
  const closeNav = useCallback(() => setNavOpen(false), []);
  useEffect(() => setNavOpen(false), [location.pathname, location.search]);
  const metrics = overview.metrics;
  const numbers = <div className="wb-metrics card">
    <strong>真实交付</strong>
    <span>执行 {metrics.total} · 可集成 {metrics.ready}</span>
    <span>零研发介入率 {metrics.total ? Math.round(metrics.withoutRd * 100 / metrics.total) + "%" : "—"}（{metrics.withoutRd}/{metrics.total}）</span>
    <span>人工介入 {metrics.interventions} 次 · 研发待办 {overview.roleCounts.rd}</span>
  </div>;
  const [driverMode, setDriverMode] = useState(member ? "triad" : "mock-triad");
  const [runLiveGradle, setRunLiveGradle] = useState(!!member);
  const [demoFallback, setDemoFallback] = useState(!member);
  const [showAiDrawer, setShowAiDrawer] = useState(false);
  const mode = engineMode(driverMode, runLiveGradle);
  const [showCreateReq, setShowCreateReq] = useState(false);
  const [feedbackSeed, setFeedbackSeed] = useState<{ title: string; prd: string }>();
  const diagnostics = useDiagnostics();
  const [roi, setRoi] = useState<RoiResponse | null>(null);
  const [benchmark, setBenchmark] = useState<BenchmarkResponse | null>(null);
  const [releaseData, setReleaseData] = useState<ReleaseOverviewResponse | null>(null);
  const [pageError, setPageError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    preference("wb-theme", theme);
  }, [theme]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      if (member) return;
      if (section === "release" && !hasReleases) {
        const value = await readJson<ReleaseOverviewResponse>("/api/release/overview");
        if (active) setReleaseData(value);
      }
      if (section === "roi") {
        const value = await readJson<RoiResponse>("/api/roi");
        if (active) setRoi(value);
      }
    };
    void load().catch(e => { if (active) setPageError(e.message); });
    return () => { active = false; };
  }, [section, member?.id, hasReleases, retry, data]);

  const sendAction = async (path: string, payload?: object) => {
    setPageError("");
    try {
      const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" },
        body: payload && JSON.stringify(payload) });
      if (res.ok) return res;
      const reason = await res.json().catch(() => null);
      setPageError(reason?.error || "操作未成功，请重新核对当前状态。");
    } catch {
      setPageError("服务连接中断，请刷新后核对操作结果。");
    }
  };
  const refreshRelease = async () => {
    try { setReleaseData(await readJson("/api/release/overview")); }
    catch { setPageError("发布记录更新失败，请刷新后重试。"); }
  };
  useEffect(() => setPageError(""), [location.pathname, retry]);
  const opener = useRef<{ label: string; index: number; inboxItem?: RoleInboxItem; scrollLeft: number } | null>(null);
  const actionNodes = () => [...(mainRef.current?.querySelectorAll<HTMLElement>("button, a, input, select") ?? [])];
  const actionName = (el: HTMLElement) => el.getAttribute("aria-label") || el.innerText;
  const openRequirement = (id: string, target: RequirementTab = "overview", item?: string, restore = false, position = ticketIndex) => {
    if (window.location.pathname !== location.pathname || window.location.search !== location.search || window.location.hash !== location.hash) return;
    if (!detail && document.activeElement instanceof HTMLElement) {
      const index = actionNodes().indexOf(document.activeElement);
      const ticketId = document.activeElement.dataset.ticket;
      const inboxItem = route.name === "inbox" ? inbox.find(i => i.id === (ticketId || route.item)) : undefined;
      opener.current = { label: actionName(document.activeElement), index, inboxItem,
        scrollLeft: mainRef.current?.querySelector(".kanban-grid")?.scrollLeft ?? 0 };
    }
    const focuses = detail?.reqId === id ? { ...detailState?.focuses, [detail.tab]: detail.focus } : {};
    navigate(requirementPath(role, id, target, item), {
      replace: !!detail, state: { restore, source, ticketIndex: position, origin: detail ? origin : section, focuses: { ...focuses, [target]: item } },
    });
  };
  const openInboxItem = (item: RoleInboxItem, rows: RoleInboxItem[]) => {
    const index = rows.findIndex(i => i.id === item.id);
    if (index < 0) return;
    setSequence(rows.map(i => ({ key:queueKey(i, byId.get(i.reqId)!), label:i.itemRefId })));
    const dest = destination(item);
    openRequirement(item.reqId, dest.tab, dest.focus, false, index);
  };
  const current = ticketIndex !== undefined ? sequence[ticketIndex] : undefined;
  const ticket = current && pending.get(current.key);
  const here = !!ticket && ticket.reqId === selected?.reqId && tab === destination(ticket).tab && focus === destination(ticket).focus;
  const neighbor = (direction: number) => {
    if (!current || ticketIndex === undefined) return -1;
    for (let i=ticketIndex+direction; i>=0 && i<sequence.length; i+=direction)
      if (pending.has(sequence[i]!.key)) return i;
    return -1;
  };
  const prev = neighbor(-1), next = neighbor(1);
  const move = (index:number) => {
    const item = pending.get(sequence[index]!.key);
    if (!item) return;
    const dest = destination(item);
    openRequirement(item.reqId,dest.tab,dest.focus,false,index);
  };
  // A refresh can change other tickets in the same requirement. Resolve the next
  // ticket only after React has applied the latest control-plane response.
  const [queueTarget, setQueueTarget] = useState<HTMLDivElement | null>(null);
  const [advanceFrom, setAdvanceFrom] = useState<typeof location>();
  const advance = here && next >= 0 ? () => setAdvanceFrom(location) : undefined;
  useLayoutEffect(() => {
    if (!advanceFrom) return;
    setAdvanceFrom(undefined);
    if (advanceFrom === location && next >= 0) move(next);
  }, [advanceFrom, location, next]);
  const leave = useConfirm();
  const closeDetail = () => origin ? back() : navigate(requirementsPath(role), { replace: true });
  const exitDetail = () => {
    if (selected && drafts.has(selected)) {
      leave.ask({ title: "保留草稿并离开？", body: "有尚未提交的内容。返回此需求可继续编辑，刷新或关闭页签后草稿将清除。",
        confirmLabel: "保留并离开", onConfirm: closeDetail });
    } else closeDetail();
  };
  const goVisual = (id: string) => openRequirement(id, "walkthrough");
  const goQa = (id: string) => openRequirement(id, "qa");
  const reviewKey = [selected?.reqId, selected?.revision, selected?.candidate?.id, selected?.candidate?.attemptId].join("/");
  const invalid = !entry || !!detail && !selected;
  const board = detail ? origin !== "inbox" : section === "board";
  const mainRef = useRef<HTMLElement>(null);
  const previousPath = useRef("");
  const contentKey = section === "inbox" ? "inbox" + (route.name === "inbox" && route.item ? "/item" : "") : location.pathname + hash;
  useLayoutEffect(() => {
    document.title = (selected?.title ?? entry?.label ?? "工作台") + " · ClientAgentOS";
    if (!detail && opener.current) {
      const { label, index, inboxItem, scrollLeft } = opener.current;
      const boardNode = mainRef.current?.querySelector(".kanban-grid");
      if (boardNode) boardNode.scrollLeft = scrollLeft;
      opener.current = null;
      // A sheet action can retire the original ticket. Continue within the
      // returning user's filter, leaving unrelated stale deep links untouched.
      if (route.name === "inbox" && inboxItem && route.item === inboxItem.id && !inbox.some(i => i.id === route.item)) {
        const { q, queue } = location.searchState;
        const visible = queueRows(inbox, requirements, q, queue);
        const next = nextInboxItem(visible, inboxItem, 0);
        navigate(inboxPath(role, next?.id, q, queue), { replace: true, state });
        mainRef.current?.focus({ preventScroll: true });
        previousPath.current = contentKey;
        return;
      }
      const nodes = actionNodes();
      const target = nodes.find(el => !!inboxItem && el.dataset.ticket === inboxItem.id)
        ?? nodes.find(el => actionName(el) === label) ?? nodes[index];
      (target ?? mainRef.current)?.focus({ preventScroll: true });
    } else if (!detail && previousPath.current && (!contentKey.startsWith("inbox") || !previousPath.current.startsWith("inbox") ||
        window.matchMedia("(max-width: 740px)").matches)) {
      mainRef.current?.focus({ preventScroll: true });
    }
    previousPath.current = contentKey;
    if (!detail) window.scrollTo(0, window.history.state?.scrollY ?? 0);
  }, [contentKey]);

  const isDetail = !!(detail && selected && tab);
  const boardTab = tab === "overview" || tab === "prd" || tab === "design" || tab === "builds";
  const sprint = (id: string | null) => <SprintBoardView items={inbox}
    key={id && selected ? id + "/" + selected.revision : "board"}
    listLocation={id ? undefined : source} advance={id ? advance : undefined}
    onPreflightError={setPageError} member={member} requirements={requirements} selectedReqId={id}
    nativeIntake={nativeIntake} nativeModule={nativeModule} nativeModules={nativeModules}
    createOnly={!id && !board} role={role}
    onSelectReq={reqId => reqId ? openRequirement(reqId, showCreateReq ? "prd" : "overview") : exitDetail()}
    onSubtab={(t, item) => id && openRequirement(id, t, item)}
    onRefresh={refreshWorkspace} onJumpWalkthrough={goVisual} onJumpQa={goQa}
    onOpenAdmission={groups.some(g => g.entries.some(e => e.section === "admission"))
      ? v => navigate(releasePath(role, "overview", v)) : undefined}
    driverMode={driverMode} runLiveGradle={runLiveGradle} demoFallback={demoFallback}
    knowledge={session.engineeringKnowledge && !member} initialDraft={id ? undefined : feedbackSeed}
    showCreateModal={!isDetail && showCreateReq && canCreate}
    onToggleCreateModal={open => { if (!open) setFeedbackSeed(undefined); setShowCreateReq(open); }} />;

  return (
    <PresenceProvider value={{ snapshot: activity, events: liveEvents, connected, lastEventAt, openDrawer: () => setShowAiDrawer(true) }}>
    <DraftContext.Provider value={drafts}>
    <div className={["workbench",compact && "compact", collapsed && "flow-collapsed"].filter(Boolean).join(" ")}>
      <a className="flow-skip" href="#wb-content" onClick={e => {e.preventDefault(); mainRef.current?.focus();}}>跳到主要内容</a>
      <Sidebar groups={groups} current={isDetail && origin ? groups.find(g => g.entries.some(e => e.section === origin)) : group}
        count={inbox.length} total={requirements.length} mode={mode} session={session}
        role={role} counts={counts} switchRole={switchRole}
        presence={{ running: agentCounts.running, queued: agentCounts.queued, waiting: agentCounts.waiting, max: agentCounts.max, connected, onOpen: () => setShowAiDrawer(true) }}
        collapsed={collapsed} toggle={() => changeRail(!collapsed)}/>
      {navOpen && <Sidebar groups={groups} current={group} count={inbox.length} total={requirements.length}
        mode={mode} session={session} close={closeNav}
        role={role} counts={counts} switchRole={switchRole}
        presence={{ running: agentCounts.running, queued: agentCounts.queued, waiting: agentCounts.waiting, max: agentCounts.max, connected, onOpen: () => { setNavOpen(false); setShowAiDrawer(true); } }} />}
      <div className="wb-body">
        <header className="wb-header">
          <button type="button" className="wb-icon wb-hamburger" aria-label="打开导航" aria-haspopup="dialog" aria-expanded={navOpen}
            onClick={() => setNavOpen(open => !open)}><Icon name="list" size={18} /></button>
          <div className="flow-context">
            <strong>{group?.title}</strong><span className="badge badge-indigo">{perspectives[role]}</span>
            {!member && (mode.warn || collapsed) && <Link className="wb-mode" title={mode.hint}
              data-caution={mode.warn} to={settingsPath(role)}>{mode.label}</Link>}
          </div>
          <div className="wb-tools">
            <QuickFind key={role} placeholder="搜索需求、问题、任务或版本" index={() => workspaceIndex(groups, requirements, inbox, role)}
              go={target => {
                if (target.kind === "inbox") {
                  const item = inbox.find(i => i.id === target.id);
                  if (item) openInboxItem(item, queueRows(inbox, requirements, ""));
                } else if (target.kind === "detail") openRequirement(target.reqId, target.tab, target.focus);
                else if (target.path !== location.pathname + location.search + location.hash) navigate(target.path);
              }} />
            <button className={"presence-pill " + pill.cls + (showAiDrawer ? " active" : "")}
              aria-label={"Agent 活动：" + pill.label} title={pill.label} onClick={() => setShowAiDrawer(true)}>
              <span className="pp-dot" aria-hidden="true" /><span>{pill.text}</span>
              {connected && pill.queued > 0 && <span className="pp-sub">· {pill.queued} 排队</span>}
              {connected && pill.waiting > 0 && <>
                <span className="pp-sep" aria-hidden="true" /><span className="pp-sub">等待你 {pill.waiting}</span>
              </>}
            </button>
            <button className="wb-icon" disabled={refreshing} onClick={refreshWorkspace} title="刷新数据" aria-label="刷新数据"><Icon name="refresh" size={17} /></button>
            <button className="wb-icon" onClick={() => setTheme(theme === "light" ? "dark" : "light")}
              aria-label={theme === "light" ? "切换暗色" : "切换浅色"}><Icon name={theme === "light" ? "moon" : "sun"} /></button>
            <ShortcutButton />
            <span className="flow-avatar" title={member ? member.id + " · " + member.role : perspectives[role]}>
              {member ? [...member.id].slice(0,2).join("") : "我"}</span>
          </div>
        </header>
        <main id="wb-content" ref={mainRef} tabIndex={-1} className="wb-main">
          {pageError && <div role="alert" className="action-error">{pageError}
            <button className="btn btn-sm btn-secondary" onClick={() => { setRetry(r => r + 1); void refreshWorkspace(); }}>刷新数据</button></div>}
          {invalid ? <div className="wb-empty card">
            <h2>{detail ? "找不到该需求" : "当前空间未开放此页面"}</h2>
            <Link to={inboxPath(role)}>返回收件箱</Link>
          </div> : <Suspense fallback={<p role="status">正在加载页面…</p>}>
          {!detail && group && group.entries.length > 1 &&
            <nav className="wb-tabs" aria-label={group.title + "导航"}>{group.entries.map(e =>
              <Link key={e.section} aria-current={section === e.section ? "page" : undefined} to={e.path}>{e.label}</Link>)}</nav>}
          {section === "tasks" && <TaskCenter items={inbox} requirements={requirements} role={role} open={openRequirement} />}
          {section === "admission" && <VersionAdmission requirements={requirements} releases={hasReleases}
            role={role} version={publicationVersion} open={openRequirement} refresh={refreshWorkspace}
            publish={v => navigate(releasePath(role, "guard", v), { state: { origin: "admission" } })} />}
          {(section === "inbox" || (isDetail && origin === "inbox")) && <>
            <InboxView drafts={drafts} requirements={requirements} items={inbox} role={role} openRequirement={openRequirement}
              search={source?.searchState ?? location.searchState}
              selectedId={source?.route.name === "inbox" ? source.route.item : undefined}
              open={openInboxItem} openJob={(id,job) => openRequirement(id,"overview",job)}
              create={canCreate ? () => setShowCreateReq(true) : undefined} />
            {member && <details className="wb-proof" style={{marginTop:16}}><summary>查看交付指标</summary>{numbers}</details>}
          </>}
          {(board || !isDetail && showCreateReq && canCreate) && sprint(null)}
          {section === "walkthrough" && !isDetail && <VisualWalkthroughView key={reviewKey}
            requirements={requirements} allUiIssues={overview.allUiIssues} focusedReqId={null}
            focusedIssueId={null} onSelect={(id, item) => openRequirement(id, "walkthrough", item)}
            driverMode={driverMode} runLiveGradle={runLiveGradle} onRefresh={refreshWorkspace} />}
          {section === "qa" && !isDetail && <QaIssuesView key={reviewKey}
            requirements={requirements} allQaBugs={overview.allQaBugs} focusedReqId={null}
            focusedBugId={null} onSelect={(id, item) => openRequirement(id, "qa", item)}
            onOpenReplays={session.projectReplays ? () => navigate(insightsPath(role, "replays")) : undefined}
            driverMode={driverMode} runLiveGradle={runLiveGradle} demoFallback={demoFallback} onRefresh={refreshWorkspace} />}
          {section === "builds" && !isDetail && <BuildsPreviewView
            builds={overview.previewBuilds}
            onJumpWalkthrough={goVisual} onJumpQa={goQa} />}
          {isDetail && selected && tab && <>
            <RequirementSheet key={selected.reqId} label={selected.reqId + " " + selected.title} onClose={exitDetail}>
              {leave.element}
              <RequirementHeader req={selected} tab={tab} focus={focus} close={exitDetail} stale={mismatch}
                originLabel={origin === "board" ? "需求" : groups.flatMap(g => g.entries).find(e => e.section === origin)?.label}
                change={(t, target) => openRequirement(selected.reqId, t,
                  t === "design" ? target : detailState?.focuses?.[t], t !== "design" && !!detailState?.focuses?.[t])} />
              <QueueActionTarget.Provider value={queueTarget}>
              <Suspense fallback={<p role="status" className="wb-empty">正在加载分区…</p>}>
              <SheetBody key={reviewKey} tab={tab} focus={focus} restore={detailState?.restore}>
                {mismatch ? <section className="card wb-empty" role="alert">
                  <h2>链接指向的验收记录已更新</h2>
                  <p>链接中的记录　{[
                    location.searchState.revision && "修订 " + location.searchState.revision,
                    location.searchState.candidate,
                    location.searchState.attempt && "轮次 " + location.searchState.attempt,
                  ].filter(Boolean).join(" · ")}</p>
                  <p>当前记录　修订 {selected.revision} · {selected.candidate?.id ?? "暂无候选"} ·
                    {selected.candidate?.attemptId ? " 轮次 " + selected.candidate.attemptId : " 暂无验收轮次"}</p>
                  <p>请核对当前记录后再继续处理。</p>
                  <button className="btn" onClick={() => openRequirement(selected.reqId,tab,focus)}>查看当前版本</button>
                </section> : <>
                {tab === "overview" && <RequirementOverview req={selected} items={inbox}
                  open={(t, item) => openRequirement(selected.reqId, t, item)} />}
                {boardTab && sprint(selected.reqId)}
                {tab === "builds" && <BuildsPreviewView
                  builds={overview.previewBuilds.filter(b => b.reqId === selected.reqId)}
                  onJumpWalkthrough={goVisual} onJumpQa={goQa} />}
                {tab === "walkthrough" && <VisualWalkthroughView key={reviewKey} advance={advance}
                  requirements={requirements} allUiIssues={overview.allUiIssues} focusedReqId={selected.reqId}
                  focusedIssueId={focus ?? null} onSelect={(id, item) => openRequirement(id, "walkthrough", item)}
                  driverMode={driverMode} runLiveGradle={runLiveGradle} onRefresh={refreshWorkspace} />}
                {tab === "qa" && <QaIssuesView key={reviewKey} advance={advance}
                  requirements={requirements} allQaBugs={overview.allQaBugs} focusedReqId={selected.reqId}
                  focusedBugId={focus ?? null} onSelect={(id, item) => openRequirement(id, "qa", item)}
                  onOpenReplays={session.projectReplays ? () => navigate(insightsPath(role, "replays")) : undefined}
                  driverMode={driverMode} runLiveGradle={runLiveGradle} demoFallback={demoFallback} onRefresh={refreshWorkspace} />}
                </>}
              </SheetBody>
              </Suspense>
              </QueueActionTarget.Provider>
              {current && ticketIndex !== undefined && !mismatch && <footer className="flow-footer">
                <button className="btn btn-secondary btn-sm" disabled={prev < 0} onClick={() => move(prev)}>上一项</button>
                <span aria-live="polite">待办 {ticketIndex+1} / {sequence.length} · {ticket ? current.label : "原待办已更新"}</span>
                {ticket && !here && <button className="wb-link" onClick={() => move(ticketIndex)}>回到当前项</button>}
                <button className="btn btn-secondary btn-sm" onClick={next < 0 ? exitDetail : () => move(next)}>
                  {next < 0 ? (origin === "inbox" ? "返回收件箱" : "返回列表") : "下一项"}</button>
                {advance && <div className="flow-advance" ref={setQueueTarget}/>}
              </footer>}
            </RequirementSheet>
          </>}
          {section === "replays" && <ProjectReplayView key={hash} />}
          {section === "quality" && <QualityReplayView />}
          {section === "knowledge" && <EngineeringKnowledgeView />}
          {section === "governance" && session.governanceModule && <GovernanceView module={session.governanceModule} items={requirements} />}
          {section === "routing" && <ModelRoutingView />}
          {section === "cycle" && <TeamCycleView />}
          {section === "benefit" && <DeliveryBenefitView />}
          {section === "feedback" && <FeedbackIntakeView onPreview={seed => {
            setFeedbackSeed(seed);
            setShowCreateReq(true);
          }} />}
          {section === "incidents" && <IncidentRepairView />}
          {section === "roi" && <><DeliveryInsights requirements={requirements} overview={overview}/><DeliveryBreakdown requirements={requirements} role={role} /></>}
          {section === "roi" && (
            <RoiAndMemoryView
              roi={roi}
              benchmark={benchmark}
              onRunBenchmark={async () => {
                const res = await sendAction("/api/benchmark");
                if (res) setBenchmark((await res.json()) as BenchmarkResponse);
              }}
            />
          )}

          {section === "settings" && <EngineSettings diagnostics={diagnostics} role={role} theme={theme} setTheme={setTheme}
            collapsed={collapsed} setCollapsed={changeRail}
            compact={compact} setCompact={value => {
              setCompact(value);
              preference("wb-density", value ? "compact" : "normal");
            }}
            driverMode={driverMode} onDriverModeChange={setDriverMode}
            runLiveGradle={runLiveGradle} onRunLiveGradleChange={setRunLiveGradle}
            demoFallback={demoFallback} onDemoFallbackChange={setDemoFallback} />}
          {section === "diagnostics" && <DiagnosticsView {...diagnostics} />}

          {section === "release" && hasReleases && (
            <PublicationPage key={publicationVersion} initialVersion={publicationVersion} requirements={requirements}
              onVersionChange={v => navigate(releasePath(role, "guard", v), { replace: true, state })}
              back={() => origin === "board" || origin === "admission" ? back() : navigate(requirementsPath(role))} />
          )}
          {section === "release" && !hasReleases && !releaseData && !pageError && <p role="status">正在读取发布记录…</p>}
          {section === "release" && !hasReleases && releaseData && (
            publicationVersion && publicationVersion !== releaseData.rollouts[0]?.version ?
            <div className="card wb-empty" role="status">
              <h2>当前演示与 {publicationVersion} 无关</h2>
              <p>此空间未启用正式封版。请核对需求计划，或单独打开本地演示。</p>
              <div className="wb-line">
                <Link to={releasePath(role, "overview", publicationVersion)}>返回版本准入</Link>
                <Link to={releasePath(role, "guard")}>查看独立发布演示</Link>
              </div>
            </div> :
            <P1ReleaseView
              releaseData={releaseData}
              onReviewFeedback={hasFeedback ? () => navigate(releasePath(role, "feedback")) : undefined}
              onStartCanary={async () => {
                await sendAction("/api/release/canary/start", {});
                await refreshRelease();
              }}
              onStepCanary={async (mode) => {
                const active = releaseData?.rollouts[0];
                if (!active) return null;
                const res = await sendAction("/api/release/canary/step", { rolloutId: active.rolloutId, mode });
                await refreshRelease();
                await refreshWorkspace();
                if (res) {
                  const d = (await res.json()) as { hotfixCard?: { runId: string } };
                  return d.hotfixCard?.runId ?? null;
                }
                return null;
              }}
              onApproveProd={async () => {
                const active = releaseData?.rollouts[0];
                if (!active) return;
                await sendAction("/api/release/canary/approve", { rolloutId: active.rolloutId });
                await refreshRelease();
              }}
              onPreviewFeedback={(title, prd) => {
                setFeedbackSeed({ title, prd });
                setShowCreateReq(true);
              }}
            />
          )}
          </Suspense>}
        </main>
      </div>
      {showAiDrawer && <ActivityDrawer events={liveEvents} cursor={cursor} connected={connected} activity={activity}
        refreshActivity={refreshActivity} refresh={refreshWorkspace} requirements={requirements}
        open={(id, tab, focus) => openRequirement(id, tab ?? "overview", focus)}
        close={() => setShowAiDrawer(false)} />}
    </div>
    </DraftContext.Provider>
    </PresenceProvider>
  );
}
