import { gateState } from "../lib/progress";
import { platformName } from "../lib/workbench";
import type { RequirementView } from "../types";
import { AcceptanceMatrix } from "./AcceptanceMatrix";

export function DesignContract({ req, clarify, review }: {
  req: RequirementView; clarify: () => void; review: () => void;
}) {
  const design = req.techDesign;
  const accepted = gateState(req, "design_contract").status === "passed";
  const confirmed = req.clarifications.filter(c => c.status === "confirmed");
  return <div className="flow-contract">
    <section className="card">
      <div className="flow-between"><h3 className="card-title">设计与验收契约</h3>
        <span className={"badge " + (accepted ? "badge-green" : "badge-amber")}>{accepted ? "已确认" : "待核对"}</span>
      </div>
      <p>{design?.summary || req.prdMarkdown}</p>
      <p className="card-desc">{[req.targetModule, req.plan?.epic, ...req.platforms.map(platformName)].filter(Boolean).join(" / ")}</p>
      <h4>验收条件 · {confirmed.length} / {req.clarifications.length} 已确认</h4>
      <ol>{confirmed.map(c => <li key={c.id}><b>{c.id}</b> · {c.answer || c.question}</li>)}</ol>
      <div className="flow-between"><button className="wb-link" onClick={clarify}>查看需求澄清</button>
        {design && <button className="btn btn-secondary btn-sm" onClick={review}>查看开发自检</button>}</div>
    </section>
    {!!design?.analyticsEvents.length && <section className="card">
      <h3 className="card-title">埋点计划</h3>
      {design.analyticsEvents.map(e => <p key={e.name}><code>{e.name}</code> · {e.trigger}
        {!!e.params?.length && <small>　{e.params.join(" · ")}</small>}</p>)}
    </section>}
    {!!design?.goldenMatrix.length && <details className="card flow-baselines">
      <summary>设计基准矩阵 · {design.goldenMatrix.length} 项</summary>
      {design.goldenMatrix.map(v => <div className="flow-between" key={v.slotId}>
        <span>{platformName(v.platform)} · {v.theme === "dark" ? "深色" : "浅色"} · {v.fontScale}× · {v.stateVariant}</span>
        <code>{v.slotId}</code></div>)}
    </details>}
    <AcceptanceMatrix req={req}/>
  </div>;
}

export function ReviewChecks({ req }: { req: RequirementView }) {
  const cr = req.codeReview;
  if (!cr) return null;
  const dev = gateState(req, "kmp_dev_cr");
  return <section className="card flow-review">
    <div className="flow-between"><h3 className="card-title">开发自检 · {req.candidate?.id ?? cr.linkedRunId}</h3>
      <span className={"badge " + (dev.status === "passed" ? "badge-green" : "badge-amber")}>{dev.detail}</span>
    </div>
    <div className="flow-checks">
      {([["代码审查",cr.passed,cr.comments.length + " 条意见"],["防作弊检查",cr.antiHackPassed,cr.driverUsed],
        ["JVM 验证",cr.tier0GradlePassed,cr.tier0DurationMs == null ? "" : (cr.tier0DurationMs / 1000).toFixed(1)+" s"]] as const)
        .map(([label,ok,caption]) => <div className="flow-between" key={label}>
          <strong>{label}</strong><small>{caption}</small>
          <span className={"badge " + (req.candidate?.simulated ? "badge-indigo" : ok ? "badge-green" : "badge-amber")}>
            {req.candidate?.simulated ? "演示记录" : ok ? "通过" : "未通过或未执行"}</span>
        </div>)}
    </div>
    {!!cr.changedFiles.length && <details><summary>变更文件 · {cr.changedFiles.length}</summary>
      {cr.changedFiles.map(file => <p key={file}><code>{file}</code></p>)}</details>}
  </section>;
}
