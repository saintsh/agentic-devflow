import type { RequirementView, WorkspaceOverviewResponse } from "../types";
import { deliveryTrend } from "../lib/deliveryTrend";
import { Icon } from "./Icon";

export function DeliveryInsights({ requirements, overview }: {
  requirements: RequirementView[]; overview: WorkspaceOverviewResponse;
}) {
  const { total, ready, withoutRd, interventions } = overview.metrics;
  const weeks = deliveryTrend(requirements);
  const percent = (n: number) => total ? Math.round(n / total * 100) + "%" : "—";
  return <>
    <header className="wb-title"><div><h1>洞察</h1>
      <p>真实交付统计 · 排除演示候选和旧版记录。</p></div></header>
    <div className="flow-stats">
      <div><span><Icon name="sparkles" size={16}/>零研发介入率</span><strong>{percent(withoutRd)}</strong>
        <small>自主达成集成条件 {withoutRd} / {total}</small></div>
      <div><span><Icon name="target" size={16}/>可集成率</span><strong>{percent(ready)}</strong>
        <small>可集成 {ready} / {total}</small></div>
      <div><span><Icon name="activity" size={16}/>真实执行需求</span><strong>{total}</strong>
        <small>待集成 {total - ready} 项</small></div>
      <div><span><Icon name="user" size={16}/>人工介入</span><strong>{interventions} 次</strong>
        <small>含审查和接管</small></div>
    </div>
    <section className="card flow-trend">
      <div className="flow-between"><h2>自主交付完成率趋势</h2><span>近 10 周 · 按需求创建周分组</span></div>
      {weeks.some(w => w.total) ? <div className="flow-bars">
        {weeks.map(w => <div key={w.start.getTime()} title={w.total ? "自主达到集成条件 " + w.withoutRd + " / " + w.total : "没有真实执行记录"}>
          <b>{w.rate == null ? "—" : w.rate + "%"}</b>
          <i data-empty={w.rate == null} style={{height:((w.rate ?? 0) / 100 * 116) + "px"}}/>
          <small>{w.start.getMonth()+1}/{w.start.getDate()}</small>
        </div>)}
      </div> : <p>近 10 周没有符合条件的真实执行记录。</p>}
      <small>每周显示该周创建的真实执行需求中，目前已零研发介入达到集成条件的比例。无样本显示「—」。</small>
    </section>
  </>;
}
