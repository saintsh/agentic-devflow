import { useState } from "react";
import type { PlatformCheckView, RequirementView } from "../types";

const labels: Record<string, string> = {
  passed: "通过", failed: "失败", error: "错误", uncovered: "未覆盖", not_run: "未执行", blocked: "阻塞", skipped: "跳过",
  created: "需求创建", changed: "需求更新", candidate: "生成候选", plan: "冻结验收计划", verification: "执行验收",
  "platform-opened": "登记端侧验收轮次", "platform-reviewed": "核验端侧回执",
  review: "研发审查", "ui-signoff": "设计签收", "qa-signoff": "QA 签收", "legacy-creation": "旧版创建快照",
  "legacy-comparison": "旧版对照", "legacy-demo": "演示归档", "legacy-draft": "旧版草稿",
};

type EventView = {
  seq: number; kind: string; at: string; candidateId?: string;
  snapshot: { revision?: number; candidate?: Pick<NonNullable<RequirementView["candidate"]>,
    "manifestHash" | "attemptId" | "reviewedAt" | "platformReview" | "native"> };
  decision?: RequirementView["readiness"];
  evidence?: { previousStage?: string; previousApproved?: boolean; previousReadyForRelease?: boolean; runner?: string; toolchain?: string; keyFingerprint?: string };
};

export function HistoryDetails({ req }: { req: RequirementView }) {
  const [events, setEvents] = useState<EventView[]>();
  const [error, setError] = useState(false);
  const path = "/api/requirements/" + encodeURIComponent(req.reqId) + "/history";
  async function load() {
    setError(false);
    try {
      const response = await fetch(path);
      if (!response.ok) throw new Error();
      setEvents((await response.json()).events);
    } catch { setError(true); }
  }
  return <details className="evidence-history" onToggle={event => { if (event.currentTarget.open) void load(); }}>
    <summary>验收历史与签收记录</summary>
    {error ? <span role="alert">历史获取失败，请重新展开</span> : !events ? "读取中…" : <>
      <a href={path} download={req.reqId + "-history.json"}>导出历史快照与当时的门禁决定</a>
      <div className="evidence-scroll">
        {events.map(({ seq, at, kind, snapshot, candidateId, decision, evidence }) => <details key={seq}>
          <summary>
            {new Date(at).toLocaleString()} · {labels[kind] ?? kind} · {candidateId ?? "v" + snapshot.revision}
            {decision && (decision.readyForIntegration ? " · 可集成" : " · 未达集成条件")}
          </summary>
          {evidence?.previousStage && <p>原阶段 {evidence.previousStage} · 旧规则{evidence.previousReadyForRelease ? "通过" : "未通过"} · {evidence.previousApproved ? "原有审批已归档" : "无研发审批"}</p>}
          {snapshot.candidate?.attemptId && <p>{snapshot.candidate.native || snapshot.candidate.platformReview ?
            "代码轮次" : "验收轮次"} {snapshot.candidate.attemptId} {evidence?.runner} {evidence?.toolchain}</p>}
          {snapshot.candidate?.platformReview && <p>端侧轮次 {snapshot.candidate.platformReview.round.attemptId}
            {" "}{snapshot.candidate.platformReview.runner} · {decision?.readyForQa ? "可提测" : "暂不可提测"}</p>}
          {snapshot.candidate?.manifestHash && <a href={path + "/" + candidateId + "/manifest"}
            download={candidateId + ".json"}>下载本版冻结清单</a>}
          {evidence?.keyFingerprint && <code>执行器公钥 SHA-256 {evidence.keyFingerprint}</code>}
          {decision?.gates.map(g => <div key={g.stage}>{g.passed ? "✓" : "○"} {g.label} · {g.detail}</div>)}
          {!decision && <div>原始快照已保留，未产生正式验收决定。</div>}
        </details>)}
      </div>
    </>}
  </details>;
}

export function AcceptanceDetails({ req, check }: { req: RequirementView; check: PlatformCheckView }) {
  const { tests = [], visuals = [], blockers = [] } = check;
  const proof = (hash?: string, label?: string) => hash && <a href={
    "/api/requirements/" + req.reqId + "/proof/" + req.candidate?.attemptId + "/" + hash + ".png"
  } target="_blank" rel="noreferrer">{label}</a>;
  const kinds: Record<string, string> = {
    "shared-jar": "仅共享层", "ios-simulator": "可在模拟器预览", "framework-only": "仅框架",
    "android-apk": "Android APK", "ios-device": "iOS 真机包", "harmony-hap": "HarmonyOS HAP", unknown: "类型未知",
  };
  return <details className="evidence-list">
    <summary>验收明细 · {tests.length} 项用例 · {visuals.length} 个视觉状态</summary>
    <div className="evidence-scroll">
      <strong>{check.qaReady ? "可提测" : "提测阻塞"} · {kinds[check.artifactKind ?? ""] ?? "未核验产物"}</strong>
      {check.buildId && <div>{check.buildId} · {check.channel ?? "未核验渠道"}</div>}
      {check.artifactSha256 && <code>SHA-256 {check.artifactSha256}</code>}
      {blockers.filter(b => !tests.some(t => b.startsWith(t.caseId + " · ")) &&
        !visuals.some(v => b.startsWith(v.slotId + " · "))).map(b => <p key={b}>{b}</p>)}
      <h4>业务用例</h4>
      {tests.map(t => <div key={t.caseId} className="evidence-row">
        <strong>{t.caseId} · v{t.version} · {t.reason ?? labels[t.status]}</strong>
        <div>{req.testCases.find(item => item.caseId === t.caseId)?.title}</div>
        {t.methods?.map(m => <div key={m.scope + m.method}>
          <code title={m.execution?.reportSha256}>{m.scope} · {m.method}</code> · {labels[m.execution?.status ?? "not_run"]}
        </div>)}
        {t.durationMs != null && <span>{t.durationMs} ms</span>}
      </div>)}
      <h4>视觉状态</h4>
      {visuals.map(v => {
        const change = req.candidate?.comparison?.visuals.find(item => item.platform === check.platform && item.slotId === v.slotId);
        return <div key={v.slotId} className="evidence-row">
        <strong>{v.slotId} · {v.stateVariant} · {v.theme} · {v.fontScale}×</strong>
        <div>{v.screen} · {v.locale} · {v.deviceProfile}</div>
        <div>{v.reason}{v.diffRatioPct != null && " · 差异 " + v.diffRatioPct.toFixed(2) + "%"}</div>
        {proof(v.referenceSha256, "设计基线")} {proof(v.actualSha256, "端侧截图")}
        {change && <div>{change.delta} · {change.historic}
          {([["前一轮", change.previous], ["已验收", change.accepted]] as const).map(([label, shot]) =>
            shot && <a key={label} target="_blank" rel="noreferrer" title={shot.buildId}
              href={`/api/requirements/${req.reqId}/compare/${shot.candidateId}/${shot.attemptId}/${shot.hash}.png`}>　{label}</a>)}</div>}
      </div>; })}
    </div>
  </details>;
}
