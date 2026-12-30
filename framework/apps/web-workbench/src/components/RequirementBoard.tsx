import { useState } from "react";
import { requirementsPath, useRouter, type AppLocation, type Role } from "../lib/router";
import { platformName, workSummary } from "../lib/workbench";
import { elapsed, GATES, progress } from "../lib/progress";
import type { RequirementView, RoleInboxItem } from "../types";
import { Due, GateStrip, Owner, Platforms, Priority, StageBadge } from "./RequirementProgress";
import { PresenceLine } from "./RequirementPresence";
import { Icon } from "./Icon";

interface BoardProps {
  role: Role;
  listLocation?: Pick<AppLocation, "route" | "searchState">;
  requirements: RequirementView[];
  items: RoleInboxItem[];
  open: (id: string) => void;
  create?: () => void;
  onOpenAdmission?: (version: string) => void;
}

export function RequirementBoard(props: BoardProps) {
  const { location, navigate } = useRouter();
  const { route, searchState } = props.listLocation ?? location;
  const boardLayout = route.name === "requirements" && route.view === "list" ? "list" : "kanban";
  const params = route.name === "requirements" ? route.filters : undefined;
  const filters = {
    q: searchState.q, stage: searchState.stage,
    version: params?.version ?? "", owner: params?.owner ?? "", epic: params?.epic ?? "", platform: params?.platform ?? "",
    risk: params?.risk ? "需关注" : "", dependency: params?.dependency ? "等待上游" : "",
  };
  const setBoardLayout = (layout: "kanban" | "list") => navigate(requirementsPath(props.role, {
    view: layout === "list" ? "list" : "board", filters: params,
    q: filters.q, stage: filters.stage,
  }));
  const setFilters = (next: typeof filters) => navigate(requirementsPath(props.role, {
    view: boardLayout === "list" ? "list" : "board",
    q: next.q, stage: next.stage,
    filters: { ...next, risk: !!next.risk, dependency: !!next.dependency },
  }), { replace: true });
  const filterCount = Object.values(filters).filter(Boolean).length;
  const options = (key: "owner" | "version" | "epic") =>
    [...new Set(props.requirements.map(r => r.plan?.[key]).filter((s): s is string => !!s))].sort();
  const advanced = [filters.version, filters.epic, filters.platform, filters.dependency].filter(Boolean).length;
  const [filtersOpen, setFiltersOpen] = useState(!!advanced);
  const reset = () => setFilters({ q:"", stage:"", version:"", owner:"", platform:"", risk:"", dependency:"", epic:"" });
  const rows = props.requirements.map(r => ({ req:r, state:progress(r) }));
  const query = filters.q.trim().toLowerCase();
  const filtered = rows.filter(({req:r, state}) =>
    (!filters.stage || filters.stage === r.currentStage) &&
    (!query || [r.reqId,r.title,r.targetModule,r.plan?.owner,r.plan?.version,r.plan?.epic,r.candidate?.id,
      ...r.uiIssues.map(i => i.issueId),...r.qaBugs.map(b => b.bugId),...r.clarifications.map(c => c.id)]
      .join(" ").toLowerCase().includes(query)) &&
    (!filters.owner || filters.owner === r.plan?.owner) && (!filters.version || filters.version === r.plan?.version) &&
    (!filters.epic || filters.epic === r.plan?.epic) && (!filters.platform || r.platforms.includes(filters.platform)) &&
    (!filters.risk || state.risk) && (!filters.dependency || r.cockpit?.pendingDependencies.length));
  const { open } = props;
  return <>
    <header className="wb-title">
      <div><h1>需求</h1><p>按阶段查看进度，打开需求即可核对证据并处理阻塞。</p></div>
      <div className="wb-line">
        <div className="seg-tabs" role="group" aria-label="需求视图">
          {(["kanban","list"] as const).map(layout => <button key={layout} aria-pressed={boardLayout === layout}
            className={"seg-btn" + (boardLayout === layout ? " active" : "")} onClick={() => setBoardLayout(layout)}>
            <Icon name={layout === "kanban" ? "board" : "list"} size={15}/>{layout === "kanban" ? "看板" : "列表"}</button>)}
        </div>
        {props.create && <button className="btn" onClick={props.create}><Icon name="plus" size={16}/>导入新需求</button>}
      </div>
    </header>
    <div className="flow-stats">
      <div>全部需求<strong>{rows.length}</strong><small>全部版本</small></div>
      <div>阻塞中<strong className="flow-late">{rows.filter(r => r.state.blocked).length}</strong><small>尚有阻塞门禁</small></div>
      <div>可集成<strong>{rows.filter(r => r.req.readiness.readyForIntegration).length}</strong><small>已满足集成条件</small></div>
      <div aria-live="polite">当前筛选<strong>{filtered.length} 条</strong>
        {filterCount ? <button className="wb-link" onClick={reset}>清除 {filterCount} 项筛选</button> : <small>未设置筛选</small>}</div>
    </div>
    <div className="flow-board-search">
      <label className="flow-search"><Icon name="search" size={16}/>
        <input type="search" placeholder="搜索编号、标题、Epic、负责人…" aria-label="搜索需求"
          value={filters.q} maxLength={120} onChange={e => setFilters({...filters,q:e.target.value})}/></label>
      <select className="select" aria-label="按阶段筛选" value={filters.stage} onChange={e => setFilters({...filters,stage:e.target.value})}>
        <option value="">全部阶段</option>{GATES.map(c => <option key={c.stage} value={c.stage}>{c.label}</option>)}
      </select>
      <select className="select" aria-label="负责人" value={filters.owner} onChange={e => setFilters({...filters,owner:e.target.value})}>
        <option value="">全部负责人</option>
        {[...new Set([...options("owner"), filters.owner])].filter(Boolean).map(v => <option key={v}>{v}</option>)}
      </select>
      <label className="wb-line"><input type="checkbox" checked={!!filters.risk}
        onChange={e => setFilters({...filters,risk:e.target.checked ? "需关注" : ""})}/>仅看风险</label>
      <button type="button" className="btn btn-secondary btn-sm" aria-expanded={filtersOpen}
        onClick={() => setFiltersOpen(value => !value)}><Icon name="filter" size={15}/>
        {filtersOpen ? "收起" : "更多"}{advanced ? " ("+advanced+")" : ""}</button>
    </div>
    {filtersOpen && <div className="board-filters" data-open="true">
      {([["version", "版本", options("version")], ["epic", "Epic", options("epic")],
        ["platform", "目标端", [...new Set(props.requirements.flatMap(r => r.platforms))]],
        ["dependency", "依赖", ["等待上游"]]] as const).map(([key, label, values]) =>
          <select className="select" key={key} aria-label={label} value={filters[key]}
            onChange={e => setFilters({ ...filters, [key]: e.target.value })}>
            <option value="">全部{label}</option>
            {filters[key] && !values.some(v => v === filters[key]) && <option value={filters[key]}>{filters[key]} · 未找到</option>}
            {values.map(v => <option key={v} value={v}>{key === "platform" ? platformName(v) : v}</option>)}
          </select>)}
      {props.onOpenAdmission && filters.version && <button className="wb-link"
        onClick={() => props.onOpenAdmission?.(filters.version)}>核对版本准入</button>}
      <button className="btn btn-secondary btn-sm" disabled={!filterCount} onClick={reset}>重置筛选</button>
    </div>}
    {!filtered.length ? <div className="wb-empty card">{rows.length ? "没有符合筛选条件的需求" : "当前空间暂无需求"}
      {!!filterCount && <button className="wb-link" onClick={reset}>清除筛选</button>}</div>
    : boardLayout === "kanban" ?
      <div className="kanban-grid flow-board" data-stage={filters.stage} tabIndex={0} role="region" aria-label="需求看板">
        {GATES.filter(g => !filters.stage || g.stage === filters.stage).map(g => {
          const list = filtered.filter(({req}) => req.currentStage === g.stage);
          return <section className="kanban-col" key={g.stage} data-step={g.key}>
            <div className="kanban-col-head"><span>{g.label}</span><b>{list.length}</b></div>
            {!list.length && <p className="flow-col-empty">暂无需求</p>}
            {list.map(({req,state}) => {
              const summary = workSummary(req, props.items);
              return <button key={req.reqId} className="kanban-card" onClick={() => open(req.reqId)}
                data-blocked={!!state.blocked} title={summary.blocker || req.targetModule}>
                <span className="flow-code"><code>{req.reqId}</code><Priority value={req.plan?.priority}/></span>
                <Platforms req={req}/><strong>{req.title}</strong>
                <PresenceLine req={req}/>
                <GateStrip state={state}/><StageBadge req={req} state={state}/>
                {!!(state.visual || state.bugs) && <span className="flow-counts">
                  {!!state.visual && <span><Icon name="eye" size={14}/>走查 {state.visual}</span>}
                  {!!state.bugs && <span><Icon name="bug" size={14}/>缺陷 {state.bugs}</span>}
                </span>}
                {summary.severity && <span className="flow-late">{summary.severity} 缺陷 · {summary.next}</span>}
                <span className="flow-between">
                  {req.plan?.version || "未排期"}<Due req={req}/>{!!summary.queue.length && <span>{summary.queue.length} 项待办</span>}
                </span>
                <span className="flow-between"><Owner name={req.plan?.owner}/><time title={req.updatedAt}>{elapsed(req.updatedAt)}</time></span>
              </button>;
            })}
          </section>;
        })}
      </div> :
      <div className="card wb-req-list">
        <table className="data-table">
          <thead><tr><th>需求</th><th>阶段</th><th>门禁</th><th>负责人</th><th>截止</th><th>更新</th></tr></thead>
          <tbody>{filtered.map(({req,state}) =>
            <tr key={req.reqId} onClick={e => {
              const button = e.currentTarget.querySelector("button");
              button?.focus({preventScroll:true});
              open(req.reqId);
            }}>
              <td><button className="flow-list-title"><code>{req.reqId}</code>
                <Priority value={req.plan?.priority}/><strong>{req.title}</strong></button>
                <div className="flow-code"><Platforms req={req}/>{[req.plan?.epic,req.plan?.version].filter(Boolean).join(" · ")}</div>
                <PresenceLine req={req}/></td>
              <td data-label="阶段">{state.stage}</td>
              <td data-label="门禁"><GateStrip state={state}/><small>{state.label}</small></td>
              <td data-label="负责人"><Owner name={req.plan?.owner}/></td>
              <td data-label="截止">{req.plan?.due ? <Due req={req}/> : "—"}</td>
              <td data-label="更新"><time title={req.updatedAt}>{elapsed(req.updatedAt)}</time></td>
            </tr>)}</tbody>
        </table>
      </div>}
  </>;
}
