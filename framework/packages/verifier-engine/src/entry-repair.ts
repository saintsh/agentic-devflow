import {
  AuditDecisionSchema, ChangeAttemptSchema, type ChangeAttempt, type ChangePlan,
  type ReplayReport, type ChangeProposal, type Promotion,
} from "@client-agent-os/core-types";
import { checkDiscoveredProof } from "./requirement-entry.js";
import { checkAdapterProof } from "./page-adapter.js";
import { checkProbes } from "./entry-cases.js";
import { evidenceHistory } from "./entry-learning.js";
import { digest, unique } from "./manifest.js";

export type RepairFeedback = { previous: string; failing: string[]; review?: ChangeAttempt["review"]; counterexample?: Promotion["sample"] };
type Candidate = Pick<ChangeProposal, "candidateSha256" | "replacement" | "generation">;
interface RepairOptions {
  negativeControl?: boolean;
  generate: (feedback?: RepairFeedback) => Promise<Candidate>;
  preview: (candidate: Candidate) => { tests: ReplayReport; regression?: ReplayReport };
  audit: (candidate: Candidate) => Promise<{ decision: unknown; usage: ChangeProposal["generation"] }>;
  promote?: (candidate: Candidate, review: NonNullable<ChangeAttempt["review"]>) => Promise<{ promotion: Promotion; plan: ChangePlan }>;
  check: () => void;
  plan: ChangePlan;
  baseline: ReplayReport;
}

function validateTests(plan: ChangePlan, baseline: ReplayReport, { tests, regression }: Pick<ChangeAttempt, "tests" | "regression">) {
  const keys = (report: ReplayReport) => report.tests.map(t => t.suite + "#" + t.method).sort();
  const expected = plan.probes.map(p => plan.test + "#" + p.method).sort();
  if (digest(expected) !== digest(keys(tests)) || (regression && digest(keys(regression)) !== digest(keys(baseline))))
    throw Error("修复不能改变入口或回归方法集合");
  const rows = [...tests.tests, ...(regression?.tests ?? [])];
  for (const t of rows) {
    if ((t.status === "failed") !== !!t.matcher) throw Error("需要明确的断言结果");
  }
  if (tests.tests.every(t => t.status === "passed") && !regression) throw Error("缺少修复后的工程回归");
  return rows.filter(t => t.status === "failed").map(t => t.suite + "#" + t.method);
}

// Reconstruct the outcome from the signed reports, including all rejected candidates.
export function checkAttempts(p: ChangeProposal, test?: Buffer) {
  if (!p.plan.entry && !p.attempts && !p.baselineReview) return;
  if (!p.plan.entry || !p.attempts?.length) throw Error("缺少入口预检或修复记录");
  checkAdapterProof(p.plan, p.baseSha256);
  checkDiscoveredProof(p.plan, p.baseSha256);
  const history = evidenceHistory(p.plan, test);
  if (!!p.baselineReview !== !!p.plan.entry.learning?.reviewBaseline) throw Error("基线预审记录和策略不一致");
  if (p.baselineReview) {
    const { red, review, promotion } = p.baselineReview;
    checkProbes(history.current(), red, "red");
    history.advance(p.baseSha256, review, promotion, true);
  }
  unique(p.attempts.map(a => a.candidateSha256), "候选");
  for (const attempt of p.attempts) {
    const failures = validateTests(history.current(), p.baseline, attempt);
    history.advance(attempt.candidateSha256, attempt.review, attempt.promotion);
    if (attempt.negativeControl && (attempt !== p.attempts[0] || !attempt.promotion ||
        attempt.review?.decision.verdict !== "changes_requested"))
      throw Error("对照候选必须在首次预审被退回并复现，不能交付");
    const last = attempt === p.attempts.at(-1);
    if (failures.length ? !!attempt.review : !attempt.review ||
        attempt.review.decision.verdict !== (last ? "pass" : "changes_requested"))
      throw Error("预检、退回与审查记录不一致");
    if (last && (failures.length || attempt.candidateSha256 !== p.candidateSha256 ||
        digest(attempt.generation) !== digest(p.generation))) throw Error("最后一次预检与交付候选不符");
  }
  history.finish();
}

// No candidate is written to the working tree here. Infrastructure errors propagate without retry.
export async function repairEntryChange(options: RepairOptions) {
  const attempts: ChangeAttempt[] = [];
  let feedback: RepairFeedback | undefined;
  let plan = options.plan;
  for (let n = 0; n < 3; n++) {
    options.check();
    const candidate = await options.generate(feedback);
    options.check();
    if (attempts.some(a => a.candidateSha256 === candidate.candidateSha256))
      throw Error("重复生成已退回的候选，停止修复");
    const preview = options.preview(candidate);
    options.check();
    const failing = validateTests(plan, options.baseline, preview);
    let review: ChangeAttempt["review"];
    if (!failing.length) {
      const response = await options.audit(candidate);
      options.check();
      review = { usage: response.usage, decision: AuditDecisionSchema.parse(response.decision) };
    }
    const negativeControl = n === 0 && options.negativeControl ? true : undefined;
    if (negativeControl && (!plan.entry?.learning || review?.decision.verdict !== "changes_requested"))
      throw Error("对照候选未通过初始测试或预审未能检出，停止且禁止写入");
    const { generation, candidateSha256, replacement } = candidate;
    let promotion: Promotion | undefined;
    if (plan.entry?.learning && review?.decision.verdict === "changes_requested" && n < 2) {
      if (!options.promote) throw Error("缺少审查反例生成器");
      ({ promotion, plan } = await options.promote(candidate, review));
      options.check();
      failing.push(...promotion.replay.tests.filter(t => t.status === "failed").map(t => t.suite + "#" + t.method));
    }
    attempts.push(ChangeAttemptSchema.parse({ candidateSha256, generation, ...preview, review, promotion, negativeControl }));
    if (review?.decision.verdict === "pass") return { ...candidate, attempts };
    feedback = { previous: replacement, failing: failing.slice(0, 20), review, counterexample: promotion?.sample };
  }
  throw Error("三次候选仍未通过，保留原始源码，需人工复核 · " +
    (feedback?.review?.decision.summary ?? feedback?.failing.join(", ")));
}
