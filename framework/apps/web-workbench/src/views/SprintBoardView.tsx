import { QueueAction } from "../components/QueueAction";
import { GATES } from "../lib/progress";
import { DesignContract, ReviewChecks } from "../components/DesignContract";
import { detectPlatforms } from "../lib/actionQueue";
import { readJson } from "../lib/useWorkspace";
import { answerKey, clarificationPlan, launchKey, useDrafts, useFormDraft } from "../lib/inboxDrafts";
import { Drawer } from "../components/Drawer";
import { useConfirm, useToast } from "../components/Feedback";
import { useRouter, type AppLocation, type Role, type RequirementTab } from "../lib/router";
import { platformName } from "../lib/workbench";
import { RequirementBoard } from "../components/RequirementBoard";
import { IntakePreview, prepareIntake } from "./NativeIntake";
import { RequirementKnowledge } from "./EngineeringKnowledgeView";
import { RequirementCockpit } from "./RequirementCockpit";
import { NativeDraftPanel } from "./NativeDraftPanel";
import { DeliveryStatus, percent, post, useOperation } from "./DeliveryStatus";
import { useState } from "react";
import type { Member, RequirementView, RoleInboxItem } from "../types";

interface Props {
  listLocation?: Pick<AppLocation, "route" | "searchState">;
  advance?: () => void;
  items: RoleInboxItem[];
  nativeIntake?: boolean;
  nativeModule?: string;
  nativeModules?: string[];
  member?: Member;
  requirements: RequirementView[];
  selectedReqId: string | null;
  createOnly: boolean;
  onPreflightError: (message: string) => void;
  role: Role;
  onSubtab: (tab: RequirementTab, focus?: string) => void;
  onSelectReq: (reqId: string | null) => void;
  onRefresh: (focusReq?: RequirementView) => Promise<void>;
  onJumpWalkthrough: (reqId: string) => void;
  onJumpQa: (reqId: string) => void;
  onOpenAdmission?: (version: string) => void;
  driverMode: string;
  runLiveGradle: boolean;
  demoFallback: boolean;
  knowledge?: boolean;
  initialDraft?: { title: string; prd: string };
  showCreateModal: boolean;
  onToggleCreateModal: (open: boolean) => void;
}

export function SprintBoardView(props: Props) {
  const { location } = useRouter();
  const { route } = props.listLocation ?? location;
  const subtab = route.name === "requirement" ? route.tab : "overview";
  const focus = route.name === "requirement" ? route.focus : undefined;
  const { busy, notice, run } = useOperation();
  const toast = useToast();
  const [editingAnswer, setEditingAnswer] = useState<string>();
  const canCreate = !props.member || props.member.role === "pm";
  const canRun = !props.member || props.member.role === "rd";
  const canAnswer = (category: string) => !props.member || props.member.role === (category === "figma_token" ? "designer" : "pm");
  const drafts = useDrafts();

  // Create Requirement Drawer Form
  const empty = { title:"", prd:"", figma:"", module:"shared", platforms: [] as string[],
    version:"", owner:"", priority:"P1", due:"", epic:"", reviewed:false };
  const [form, setForm, hasCreateDraft] = useFormDraft(undefined,"create",empty);
  // A feedback proposal is separate from the user's manual draft.
  const [proposal, setProposal] = useState<typeof form>();
  const current = props.initialDraft ? proposal ?? { ...empty, ...props.initialDraft } : form;
  const nativeModule = current.module.trim().startsWith("reference/");
  const [review, setReview] = useState(false);
  const needsPlatform = !nativeModule && !current.platforms.length;
  const updateForm = (patch: Partial<typeof form>) =>
    (props.initialDraft ? setProposal : setForm)({ ...current, ...patch });
  const { title: newTitle, figma: newFigma, prd: newPrd, module: targetModule } = current;
  const missing = [!newTitle.trim() && "需求名称", !newPrd.trim() && "PRD 原文"].filter(Boolean);
  const reviewScope = () => {
    if (!current.reviewed) {
      const fromPrd = detectPlatforms(newPrd);
      updateForm({ platforms: fromPrd.length ? fromPrd : detectPlatforms(newTitle), reviewed:true });
    }
    setReview(true);
  };
  const closeCreate = () => {
    if (busy) return;
    setReview(false);
    if (props.initialDraft && proposal) {
      confirm.ask({ title: "放弃对反馈草案的编辑？", body: "原始反馈会保留，本次修改将丢失。", confirmLabel: "放弃编辑",
        tone: "danger", onConfirm: () => props.onToggleCreateModal(false) });
    } else props.onToggleCreateModal(false);
  };

  const selectedReq = props.selectedReqId
    ? props.requirements.find((r) => r.reqId === props.selectedReqId) ?? null
    : null;

  const plan = selectedReq && clarificationPlan(selectedReq, drafts.notes);
  const launch = selectedReq ? launchKey(selectedReq, props.driverMode) : "";
  const autoDevelop = drafts.launchChoices.get(launch) ?? props.driverMode.startsWith("mock");
  const autoAdvance = !props.member && !selectedReq?.native && !selectedReq?.automation && autoDevelop;
  const autoSummary = selectedReq?.automation ? "沿用已有自动推进设置。" : autoAdvance
    ? props.driverMode.startsWith("mock") ? "将自动启动演示流程。" : "将自动启动真实 CLI 开发与 JVM 验证。"
    : "不会自动启动开发。";
  const settings = selectedReq?.native ? { revision: selectedReq.revision } : {
    driverMode: props.driverMode, runLiveTier0Gradle: props.runLiveGradle, autoAdvance,
    candidateId: selectedReq?.candidate?.id,
    revision: selectedReq?.revision,
  };
  // A second reviewer may have resolved a question while the confirmation was open.
  const confirm = useConfirm(selectedReq ? JSON.stringify([
    selectedReq.reqId, settings, selectedReq.automation?.state, selectedReq.clarifications,
    selectedReq.candidate?.attemptId, selectedReq.candidate?.reviewedAt, selectedReq.execution,
  ]) : undefined);
  const createRequirement = (matchNative = false, module = targetModule, preflight = false) => run("create", async () => {
    const native = matchNative || module.trim().startsWith("reference/");
    if (missing.length || !review || (!native && needsPlatform)) throw new Error("请核对原文和目标平台。");
    const { requirement } = await post("", { title: newTitle.trim(), figmaUrl: newFigma.trim(), prdMarkdown: newPrd,
      ...(matchNative ? { matchNative: true } : { targetModule: module.trim(), ...(!native && { platforms:current.platforms }) }) });
    // Creation and planning have separate API contracts. Never re-create after a plan failure.
    let planError = "";
    const { owner,version,due,priority,epic } = current;
    if (owner || version || due || epic || priority !== "P1") {
      try {
        await post("/" + requirement.reqId + "/plan", {
          revision:requirement.revision, version,owner,due,priority,epic,dependsOn:[],
        });
      } catch (e) { planError = e instanceof Error ? e.message : "计划保存失败"; }
    }
    if (!props.initialDraft) setForm(undefined);
    setReview(false);
    setProposal(undefined);
    await props.onRefresh(requirement);
    props.onSelectReq(requirement.reqId);
    props.onToggleCreateModal(false);
    toast.push({ title: "已创建 " + requirement.reqId, tone:planError ? "warn" : "success",
      detail: planError ? "计划未保存，请在概览补录。" + planError : requirement.platforms.map(platformName).join(" · ") });
    if (preflight) {
      // Creation closes the drawer and unmounts this view. Keep later preflight failures visible.
      try {
        const res = await fetch("/api/requirements", { cache: "no-store" });
        if (!res.ok) throw Error("无法读取最新需求");
        const list = (await res.json()).requirements as RequirementView[];
        const saved = list.find(r => r.reqId === requirement.reqId && r.revision === requirement.revision);
        if (saved?.native?.delivery?.stage === "input") return;
        if (!saved?.native?.intake?.enabled) throw Error("当前版本无法运行预检，请核对需求和工程配置");
        await prepareIntake(saved.reqId, saved.native.intake);
        await props.onRefresh();
      } catch (error) {
        props.onPreflightError(requirement.reqId + " 已创建，预检未完成。" + (error instanceof Error ? error.message : ""));
      }
    }
  });

  const execute = (key: string, path: string, data: Record<string, unknown>, advance = false) => run(key, async () => {
    const { requirement } = await post("/" + selectedReq!.reqId + "/" + path, { ...settings, ...data });
    await props.onRefresh(requirement);
    for (const question of selectedReq!.clarifications) {
      if (question.id === key || (key === "clarify-all" && question.status === "pending")) {
        drafts.write(answerKey(selectedReq!, question));
      }
    }
    if (advance && props.advance) props.advance();
    else if (requirement.techDesign && path.startsWith("clarif") && !(key === "clarify-all" && plan?.excluded.length)) {
      props.onSubtab("design", "contract");
    }
    const prior = selectedReq!.clarifications.find(c => c.id === key && c.status === "pending");
    const undo = prior && !requirement.techDesign && !requirement.automation && !selectedReq?.native ? async () => {
      try {
        const { requirements } = await readJson<{ requirements:RequirementView[] }>("/api/requirements");
        const latest = requirements.find(r => r.reqId === requirement.reqId);
        const answer = latest?.clarifications.find(c => c.id === key);
        if (!latest || latest.revision !== requirement.revision || latest.techDesign || latest.automation ||
          answer?.status !== "confirmed" || answer.answer !== data.answer) throw Error("口径或后续阶段已变化，请在当前修订中核对。");
        await post("/"+latest.reqId+"/clarifications/"+key, {
          revision:latest.revision, answer:prior.answer ?? prior.aiRecommendation, confirm:false, autoAdvance:false,
        });
        await props.onRefresh();
        toast.push({title:"已将 "+key+" 恢复为待确认",tone:"success"});
      } catch (e) { toast.push({title:"未撤销",tone:"warn",detail:e instanceof Error ? e.message : "请重新核对当前修订"}); }
    } : undefined;
    toast.push({
      onUndo:undo,
      tone: "success",
      title: key === "clarify-all" ? "已确认待定项并生成方案" :
        path.startsWith("clarifications/") ? "已确认 " + key + " 口径" :
        key === "approve" ? "已登记候选审查结果" : "开发任务已完成",
      detail: requirement.reqId + " · 修订 " + requirement.revision,
    });
  });
  const confirmSingleClarification = (question: RequirementView["clarifications"][number], advance = false) => {
    const answer = (drafts.notes.get(answerKey(selectedReq!, question)) ?? question.answer ?? question.aiRecommendation).trim();
    const submit = () => execute(question.id, "clarifications/" + question.id, { answer, confirm: true }, advance);
    if (question.status === "confirmed" && selectedReq?.techDesign) {
      confirm.ask({ title: "创建新修订并重新验收？", tone: "danger", confirmLabel: "确认修订",
        body: "将修改 " + question.id + "，当前候选、构建和验收结果将失效。" + autoSummary, onConfirm: submit });
    } else if (question.status === "pending" && plan?.pending.length === 1 && autoAdvance) {
      confirm.ask({ title: "确认最后一项口径？", body: autoSummary, confirmLabel: "确认并继续", onConfirm: submit });
    } else void submit();
  };
  return (
    <div>
      {confirm.element}
      {!props.showCreateModal && notice}
      {/* Create Requirement Slide-Over Drawer */}
      {props.showCreateModal && (
        <Drawer title="导入新需求" close={closeCreate} centered>
            <div className="drawer-head">
              <strong>导入新需求</strong>
              <button
                className="btn btn-secondary btn-sm"
                onClick={closeCreate} disabled={!!busy}
              >
                关闭
              </button>
            </div>
            <div key={review ? "scope" : "intake"} className="drawer-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {notice}
              <div className="dl-intake">
                <b>{review ? "2 / 2　核对交付范围" : "1 / 2　登记原文"}</b>
                <p>{review ? "核对平台和版本计划。创建后，由控制面根据原文生成澄清项。" : "请填写使用场景、预期结果和需要保留的行为。"}</p>
              </div>
              {!review ? <>
              <div>
                <label className="dl-field" htmlFor="create-newTitle">需求名称 · 必填</label>
                <input
                  className="input"
                  style={{ width: "100%" }}
                  id="create-newTitle" aria-label="需求名称" value={newTitle} required placeholder="例如，商品详情页限时秒杀倒计时卡片" autoFocus
                  onChange={(e) => updateForm({ title: e.target.value, reviewed:false })}
                />
              </div>
              <div>
                <label className="dl-field" htmlFor="create-newFigma">Figma 设计稿链接 · 可选</label>
                <input
                  className="input"
                  style={{ width: "100%" }}
                  id="create-newFigma" aria-label="Figma 设计稿链接" value={newFigma} placeholder="https://www.figma.com/design/…"
                  onChange={(e) => updateForm({ figma: e.target.value })}
                />
              </div>
              <div>
                <label className="dl-field" htmlFor="create-newPrd">PRD 文档内容 · 必填</label>
                <textarea
                  className="textarea"
                  style={{ minHeight: 160 }}
                  id="create-newPrd" aria-label="PRD 文档内容" value={newPrd} required placeholder="粘贴 PRD 内容，包含目标平台、核心规则与异常场景…"
                  onChange={(e) => updateForm({ prd: e.target.value, reviewed:false })}
                />
              </div>
              <label>目标模块
                <input className="input" list="module-options" value={targetModule} onChange={e => updateForm({ module: e.target.value, reviewed:false })} />
                {props.nativeModule && <datalist id="module-options">{(props.nativeModules??[props.nativeModule]).map(v=><option key={v} value={v}/>)}</datalist>}
              </label>
              {props.nativeModule && (props.nativeModules??[props.nativeModule]).map(name=><button key={name} type="button" className="btn btn-secondary btn-sm"
                onClick={() => updateForm({ module: name })}>Reference 模块 · {name}</button>)}
              <div className="dl-readiness" role="status">
                <b>{missing.length ? "请补充" + missing.join("和") : "已填写标题和 PRD"}</b>
                <span>{newPrd.trim().length} 字 · {targetModule.trim() || "shared"} · {newFigma.trim() ? "已填写设计链接" : "未附设计稿"}</span>
              </div>
              </> : <>
                <strong>{newTitle}</strong>
                <details><summary>查看 PRD · {newPrd.length} 字</summary><p style={{ whiteSpace:"pre-wrap" }}>{newPrd}</p></details>
                <div className="wb-callout">目标模块 · {targetModule.trim() || "shared"}{newFigma && " · " + newFigma}</div>
                {nativeModule ? <p>使用已登记的原生模块范围 · Android、iOS</p> :
                  <fieldset className="flow-platforms"><legend>目标平台 · 按原文关键词预选，请核对</legend>
                    {["android","ios","harmonyos"].map(p => <label key={p}>
                      <input type="checkbox" checked={current.platforms.includes(p)}
                        onChange={e => updateForm({ platforms:e.target.checked ? [...current.platforms,p] : current.platforms.filter(x => x!==p) })}/>
                      {platformName(p)}</label>)}
                    {needsPlatform && <small>请选择至少一个目标平台</small>}
                  </fieldset>}
                <div className="flow-plan">
                  {([["version","版本"],["owner","负责人"],["epic","所属 Epic"],["due","截止日期"]] as const).map(([key,label]) =>
                    <label key={key}>{label}<input className="input" maxLength={100} type={key === "due" ? "date":"text"}
                      value={current[key]} placeholder="可选" onChange={e => updateForm({[key]:e.target.value})}/></label>)}
                  <label>优先级<select className="select" value={current.priority} onChange={e => updateForm({priority:e.target.value})}>
                    {["P0","P1","P2"].map(v => <option key={v}>{v}</option>)}</select></label>
                </div>
              {props.nativeIntake && <details open={nativeModule} className="flow-native">
                <summary>可选 · Reference 原生模块验收分析</summary>
                <IntakePreview key={JSON.stringify([newTitle,targetModule,newFigma])} onRevise={prd => { updateForm({prd,reviewed:false}); setReview(false); }}
                  title={newTitle} prdMarkdown={newPrd} figmaUrl={newFigma.trim()} targetModule={targetModule}
                  disabled={!!busy} create={(module,verify)=>void createRequirement(false,module,verify)} />
              </details>}
              </>}
            </div>
            <div className="wb-create-actions">
              {hasCreateDraft && !props.initialDraft && <div className="wb-draft-hint">
                草稿已保留在本页签
                <button type="button" className="wb-link" disabled={!!busy} onClick={() => confirm.ask({
                  title: "清除新需求草稿？", body: "本页签中的录入内容将被清除。", tone: "danger",
                  confirmLabel: "清除草稿", onConfirm: () => { setForm(undefined); setReview(false); },
                })}>清除草稿</button>
              </div>}
              {!review ? <div className="flow-create-buttons">
                <button className="btn btn-secondary" onClick={closeCreate}>取消</button>
                <button className="btn" disabled={!!missing.length || !targetModule.trim()} onClick={reviewScope}>解析并核对范围</button>
              </div> : <>
              <button className="btn btn-secondary" disabled={!!busy} onClick={() => setReview(false)}>上一步</button>
              {props.nativeModule && !newFigma.trim() && <button className="btn btn-secondary" disabled={busy !== null || !!missing.length}
                onClick={() => void createRequirement(true)}>按标题和 PRD 自动匹配 Reference 模块并创建</button>}
              <button className="btn" disabled={busy !== null || !!missing.length || needsPlatform} onClick={() => void createRequirement()}>
                {busy === "create" ? "正在生成草案…" : "创建需求并生成澄清草案"}
              </button>
              </>}
            </div>
        </Drawer>
      )}

      {props.createOnly ? null : selectedReq ? (
        <div>
          {subtab === "overview" && <>
          {props.knowledge && selectedReq.targetModule.startsWith("reference/") &&
            <RequirementKnowledge key={selectedReq.reqId + selectedReq.revision} id={selectedReq.reqId} />}
          {busy === "create" && selectedReq.native && <p role="status">正在核对原版测试与回归基线…</p>}
          <RequirementCockpit focusTaskId={focus} key={selectedReq.reqId + selectedReq.revision} req={selectedReq} requirements={props.requirements}
            driverMode={props.driverMode} runLiveGradle={props.runLiveGradle} onRefresh={props.onRefresh}
            editing={!!busy || !!plan?.edited.length || !!plan?.excluded.length} onDelegated={() => props.onSubtab("design")}
            onRevised={() => props.onSubtab("prd")}/>
          </>}
          {(subtab === "overview" || subtab === "builds" || subtab === "readiness") && !selectedReq.native &&
            <details className="wb-proof" key={subtab}>
              <summary>{subtab === "overview" ? "候选与验收证据" : "独立 CI 与验收证据"} · {selectedReq.candidate?.id ?? "待生成"}</summary>
              <DeliveryStatus key={selectedReq.candidate?.id ?? selectedReq.reqId} req={selectedReq} onRefresh={props.onRefresh} />
            </details>}
          {subtab === "prd" && (
            <div className="flow-clarify">
              <details className="card" open={!focus}>
                <summary>需求文档（PRD）与设计稿</summary>
                <p className="card-desc">
                  关联设计稿：<strong>{selectedReq.figmaFrameName || selectedReq.figmaUrl || "未提供"}</strong>
                </p>
                <div className="prd-prose">{selectedReq.prdMarkdown}</div>
              </details>

              <div className="card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 8 }}>
                  <h3 className="card-title" style={{ margin: 0 }}>
                    业务与设计澄清 · {selectedReq.clarifications.filter(c => c.status === "confirmed").length} / {selectedReq.clarifications.length} 已确认
                  </h3>
                  {canCreate && (!props.member || !selectedReq.clarifications.some(c => c.category === "figma_token" && c.status === "pending")) &&
                    !!plan?.pending.length && (
                    <button
                      className="btn btn-sm"
                      disabled={busy !== null || plan.invalid}
                      onClick={() => confirm.ask({
                        title: "确认 " + plan.pending.length + " 项口径并生成方案？",
                        body: <>
                          <div>{plan.edited.length} 项使用编辑后的答案，{plan.pending.length - plan.edited.length} 项沿用原建议。</div>
                          {!!plan.excluded.length && <div className="wb-batch-excluded">
                            {plan.excluded.map(c => c.id).join("、")} 的修订草稿不会提交。
                          </div>}
                          <strong>{autoSummary}</strong>
                          <dl className="wb-batch-answers">
                            {plan.pending.map(c => <div key={c.id}>
                              <dt>{c.id} · {c.category === "figma_token" ? "设计" : "产品"}
                                {plan.answers[c.id] && <span>已编辑</span>}</dt>
                              <dd>{plan.answers[c.id] ?? c.answer ?? c.aiRecommendation}</dd>
                            </div>)}
                          </dl>
                        </>,
                        confirmLabel: "确认并生成",
                        onConfirm: () => execute("clarify-all", "clarify", { answers: plan.answers }),
                      })}
                    >
                      {busy === "clarify-all" ? "生成方案中..." : "确认待定项并生成方案"}
                    </button>
                  )}
                </div>
                <p className="card-desc">
                  {plan?.invalid ? "请先补全空白答案，或撤销编辑恢复建议。" :
                    selectedReq.techDesign ? "修订已确认答案会创建新版本，旧版构建、测试与验收将失效。" :
                    "批量确认仅包含待定项。已确认项的修订请单独提交。"}
                </p>

                {!selectedReq.techDesign && !props.member && !selectedReq.native && !selectedReq.automation && <label className="auto-develop">
                  <input type="checkbox" checked={autoDevelop} onChange={e => drafts.rememberLaunch(launch, e.target.checked)} />
                  全部确认后自动启动{props.driverMode.startsWith("mock") ? "演示流程" : "真实 CLI 开发与 JVM 验证"}
                </label>}
                {focus && !selectedReq.clarifications.some(c => c.id === focus) &&
                  <p role="alert" className="wb-callout">此澄清项已失效，请核对当前修订。</p>}
                {selectedReq.clarifications.slice().sort((a,b) => Number(b.id === focus) - Number(a.id === focus)).map((c) => {
                  const key = answerKey(selectedReq, c);
                  const original = c.answer ?? c.aiRecommendation;
                  const draft = drafts.notes.get(key);
                  const answer = draft ?? original;
                  const confirmed = c.status === "confirmed";
                  const changed = draft !== undefined && answer.trim() !== original.trim();
                  return <div
                    key={c.id} data-focused-item={c.id} className={focus === c.id ? "wb-focused" : undefined}
                    style={{
                      padding: 12,
                      marginBottom: 10,
                      borderRadius: 10,
                      border: "1px solid var(--border)",
                      background: c.status === "confirmed" ? "var(--surface-subtle)" : "var(--surface)",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems:"flex-start", gap:8, marginBottom: 6 }}>
                      <strong style={{ fontSize: 13 }}>
                        {c.id} · {c.question}
                      </strong>
                      <span className={draft === undefined && confirmed ? "badge badge-green" : "badge badge-amber"}>
                        {draft !== undefined ? (confirmed ? "修订草稿" : "已编辑") : confirmed ? "已确认 ✓" : c.category === "figma_token" ? "待设计确认" : "待产品确认"}
                      </span>
                    </div>
                    {confirmed && draft === undefined && editingAnswer !== key ? (
                      <div style={{ fontSize: 13, color: "var(--green-ink)" }}>
                        已定口径 · {c.answer}{" "}
                        <button className="btn btn-secondary btn-sm"
                          disabled={!!busy || !canAnswer(c.category)}
                          onClick={() => setEditingAnswer(key)}>
                          修订
                        </button>
                      </div>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <textarea
                          className="textarea" aria-label={c.question} readOnly={!!busy || !canAnswer(c.category)}
                          style={{ minHeight: 54 }}
                          value={answer}
                          onChange={(e) => {
                            if (confirmed) setEditingAnswer(key);
                            drafts.write(key, e.target.value === original ? undefined : e.target.value);
                          }}
                        />
                        <div className="wb-line">
                          <button
                            className="btn btn-secondary btn-sm"
                            disabled={!!busy || !canAnswer(c.category) || !answer.trim() || (confirmed && !changed)}
                            onClick={() => confirmSingleClarification(c)}
                          >
                            {busy === c.id ? "保存中..." : "确认此条口径"}
                          </button>
                          {props.advance && c.id === focus && !confirmed && canAnswer(c.category) &&
                            <QueueAction><button className="btn btn-sm" disabled={!!busy || !answer.trim()}
                              onClick={() => confirmSingleClarification(c,true)}>确认并处理下一项</button></QueueAction>}
                          {(draft !== undefined || confirmed) &&
                            <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => {
                              drafts.write(key);
                              setEditingAnswer(undefined);
                            }}>撤销编辑</button>}
                        </div>
                      </div>
                    )}
                  </div>;
                })}
              </div>
            </div>
          )}

          {subtab === "design" && focus === "contract" && <DesignContract req={selectedReq}
            review={() => props.onSubtab("design")} clarify={() => props.onSubtab("prd")}/>}
          {subtab === "design" && focus !== "contract" && selectedReq.native && <NativeDraftPanel key={selectedReq.reqId + selectedReq.revision}
            req={selectedReq} onRefresh={props.onRefresh}/>}
          {subtab === "design" && focus !== "contract" && !selectedReq.native && (
            <>
            <ReviewChecks req={selectedReq}/>
            <div className="grid-2">
              <div className="card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 8 }}>
                  <h3 className="card-title" style={{ margin: 0 }}>
                    KMP 实现方案与任务进度
                  </h3>
                  <button
                    className="btn btn-sm"
                    disabled={!canRun || busy !== null || !selectedReq.techDesign || selectedReq.execution === "RUNNING" ||
                      selectedReq.cockpit?.tasks.some(t => t.node === "dev" && ["queued", "running"].includes(t.status))}
                    onClick={() => {
                      const submit = () => execute("dev", "dev", {});
                      if (!selectedReq.candidate && props.driverMode.startsWith("mock")) return void submit();
                      confirm.ask({
                        title: selectedReq.candidate ? "重新生成候选并自检？" : "启动编码与自检？",
                        body: <>{selectedReq.reqId} · 修订 {selectedReq.revision}
                          <p>{props.driverMode.startsWith("mock") ? "本地演示流程。" : "将启动真实 CLI 开发与 JVM 验证。"}
                          {selectedReq.candidate && "生成新候选后，需重新核对审查与验收结果。"}</p></>,
                        confirmLabel:"确认启动", onConfirm:submit,
                      });
                    }}
                  >
                    {busy === "dev"
                      ? "AI 编码与自检中..."
                      : selectedReq.codeReview
                        ? "重新运行编码与自检"
                        : "启动 AI 自动编码与自检"}
                  </button>
                </div>

                {selectedReq.techDesign ? (
                  <>
                    <p className="card-desc">{selectedReq.techDesign.summary}</p>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 14 }}>
                      {selectedReq.techDesign.subtasks.map((t) => (
                        <div
                          key={t.id}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            padding: "8px 10px",
                            borderRadius: 8,
                            background: "var(--surface-subtle)",
                            fontSize: 13,
                          }}
                        >
                          <span>{t.title}</span>
                          <span className={t.status === "done" ? "badge badge-green" : "badge badge-amber"}>
                            {t.status === "done" ? "已完成" : "待执行"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="card-desc">请先在「需求澄清」中确认业务和设计口径。</p>
                )}
              </div>

              <div className="card">
                <h3 className="card-title">编码与审查记录</h3>
                {selectedReq.codeReview ? (
                  <>
                    <p className="card-desc">{selectedReq.detail}</p>
                    {canRun && selectedReq.candidate?.needsReview && !selectedReq.candidate.reviewedAt && (selectedReq.candidate.simulated || selectedReq.candidate.origin === "signed-ci") && (
                      <div className="auto-develop">
                        <button className="btn btn-secondary btn-sm" disabled={!!busy || selectedReq.execution === "RUNNING"}
                          onClick={() => confirm.ask({
                            title:"确认已审查当前候选？",
                            body:<>{selectedReq.candidate?.id} · 修订 {selectedReq.revision}
                              <p>{selectedReq.candidate?.simulated ? "仅登记本地演示结果。" : "请先核对当前轮次的代码差异和验证结果。此操作会记录研发签收。"}</p></>,
                            confirmLabel:"确认已审查",
                            onConfirm:() => execute("approve", "approve", {
                              candidateId:selectedReq.candidate?.id, attemptId:selectedReq.candidate?.attemptId,
                            }),
                          })}>
                          确认已审查当前候选代码
                        </button>
                      </div>
                    )}
                    <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                      <button
                        className="btn btn-sm"
                        onClick={() => props.onJumpWalkthrough(selectedReq.reqId)}
                      >
                        进入视觉走查 →
                      </button>
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => props.onJumpQa(selectedReq.reqId)}
                      >
                        进入缺陷测试 →
                      </button>
                    </div>

                    <details className="evidence-details" open={!!selectedReq.candidate?.needsReview && !selectedReq.candidate.reviewedAt}>
                      <summary>审查意见与代码差异 · {selectedReq.codeReview.comments.length} 条意见</summary>
                      <div style={{ padding: 12 }}>
                        {selectedReq.codeReview.comments.map((cm, i) => (
                          <div key={i} style={{ fontSize: 12, marginBottom: 6 }}>
                            <strong>{cm.rule}</strong>：{cm.comment}
                          </div>
                        ))}
                        <pre className="code-block">
                          {selectedReq.codeReview.unifiedDiff.split("\n").map((line, i) => (
                            <span
                              key={i}
                              className={
                                line.startsWith("+")
                                  ? "diff-add"
                                  : line.startsWith("-")
                                    ? "diff-del"
                                    : "diff-meta"
                              }
                            >
                              {line}
                            </span>
                          ))}
                        </pre>
                      </div>
                    </details>
                  </>
                ) : (
                  <p className="card-desc">
                    核对验收契约后，启动编码与自检，查看当前目标端的检查结果。
                  </p>
                )}
              </div>
            </div>
            </>
          )}

          {(subtab === "builds" || subtab === "readiness") && (
            <div className="card" data-gate="builds">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                <div>
                  <h3 className="card-title">需求集成准入清单</h3>
                  <p className="card-desc" style={{ margin: 0 }}>
                    UI 走查零研发介入率 · <strong>{percent(selectedReq.readiness.zeroDevTouchUiRatePct)}</strong> · QA 缺陷 AI 自动修复率：
                    <strong>{percent(selectedReq.readiness.autoResolvedBugRatePct)}</strong>
                  </p>
                </div>
                <span
                  className={
                    selectedReq.readiness.readyForIntegration ? "badge badge-green" : "badge badge-amber"
                  }
                >
                  {selectedReq.readiness.readyForIntegration ? "需求可集成" : "尚有未完成门禁"}
                </span>
              </div>

              <div className="flow-status">
                {([["代码已验证",selectedReq.readiness.codeVerified],["可提测",selectedReq.readiness.readyForQa],
                  ["QA 通过",selectedReq.readiness.gates.find(g => g.stage === "qa_test_bugfix")?.passed],
                  ["需求可集成",selectedReq.readiness.readyForIntegration],["版本可发布",selectedReq.readiness.readyForRelease],
                  ["已发布",selectedReq.readiness.released]] as const).map(([label,ok]) =>
                  <span key={label} className={ok ? "badge badge-green" : "badge"}>{ok ? "✓ " : "○ "}{label}</span>)}
              </div>
              <div className="flow-checks">
                {selectedReq.readiness.gates.map(g => {
                  const step = GATES.find(s => s.stage === g.stage);
                  return <button key={g.stage} className="flow-between" disabled={!step}
                    onClick={() => step && props.onSubtab(step.tab,step.focus)}>
                    <span><strong>{g.label}</strong><small>{g.detail}</small></span>
                    <span className={g.passed ? "badge badge-green" : "badge badge-amber"}>
                      {g.passed ? "已通过 ✓" : "未满足"} ›</span>
                  </button>;
                })}
              </div>
              {props.onOpenAdmission && selectedReq.plan?.version && <button className="wb-link" onClick={() => props.onOpenAdmission?.(selectedReq.plan!.version)}>核对 {selectedReq.plan.version} 发布准入</button>}
              {selectedReq.native && <p className="card-desc">版本发布需要单独核验集成范围、渠道和授权。</p>}
            </div>
          )}
        </div>
      ) : (
        <RequirementBoard role={props.role} items={props.items} requirements={props.requirements}
          listLocation={props.listLocation} open={props.onSelectReq} onOpenAdmission={props.onOpenAdmission}
          create={canCreate ? () => props.onToggleCreateModal(true) : undefined}/>
      )}
    </div>
  );
}
