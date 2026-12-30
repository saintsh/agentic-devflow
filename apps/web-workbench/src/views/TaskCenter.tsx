import { Icon } from "../components/Icon";
import { requirementsPath, useRouter, type RequirementTab, type Role } from "../lib/router";
import { destination, roleNames } from "../lib/workbench";
import { taskLabels, taskQueue } from "../lib/tasks";
import type { RequirementView, RoleInboxItem } from "../types";

const filters = { all: "全部", blocked: "受阻", active: "执行中", manual: "人工待办", history: "历史" };
export function TaskCenter({
  items,
  requirements,
  role,
  open,
}: {
  items: RoleInboxItem[];
  requirements: RequirementView[];
  role: Role;
  open: (id: string, tab: RequirementTab, focus?: string) => void;
}) {
  const {
    location: {
      searchState: { q, taskStatus },
    },
    navigate,
  } = useRouter();
  const { manual, jobs } = taskQueue(requirements, items, q);
  const set = (next: typeof taskStatus, search = q) =>
    navigate(requirementsPath(role, { view: "tasks", taskStatus: next, q: search }), { replace: true });
  const counts = { all: manual.length + jobs.length, manual: manual.length, active: 0, blocked: 0, history: 0 };
  for (const { group } of jobs) counts[group]++;
  const order = { blocked: 0, active: 1, history: 2 };
  const shown = jobs.filter(j => taskStatus === "all" || j.group === taskStatus)
    .sort((a, b) => order[a.group] - order[b.group]);
  return (
    <>
      <div className="wb-title">
        <h1>
          任务中心 <span>{q ? "搜索结果" : requirements.length + " 项需求"} · 后台 {counts.blocked} 项受阻 · {counts.active} 项执行中</span>
        </h1>
        <label className="dl-search">
          <Icon name="search" size={16} />
          <input
            type="search"
            aria-label="搜索任务"
            placeholder="搜索需求、任务 ID 或候选"
            value={q}
            maxLength={120}
            onChange={(e) => set(taskStatus, e.target.value)}
          />
        </label>
      </div>
      <div className="dl-switch" role="group" aria-label="任务状态">
        {(Object.keys(filters) as (keyof typeof filters)[]).map((key) => (
          <button key={key} aria-pressed={taskStatus === key} onClick={() => set(key)}>
            {filters[key]} <b>{counts[key]}</b>
          </button>
        ))}
      </div>
      {!counts[taskStatus] && (
        <div className="wb-empty card" role="status">
          <h2>{q ? "没有匹配的任务" : "暂无" + (taskStatus === "all" ? "任务" : filters[taskStatus] + "记录")}</h2>
          {(q || taskStatus !== "all") && (
            <button className="wb-link" onClick={() => set("all", "")}>
              查看全部任务
            </button>
          )}
        </div>
      )}
      {!!shown.length && (
        <section className="dl-panel">
          <h2>
            <Icon name="activity" size={18} />
            后台执行 <small>受阻优先 · 每项需求最近 30 条</small>
          </h2>
          {taskStatus === "all" && counts.history > 0 && <button type="button" className="wb-link wb-history"
            onClick={() => set("history")}>查看 {counts.history} 条历史执行记录</button>}
          {shown.filter(j => taskStatus !== "all" || j.group !== "history").map(({ req, job, group }) => (
            <button key={job.jobId} className="dl-job" onClick={() => open(req.reqId, "overview", job.jobId)}>
              <span
                className="dl-tag"
                data-tone={group === "blocked" ? "warn" : group === "active" ? "info" : undefined}
              >
                {job.revision !== req.revision ? "旧版 · " : ""}
                {taskLabels[job.status]}
              </span>
              <span>
                <strong>
                  {job.label} · 第 {job.attempt} 次
                </strong>
                <small>
                  {req.title} · v{job.revision} · {job.owner} · {job.jobId}
                </small>
                {(job.error || job.summary) && <small>{job.error || job.summary}</small>}
              </span>
              <time dateTime={job.createdAt}>{new Date(job.createdAt).toLocaleString("zh-CN")}</time>
              <Icon name="chevronRight" size={16} />
            </button>
          ))}
        </section>
      )}
      {(taskStatus === "all" || taskStatus === "manual") && !!manual.length && (
        <section className="dl-panel">
          <h2>
            <Icon name="user" size={18} />
            人工待办 <small>{roleNames[role]} · 按优先级排列</small>
          </h2>
          {manual.map(({ item: i, order }) => (
            <button
              className="dl-job"
              key={i.id}
              onClick={() => {
                const { tab, focus } = destination(i);
                open(i.reqId, tab, focus);
              }}
            >
              <span className={"wb-kind " + i.targetRole}>{roleNames[i.targetRole]}</span>
              <span>
                <strong>
                  {order === 0 && <em className="dl-critical">P0</em>}
                  {i.title}
                </strong>
                <small>
                  {i.reqTitle !== i.title && i.reqTitle + " · "}{i.itemRefId || i.reqId}
                </small>
              </span>
              <span className="dl-tag">{i.badge}</span>
              <Icon name="chevronRight" size={16} />
            </button>
          ))}
        </section>
      )}
    </>
  );
}
