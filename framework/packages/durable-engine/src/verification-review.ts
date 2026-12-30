import type { CandidateManifest, VerificationProfile } from "@client-agent-os/core-types";
import { digest, type VerificationResult } from "@client-agent-os/verifier-engine";
import type { DeliveryCandidate } from "./delivery.js";

export function draftPlan(manifest: CandidateManifest, rc: DeliveryCandidate, profile?: VerificationProfile) {
  const plan = structuredClone(manifest.plan);
  const gaps: string[] = [];
  const matched = rc.regression?.attemptId === rc.attemptId && !rc.codeCheckFailed ? rc.regression : undefined;
  const env = profile?.module === manifest.contract.module ? profile : undefined;
  if (plan.apiVersion === "unspecified" && env) plan.apiVersion = env.apiVersion;
  if (plan.apiVersion === "unspecified") gaps.push("接口版本");
  for (const c of manifest.cases) {
    const hit = matched?.cases.find(row => row.caseId === c.caseId && row.matched);
    if (hit && !plan.mappings.some(m => m.caseId === c.caseId)) {
      for (const { execution } of hit.methods) if (execution?.status === "passed")
        plan.mappings.push({ caseId: c.caseId, scope: "shared", method: execution.method });
    }
    for (const platform of manifest.platforms) {
      if (!plan.mappings.some(m => m.caseId === c.caseId && (m.scope === "shared" || m.scope === platform)))
        gaps.push(platform + " · " + c.caseId + " 方法映射");
    }
  }
  for (const p of manifest.platforms) {
    if (plan.targets.some(t => t.platform === p)) continue;
    const targets = env?.targets.filter(t => t.platform === p);
    if (targets?.length === 1 && targets[0]!.smokeMethod !== targets[0]!.integrationMethod) plan.targets.push(targets[0]!);
    else gaps.push(p + " · 构建目标、签名与渠道");
  }
  for (const s of manifest.visualMatrix) {
    if (plan.baselines.some(b => b.platform === s.platform && b.slotId === s.slotId)) continue;
    const options = env?.baselines.filter(b => b.platform === s.platform && b.slotId === s.slotId &&
      b.stateVariant === s.stateVariant && b.fontScale === s.fontScale && b.theme === s.theme &&
      !/^(demo|figma-demo|local-token)/i.test(b.fileKey) && (!manifest.contract.figmaUrl ||
        /^https:\/\/(?:[\w.-]+\.)?figma\.com\/(?:file|design|proto)\/([^/]+)/i.exec(manifest.contract.figmaUrl)?.[1] === b.fileKey));
    if (options?.length !== 1) gaps.push(s.platform + " · " + s.slotId + " 正式设计基线");
    else {
      const { theme, fontScale, stateVariant, ...baseline } = options[0]!;
      plan.baselines.push(baseline);
    }
  }
  const draftHash = digest([manifest.manifestHash, rc.attemptId, plan, gaps]);
  return { candidateId: rc.id, attemptId: rc.attemptId, draftHash, plan, gaps, complete: !gaps.length };
}

export interface PriorRun { manifest: CandidateManifest; result: VerificationResult }
const ref = (run: PriorRun) => ({ candidateId: run.manifest.candidateId, attemptId: run.result.attemptId });
type Slot = CandidateManifest["visualMatrix"][number];

function visual(run: PriorRun | undefined, slot: Slot) {
  const p = run?.result.platforms.find(p => p.platform === slot.platform);
  const report = run?.result.bundle?.reports.find(p => p.platform === slot.platform);
  const result = p?.visuals.find(v => v.slotId === slot.slotId);
  if (!run || !p?.qaReady || !report || !result?.actualSha256 || !result.referenceSha256) return;
  const { stateVariant, theme, fontScale, screen, locale, deviceProfile } = result;
  const env = digest([stateVariant, theme, fontScale, screen, locale, deviceProfile, report.device, report.osVersion, report.appId, report.channel]);
  return { ...ref(run), env, status: result.status, hash: result.actualSha256, baseline: result.referenceSha256,
    design: digest(run.manifest.plan.baselines.find(b => b.platform === slot.platform && b.slotId === slot.slotId)),
    buildId: report.buildId, artifact: report.artifactSha256 };
}

// Shadow selection only. Compute applicability from inputs and the previous result, then audit
// every proposed omission against the fresh full run. Never copy a result into the release gates.
export function compareRuns(current: PriorRun, previous?: PriorRun, accepted?: PriorRun) {
  const { manifest: m, result: r } = current;
  const old = previous?.manifest;
  const sameSource = old?.sourceHash === m.sourceHash;
  const compatible = sameSource && m.apiHash === old?.apiHash && m.policyHash === old?.policyHash &&
    digest(m.contract) === digest(old.contract) && previous?.result.keyFingerprint === r.keyFingerprint &&
    previous?.result.toolchain === r.toolchain && previous?.result.origin === r.origin;
  const proposed: string[] = [];
  const missed: string[] = [];
  const rerun: string[] = [];
  const select = (id: string, omit: boolean, confirmed: boolean) => {
    if (!omit) rerun.push(id);
    else {
      proposed.push(id);
      if (!confirmed) missed.push(id);
    }
  };
  const before = new Map(previous?.result.shared.map(t => [t.method, t.status]));
  const after = new Map(r.shared.map(t => [t.method, t.status]));
  const tests = [...new Set([...before.keys(), ...after.keys()])].map(method => {
    select(method, !!compatible && before.get(method) === "passed", after.get(method) === "passed" && r.jvmPassed !== false);
    return { method, before: before.get(method), after: after.get(method) };
  });
  const visuals = m.visualMatrix.map(s => {
    const prior = visual(previous, s);
    const latest = visual(current, s);
    const signedOff = visual(accepted, s);
    const target = r.bundle?.reports.find(p => p.platform === s.platform);
    const sameEnvironment = !!prior && prior.env === latest?.env;
    const existed = old?.visualMatrix.some(v => v.platform === s.platform && v.slotId === s.slotId);
    const delta = !latest ? "未覆盖" : !existed ? "新增" : !prior || !sameEnvironment ? "无法比较" :
      prior.status === "failed" && latest.status === "passed" && prior.design === latest.design ? "已修复" :
      prior.hash !== latest.hash || prior.design !== latest.design ? "变化" : "无变化";
    const historic = !latest || !signedOff || signedOff.env !== latest.env ? "无法比较" :
      signedOff.hash === latest.hash ? "与已验收画面一致" : "与已验收画面有差异";
    const oldTarget = previous?.result.bundle?.reports.find(p => p.platform === s.platform);
    select(s.platform + "/" + s.slotId, !!compatible && old?.designHash === m.designHash &&
      target?.device === oldTarget?.device && target?.osVersion === oldTarget?.osVersion &&
      target?.appId === oldTarget?.appId && target?.channel === oldTarget?.channel &&
      prior?.status === "passed" && prior.artifact === target?.artifactSha256 && prior.buildId === target?.buildId,
      delta === "无变化" && latest?.status === "passed");
    return { platform: s.platform, slotId: s.slotId, delta, historic, previous: prior, accepted: signedOff };
  });
  return { mode: "shadow" as const, previous: previous && ref(previous), proposed, rerun, missed, tests, visuals,
    reason: !old ? "首轮完整验证" : !sameSource ? "源码变化，完整复测" :
      !compatible ? "验证输入或环境变化，完整复测" : missed.length ? "发现漏选，退回完整复测" : "全量结果已校对，未复用历史结论" };
}
