import { AcceptanceDetails, HistoryDetails } from "./AcceptanceDetails";
import { useState } from "react";
import type { RequirementView, VerificationState } from "../types";

const labels: Record<VerificationState, string> = {
  NOT_RUN: "待执行", RUNNING: "执行中", SIMULATED: "演示", BLOCKED: "阻塞", FAILED: "失败", PASSED: "通过",
};

export function useOperation() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  async function run(key: string, work: () => Promise<void>) {
    setError("");
    setBusy(key);
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : "操作未完成，请重试"); }
    finally { setBusy(null); }
  }
  const notice = error && <div className="action-error" role="alert">
    {error}<button className="btn btn-secondary btn-sm" onClick={() => setError("")}>关闭</button>
  </div>;
  return { busy, run, notice };
}

async function waitForAsyncJob(jobId: string): Promise<Record<string, unknown>> {
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`);
    const job = (await res.json()) as {
      status?: string;
      result?: Record<string, unknown>;
      error?: string;
    };
    if (!res.ok) throw new Error(job.error ?? "后台任务查询失败");
    if (job.status === "completed") return job.result ?? {};
    if (!["running", "queued", "cancelling"].includes(job.status ?? "")) throw new Error(job.error ?? "后台执行失败");
  }
}

function shouldUseAsync(path: string, values: Record<string, unknown>): boolean {
  if (typeof values.async === "boolean") return values.async;
  return (
    /\/(dev|ci-verify|ui-issues|qa\/bugs)$/.test(path) ||
    /\/(reject|rd-resolve)$/.test(path) ||
    (path.endsWith("/clarify") && values.autoDevelop === true)
  );
}

export async function post(path: string, values: Record<string, unknown> = {}) {
  const useAsync = shouldUseAsync(path, values);
  const res = await fetch("/api/requirements" + path, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...values, ...(useAsync ? { async: true } : {}), requestId: crypto.randomUUID() }),
  });
  const data = (await res.json()) as Record<string, unknown>;
  if (res.status === 202 && typeof data.jobId === "string") {
    const finalResult = await waitForAsyncJob(data.jobId);
    return finalResult as {
      requirement: RequirementView;
      bug?: { bugId: string };
      issue?: { issueId: string };
      ciResult?: { allPassed: boolean; figmaFile: string };
    };
  }
  if (!res.ok) throw new Error(String(data.error ?? "操作未完成，请刷新"));
  return data as {
    requirement: RequirementView;
    bug?: { bugId: string };
    issue?: { issueId: string };
    ciResult?: { allPassed: boolean; figmaFile: string };
  };
}

export function percent(value: number | null) {
  return value == null ? "—" : value + "%";
}

function StateBadge({ state }: { state: VerificationState }) {
  const color = state === "PASSED" ? "green" : state === "FAILED" ? "red" : state === "SIMULATED" ? "purple" : "amber";
  return <span className={"badge badge-" + color}>{labels[state]}</span>;
}

export function DeliveryStatus({
  req,
  onRefresh,
}: {
  req: RequirementView;
  onRefresh?: () => Promise<void>;
}) {
  const rc = req.candidate;
  const scope = req.techDesign?.changeScope;
  const sharedOnly = scope === "tests" || scope === "shared";
  const draft = (rc?.origin === "diagnostic" || rc?.origin === "signed-jvm") &&
    rc.regression?.attemptId === rc.attemptId ? rc.regression : undefined;
  const comparison = rc?.comparison;
  const [attempt, setAttempt] = useState("");
  const [planText, setPlanText] = useState("");
  const [proposal, setProposal] = useState<{ draftHash: string; candidateId: string; attemptId?: string; gaps: string[]; plan: unknown }>();
  const outdated = !!proposal && (proposal.candidateId !== rc?.id || proposal.attemptId !== rc?.attemptId);
  const missingInputs = !!proposal?.gaps.length && JSON.stringify(proposal.plan, null, 2) === planText;
  const [figmaFile, setFigmaFile] = useState("figma-demo-kmp-checkout");
  const [prPreview, setPrPreview] = useState<{
    mode: string;
    url?: string;
    draft: { title: string; headBranch: string; baseBranch: string; bodyMarkdown: string };
  } | null>(null);
  const { busy, notice, run } = useOperation();

  const loadMappings = () => run("draft", async () => {
    const response = await fetch(`/api/requirements/${req.reqId}/verification-draft`);
    const data = await response.json();
    if (!response.ok || data.candidateId !== rc?.id || data.attemptId !== rc?.attemptId)
      throw new Error(data.error ?? "候选已变化，请刷新后重试");
    setPlanText(JSON.stringify(data.plan, null, 2));
    setProposal(data);
  });

  const runIndependentCi = () =>
    run("ci-verify", async () => {
      await post(`/${req.reqId}/ci-verify`, { figmaFile, candidateId: rc?.id, async: true });
      await onRefresh?.();
    });

  const openPrPreview = () =>
    run("pr-preview", async () => {
      const res = await fetch(`/api/requirements/${req.reqId}/pr`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "无法生成 PR 证据卡");
      setPrPreview(data);
    });

  return (
    <section className="card delivery-status">
      {notice}
      <div className="delivery-head">
        <div>
          <span className="delivery-eyebrow">需求 v{req.revision} · {rc?.id ?? "尚未生成候选版本"}</span>
          <div className="delivery-title">
            <StateBadge state={req.execution === "PASSED" && !req.readiness.codeVerified ? "BLOCKED" : req.execution} />
            <strong>
              {req.execution === "RUNNING"
                ? "AI 正在后台执行（支持刷新页面不中断）"
                : rc?.simulated
                  ? "演示数据不计入交付指标"
                  : req.readiness.codeVerified
                    ? scope === "tests" && draft?.complete ? "共享回归已验证，待审查映射" : "共享代码已通过 JVM 检查"
                    : req.detail}
            </strong>
          </div>
        </div>
        {rc && <div className="delivery-review">
          {!rc.legacy && rc.needsReview && <span className={"badge " + (rc.reviewedAt ? "badge-green" : "badge-amber")}>
            {rc.reviewedAt ? "研发已审查" : "待研发审查"}</span>}
          {!rc.simulated && req.execution === "PASSED" && (
            <>
              {!req.member && <>{!sharedOnly && <select
                className="select"
                value={figmaFile}
                onChange={(e) => setFigmaFile(e.target.value)}
                aria-label="选择设计基准稿"
                style={{ fontSize: 12, padding: "4px 8px" }}
              >
                <option value="figma-demo-kmp-checkout">Demo Figma v1 基线</option>
                <option value="figma-demo-kmp-checkout-v2">Demo Figma v2 改版（偏移测试）</option>
              </select>}
              <button
                className="btn btn-sm"
                disabled={busy !== null}
                onClick={() => void runIndependentCi()}
              >
                {busy === "ci-verify" ? "正在独立重建与比较…" : "运行 JVM 诊断"}
              </button>
              <button
                className="btn btn-secondary btn-sm"
                disabled={busy !== null}
                onClick={() => void openPrPreview()}
              >
                {busy === "pr-preview" ? "生成中..." : "PR 证据卡"}
              </button>
              </>}
              <a
                className="btn btn-secondary btn-sm"
                href={`/api/requirements/${req.reqId}/candidate`}
                download={rc.id + ".json"}
              >
                导出验收清单与补丁
              </a>
            </>
          )}
          {rc.sourceHash && !rc.simulated && <code title={rc.sourceHash}>{rc.sourceHash.slice(0, 12)}</code>}
        </div>}
      </div>
      <div className="acceptance-stages">
        {([
          ["代码已验证", req.readiness.codeVerified], ["可提测", req.readiness.readyForQa],
          ["需求可集成", req.readiness.readyForIntegration],
        ] as const).map(([label, passed]) =>
          <span key={label} className={"badge " + (passed ? "badge-green" : "badge-neutral")}>
            {passed ? "✓ " : "○ "}{label}
          </span>)}
      </div>
      <p className="card-desc">{req.readiness.released ? "版本已发布" : req.readiness.readyForRelease ? "版本可发布" : "版本发布需单独核验集成范围、渠道和授权。"}</p>
      {rc?.attemptId && <p className="card-desc">
        {rc.origin === "signed-ci" ? "端侧签名已核验" : rc.origin === "signed-jvm" ? "独立 JVM 签名已核验 · 未验收端侧" : rc.origin === "diagnostic" ? "仅诊断" : "来源未核验"}
        {rc.runner && " · " + rc.runner} · 轮次 {rc.attemptId}
      </p>}
      {draft && <details className="evidence-history" open={sharedOnly}>
        <summary>业务断言与 JVM 方法 · 已匹配 {draft.cases.filter(c => c.matched).length}/{draft.cases.length} · 待审查</summary>
        <p>以下结果来自本轮重建。请核对每条断言的实际测试内容，映射草案不会自动计入正式验收。</p>
        <div className="evidence-scroll">{draft.cases.map(c => <div className="evidence-row" key={c.caseId}>
          <strong>{c.matched ? "已匹配" : "待核对"} · {c.caseId}</strong>　{req.testCases.find(t => t.caseId === c.caseId)?.title}
          {!c.methods.length && <div>无规划方法</div>}
          {c.methods.map(m => <div key={m.expected}>
            <code>{m.execution?.method ?? m.expected}</code> · {m.reason ?? "通过"}
            {m.execution?.durationMs != null && " · " + m.execution.durationMs + " ms"}
            {m.execution && !req.member && <> · <a title={m.execution.reportSha256}
              href={`/api/requirements/${req.reqId}/proof/${draft.attemptId}/${m.execution.reportSha256}.xml`} download>原始 JUnit</a></>}
          </div>)}
        </div>)}</div>
      </details>}
      {comparison && <details className="evidence-history">
        <summary>增量验证对照 · {comparison.reason}</summary>
        <p>JVM 已执行 {comparison.tests.filter(t => t.after && t.after !== "skipped").length}/{comparison.tests.length} 项 ·
          端侧画面已覆盖 {comparison.visuals.filter(v => v.delta !== "未覆盖").length}/{comparison.visuals.length} 项。
          预计可省 {comparison.proposed.length} 项，漏选 {comparison.missed.length} 项。安装和联调始终重新验证。</p>
        {comparison.previous && <p>对照 {comparison.previous.candidateId} · {comparison.previous.attemptId}</p>}
        <div className="evidence-scroll">{comparison.tests.map(t => <div key={t.method}>
          <code>{t.method}</code> · {t.before ?? "无记录"} → {t.after ?? "缺失"}
          {comparison.missed.includes(t.method) ? " · 漏选" : comparison.proposed.includes(t.method) ? " · 预计可省" : " · 重验"}
        </div>)}</div>
        {!!comparison.missed.length && <p role="alert">需保留完整回归 · {comparison.missed.join("、")}</p>}
      </details>}
      {rc && rc.checks.length > 0 && <div className="platform-checks">
        {rc.checks.map(check => <div key={check.platform}>
          <div><strong>{check.platform.toUpperCase()}</strong> <StateBadge state={check.status}/></div>
          <span>{check.detail}</span>
          {!rc.simulated && <AcceptanceDetails req={req} check={check} />}
        </div>)}
      </div>}
      {rc?.manifestHash && !rc.simulated && <details className="evidence-history">
        <summary>正式验收 · 独立 CI 与验收计划</summary>
        <p>仅接受预配置执行器签名的证据。新轮次会取代当前结果，原签收保留在历史中。</p>
        {!req.automation && !req.member && <div className="delivery-review">
          <input className="input" aria-label="独立 CI 轮次编号" placeholder="独立 CI 轮次编号" value={attempt}
            onChange={e => setAttempt(e.target.value)} />
          <button className="btn btn-sm" disabled={!!busy || !attempt.trim()} onClick={() => void run("verify", async () => {
            await post("/" + req.reqId + "/qa/run-tests", { revision: req.revision, candidateId: rc.id, attemptId: attempt.trim() });
            setAttempt("");
            await onRefresh?.();
          })}>核验本轮证据</button>
        </div>}
        {(!req.member || req.member.role === "rd") && <details>
          <summary>冻结新计划并创建新候选</summary>
          <p>按导出清单中的用例与状态填写 plan。变更会递增需求版本，并要求重新验证和研发审查。</p>
          <button className="btn btn-secondary btn-sm" disabled={!!busy || !!planText.trim()}
            onClick={() => void loadMappings()}>生成计划草案并检查缺口</button>
          {proposal && <p>{proposal.gaps.length ? "生成时待补齐 · " + proposal.gaps.join("、") : "已收齐计划字段，请核对来源和业务断言后冻结。"}</p>}
          {outdated && <p role="alert">候选或轮次已变化，请清空并重新生成草案。</p>}
          <textarea className="textarea" rows={5} aria-label="验收计划 JSON" value={planText}
            onChange={e => { setPlanText(e.target.value); if (!e.target.value.trim()) setProposal(undefined); }} placeholder="粘贴验收计划 JSON" />
          <button className="btn btn-secondary btn-sm" disabled={!!busy || !planText.trim() || outdated || missingInputs} onClick={() => void run("plan", async () => {
            await post("/" + req.reqId + "/verification-plan", {
              revision: req.revision, candidateId: rc.id, draftHash: proposal?.draftHash, plan: JSON.parse(planText),
            });
            setPlanText("");
            setProposal(undefined);
            await onRefresh?.();
          })}>冻结计划并重新验收</button>
        </details>}
      </details>}
      <HistoryDetails key={req.reqId + req.revision + rc?.attemptId + rc?.reviewedAt} req={req} />
      {prPreview && (
        <div className="pr-preview-box">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <strong style={{ fontSize: 13 }}>{prPreview.draft.title}</strong>
              <span className={`badge ${prPreview.mode === "live-github-api" ? "badge-green" : "badge-indigo"}`}>
                {prPreview.mode === "live-github-api" ? "已创建 GitHub PR" : "PR 证据卡预览（未配置 GITHUB_TOKEN）"}
              </span>
              <code style={{ fontSize: 11 }}>{prPreview.draft.headBranch} → {prPreview.draft.baseBranch}</code>
            </div>
            <button className="btn btn-secondary btn-sm" onClick={() => setPrPreview(null)}>收起</button>
          </div>
          <pre className="code-block" style={{ maxHeight: 200, fontSize: 11 }}>{prPreview.draft.bodyMarkdown}</pre>
        </div>
      )}
    </section>
  );
}
