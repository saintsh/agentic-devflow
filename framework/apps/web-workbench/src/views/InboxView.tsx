import { Due, IterationHealth } from "../components/RequirementProgress";
import { elapsed } from "../lib/progress";
import { useEffect, useRef, useState } from "react";
import { draftKey, type useInboxDrafts } from "../lib/inboxDrafts";
import { Icon } from "../components/Icon";
import { inboxPath, Link, requirementsPath, useRouter, type AppLocation, type Role } from "../lib/router";
import { platformName, roleNames } from "../lib/workbench";
import { queueGroup, queueRows, type QueueGroup } from "../lib/actionQueue";
import { taskLabels, taskQueue } from "../lib/tasks";
import type { RequirementView, RoleInboxItem } from "../types";

interface Props {
  drafts: ReturnType<typeof useInboxDrafts>;
  requirements: RequirementView[];
  items: RoleInboxItem[];
  role: Role;
  search: AppLocation["searchState"];
  selectedId?: string;
  open: (item: RoleInboxItem, sequence: RoleInboxItem[]) => void;
  openRequirement: (id: string) => void;
  openJob: (id: string, job: string) => void;
  create?: () => void;
}

const headings: Record<Role, string> = {
  all: "团队待办", pm: "产品待办", designer: "设计待办", qa: "测试待办", rd: "研发待办",
};
const actions: Record<RoleInboxItem["kind"], string> = {
  rd_l2_escalation: "接管", rd_ui_escalation: "接管", ui_verify_ready: "复验",
  visual_review: "走查", bug_verify_ready: "复测", qa_review: "测试",
  clarification_needed: "确认", rd_pr_review: "审查", dev_needed: "查看任务",
};
const filters = [
  [undefined, "全部"], ["urgent", "优先"], ["decision", "常规"], ["running", "进行中"],
] as const;

function TicketText({ item, req, draft, expanded, query }: {
  item: RoleInboxItem; req: RequirementView; draft: boolean; expanded: boolean; query: string;
}) {
  const bug = req.qaBugs.find(b => b.bugId === item.itemRefId);
  const issue = req.uiIssues.find(i => i.issueId === item.itemRefId);
  const priority = bug?.severity ?? req.plan?.priority;
  const urgent = queueGroup(item, req) === "urgent";
  const title = item.title === req.title ? item.badge : item.title;
  const reference = item.itemRefId !== req.reqId && !title.includes(item.itemRefId) && item.itemRefId;
  const platform = issue?.platform ?? bug?.platform;
  const meta = [reference, roleNames[item.targetRole], platform && platformName(platform), priority !== "P0" && priority];
  const summary = [
    issue && (issue.theme === "dark" ? "深色" : "浅色"),
    issue && issue.fontScale + "×",
    bug?.description && bug.description !== title && bug.description,
    item.subtitle !== title && item.subtitle !== req.title && item.subtitle !== bug?.description &&
      !(req.candidate?.simulated && item.subtitle === req.detail) && item.subtitle,
  ].filter(Boolean).join(" · ");
  const matchedSummary = query && summary.toLowerCase().includes(query) && !title.toLowerCase().includes(query);

  return <span className="flow-ticket-copy">
    <span className="flow-ticket-title">
      <strong>{title}</strong>
      {urgent && <b className="flow-priority" data-critical={priority === "P0"}>{priority === "P0" ? "P0" : "优先"}</b>}
      {draft && <b className="wb-draft-mark">草稿</b>}
    </span>
    <small>{meta.filter(Boolean).join(" · ")}</small>
    {(expanded || matchedSummary) && summary && <span className="flow-preview">{summary}</span>}
  </span>;
}

export function InboxView({ items, requirements, drafts, role, search, selectedId, open, openRequirement, openJob, create }: Props) {
  const { navigate } = useRouter();
  const { q, queue } = search;
  const [expanded, setExpanded] = useState(false);
  const query = q.trim().toLowerCase();
  const byId = new Map(requirements.map(r => [r.reqId, r]));
  const all = queueRows(items, requirements, q);
  const jobs = taskQueue(requirements, [], q).jobs.filter(t => t.group === "active");
  const urgent = all.filter(item => queueGroup(item, byId.get(item.reqId)!) === "urgent").length;
  const counts = { urgent, decision: all.length - urgent, running: jobs.length };
  const total = all.length + jobs.length;
  const rows = queue ? all.filter(item => queueGroup(item, byId.get(item.reqId)!) === queue) : all;
  const empty = queue ? !counts[queue] : !total;
  const filter = (query: string, group?: QueueGroup) =>
    navigate(inboxPath(role, undefined, query, group), { replace: true });
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selectedId) active.current?.focus();
  }, [selectedId]);

  // Combine adjacent tickets only. Keep keyboard navigation and the review queue in priority order.
  const groups: { req: RequirementView; tickets: RoleInboxItem[] }[] = [];
  for (const item of rows) {
    const last = groups.at(-1);
    if (last?.req.reqId === item.reqId) last.tickets.push(item);
    else groups.push({ req: byId.get(item.reqId)!, tickets: [item] });
  }

  return <div className="flow-inbox">
    <header className="wb-title">
      <h1>{headings[role]}</h1>
      <div className="wb-line">
        <label className="flow-search"><Icon name="search" size={16}/>
          <input type="search" aria-label="搜索待办" placeholder="搜索待办或编号" value={q} maxLength={120}
            onChange={e => filter(e.target.value, queue)}/></label>
        {create && <button className="btn" onClick={create}><Icon name="plus" size={16}/>导入新需求</button>}
      </div>
    </header>
    <div className="flow-queue-tools">
      <div className="flow-summary" role="group" aria-label="筛选行动队列">
        {filters.map(([key,label]) => <button key={key ?? "all"} aria-pressed={queue === key}
          disabled={!!key && !counts[key] && key !== queue} onClick={() => filter(q, queue === key ? undefined : key)}>
          {label}<span>{key ? counts[key] : total}</span></button>)}
      </div>
      {!!rows.length && <button className="flow-summary-toggle" aria-expanded={expanded}
        aria-controls="inbox-queue" onClick={() => setExpanded(!expanded)}>
        <Icon name="list" size={17}/>{expanded ? "收起摘要" : "显示摘要"}
      </button>}
    </div>
    {selectedId && !rows.some(item => item.id === selectedId) &&
      <p className="wb-callout warning" role="status">原待办已更新或不在当前筛选中。</p>}
    <section id="inbox-queue" className="flow-queue" aria-label="行动队列" onKeyDown={event => {
      if (!["ArrowDown","ArrowUp"].includes(event.key) || !(event.target instanceof HTMLButtonElement)) return;
      const tickets = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".flow-ticket")];
      const index = tickets.indexOf(event.target);
      if (index === -1) return;
      event.preventDefault();
      tickets[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
    }}>
      {groups.map(({ req, tickets }) => {
        const updatedAt = req.updatedAt ?? tickets[0]!.createdAt;
        const demo = req.candidate?.simulated;
        const showDetails = expanded || (query && (req.reqId.toLowerCase().includes(query) ||
          (demo && req.detail.toLowerCase().includes(query))));
        return <div className="flow-block" role="group" aria-label={req.title} key={tickets[0]!.id}>
          <h2>
            <button className="flow-batch" title={req.reqId} onClick={() => openRequirement(req.reqId)}>
              <Icon name="folder" size={16}/>
              <span className="flow-batch-name">{req.title}
                {demo && <span className="flow-demo" title="示例数据，未执行真实构建">演示</span>}
                {showDetails && <small>{req.reqId}{demo && req.detail && " · " + req.detail}</small>}
              </span>
              <span className="flow-batch-time"><Due req={req}/>
                <time dateTime={updatedAt} title={updatedAt}>{elapsed(updatedAt)}更新</time>
              </span>
              <Icon name="chevronRight" size={15}/>
            </button>
          </h2>
          {tickets.map(item => <button key={item.id} ref={item.id === selectedId ? active : undefined}
            className="flow-ticket" data-ticket={item.id} aria-current={item.id === selectedId ? "true" : undefined}
            onClick={() => open(item, rows)}>
            <TicketText item={item} req={req} draft={drafts.notes.has(draftKey(item,req))} expanded={expanded} query={query}/>
            <span className="flow-action">{actions[item.kind]}<Icon name="chevronRight" size={15}/></span>
          </button>)}
        </div>;
      })}
      {(!queue || queue === "running") && !!jobs.length && <div className="flow-block">
        <h2 className="flow-batch"><Icon name="activity" size={16}/>后台任务</h2>
        {jobs.map(({job,req}) =>
          <button className="flow-ticket" key={job.jobId} onClick={() => openJob(req.reqId,job.jobId)}>
            <span className="flow-ticket-copy"><strong>{job.label}</strong>
              <small>{taskLabels[job.status]} · {req.title} · {elapsed(job.createdAt)} · {job.jobId}</small></span>
            <span className="flow-action">查看进度<Icon name="chevronRight" size={15}/></span>
          </button>)}
      </div>}
      {empty && <div className="wb-empty card"><Icon name="checkCircle" size={26}/>
        {q ? "没有匹配的待办" : "当前视角暂无待处理事项"}
        {q || queue ? <button className="wb-link" onClick={() => filter("")}>清除筛选</button> :
          <Link className="wb-link" to={requirementsPath(role)}>浏览需求</Link>}
      </div>}
    </section>
    <footer className="flow-inbox-footer">
      {!q && !queue && <IterationHealth requirements={requirements} open={openRequirement}/>}
      <Link className="flow-all-jobs" to={requirementsPath(role,{ view:"tasks" })}>任务中心<Icon name="arrowRight" size={14}/></Link>
    </footer>
  </div>;
}
