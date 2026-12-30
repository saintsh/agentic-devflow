import { GateStrip } from "../components/RequirementProgress";
import { progress } from "../lib/progress";
import { EvidenceMatrix } from "../components/EvidenceMatrix";
import { Icon } from "../components/Icon";
import { candidateEvidence } from "../lib/evidence";
import { Link, releasePath, requirementsPath, useRouter, type Role, type RequirementTab } from "../lib/router";
import { evidenceLabel } from "../lib/workbench";
import type { RequirementView } from "../types";
import { ReleasePanel } from "./ReleasePanel";

export function VersionAdmission({
  requirements,
  releases,
  role,
  version: requestedVersion,
  open,
  refresh,
  publish,
}: {
  requirements: RequirementView[];
  releases: boolean;
  role: Role;
  version: string;
  open: (id: string, tab?: RequirementTab, focus?: string) => void;
  refresh: () => Promise<void>;
  publish: (version: string) => void;
}) {
  const { navigate } = useRouter();
  const selectVersion = (v: string) => navigate(releasePath(role, "overview", v), { replace: true });
  const plans = [...new Set(requirements.map((r) => r.plan?.version).filter((v): v is string => !!v))];
  // The integration panel operates on exactly one planned version.
  const version = requestedVersion || (releases ? plans[0] ?? "" : "");
  const shown = requirements.filter(r => !version || r.plan?.version === version);
  const ready = shown.filter(r => r.readiness.readyForIntegration).length;
  return (
    <>
      <div className="wb-title">
        <h1>
          版本准入 <span>{releases ? "核对封版与候选" : "需求预检"}</span>
        </h1>
        <Link className="wb-link" to={releasePath(role, "guard", releases ? version : undefined)}>
          {releases ? "打开发布守卫" : "查看独立发布演示"} <Icon name="arrowRight" size={15} />
        </Link>
      </div>
      <div className="flow-status" role="status">
        <strong>{version || "全部计划版本"}</strong>
        <span className="badge badge-green">可集成 {ready}</span>
        <span className="badge badge-amber">未满足条件 {shown.length - ready}</span>
        {version && <Link className="wb-link" to={requirementsPath(role, { view: "list", filters: { version } })}>
          查看本版本需求
        </Link>}
      </div>
      {releases ? (
        <ReleasePanel
          selectedVersion={version}
          onSelectVersion={selectVersion}
          requirements={requirements}
          onRefresh={refresh}
          select={(id) => open(id)}
          onPublish={publish}
        />
      ) : (
        <div className="dl-note">
          <Icon name="shield" size={20} />
          <div>
            <strong>当前空间未启用正式封版</strong>
            <p>演示使用独立的灰度记录，不会计入所选版本。工程验证和设备预检也不能代替正式签收。</p>
          </div>
        </div>
      )}
      <div className="dl-heading">
        <h2>
          需求候选 <small>{shown.length} 项</small>
        </h2>
        {(!!plans.length || !!version) && (
          <select
            className="select"
            aria-label="按需求计划版本筛选"
            value={version}
            onChange={(e) => selectVersion(e.target.value)}
          >
            {!releases && <option value="">全部计划版本</option>}
            {version && !plans.includes(version) && <option value={version}>{version} · 无计划需求</option>}
            {plans.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        )}
      </div>
      {!shown.length && (
        <div className="card wb-empty">
          尚无匹配的需求候选。<Link to={requirementsPath(role)}>查看迭代需求</Link>
        </div>
      )}
      {[false,true].map(admitted => {
        const candidates = shown.filter(r => r.readiness.readyForIntegration === admitted);
        return !candidates.length ? null : <section key={String(admitted)} className="flow-admission">
          <h3>{admitted ? "已满足集成条件" : "未准入"} · {candidates.length}</h3>
          {candidates.map((r) => {
            const gate = r.readiness.gates.find((g) => !g.passed);
            const gap = r.cockpit?.blocked || gate?.detail || gate?.label;
            return (
              <section className="dl-panel dl-candidate" key={r.reqId}>
                <div className="dl-heading">
                  <div>
                    <small>
                      {r.plan?.version || "未排版本"} · {r.reqId} · 修订 {r.revision} ·{" "}
                      {r.plan?.owner || "未指定负责人"}
                    </small>
                    <h2>
                      <button className="wb-link" onClick={() => open(r.reqId)}>
                        {r.title}
                      </button>
                    </h2>
                  </div>
                  <div className="flow-evidence"><GateStrip state={progress(r)}/>
                    <span className="dl-tag" data-tone="info">{evidenceLabel(r)}</span>
                  </div>
                </div>
                <EvidenceMatrix rows={candidateEvidence(r)} label={r.title + "候选证据"} />
                <div className="dl-next">
                  <span>
                    {gap
                      ? "待处理 · " + gap
                      : r.readiness.readyForIntegration
                        ? "可集成，需另行核对封版"
                        : "请核对构建与准入条件"}
                  </span>
                  <div className="wb-line">
                    {gate?.stage === "intake_clarify" && (
                      <button className="wb-link" onClick={() => open(r.reqId, "prd")}>
                        核对澄清
                      </button>
                    )}
                    {(gate?.stage === "design_contract" || gate?.stage === "kmp_dev_cr") && (
                      <button className="wb-link" onClick={() => open(r.reqId, "design", gate.stage === "design_contract" ? "contract" : undefined)}>
                        {gate.stage === "design_contract" ? "核对验收契约" : "检查开发"}
                      </button>
                    )}
                    {(
                      [
                        ["walkthrough", "设计走查"],
                        ["qa", "缺陷与测试"],
                        ["builds", "构建与准入"],
                      ] as const
                    ).map(([tab, label]) => (
                      <button className="wb-link" key={tab} onClick={() => open(r.reqId, tab)}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </section>
            );
          })}
        </section>;
      })}
      {version && requirements.length > shown.length && <details className="card flow-other">
        <summary>其他版本与未排期需求 · {requirements.length - shown.length}</summary>
        {requirements.filter(r => r.plan?.version !== version).map(r =>
          <button className="flow-between" key={r.reqId} onClick={() => open(r.reqId)}>
            <span>{r.plan?.version || "未排期"} · {r.title}</span><Icon name="chevronRight" size={15}/>
          </button>)}
      </details>}
      {!!shown.length && (
        <p className="wb-small">“未提供”表示当前记录没有该项签收明细。自动走查和冒烟通过均不能代替人工签收。</p>
      )}
    </>
  );
}

export function DeliveryBreakdown({ requirements, role }: { requirements: RequirementView[]; role: Role }) {
  const sources = new Map<string, number>();
  const stops = new Map<string, number>();
  for (const req of requirements) {
    const label = evidenceLabel(req);
    sources.set(label, (sources.get(label) ?? 0) + 1);
    const stop = req.readiness.gates.find((g) => !g.passed)?.label;
    if (stop) stops.set(stop, (stops.get(stop) ?? 0) + 1);
  }
  return (
    <section className="dl-panel dl-summary">
      <h2>
        <Icon name="chart" size={18} />
        当前需求分布 <small>按需求计数 · 含演示与未生成候选</small>
      </h2>
      <div>
        {(
          [
            [sources, "候选来源", releasePath(role), "核对准入"],
            [stops, "首个未通过环节", requirementsPath(role, { view: "tasks" }), "跟进任务"],
          ] as const
        ).map(([counts, title, to, label]) => (
          <div key={title}>
            <div className="dl-heading">
              <strong>{title}</strong>
              <Link className="wb-link" to={to}>
                {label} →
              </Link>
            </div>
            {counts.size ? (
              [...counts]
                .sort((a, b) => b[1] - a[1])
                .map(([key, value]) => (
                  <div className="dl-bar" key={key}>
                    <span>{key}</span>
                    <progress value={value} max={requirements.length} />
                    <b>{value} 项</b>
                  </div>
                ))
            ) : (
              <p>暂无记录</p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
