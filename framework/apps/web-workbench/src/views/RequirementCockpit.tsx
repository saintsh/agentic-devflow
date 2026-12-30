import { useFormDraft } from "../lib/inboxDrafts";
import { useEffect, useRef, useState } from "react";
import { taskLabels as states } from "../lib/tasks";
import type { RequirementView, TaskView } from "../types";
import { RevisionForm } from "./RevisionForm";
import { IntakePanel, suggestedRevision } from "./NativeIntake";
import { post, useOperation } from "./DeliveryStatus";
import { PresenceStrip } from "../components/RequirementPresence";

const roles: Record<string, string> = { pm: "产品", designer: "设计", qa: "QA", rd: "研发" };
const templates = [
  ["extension", "成熟模块扩展"], ["visual", "视觉优化"], ["feature", "新功能"], ["config", "业务配置"],
  ["hotfix", "紧急修复"], ["refactor", "重构"],
];
const nodes = [["impact", "技术影响"], ["design", "页面状态"], ["tests", "业务用例"], ["dev", "开发自检"], ["ci-verify", "JVM 复核"], ["verify", "独立验收"]];
const draftNodes = [["impact", "技术影响"], ["design", "展示范围"], ["tests", "业务规则"], ["dev", "原生出稿与检查"], ["candidate", "正式候选"], ["platform", "端侧验收"]];
const active = (j: TaskView) => ["queued", "running", "cancelling"].includes(j.status);
type Event = { seq: number; at: string; detail: string; actor: string; kind: string; revision: number };

function ActivityLog({ req }: { req: RequirementView }) {
  const [items, setItems] = useState<Event[]>();
  const latest = useRef(0);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    const load = async () => {
      let cursor = latest.current;
      const rows: Event[] = [];
      for (;;) {
        const res = await fetch("/api/events?reqId=" + encodeURIComponent(req.reqId) + "&after=" + cursor, { signal: abort.signal });
        if (!res.ok) throw new Error();
        const page = await res.json();
        rows.push(...page.events);
        if (page.events.length < 100 || page.cursor <= cursor) break;
        cursor = page.cursor;
      }
      if (abort.signal.aborted) return;
      setFailed(false);
      latest.current = rows.at(-1)?.seq ?? cursor;
      rows.reverse();
      setItems(previous => rows.concat(previous ?? []));
    };
    void load().catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [req.reqId, req.updatedAt, retry]);
  return <section className="flow-history">
    <div className="flow-between"><h3 className="card-title">活动时间线</h3>
      {items && items.length > 4 && <button className="wb-link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "收起记录" : "全部 " + items.length + " 条"}</button>}</div>
    {failed ? <button className="wb-link" onClick={() => setRetry(n => n + 1)}>未能读取事件，点击重试</button> :
      !items ? <small role="status">正在读取活动…</small> : !items.length ? <small>暂无活动记录</small> :
      <ol>{items.slice(0,expanded ? items.length : 4).map(e => <li key={e.seq}>
        <b>{e.actor}</b> · v{e.revision} · <time dateTime={e.at}>{new Date(e.at).toLocaleString()}</time>
        <p>{e.detail}</p></li>)}</ol>}
  </section>;
}

interface Props {
  req: RequirementView;
  requirements: RequirementView[];
  driverMode: string;
  runLiveGradle: boolean;
  onRefresh: () => Promise<void>;
  onRevised: () => void;
  onDelegated: () => void;
  editing: boolean;
  focusTaskId?: string;
}

export function RequirementCockpit({ focusTaskId, req, requirements, driverMode, runLiveGradle, onRefresh, onRevised, onDelegated, editing }: Props) {
  const { busy, run, notice } = useOperation();
  const [panel, setPanel] = useState<"plan" | "revision" | "start" | null>(null);
  const [confirmed, setConfirmed] = useState("");
  const [useSuggestions,setUseSuggestions] = useState(false);
  const a = req.automation;
  const delivery = req.native?.delivery;
  const plan = req.plan;
  const [planDraft, setPlanDraft, savedPlan] = useFormDraft(req, "plan", plan);
  const readPlan = (form: HTMLFormElement) => {
    const f = new FormData(form);
    const text = (key: string) => String(f.get(key) ?? "");
    return { version: text("version"), owner: text("owner"), epic: text("epic"), due: text("due"),
      priority: text("priority"), dependsOn: f.getAll("dependsOn").map(String) };
  };
  const canPlan = !req.member || req.member.role === "pm";
  const canRun = !req.member || req.member.role === "rd";
  const tasks = req.cockpit?.tasks ?? [];
  const focused = useRef<HTMLDivElement>(null);
  const found = !!focusTaskId && tasks.some(t => t.jobId === focusTaskId);
  useEffect(() => {
    if (!found || !focused.current) return;
    const log = focused.current.closest("details");
    if (log) log.open = true;
    focused.current.focus({ preventScroll: true });
    focused.current.scrollIntoView({ block: "center" });
  }, [found, focusTaskId]);
  const current = tasks.filter(j => j.revision === req.revision);
  const scope = req.techDesign?.changeScope;
  const visibleNodes = req.native ? draftNodes : nodes.filter(([node]) => node === "design" ? !scope || scope === "standard" :
    node !== "ci-verify" || current.some(j => j.node === node && j.candidateId === req.candidate?.id));
  const pending = current.filter(active);
  const draftComplete = req.native && current.some(t => t.verifier === "native-jest" && t.status === "completed");
  const live = !driverMode.startsWith("mock");
  const act = (action: string, data: Record<string, unknown>) => run(action, async () => {
    await post("/" + req.reqId + "/" + action, { ...data, revision: req.revision });
    setPanel(null);
    if (action === "plan") setPlanDraft(undefined);
    if (action === "revision") onRevised();
    await onRefresh();
    if (action === "native-delivery" && data.command === "start") onDelegated();
  });
  const control = (j: TaskView, command: "cancel" | "retry") => run(command, async () => {
    const res = await fetch("/api/jobs/" + j.jobId + "/" + command, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reconciled: confirmed === j.jobId }),
    });
    if (!res.ok) throw new Error((await res.json()).error);
    setConfirmed("");
    await onRefresh();
  });
  const toggle = (next: typeof panel) => { setUseSuggestions(false); setPanel(panel === next ? null : next); };
  const blocker = req.cockpit?.blocked;
  const intake = req.native?.intake;
  const suggested = canPlan && suggestedRevision(req.prdMarkdown,intake);
  const next = intake?.problem ? "研发 · " + intake.problem :
    intake?.running ? "平台 · 正在核对原版回归、预期失败及保留行为" :
    intake?.prepared ? "研发 · 原版预检完成，请核对并登记验收配置" :
    intake?.questions.length ? intake.questions[0].owner + " · " + intake.questions[0].detail :
    intake?.enabled ? "平台 · 已匹配验收规则，可运行原版预检" :
    intake?.summary ? "研发 · 请配置原版预检工程" :
    delivery ? delivery.owner + " · " + delivery.detail : blocker ? roles[req.cockpit!.role] + " · " + blocker :
    pending.length ? pending.map(j => j.node === "verify" && j.status === "queued" ? "等待独立 CI 领取" : j.label + " " + states[j.status]).join(" · ") :
    req.candidate?.simulated ? "演示完成，等待真实构建和签名证据" :
    req.readiness.readyForIntegration ? "已满足需求集成条件" : req.readiness.readyForQa ? "可提测，等待本轮签收" :
    !req.techDesign ? "请先确认业务规则和设计问题" :
    req.native && !req.candidate ? current.find(t => t.node === "dev")?.summary ?? "在原生开发与草稿中启动或查看任务" : req.detail;
  return <section className="card cockpit">
    <div className="cockpit-head">
      <div>
        <div className="cockpit-kicker">需求驾驶舱 · v{req.revision}　{plan?.version || "未排期"} · {plan?.owner || "待指定负责人"}
          {plan?.priority && " · " + plan.priority}{plan?.due && " · " + plan.due}{plan?.epic && " · " + plan.epic}</div>
        <strong aria-live="polite">{next}</strong>
      </div>
      <div className="cockpit-actions">
        {canPlan && <><button className="btn btn-secondary btn-sm" onClick={() => toggle("plan")}>{savedPlan ? "继续编辑计划" : "版本计划"}</button>
          <button className="btn btn-secondary btn-sm" onClick={() => toggle("revision")}>修订需求</button></>}
        {canRun && delivery?.stage === "input" &&
          <button className="btn btn-sm" disabled={!!busy || editing || panel === "revision" || panel === "plan"}
            onClick={() => void act("native-delivery", { command: "start", planHash: delivery.planHash })}>
            委托本版自动交付
          </button>}
        {canRun && delivery?.active && a && !draftComplete && <button className="btn btn-secondary btn-sm" disabled={!!busy}
          onClick={() => void act("automation", { command: a.state === "paused" ? "resume" : "pause" })}>
          {a.state === "paused" ? "恢复派发" : "暂停派发"}</button>}
        {canRun && delivery?.active && delivery.stage !== "integration" &&
          <button className="btn btn-secondary btn-sm" disabled={!!busy}
            onClick={() => void act("native-delivery", { command: "stop", planHash: delivery.planHash })}>
            停止本版委托
          </button>}
        {canRun && !delivery?.planHash && !draftComplete && (!a ? !req.native && <button className="btn btn-sm" onClick={() => toggle("start")}>设置自动推进</button> :
          a.state === "cancelled" ? <button className="btn btn-secondary btn-sm" disabled={!!busy}
            onClick={() => void act("automation", { command: "resume" })}>重新启用</button> : <>
            <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() =>
              void act("automation", { command: a.state === "paused" ? "resume" : "pause" })}>
              {a.state === "paused" ? "恢复派发" : "暂停派发"}</button>
            <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() =>
              void act("automation", { command: "cancel" })}>取消自动推进</button>
          </>)}
      </div>
    </div>
    {notice}
    <PresenceStrip req={req}/>
    {req.native?.intake && <IntakePanel reqId={req.reqId} plan={req.native.intake} onRefresh={onRefresh} editing={editing || !!panel || !!busy} />}
    {suggested && !panel && <button className="btn btn-sm" disabled={editing || !!busy}
      onClick={() => { setUseSuggestions(true); setPanel("revision"); }}>将建议填入修订稿</button>}
    {delivery && <div>
      {delivery.stage === "input" && <p>{editing ? "有未保存的澄清内容，请先确认或撤销编辑。" :
        "将按登记原文确认规则并调用原生 Codex。平台自动申请复建，登记构建和设备任务。研发审批、真机授权、设计和 QA 签收仍需本人操作。"}</p>}
      {delivery.active && delivery.stage !== "integration" && <p>委托只对本版有效。停止后不再自动登记，已签发的轮次需单独处理。</p>}
      {delivery.shadow && <p>仅供评估 · 假设模块已获 L3 授权，{delivery.shadow}。本轮仍需研发批准。</p>}
      {!intake?.prepared && <details><summary>验收清单 · {delivery.cases.length} 条{delivery.planHash && " · 计划 " + delivery.planHash.slice(0, 10)}</summary>
        <p>清单从原文提取。验收结论以独立检查和签收记录为准。</p>
        {delivery.registration && <details><summary>供研发登记独立验收的草案</summary>
          <p>原文摘要和规则已生成。研发需核对源码范围、独立用例及工程基线，完成登记后刷新。</p>
          <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{JSON.stringify({...delivery.registration, cases:delivery.cases},null,2)}</pre>
        </details>}
        <ol>{delivery.cases.map(c => <li key={c.caseId} style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{c.title}</li>)}</ol>
      </details>}
    </div>}
    {panel === "plan" && <form className="cockpit-form" onChange={e => setPlanDraft(readPlan(e.currentTarget))} onSubmit={e => {
      e.preventDefault();
      void act("plan", readPlan(e.currentTarget));
    }}>
      <label>计划版本<input className="input" name="version" placeholder="例如 2.5.0" defaultValue={planDraft?.version}/></label>
      <label>负责人<input className="input" name="owner" defaultValue={planDraft?.owner}/></label>
      <label>所属 Epic<input className="input" name="epic" defaultValue={planDraft?.epic}/></label>
      <label>计划日期<input className="input" type="date" name="due" defaultValue={planDraft?.due}/></label>
      <label>优先级<select className="select" name="priority" defaultValue={planDraft?.priority || "P1"}>
        {["P0", "P1", "P2"].map(p => <option key={p}>{p}</option>)}</select></label>
      <div className="cockpit-wide">依赖可集成的需求
        {requirements.filter(r => r.reqId !== req.reqId).map(r => <label key={r.reqId} className="dep-option">
          <input type="checkbox" name="dependsOn" value={r.reqId} defaultChecked={planDraft?.dependsOn.includes(r.reqId)}/>
          {r.title}</label>)}</div>
      {savedPlan && <button type="button" className="wb-link" disabled={!!busy}
        onClick={() => { setPlanDraft(undefined); setPanel(null); }}>撤销计划草稿</button>}
      <button className="btn btn-sm" disabled={!!busy}>保存计划</button>
    </form>}
    {canPlan && panel === "revision" && <RevisionForm req={req}
      suggestion={useSuggestions && suggested || undefined} busy={!!busy} save={draft => void act("revision", draft)} />}
    {panel === "start" && <form className="cockpit-form" onSubmit={e => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const raw = String(f.get("plan") ?? "").trim();
      let preset;
      try { preset = raw ? JSON.parse(raw) : undefined; }
      catch { void run("parse", async () => { throw new Error("请检查验收计划 JSON 格式"); }); return; }
      void act("automation", { command: "start", driverMode, runLiveTier0Gradle: runLiveGradle, template: f.get("template"), plan: preset });
    }}>
      <label>工作流模板<select className="select" name="template">
        {templates.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <p className="cockpit-wide">成熟模块扩展和视觉优化可自动编码，其他模板完成准备后由研发接管。{live ?
        "将使用真实 CLI 和 JVM 验证，需已授权的模块和执行环境。" : "演示模式只演练流程，不产生真实验收结论。"}</p>
      {live && req.techDesign && !req.candidate && <label className="cockpit-wide">此版验收计划（可选）
        <textarea name="plan" className="textarea" placeholder="粘贴 plan JSON。编码后契约不一致时，需重新冻结。"/></label>}
      <button className="btn btn-sm" disabled={!!busy}>{live ? "授权真实执行" : "启动演示"}</button>
    </form>}
    {focusTaskId && !found && <p role="status">最近记录中没有该任务，请在操作时间线中核对。</p>}
    {(a || tasks.length > 0) && <>
      {(a || current.length > 0) && <div className="node-flow">{visibleNodes.map(([id, label]) => {
        if (id === "platform") {
          const ready = req.readiness.readyForQa, state = req.candidate?.platformReview;
          return <div key={id} data-state={ready ? "completed" : state ? "blocked" : undefined}>
            <strong>{label}</strong>
            <span>{ready ? "可提测" : state ? "待补端侧证据" : req.readiness.codeVerified ? "待登记轮次" : "待正式候选"}</span>
          </div>;
        }
        const j = current.find(t => t.node === id && (id !== "ci-verify" && id !== "verify" || t.candidateId === req.candidate?.id));
        const inherited = id === "dev" && !!req.candidate && !j;
        const approved = id === "candidate" && req.candidate?.native && req.readiness.codeVerified;
        return <div key={id} data-state={approved ? "completed" : j?.status}>
          <strong>{label}</strong>
          <span>{approved ? "研发已批准" : id === "candidate" ? (req.candidate ? "代码证据待复核" : delivery?.stage === "approval" ? "待研发批准" : delivery?.stage === "rebuild" ? "独立复建中" : "未创建") : j ? states[j.status] : inherited ? "沿用候选代码" : id === "verify" && req.candidate?.simulated ? "演示未验收" : "待前置条件"}</span>
        </div>;
      })}</div>}
      <div className="task-meta">{a && <span>{templates.find(t => t[0] === a.template)?.[1]} · {a.driverMode} · {a.requestedBy} 委托</span>}
        {req.candidate && <span>当前候选 {req.candidate.id}</span>}</div>
      <details><summary>任务记录 · {tasks.length} 项</summary>
        <div className="task-scroll">{tasks.map(j => <div key={j.jobId} data-focused-item={j.jobId} tabIndex={-1}
          ref={j.jobId === focusTaskId ? focused : undefined} className={j.jobId === focusTaskId ? "task-row wb-focused" : "task-row"}>
          <div>
            <strong>{j.label} · v{j.revision} · 第 {j.attempt} 次 · {states[j.status]}</strong>
            <div>{j.summary ?? j.error ?? (j.candidateId ? "基于 " + j.candidateId : j.outputCandidate)}</div>
            <small>负责人 {j.owner}　执行 {j.executor}　验证 {j.verifier}　审批 {roles[j.approver]}</small>
            <div><a href={"/api/jobs/" + j.jobId} target="_blank" rel="noreferrer">{j.jobId}</a></div>
          </div>
          {canRun && active(j) && j.status !== "cancelling" && <button className="btn btn-secondary btn-sm" disabled={!!busy}
            onClick={() => void control(j, "cancel")}>取消任务</button>}
          {canRun && j.revision === req.revision && ["cancelled", "failed", "blocked"].includes(j.status) &&
            j.attempt < 3 && a?.state !== "cancelled" && <div>
              {j.status === "blocked" && <label><input type="checkbox" checked={confirmed === j.jobId}
                onChange={e => setConfirmed(e.target.checked ? j.jobId : "")}/>已核对进程、产物与回执</label>}
              <button className="btn btn-secondary btn-sm" disabled={!!busy || (j.status === "blocked" && confirmed !== j.jobId)}
                onClick={() => void control(j, "retry")}>重试</button>
            </div>}
        </div>)}</div>
      </details>
    </>}
    <ActivityLog req={req}/>
  </section>;
}
