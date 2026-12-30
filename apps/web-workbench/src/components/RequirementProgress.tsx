import { gateLabels, progress, overdue } from "../lib/progress";
import { platformName } from "../lib/workbench";
import type { RequirementView } from "../types";
import { Icon } from "./Icon";

export function Platforms({ req }: { req: RequirementView }) {
  return <span className="flow-platform-tags">{req.platforms.map(p => <span key={p}>{platformName(p)}</span>)}</span>;
}

export function Owner({ name }: { name?: string }) {
  return <span className="flow-owner">{name && <i aria-hidden="true">{[...name].slice(0,2).join("")}</i>}
    {name || "待分配"}</span>;
}

export function Priority({ value }: { value?: string }) {
  if (!value) return null;
  return <b className={"badge " + (value === "P0" ? "badge-red" : value === "P1" ? "badge-amber" : "")}>{value}</b>;
}

export function Due({ req }: { req: RequirementView }) {
  const due = req.plan?.due;
  return due ? <time dateTime={due} title={due} className={overdue(req) ? "flow-late" : ""}>
    {overdue(req) ? "已逾期 " : "截止 "}{due.slice(5)}</time> : null;
}

type Progress = ReturnType<typeof progress>;

export function GateStrip({ state }: { state: Progress }) {
  return <span className="flow-strip" role="img" aria-label={state.label + "，" +
    state.steps.map(s => s.label + gateLabels[s.status]).join("，")}>
    {state.steps.map(s => <i key={s.key} data-state={s.status}
      title={s.label + " · " + gateLabels[s.status] + " · " + s.detail}/>)}
  </span>;
}

export function StageBadge({ req, state }: { req: RequirementView; state: Progress }) {
  if (req.readiness.readyForIntegration) return <span className="badge badge-green"><Icon name="check" size={13}/>全部通过</span>;
  if (state.blocked) return <span className="badge badge-red" title={state.blocked.detail}>
    <Icon name="alert" size={13}/>阻塞 · {state.blocked.label}</span>;
  return <span className="badge badge-indigo">{state.stage}进行中</span>;
}

export function IterationHealth({ requirements, open }: {
  requirements: RequirementView[]; open: (id: string) => void;
}) {
  if (!requirements.length) return null;
  const ready = requirements.filter(req => req.readiness.readyForIntegration).length;
  return <details className="flow-health">
    <summary><Icon name="chevronRight" size={16}/>迭代进度
      <span>{requirements.length} 个需求{ready > 0 && " · " + ready + " 个可集成"}</span>
    </summary>
    <div>{requirements.map(req => {
      const state = progress(req);
      return <button key={req.reqId} className="card" onClick={() => open(req.reqId)}>
        <span className="flow-between"><span>{req.reqId} · {req.platforms.map(platformName).join(" / ")}</span>
          <span>{state.label}</span></span>
        <strong>{req.title}</strong>
        <progress value={state.passed} max={state.steps.length} aria-label="阶段完成进度" />
        <span className="flow-between">
          <span>{state.blocked ? "受阻 · " + state.blocked.label : state.stage}
            {state.visual > 0 && " · 走查 " + state.visual}{state.bugs > 0 && " · 缺陷 " + state.bugs}</span>
          <span>{req.plan?.owner || "待分配"}</span></span>
      </button>;
    })}</div>
  </details>;
}
