import { destination, platformName, roleNames, workSummary } from "../lib/workbench";
import { progress } from "../lib/progress";
import type { RequirementView, RoleInboxItem } from "../types";
import type { RequirementTab } from "../lib/router";
import { Icon } from "./Icon";

export function RequirementOverview({ req, items, open }: {
  req: RequirementView; items: RoleInboxItem[]; open: (tab: RequirementTab, focus?: string) => void;
}) {
  const { queue, severity, blocker, next, first } = workSummary(req, items);
  const go = (item: RoleInboxItem) => {
    const dest = destination(item);
    open(dest.tab, dest.focus);
  };
  const state = progress(req);
  const step = state.blocked ?? state.steps.find(s => s.stage === req.currentStage)!;
  const problem = blocker || state.blocked?.detail;
  const pending = req.clarifications.filter(q => q.status === "pending");
  const visual = req.uiIssues.filter(i => i.status !== "accepted");
  const bugs = req.qaBugs.filter(b => b.status !== "closed");
  const gates = req.readiness.gates;
  return <section className="wb-overview">
    <div className="wb-decision card" data-blocked={!!problem}>
      <div>
        <div className="wb-facts">
          <strong>{problem && <Icon name="alert" size={15}/>} {problem ? "当前阻塞" : "下一步"}</strong>
          {first && <span>{roleNames[first.targetRole]}</span>}<span>{queue.length} 项待办</span>
          {severity && <b className={severity === "P0" ? "badge badge-red" : "badge badge-amber"}>{severity} 缺陷</b>}
        </div>
        <h3>{first?.title || problem || req.native?.delivery?.detail || req.detail || step.detail}</h3>
        {first && problem && problem !== first.title && <small>{problem}</small>}
      </div>
      <button className="btn" onClick={() => first ? go(first) : open(step.tab, step.focus)}>
        {first ? next : "查看" + step.label}<Icon name="arrowRight" size={15}/>
      </button>
    </div>
    <div className="flow-progress" aria-label="需求检查进度">
      <button onClick={() => open("prd", pending[0]?.id)}>
        <span>已确认澄清</span><strong>{req.clarifications.length - pending.length} / {req.clarifications.length}</strong></button>
      <button onClick={() => open("walkthrough", visual[0]?.issueId)}>
        <span>待验收走查</span><strong>{visual.length}</strong></button>
      <button onClick={() => open("qa", bugs[0]?.bugId)}>
        <span>未关闭缺陷</span><strong>{bugs.length}</strong></button>
      <button onClick={() => open("builds")}>
        <span>已通过检查</span><strong>{gates.filter(g => g.passed).length} / {gates.length}</strong></button>
    </div>
    <div className="card flow-brief">
      <h3 className="card-title">需求摘要</h3>
      <p>{[req.targetModule, req.plan?.epic, req.plan?.owner, req.plan?.version, req.platforms.map(platformName).join(" / ")].filter(Boolean).join(" · ")}</p>
      {req.prdMarkdown && <p className="flow-excerpt">{req.prdMarkdown}</p>}
      <button className="wb-link" onClick={() => open("prd")}>查看原文与设计稿<Icon name="chevronRight" size={15}/></button>
    </div>
    {queue.length > 1 && <div className="card flow-next-list"><h3 className="card-title">其他待办</h3>
      {queue.slice(1).map(i => <button key={i.id} className="wb-next" onClick={() => go(i)}>
      <span>{roleNames[i.targetRole]} · {i.badge.replace(/^演示 · /, "")}</span>{i.title}<Icon name="chevronRight" size={16}/>
    </button>)}</div>}
  </section>;
}
