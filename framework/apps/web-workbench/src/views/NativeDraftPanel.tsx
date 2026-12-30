import { useEffect, useState } from "react";
import type { RequirementView } from "../types";
import { NativeFeedback } from "./NativeFeedback";
import { post, useOperation } from "./DeliveryStatus";
import "./native-draft.css";

type Case = { method: string; kind: string };
type Check = { status: string; issues: string[]; staticChecks?: string[]; original?: Case[]; tests?: Case[];
  independent?: Case[]; published?: Case[]; regression?: number; suites?: number;
  repair?: Array<{label:string;methods:string[];controls:string[]}>;
  callers?: { method: string; suite: string; outcome: string }[] };
type Report = {
  jobId: string; stale: boolean; revision: number;
  repair?: { issues:{title:string;kind:string}[] };
  physical?: { treeHash:string; tests:number; fingerprint:string; android:{sha256:string}; ios:{sha256:string} };
  calibration?: string | { hash:string; parent:string; mock:string; guarded?:unknown[]; suite:string; method:string; check?:Check; diff?:string };
  business?: Check | string;
  plan?: { preflight?: { contract?:string; boundaries?:number; trust?:string; digest:string; total:number; jest:string }; calibration?:string; pages?:string[]; units?:string[]; requests?:string[]; baselineTests?:number; cli: string; tree: string; head: string; maxTurns: number; maxSeconds: number; policy: string };
  turns: { turn: number; hash: string; diff?: string; meta?: { source: string; test: string; chain: string };
    usage: { input: number | null; cached: number | null; output: number | null }; elapsedMs: number;
    check?: Check | string }[];
  independent?: Check | string; feedback?: { locked: boolean; issues: string[] };
  outcome?: { status: string; summary: string; correction?: string; hash: string };
  promotion?: { phase: string; attemptId?: string; keyId?: string; receiptHash?: string; expiresAt?: string;
    proof?: { treeHash: string; fingerprint: string; resourceCount: number;
      ios: { sha256: string }; android: { sha256: string }; results: { regression: number; tests: number } };
    approval?: { reviewer: string; manifestHash: string; candidateId: string } };
};
const labels: Record<string, string> = {
  "calibration-controls":"校准后未保留原版正反例", "original-runtime":"新增测试在原版运行异常",
  scope:"交付稿未通过文件范围或测试规则检查", "jest-setup":"测试包含未登记的模拟操作",
  "imports-changed":"导入超出登记模块", "patch-unverified":"无法复核补丁或基线",
  "published-behavior":"公开场景失败", "independent-behavior":"独立场景失败", "invalid-diff":"差异内容或行数不符",
  pass: "通过", blocked: "已阻断", inconclusive: "缺少证据", fixed: "改善",
  preserved: "保持", lost: "退化", remaining: "未解决", missing: "缺证", tests: "仅修改测试", business: "业务修复", source: "源码调整" };
function score(rows?: Case[], kind = "pass") {
  return rows?.length ? rows.filter(c => c.kind === kind).length + "/" + rows.length : "未执行";
}
function Status({ check }: { check?: Check | string }) {
  if (!check) return <span className="badge badge-neutral">未执行</span>;
  const status = typeof check === "string" ? check : check.status;
  return <span className={"badge " + (status === "pass" ? "badge-green" : "badge-amber")}>{labels[status] ?? status}</span>;
}

export function NativeDraftPanel({ req, onRefresh }: { req: RequirementView; onRefresh: () => Promise<void> }) {
  const { notice, busy, run } = useOperation();
  const tasks = req.cockpit?.tasks.filter(t => (t.node === "dev" || t.node === "fix") && t.verifier === "native-jest") ?? [];
  const [chosen, select] = useState("");
  const job = tasks.find(t => t.jobId === chosen) ?? tasks.find(t=>t.jobId===req.nativeRepair?.jobId) ?? tasks[0];
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState(false);
  const current = tasks.find(t => t.revision === req.revision);
  const canRun = !req.member || req.member.role === "rd";
  const data = report?.jobId === job?.jobId ? report : undefined;
  const adjustment = typeof data?.calibration === "object" ? data.calibration : undefined;
  const diagnostic = typeof data?.business === "object" ? data.business : undefined;
  const checks = typeof data?.independent === "object" ? data.independent : undefined;
  useEffect(() => {
    if (!job) return;
    const abort = new AbortController();
    fetch("/api/jobs/" + job.jobId + "/proposals", { signal: abort.signal }).then(async r => {
      if (!r.ok) throw Error();
      const next = await r.json();
      if (!abort.signal.aborted) { setReport(next); setError(false); }
    }).catch(() => { if (!abort.signal.aborted) { setReport(undefined); setError(true); } });
    return () => abort.abort();
  }, [job?.jobId, req]);
  const start = () => run("draft", async () => {
    await post("/" + req.reqId + "/automation", { command: "start", revision: req.revision,
      driverMode: "native-codex", template: "extension" });
    select("");
    await onRefresh();
  });
  return <section className="card native-draft">
    <div className="native-head">
      <div><small>{req.targetModule} · {req.platforms.map(p => p === "ios" ? "iOS" : "Android").join(" / ")} · 无设备验证</small>
        <h3>{req.candidate?.native?.jobId === job?.jobId && job ? (req.readiness.codeVerified ? "正式候选 · 代码已验证" : req.detail) :
          data?.stale ? "历史草稿 · 已失效" : data?.promotion?.phase === "verified" ? "独立复建通过，待研发批准" : data?.outcome?.summary ?? job?.error ??
          (current || req.automation ? job?.node==="fix" ? "原生问题修复与复测" : "原生开发任务进行中" : "原生 Codex 开发草稿")}</h3></div>
      {canRun && !current && !req.automation && !req.native?.delivery?.planHash && <button className="btn" onClick={() => void start()}
        disabled={!!busy || !req.techDesign || req.native?.mode === "off"}>启动原生 Codex 出稿</button>}
      {tasks.length > 1 && <select className="select" aria-label="草稿版本" value={job?.jobId}
        onChange={e => select(e.target.value)}>{tasks.map(t => <option key={t.jobId} value={t.jobId}>
          v{t.revision} · {t.node==="fix"?"修复":"开发"} · {t.jobId.slice(4, 12)}</option>)}</select>}
    </div>
    <p>{req.native?.mode === "off" ? "模块未授权，需由研发核对配置。" : req.native?.mode === "shadow" ?
      "旁路观察仅显示结论。" : data?.plan?.calibration ?
      "一次出稿，业务源码和断言锁定。平台最多自动补齐一次已有模拟响应。" :
      "只读检索，最多一次公开修复。源码和测试以差异形式交付。"}
      不写回业务仓库，{req.native?.promotion && (!req.native.crossPage || req.native.delivery?.planHash) ? "正式候选须经独立复建与研发批准。" : "不创建正式候选。"}</p>
    {notice}{error && <p role="alert">草稿证据读取失败，请刷新。</p>}
    {data?.promotion && data.outcome && canRun && <Promotion key={data.jobId} report={data} req={req} onRefresh={onRefresh}/>}
    {req.candidate?.native && req.candidate.native.jobId === job?.jobId &&
      <PlatformPanel key={req.candidate.id} req={req} onRefresh={onRefresh} canRun={canRun}/>}
    {req.candidate?.native && <NativeFeedback key={req.native?.scope} req={req} onRefresh={onRefresh} onSelect={select}/>}
    {data?.plan && <div className="native-spec">
      <span>{data.plan.cli}</span><span title={data.plan.tree}>基线 {data.plan.head.slice(0, 10)}</span>
      <span title={data.plan.policy}>策略 {data.plan.policy.slice(0, 10)}</span>
      {data.plan.preflight && <span title={data.plan.preflight.digest}>Jest {data.plan.preflight.jest} 预检通过 · {data.plan.preflight.total} 项</span>}
      {data.plan.preflight?.contract && <span title={data.plan.preflight.contract}>{data.plan.preflight.boundaries ? `已通过 ${data.plan.preflight.boundaries} 项单独边界检查及组合回归` : "宿主用例与需求边界回归通过"}</span>}
      {data.plan.preflight?.trust && <span title={data.plan.preflight.trust}>公开与独立验收均识别到注入故障</span>}
      <span>已出稿 {data.turns.length}/{data.plan.maxTurns} · 每次 {data.plan.maxSeconds} 秒</span>
    </div>}
    {data?.plan?.pages && <div className="native-flow">
      <strong>跨页面流程 · {data.plan.pages.join(" → ")}</strong>
      <p>{data.plan.units?.join(" · ")}　原有回归 {data.plan.baselineTests} 项</p>
      {data.plan.requests?.map(request => <small key={request}>{request}</small>)}
    </div>}
    <div className="native-turns">{data?.turns.map(t => {
      const c = typeof t.check === "object" ? t.check : undefined;
      return <article key={t.hash}>
        <strong>{data.repair ? (t.turn === 1 ? "修复首稿" : "修复修订稿") : (t.turn === 1 ? "首稿" : "修复稿")} · {t.hash.slice(0, 10)}</strong>
        <p>{(t.elapsedMs / 1000).toFixed(1)} 秒 · 输入 {t.usage.input ?? "未知"} · 缓存 {t.usage.cached ?? "未知"} · 输出 {t.usage.output ?? "未知"}</p>
        <div>公开检查 <Status check={t.check}/></div>
        {c && (c.tests || c.original || c.published) && <p>{data.repair ? "累计测试在原始基线失败" : "原版断言失败"} {score(c.original, "assertion")} · 草稿通过 {score(c.tests)} · 公开用例通过 {score(c.published)}</p>}
        {c?.repair?.map((item,i)=><div key={item.label} className="native-caller">
          <strong>{item.label} · {data.repair?.issues[i]?.title}</strong>
          <p>父候选失败 → 修复通过 {item.methods.length} 项 · 对照保持 {item.controls.length} 项</p>
          {item.methods.map(name=><small key={name}>{name}</small>)}
        </div>)}
        {c?.issues.length ? <p>{[...c.issues, ...c.staticChecks ?? []].map(code=>labels[code]??code).join(" · ")}</p> : null}
        {t.turn === 1 && data.feedback && <p>修复范围 · {data.feedback.locked ? "仅源码，锁定测试" : "源码与追加测试"}</p>}
        {t.meta && <details><summary>研发自检、调用链与代码差异</summary><p>{t.meta.chain}</p>
          <pre>{t.diff}</pre></details>}
      </article>;
    })}</div>
    {data?.calibration && <div className="native-caller">
      <strong>测试自主校准</strong> <Status check={adjustment?.check ?? (typeof data.calibration === "string" ? data.calibration : undefined)}/>
      {adjustment && <>
        <p>首稿 {adjustment.parent.slice(0,10)} → 校准稿 {adjustment.hash.slice(0,10)} · {adjustment.guarded ? "核对注入异常 " + adjustment.guarded.length + " 项" : "补齐 " + adjustment.mock + " 一次响应"}</p>
        <small>{adjustment.suite} · {adjustment.method}</small>
        {adjustment.check && <p>原版断言失败 {score(adjustment.check.original,"assertion")} · 草稿通过 {score(adjustment.check.tests)} · 公开用例通过 {score(adjustment.check.published)}</p>}
        {adjustment.check?.issues.map(code=><p key={code}>{labels[code]??code}</p>)}
        {adjustment.diff && <details><summary>校准稿相对业务基线的完整差异</summary><pre>{adjustment.diff}</pre></details>}
      </>}
    </div>}
    {data?.business && <div className="native-caller">
      <strong>单独核验业务源码</strong> <Status check={data.business}/>
      {diagnostic && <p>公开 {score(diagnostic.published)} · 独立 {score(diagnostic.independent)} · 回归通过 {diagnostic.regression ?? "未执行"} 项</p>}
      {diagnostic?.issues.map(code=><p key={code}>{labels[code]??code}</p>)}
      <small>排除生成测试后的诊断结果，仅用于定位阻断原因，不能授予交付资格。</small>
    </div>}
    {data?.physical && <div className="native-caller">
      <strong>隔离复建通过 · {data.physical.tests} 项测试</strong>
      <p title={data.physical.treeHash}>源码树 {data.physical.treeHash.slice(0,12)} · 双端 RN 内置包已核验</p>
      <small>尚未验证设备运行、实际服务端响应和 QA 验收。</small>
    </div>}
    {data?.outcome?.correction && <p>修复归因 · {labels[data.outcome.correction]}</p>}
    {data && <div>草稿独立检查 <Status check={data.independent}/>
      {checks && <>　通过 {score(checks.independent)} · 回归保持 {checks.regression ?? "未执行"} 项
        {checks.issues.length > 0 && <p>{checks.issues.map(code=>labels[code]??code).join(" · ")}</p>}
        {checks.callers?.map(r => <div key={r.suite + r.method} className="native-caller">
          <span className={"badge " + (["fixed", "preserved"].includes(r.outcome) ? "badge-green" : "badge-amber")}>
            {labels[r.outcome]}</span><span>{r.method}<small>{r.suite}</small></span></div>)}</>}
    </div>}
    {canRun && job && (job.error || ["blocked", "inconclusive"].includes(data?.outcome?.status ?? "")) &&
      <details><summary>研发接管</summary><p>保留现有草稿与任务记录。核对差异和缺证项后，可在驾驶舱修订需求或恢复已封存的验证任务。</p>
        <code>{job.jobId}</code></details>}
  </section>;
}

function Promotion({ report, req, onRefresh }: { report: Report; req: RequirementView; onRefresh: () => Promise<void> }) {
  const p = report.promotion!, proof = p.proof;
  const { busy, run, notice } = useOperation();
  const [requestId] = useState(() => crypto.randomUUID());
  const submit = (op: "approve" | "rebuild", token?: string) => run(op, async () => {
    const headers: Record<string,string> = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch("/api/jobs/" + report.jobId + "/" + op, {
      method: "POST", redirect: "error", headers, body: JSON.stringify({
        revision: report.revision, draft: report.outcome!.hash,
        ...(op === "approve" ? { receiptHash: p.receiptHash, requestId } : {}),
      }),
    });
    if (!response.ok) throw Error((await response.json()).error);
    await onRefresh();
  });
  if (report.stale && !p.approval) return null;
  return <div className="native-promotion">
    <div className="native-head"><strong>正式候选</strong>
      {["available","expired","failed"].includes(p.phase) &&
        <button className="btn btn-sm" disabled={!!busy} onClick={() => void submit("rebuild")}>申请独立复建</button>}
      {p.approval && <a href={`/api/requirements/${req.reqId}/history/${p.approval.candidateId}/manifest`}
        target="_blank" rel="noreferrer">查看候选清单与签名 ↗</a>}
    </div>
    {notice}
    {p.phase === "failed" && <p role="alert">复建失败，请核对验证器日志与工程基线。</p>}
    {p.phase === "expired" && <p>回执或任务已过期，需重新复建。</p>}
    {["queued","running"].includes(p.phase) && <p>{p.phase === "queued" ? "等待独立验证器领取" : "正在隔离工作区复建双端内置包"} · {p.attemptId}</p>}
    {proof && <>
      <div className="native-spec"><span>双重复建一致</span><span>Ed25519 验签通过</span>
        <span>Jest {proof.results.regression + proof.results.tests} 项</span><span>资源 {proof.resourceCount} 项</span></div>
      <details><summary>回执 {p.receiptHash!.slice(0,12)} · 最终树 {proof.treeHash.slice(0,12)}</summary>
        <code>轮次 {p.attemptId}<br/>验证密钥 {p.keyId}<br/>回执 {p.receiptHash}<br/>最终树 {proof.treeHash}<br/>
          RN 指纹 {proof.fingerprint}<br/>iOS {proof.ios.sha256}<br/>Android {proof.android.sha256}</code>
      </details>
    </>}
    {p.phase === "verified" && !report.stale && <form onSubmit={e => {
      e.preventDefault();
      const token = String(new FormData(e.currentTarget).get("credential"));
      e.currentTarget.reset();
      void submit("approve", token);
    }}>
      <label><input type="checkbox" required/> 已复核本版差异和签名回执，仅批准创建代码候选</label>
      <input required type="password" className="input" name="credential" autoComplete="off" aria-label="研发审批凭证" placeholder="研发审批凭证"/>
      <button className="btn btn-sm" disabled={!!busy}>批准创建正式候选</button>
    </form>}
    {p.approval && <div><p>{p.approval.reviewer} 已批准 · {p.approval.candidateId}</p>
      <code>清单 {p.approval.manifestHash}</code></div>}
    <p>本回执覆盖 RN 代码和双端内置包。安装、启动及业务验收单独记录。</p>
  </div>;
}

function PlatformPanel({ req, canRun, onRefresh }: { req: RequirementView; canRun: boolean; onRefresh: () => Promise<void> }) {
  const { busy, run, notice } = useOperation();
  const rc = req.candidate!, state = rc.platformReview, round = state?.round;
  const [replace, setReplace] = useState(false);
  const endpoint = "/api/requirements/" + req.reqId + "/platform-";
  const device = state?.device;
  const deviceEndpoint = "/api/requirements/"+req.reqId+"/device-";
  const [retryDevice,setRetryDevice] = useState(false);
  const submitDevice = (review: boolean) => run("device",async () => {
    const res = await fetch(deviceEndpoint+(review?"review":"round"),{method:"POST",redirect:"error",
      headers:{"Content-Type":"application/json"},body:JSON.stringify({
        revision:req.revision,candidateId:rc.id,manifestHash:rc.manifestHash,attemptId:round?.attemptId,
        buildReceiptHash:state?.receiptHash,...review ? {deviceAttemptId:device?.round.deviceAttemptId} :
          {previousDeviceAttemptId:device?.round.deviceAttemptId ?? null},
      })});
    if (!res.ok) throw Error((await res.json()).error);
    setRetryDevice(false);
    await onRefresh();
  });
  const submit = (op: "round" | "review") => run(op, async () => {
    const response = await fetch(endpoint + op, {
      method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: req.revision, candidateId: rc.id, manifestHash: rc.manifestHash,
        ...(op === "review" ? { attemptId: round?.attemptId } : { previousAttemptId: round?.attemptId ?? null }) }),
    });
    if (!response.ok) throw Error((await response.json()).error);
    setReplace(false);
    await onRefresh();
  });
  const enabled = canRun && !req.nativeRepair && req.native?.platformEnabled && req.readiness.codeVerified;
  const ready = rc.checks.filter(c => c.qaReady).length;
  const packages = rc.checks.filter(c => c.packageVerified).length;
  return <section className="native-promotion platform-round" aria-label="端侧验收">
    <div className="native-head"><strong>端侧验收 · {ready}/{req.platforms.length} 端可提测</strong>
      <span className={"badge " + (req.readiness.readyForQa ? "badge-green" : "badge-amber")}>
        {req.readiness.readyForQa ? "可提测" : "暂不可提测"}</span>
    </div>
    <p>{!req.readiness.codeVerified ? req.detail : state?.problem ?? (!req.native?.platformEnabled ?
      "需配置本模块的应用身份、渠道与独立 CI 公钥。" : round ?
      (state?.receiptHash ? <>已核验独立 CI 签名，{packages}/{round.tasks.length} 个安装包通过核验。
        {packages === round.tasks.length && ready < packages &&
          "仍需验证真机安装、启动和实际加载的内置包，暂不开放提测下载。"}</> : "等待独立构建回执。") :
      "登记双端构建任务并冻结候选和目标。此操作不会执行构建或访问设备。")}</p>
    {notice}
    {round && <>
      <div className="native-spec"><span>轮次 {round.attemptId}</span>
        <a href={endpoint + "round"} target="_blank" rel="noreferrer">查看任务与证据 ↗</a>
        {state?.receiptHash && <span title={state.receiptHash}>回执 {state.receiptHash.slice(0, 12)} · {state.runner}</span>}
      </div>
      <div className="native-turns">{round.tasks.map(t => {
        const c = rc.checks.find(x => x.platform === t.platform);
        const evidence = device?.evidence?.find(x => x.platform === t.platform);
        const runtime = evidence?.observation;
        return <article key={t.buildTaskId}>
          <div className="native-head"><strong>{t.platform === "ios" ? "iOS · IPA" : "Android · APK"}</strong>
            <small>{c?.packageVerified ? "包已核验" : "待核验包"} · {c?.smokePassed ? "冒烟通过" : c?.status === "FAILED" ? "冒烟失败" : "待验证冒烟"}</small></div>
          <code>{t.appId} · {t.channel}</code>
          <small title={t.buildTaskId}>任务 {t.buildTaskId.slice(6, 18)} · 内置包 {t.embedded?.sha256.slice(0, 12)}</small>
          {c?.packageVerified && c.artifactSha256 && <small title={c.artifactSha256}>
            构建号 {c.buildId}{c.size ? " · " + (c.size / 1048576).toFixed(1) + " MiB" : ""} · SHA-256 {c.artifactSha256.slice(0,12)}
          </small>}
          {runtime?.outcome === "observed" && <>
            <small>系统 {runtime.osVersion} · {runtime.foreground ? "前台" : "未在前台"} ·
              进程 {runtime.launchPid} → {runtime.finalPid} · {new Date(runtime.observedAt).toLocaleString()}</small>
            <small title={runtime.loadedBundleSha256}>运行时 RN {runtime.loadedBundleSha256.slice(0, 12)} ·
              {runtime.source === "android-hermes-file" ? "Hermes 文件映射" : "RCTHost 本地文件"}</small>
            {evidence?.junit && <small title={evidence.junit}>冒烟报告 {evidence.junit.slice(0, 12)}</small>}
          </>}
          {runtime?.outcome === "blocked" && <small>观测中断于 {new Date(runtime.endedAt).toLocaleString()}</small>}
          {(c?.blockers ?? []).map(b => <div key={b}>{b}</div>)}
        </article>;
      })}</div>
    </>}
    {round && state?.runner==="reference-local-build-v1" && state.receiptHash && packages===2 && !replace &&
      <section className="device-evidence" aria-label="设备验证">
        <div className="native-head">
          <strong>设备验证 · {device ? device.round.execution.mode==="preflight" ? "仅预检" :
            device.receiptHash ? "已签收运行回执" : "待真机执行" : "未登记"}</strong>
          {device && <a href={deviceEndpoint+"round"} target="_blank" rel="noreferrer">查看设备任务 ↗</a>}
        </div>
        {device && <small>设备轮次 {device.round.deviceAttemptId}
          {device.receiptHash && " · 回执 "+device.receiptHash.slice(0,12)}</small>}
        <p>{device?.problem ?? (device?.round.execution.mode==="preflight" ?
          "仅绑定已核验的 APK 和 IPA。未访问设备，本轮不能签收真机证据。" :
          device?.receiptHash ? req.detail : "登记只冻结任务。安装、启动和运行观测需由独立执行器另行授权。")}</p>
        {enabled && <div className="native-head">
          {device && !retryDevice && <>
            {device.round.execution.mode==="physical" && !device.receiptHash && !device.problem &&
              <button className="btn btn-sm" disabled={!!busy} onClick={()=>void submitDevice(true)}>核验设备回执</button>}
            <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={()=>setRetryDevice(true)}>新建设备轮次</button>
          </>}
          {retryDevice && <><span>新轮次保留原安装包，撤销已有设备提测资格。</span>
            <button className="btn btn-secondary btn-sm" onClick={()=>setRetryDevice(false)}>取消</button></>}
          {(!device || retryDevice) && <button className="btn btn-sm" disabled={!!busy} onClick={()=>void submitDevice(false)}>
            {req.native?.deviceMode==="physical"?"登记真机任务":"登记无设备预检"}</button>}
        </div>}
      </section>}
    {enabled && !retryDevice && <div className="native-head">
      {round && !state?.receiptHash && !state?.problem && !replace &&
        <button className="btn btn-sm" disabled={!!busy} onClick={() => void submit("review")}>核验本轮回执</button>}
      {round && !replace && <button className="btn btn-secondary btn-sm" disabled={!!busy}
        onClick={() => setReplace(true)}>新开轮次</button>}
      {replace && <><span>本轮将归档。新轮次需重新提交双端证据。</span>
        <button className="btn btn-secondary btn-sm" onClick={() => setReplace(false)}>取消</button></>}
      {(!round || replace) && <button className="btn btn-sm" disabled={!!busy}
        onClick={() => void submit("round")}>{round ? "确认新开轮次" : "登记端侧验收轮次"}</button>}
    </div>}
  </section>;
}
