import { QueueAction } from "../components/QueueAction";
import { useConfirm, useToast } from "../components/Feedback";
import { useFormDraft, useReviewNote } from "../lib/inboxDrafts";
import { AcceptanceMatrix } from "../components/AcceptanceMatrix";
import { Drawer } from "../components/Drawer";
import { canCloseBug, evidenceLabel, platformName } from "../lib/workbench";
import { NativeReviewPage } from "./NativeFeedback";
import { DeliveryStatus, post, useOperation } from "./DeliveryStatus";
import { useState } from "react";
import type {
  RequirementQaBugView,
  RequirementView,
} from "../types";

interface Props {
  advance?: () => void;
  requirements: RequirementView[];
  allQaBugs: RequirementQaBugView[];
  focusedReqId: string | null;
  onSelect: (reqId: string, bugId?: string) => void;
  focusedBugId: string | null;
  driverMode: string;
  runLiveGradle: boolean;
  demoFallback: boolean;
  onRefresh: () => Promise<void>;
  onOpenReplays?: () => void;
}

export function QaIssuesView(props: Props) {
  const [filter, setFilter] = useState<"all" | "open" | "ready_for_qa" | "escalated_l2" | "closed">("all");
  const [showReportDrawer, setShowReportDrawer] = useState(false);
  const [casesOpen, setShowTestCases] = useState<boolean>();
  const toast = useToast();

  const [reportReqId] = useState(props.focusedReqId ?? props.allQaBugs[0]?.reqId ?? props.requirements[0]?.reqId ?? "");
  const activeReq = props.requirements.find(r => r.reqId === reportReqId);
  const canTest = !activeReq?.member || activeReq.member.role === "qa";
  const canResolve = !activeReq?.member || activeReq.member.role === "rd";
  const [draftReqId, setDraftReqId] = useState(reportReqId);
  const draftReq = props.requirements.find(r => r.reqId === draftReqId && !r.native);
  const [report, setReport, hasReport] = useFormDraft(draftReq, "bug-report", {
    platform: draftReq?.platforms[0] ?? "android", severity: "P1", title: "", description: "",
  });
  const { platform: bugPlatform, severity: bugSeverity, title: bugTitle, description: bugDesc } = report;
  const [showRejectInput, setShowRejectInput] = useState(false);
  const { busy, notice, run } = useOperation();

  const bugs = activeReq?.qaBugs ?? [];
  const showTestCases = casesOpen ?? (!bugs.length && !!activeReq?.testCases.length);
  const filteredBugs = bugs.filter(b => filter === "all" || b.status === filter);
  const selectedBug = props.focusedBugId
    ? filteredBugs.find(b => b.bugId === props.focusedBugId) : filteredBugs.find(b => b.status !== "closed") ?? filteredBugs[0];
  const [rdNote, setRdNote] = useReviewNote(activeReq, selectedBug?.bugId, "rd");
  const [rejectNote, setRejectNote] = useReviewNote(activeReq, selectedBug?.bugId, "qa");
  const rc = activeReq?.candidate;
  const activeTask = (req?: RequirementView) => req?.cockpit?.tasks.some(t =>
    t.revision === req.revision && ["queued","running","cancelling"].includes(t.status));
  const locked = !!activeTask(activeReq);
  const reportPending = !!activeTask(draftReq);
  const confirm = useConfirm(JSON.stringify([reportReqId, activeReq?.revision, rc?.id, rc?.attemptId,
    selectedBug?.bugId, selectedBug?.iterations,selectedBug?.status,selectedBug?.retest,locked]));
  const canClose = !locked && !!activeReq && !!selectedBug && canCloseBug(activeReq, selectedBug);
  const pick = (id?: string) => {
    setShowRejectInput(false);
    setShowTestCases(false);
    props.onSelect(reportReqId, id);
  };
  const filterBy = (value: typeof filter) => {
    setFilter(value);
    const matching = bugs.filter(b => value === "all" || b.status === value);
    const next = matching.find(b => b.bugId === selectedBug?.bugId) ?? matching[0];
    if (props.focusedReqId && next?.bugId !== props.focusedBugId) pick(next?.bugId);
  };
  const settings = {
    driverMode: props.driverMode, runLiveTier0Gradle: props.runLiveGradle,
    revision: activeReq?.revision, candidateId: activeReq?.candidate?.id, attemptId: activeReq?.candidate?.attemptId,
  };
  const submitBug = () => run("submit-bug", async () => {
    if (!draftReq || !draftReq.platforms.includes(bugPlatform)) throw Error("请重新确认提报需求和目标平台。");
    if (reportPending) throw Error("该需求已有任务执行中，请稍后再提交。");
    const data = await post("/" + draftReqId + "/qa/bugs", {
      driverMode: props.driverMode, runLiveTier0Gradle: props.runLiveGradle, simulateCheatingFallback: props.demoFallback,
      revision: draftReq.revision, candidateId: draftReq.candidate?.id, attemptId: draftReq.candidate?.attemptId,
      title: bugTitle, description: bugDesc, platform: bugPlatform, severity: bugSeverity,
    });
    setShowReportDrawer(false);

    setFilter("all");
    setReport(undefined);
    await props.onRefresh();
    if (data.bug) {
      if (draftReqId === reportReqId) pick(data.bug.bugId);
      else props.onSelect(draftReqId, data.bug.bugId);
      toast.push({ title: "已提报 " + data.bug.bugId, detail: "请核对复现与修复结果。", tone:"success" });
    } else toast.push({ title: "请在任务中心核对缺陷处理结果。", tone:"warn" });
  });

  const update = (bug: RequirementQaBugView, action: string, advance = false) => run(action, async () => {
    if (locked) throw Error("该需求正在处理，请在任务完成后核对当前候选。");
    if (action === "close" && !canClose) throw Error("当前候选缺少复测证据，请刷新后核对。");
    await post(`/${reportReqId}/qa/bugs/${bug.bugId}/${action}`, {
      ...settings, feedback: action === "reject" ? rejectNote : "", rdSummary: action === "rd-resolve" ? rdNote : "",
    });
    setFilter("all");
    setRejectNote("");
    setRdNote("");
    setShowRejectInput(false);
    await props.onRefresh();
    toast.push({title:bug.bugId + (action === "close" ? " 已关闭" : " 已提交修复"),tone:"success",
      detail:action === "close" ? "测试用例和集成准入仍以服务端核验为准。" : "请核对当前候选与处理记录。"});
    if (advance) props.advance?.();
  });
  const closeBug = (bug: RequirementQaBugView, advance = false) => confirm.ask({
    title:"确认关闭 " + bug.bugId + "？", body:<>{bug.title} · {platformName(bug.platform)} · {rc?.id}{rc?.attemptId && " · 轮次 " + rc.attemptId}
      <p>{rc?.simulated ? "仅记录演示结果。" : "请核对本轮平台证据与复现结果。"}关闭此缺陷不会代替回归测试。</p></>,
    confirmLabel:advance ? "关闭并处理下一项" : "确认关闭", onConfirm:() => update(bug,"close",advance),
  });
  if (!activeReq) return <p className="card">暂无可测试的需求，请到迭代需求中选择当前版本。</p>;
  if (props.focusedBugId && !bugs.some(b => b.bugId === props.focusedBugId)) {
    return <div className="card" role="alert">缺陷 {props.focusedBugId} 已失效或不属于当前需求。
      <button className="wb-link" onClick={() => pick()}>查看当前缺陷</button></div>;
  }
  if (activeReq?.native) return <NativeReviewPage focus={props.focusedBugId} kind="qa" req={activeReq} requirements={props.requirements} select={props.onSelect} onRefresh={props.onRefresh}/>;
  return (
    <div>
      {!showReportDrawer && notice}
      {canTest && showReportDrawer && (
        <Drawer title="提报 QA 缺陷" close={() => setShowReportDrawer(false)}>
            <div className="drawer-head">
              <strong>提报 QA 缺陷（自动触发 AI 复现与修复）</strong>
              <button className="btn btn-secondary btn-sm" onClick={() => setShowReportDrawer(false)}>
                关闭
              </button>
            </div>
            <div className="drawer-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: 10,
                  background: "var(--green-soft)",
                  color: "var(--green-ink)",
                  fontSize: 12,
                }}
              >
                请描述复现步骤、实际表现与预期结果。此处只提交填写的内容。
              </div>
              {notice}
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>所属需求</label>
                <select
                  className="select"
                  style={{ width: "100%" }}
                  value={draftReqId} aria-label="提报所属需求" disabled={!!busy}
                  onChange={e => {
                    const target = props.requirements.find(r => r.reqId === e.target.value);
                    if (!target || target.native) return;
                    setDraftReqId(target.reqId);
                  }}
                >
                  {props.requirements.filter(r => !r.native).map((r) => (
                    <option key={r.reqId} value={r.reqId}>
                      {r.reqId} · {r.title}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <select
                  className="select"
                  style={{ flex: 1 }}
                  aria-label="缺陷平台" disabled={!!busy} value={bugPlatform}
                  onChange={(e) => setReport({ ...report, platform: e.target.value })}
                >
                  {draftReq?.platforms.map(p => <option key={p} value={p}>{platformName(p)}</option>)}
                </select>
                <select
                  className="select"
                  aria-label="缺陷等级" disabled={!!busy} value={bugSeverity}
                  onChange={(e) => setReport({ ...report, severity: e.target.value })}
                >
                  <option value="P0">P0 阻断</option>
                  <option value="P1">P1 重要</option>
                  <option value="P2">P2 一般</option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>缺陷标题</label>
                <input
                  className="input"
                  style={{ width: "100%" }}
                  aria-label="缺陷标题" readOnly={!!busy} value={bugTitle}
                  onChange={(e) => setReport({ ...report, title: e.target.value })}
                />
              </div>
              <div>
                <label style={{ fontSize: 12, fontWeight: 600, display: "block", marginBottom: 4 }}>复现说明 / 端侧采集包</label>
                <textarea
                  className="textarea"
                  style={{ minHeight: 120 }}
                  aria-label="复现说明" readOnly={!!busy} value={bugDesc}
                  onChange={(e) => setReport({ ...report, description: e.target.value })}
                />
              </div>
              {hasReport && <div className="wb-draft-hint">草稿仅在当前页签保留
                <button className="wb-link" disabled={!!busy} onClick={() => setReport(undefined)}>清除草稿</button></div>}
              {reportPending && <p role="status">该需求已有任务执行中，请等待本轮结果再提交。</p>}
              <button className="btn" disabled={busy !== null || !draftReq || reportPending || !bugTitle.trim() || !bugDesc.trim()} onClick={() => void submitBug()}>
                {busy === "submit-bug" ? "AI 正在编写必败单测并自动修复..." : "提交缺陷 → 立即触发 AI 自动修复"}
              </button>
            </div>
        </Drawer>
      )}

      <div className="page-head">
        <div>
          <h2>缺陷与测试</h2>
          <p>{activeReq && evidenceLabel(activeReq)} · 核验当前构建、复现结果与修复记录。</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {props.onOpenReplays && <button className="btn btn-secondary" onClick={props.onOpenReplays}>查看工程验证</button>}
          <button
            className="btn btn-secondary"
            aria-expanded={showTestCases} onClick={() => setShowTestCases(!showTestCases)}
          >
            {showTestCases ? "隐藏验收用例" : `验收用例 (${activeReq?.testCases.length ?? 0})`}
          </button>
          {canTest && <button className="btn" disabled={!activeReq} onClick={() => setShowReportDrawer(true)}>
            {hasReport ? "继续提报草稿" : "+ 提报新缺陷"}
          </button>}
        </div>
      </div>

      {!props.focusedReqId && <select className="select" aria-label="当前验收需求" style={{ marginBottom: 14 }}
        value={reportReqId} onChange={e => props.onSelect(e.target.value)}>
        {props.requirements.map(r => <option key={r.reqId} value={r.reqId}>{r.reqId} · {r.title}</option>)}
      </select>}
      {confirm.element}
      <div className="flow-status" role="status">
        <span className="badge">{bugs.filter(b => b.status !== "closed").length} 个未关闭</span>
        <span className="badge">{activeReq.testCases.filter(c => c.status === "passed").length} / {activeReq.testCases.length} 用例通过</span>
        {activeReq.testCases.some(c => c.status === "failed") &&
          <span className="badge badge-red">{activeReq.testCases.filter(c => c.status === "failed").length} 项失败</span>}
        {locked && <span className="badge badge-amber">任务执行中，暂缓复测</span>}
        <span>{activeReq.readiness.gates.find(g => g.stage === "qa_test_bugfix")?.detail}</span>
      </div>
      {activeReq && <details className="wb-proof">
        <summary>候选与验收证据 · {rc?.id ?? "待生成"} {rc?.attemptId}</summary>
        <DeliveryStatus key={rc?.id ?? activeReq.reqId} req={activeReq} onRefresh={props.onRefresh} />
      </details>}
      {showTestCases && activeReq && (
        <AcceptanceMatrix req={activeReq} />
      )}

      {/* Filter Bar */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14, flexWrap: "wrap", gap: 10 }}>
        <div className="seg-tabs flow-bug-filter" role="group" aria-label="缺陷状态">
          {([["all","全部"],["open","待验证"],["ready_for_qa","待 QA 复测"],["escalated_l2","已升级研发 L2"],["closed","已关闭"]] as const)
            .map(([value,label]) => <button key={value} className={"seg-btn" + (filter === value ? " active" : "")}
              aria-pressed={filter === value} onClick={() => filterBy(value)}>
              {label} ({value === "all" ? bugs.length : bugs.filter(b => b.status === value).length})
            </button>)}
        </div>
      </div>

      {!bugs.length ? <div className="wb-empty card">
        <strong>当前需求尚无缺陷记录</strong>
        <p>请核对本轮测试用例和平台证据，确认复测结果。发现问题后可提报缺陷。</p>
      </div> : <div className={"wb-bugs" + (props.focusedBugId ? " has-focus" : "")}>
        {/* Left: Bug List */}
        <div className="card" style={{ padding: 12 }}>
          {filteredBugs.length === 0 ? (
            <p className="card-desc" style={{ padding: 16, textAlign: "center" }}>该筛选条件下暂无缺陷。</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {filteredBugs.map((b) => (
                <button key={b.bugId} aria-pressed={selectedBug === b} onClick={() => pick(b.bugId)}
                  style={{
                    padding: "12px 14px",
                    borderRadius: 10,
                    cursor: "pointer",
                    border:
                      selectedBug?.bugId === b.bugId
                        ? "1px solid var(--primary)"
                        : "1px solid var(--border)",
                    background:
                      selectedBug?.bugId === b.bugId
                        ? "var(--primary-soft)"
                        : "var(--surface)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)" }}>
                      {b.bugId} · {platformName(b.platform)} · {b.severity}
                    </span>
                    <span
                      className={
                        b.status === "closed"
                          ? "badge badge-green"
                          : b.status === "escalated_l2"
                            ? "badge badge-red"
                            : "badge badge-indigo"
                      }
                    >
                      {b.status === "closed"
                        ? "已关闭 ✓"
                        : b.status === "ready_for_qa"
                          ? "待复测"
                          : b.status === "open" ? "等待验证" : "已升级研发 L2"}
                    </span>
                  </div>
                  <div style={{ fontSize: 14, fontWeight: 700, lineHeight: 1.4 }}>{b.title}</div>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
                    {reportReqId} · 第 {b.iterations} 轮处理
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right: Bug Detail & Interactive Verification */}
        <div className="card" data-focused-item={selectedBug?.bugId}>
          {selectedBug ? (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, marginBottom: 8 }}>
                <div>
                  <div style={{ display: "flex", gap: 6, marginBottom: 6, flexWrap: "wrap" }}>
                    <span className="badge badge-neutral">{selectedBug.bugId}</span>
                    <span className="badge badge-purple">{platformName(selectedBug.platform)}</span>
                    <span className={selectedBug.severity === "P0" ? "badge badge-red" : "badge badge-amber"}>
                      {selectedBug.severity}
                    </span>
                  </div>
                  <h3 style={{ margin: 0, fontSize: 17 }}>{selectedBug.title}</h3>
                </div>
              </div>

              <div className="bug-stepper">
                <span className="bug-step-pill">第 {selectedBug.iterations} 轮</span>
                <span className={selectedBug.reproTransition === "RED_TO_GREEN" ? "bug-step-pill done" : "bug-step-pill warn"}>
                  {{ NONE: "无复现证据", FAILED_TO_REPRO: "未能复现", STILL_RED: "修复未通过", RED_TO_GREEN: "同一回归用例已转绿" }[selectedBug.reproTransition]}
                </span>
                <span className="bug-step-pill">{selectedBug.status === "closed" ? "复测已确认" : "未关闭"}</span>
              </div>

              <div
                style={{
                  padding: "12px 14px",
                  borderRadius: 10,
                  background: "var(--surface-subtle)",
                  border: "1px solid var(--border)",
                  fontSize: 13,
                  lineHeight: 1.6,
                  marginBottom: 12,
                }}
              >
                <strong>处理结论</strong>　{selectedBug.humanSummary}
                {selectedBug.reportedOn && <div>发现于 {selectedBug.reportedOn.candidateId} · {selectedBug.reportedOn.buildId ?? "开发候选"}</div>}
                {selectedBug.reproduction?.methods.map(m => <div key={m.method} className="evidence-row">
                  <code>{m.method}</code>
                  {(["red", "green"] as const).map(stage => m[stage] && <span key={stage}>　{stage === "red" ? "修复前失败" : "修复后通过"}
                    {!activeReq?.member && <a title={m[stage]} download
                      href={`/api/requirements/${reportReqId}/reproduction/${selectedBug.linkedRunId}/${stage}/${m[stage]}.xml`}> JUnit</a>}</span>)}
                </div>)}
                {selectedBug.retest && <div>本轮复现方法 {selectedBug.retest.passed ? "通过" : "待重验"} · {selectedBug.retest.attemptId}</div>}
              </div>

              {/* Multi-turn comment thread */}
              <div className="thread-box">
                {selectedBug.comments.map((cm) => (
                  <div
                    key={cm.id}
                    className={`comment-bubble ${cm.authorRole === "ai" ? "ai" : ""}`}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4, fontSize: 12 }}>
                      <strong>{cm.authorName}</strong>
                      {cm.metaBadge && <span className="badge badge-indigo">{cm.metaBadge}</span>}
                    </div>
                    <div>{cm.content}</div>
                  </div>
                ))}
              </div>

              {(rejectNote || rdNote) && <div className="wb-draft-hint">草稿已保留在当前页签</div>}
              {/* QA Actions */}
              {canTest && selectedBug.status === "ready_for_qa" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button
                      className="btn btn-success"
                      disabled={busy !== null || !!rejectNote || !canClose}
                      onClick={() => closeBug(selectedBug)}
                    >
                      {busy === "close" ? "处理中..." : canClose ? rc?.simulated ? "复测通过并关闭 · 演示" : "确认本版复测并关闭" : "等待本轮平台验收与复测证据"}
                    </button>
                    {props.advance && canClose && <QueueAction><button className="btn btn-sm" disabled={!!busy || !!rejectNote}
                      onClick={() => closeBug(selectedBug,true)}>关闭并处理下一项</button></QueueAction>}
                    <button
                      className="btn btn-danger-soft"
                      disabled={busy !== null}
                      onClick={() => rejectNote ? confirm.ask({ title:"清除退回意见？", body:"此缺陷的未提交意见将丢失。",confirmLabel:"清除草稿",tone:"danger",
                        onConfirm:() => {setRejectNote("");setShowRejectInput(false);} }) : setShowRejectInput(v => !v)}
                    >
                      {rejectNote ? "清除退回草稿" : showRejectInput ? "取消退回" : "复测未通过，打回重修"}
                    </button>
                  </div>

                  {(showRejectInput || !!rejectNote) && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <textarea
                        className="textarea"
                        placeholder="填写复测未通过的具体现象（超过 2 轮仍未修好将自动升级给二线研发）..."
                        readOnly={!!busy} value={rejectNote}
                        onChange={(e) => setRejectNote(e.target.value)}
                      />
                      <button
                        className="btn btn-sm"
                        disabled={busy !== null || locked || !rejectNote.trim()}
                        onClick={() => void update(selectedBug, "reject")}
                      >
                        {busy === "reject" ? "AI 正在重修或评估升级..." : "提交打回意见"}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* R&D L2 Escalation Action */}
              {canResolve && selectedBug.status === "escalated_l2" && (
                <div
                  style={{
                    marginTop: 12,
                    padding: 14,
                    borderRadius: 10,
                    background: "var(--red-soft)",
                    border: "1px solid rgba(225, 29, 72, 0.25)",
                  }}
                >
                  <div style={{ fontSize: 13, fontWeight: 700, color: "var(--red-ink)", marginBottom: 6 }}>
                    已自动升级至客户端研发（L2 兜底）
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 10 }}>
                    {selectedBug.escalationCommand && <code>{selectedBug.escalationCommand}</code>}
                  </div>
                  <textarea className="textarea" placeholder="输入研发排查结论或修复建议，交给 AI 重新验证"
                    readOnly={!!busy} value={rdNote} onChange={e => setRdNote(e.target.value)} />
                  <button className="btn btn-secondary btn-sm" disabled={!!busy || locked || !rdNote.trim()}
                    onClick={() => void update(selectedBug, "rd-resolve")}>
                    提交研发意见并重试
                  </button>
                </div>
              )}

              {/* Progressive Disclosure for Engineers */}
              {(selectedBug.unifiedDiff || selectedBug.driverUsed) && (
                <details className="evidence-details">
                  <summary>
                    展开工程证据（研发视角：执行引擎 {selectedBug.driverUsed ?? "-"} · 代码 Diff）
                  </summary>
                  {selectedBug.unifiedDiff && (
                    <pre className="code-block">
                      {selectedBug.unifiedDiff.split("\n").map((line, i) => (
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
                  )}
                </details>
              )}
            </>
          ) : (
            <p className="card-desc">可切换筛选条件查看其他缺陷及复测记录。</p>
          )}
        </div>
      </div>}
    </div>
  );
}
