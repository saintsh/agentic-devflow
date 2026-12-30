import { holdEvent, recordFinding } from "./delivery-quality.js";
import { DatabaseSync } from "node:sqlite";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { NativeFlow } from "@client-agent-os/core-types";
import type { PublicCorrection } from "@client-agent-os/cli-drivers";
import { DeliveryError, publicTask, type Task, type TaskQueue } from "@client-agent-os/durable-engine";
import { digest, sha256 } from "@client-agent-os/verifier-engine";
import {
  imageSuite,
  provenReuse,
  type ReuseProof,
  methodKey,
  checkFlowProbe,
  flowPatch,
  targetRuntime,
  type FlowReport,
  type TargetRuntime,
} from "@client-agent-os/verifier-engine/native";
import { checkFlowPlan, flowPolicy, independentPasses, publicPasses, readFlow, type Turn } from "./native-flow.js";
import { readReplayFile } from "./quality-replay.js";

export type RuntimeParent = { receipt: string; patch: string; turn: Turn; directory: string };
export type RuntimeDecision = {
  reuse?: ReuseProof;
  environment: TargetRuntime;
  draft: string;
  patch: string;
  status: "pass" | "incompatible" | "inconclusive" | "blocked";
  tests: number;
  proof: string;
  issues: string[];
  urlDifferences?: FlowReport["urlDifferences"];
  failed: { name: string; kind: string }[];
  elapsedMs: number;
};
function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new DeliveryError("运行环境复验的原回执、范围或调用记录不一致", 409);
}

// Only the local host can select an old receipt. No file, test, prompt or
// reported failure supplied by a browser can acquire repair authority.
export function loadRuntimeParent(path: string, p: NativeFlow): RuntimeParent {
  const entry = readReplayFile(path) as { directory: string; receipt: string };
  const { receipt, patch, turn, directory } = readBoundCandidate(entry, p);
  return {receipt, patch, turn, directory};
}

// Local readers share the same job, ordered step, public and physical receipt checks.
export function readBoundCandidate(entry: {directory:string; receipt:string}, p:NativeFlow) {
  const directory = realpathSync(entry.directory);
  requireValid(
    directory === entry.directory && !directory.startsWith(p.repo + "/") && /^[a-f0-9]{64}$/.test(entry.receipt)
  );
  const old = readFlow(join(directory, "profile.json"));
  const scope = ({ governance, ...rest }: NativeFlow) => digest(rest);
  requireValid(old.governance && p.governance && scope(old) === scope(p) && p.observations === "jest-read-v7");
  const file = join(directory, "workbench.sqlite");
  requireValid(realpathSync(file) === file);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("BEGIN");
    const rows = db
      .prepare("SELECT job,evidence FROM native_delivery_receipts WHERE json_extract(evidence,'$.hash')=?")
      .all(entry.receipt);
    requireValid(rows.length === 1);
    const { hash, ...receipt } = JSON.parse(String(rows[0]!.evidence));
    requireValid(
      hash === entry.receipt &&
        digest(receipt) === hash &&
        receipt.jobId === rows[0]!.job &&
        receipt.policy === flowPolicy(old) &&
        receipt.version === "native.delivery.v1" &&
        receipt.calls === 1
    );
    const jobRow = db.prepare("SELECT data,result FROM lifecycle_jobs WHERE id=?").get(receipt.jobId);
    requireValid(jobRow);
    const job = JSON.parse(String(jobRow.data)) as Task;
    requireValid(
      digest(publicTask(job)) === receipt.jobHash &&
        job.jobId === receipt.jobId &&
        job.body.nativeSpec === receipt.policy &&
        job.action === "dev" &&
        job.status === receipt.status &&
        digest(JSON.parse(String(jobRow.result))) === receipt.resultHash
    );
    const steps = new Map<string, string>();
    const hashes = db
      .prepare("SELECT step,payload,hash FROM native_steps WHERE job=? ORDER BY rowid")
      .all(job.jobId)
      .map((r) => {
        requireValid(digest([job.key, job.jobId, r.step, r.payload]) === r.hash);
        steps.set(String(r.step), String(r.payload));
        return [r.step, r.hash];
      });
    requireValid(
      digest(hashes) === receipt.steps &&
        !steps.has("turn-2") &&
        !steps.has("calibration") &&
        !steps.has("runtime-parent")
    );
    const read = <T>(key: string): T => JSON.parse(steps.get(key) ?? "null");
    const turn = read<Turn>("turn-1"),
      pub = read<FlowReport>("public-1"),
      plan = read<FlowReport>("baseline");
    const outcome = read<{ status: string; hash: string }>("outcome");
    requireValid(
      turn &&
        outcome?.hash === turn.hash &&
        turn.hash === digest([job.key, 1, null, turn.proposal]) &&
        checkFlowPlan(old, plan) &&
        publicPasses(old, pub)
    );
    const patch = flowPatch(p, turn.proposal);
    requireValid(patch.diff === pub.diff);
    const id = sha256(patch.diff);
    if (outcome.status === "review") {
      const physical = read<{ draft: string; patch: string; tests: number }>("physical");
      requireValid(
        job.status === "completed" &&
          physical?.draft === turn.hash &&
          physical.patch === id &&
          physical.tests > 0 &&
          independentPasses(old, plan.baseline!, read("independent"))
      );
    } else {
      const result = read<RuntimeDecision>("runtime");
      requireValid(
        outcome.status === "blocked" &&
          result?.status === "incompatible" &&
          result.draft === turn.hash &&
          result.patch === id
      );
    }
    return {
      receipt: entry.receipt, patch: id, turn, directory, review: outcome.status === "review",
      baseline: plan.baseline!, added: pub.check.tests!, runtime:read<RuntimeDecision>("runtime")
    };
  } finally {
    db.close();
  }
}

type Rows = NonNullable<FlowReport["baseline"]>;
export function assessRuntime(
  p: NativeFlow,
  turn: Turn,
  pub: FlowReport,
  baseline: Rows,
  report: FlowReport,
  elapsedMs: number
): RuntimeDecision {
  const check = report.check,
    actual = check.tests ?? [],
    added = pub.check.tests ?? [];
  const environment = targetRuntime(p.repo);
  const result: RuntimeDecision = {
    environment,
    draft: turn.hash,
    patch: sha256(pub.diff!),
    status: "inconclusive",
    tests: actual.length,
    proof: digest(report),
    issues: check.issues,
    failed: [],
    elapsedMs,
  };
  const expected = [...baseline, ...added].map(methodKey);
  if (
    !report.target ||
    digest(report.target) !== digest(environment) ||
    report.head !== p.head ||
    report.tree !== p.tree ||
    !report.diff ||
    report.diff !== pub.diff ||
    !publicPasses(p, pub) ||
    new Set(expected).size !== expected.length ||
    digest(expected.sort()) !== digest(actual.map(methodKey).sort())
  )
    return result;
  const visible = new Set(added.filter((t) => !p.units.some((u) => u.shared) || t.suite !== imageSuite).map(methodKey));
  const failed = actual.filter((t) => t.kind !== "pass");
  // Never feed independent cases, original regressions or runner error text
  // back to the generator. Only its own uniquely identified new cases qualify.
  if (failed.length) {
    if (
      check.issues.length === 1 &&
      (check.issues[0] === "target-complete" || check.issues[0] === "target-runtime") &&
      failed.every((t) => visible.has(methodKey(t)) && (t.kind === "assertion" || t.kind === "runtime"))
    ) {
      result.status = "incompatible";
      if(report.urlDifferences?.length && turn.proposal.files.some(file=>/\bURL\b/.test(file.source)))
        result.urlDifferences=report.urlDifferences;
      result.failed = failed.map((t) => ({ name: t.method.slice(0, 160), kind: t.kind }));
    }
    return result;
  }
  if (check.status === "blocked") return { ...result, status: "blocked" };
  if (
    !independentPasses(p, baseline, check) ||
    checkFlowProbe(p.published, check.published ?? [], "candidate") !== "pass"
  )
    return result;
  if (!provenReuse(p, report.reuse)) return result;
  return { ...result, status: "pass", ...(report.reuse ? { reuse: report.reuse } : {}) };
}

export function repairFeedback(first: RuntimeDecision, repeat: RuntimeDecision): PublicCorrection {
  const same = (r: RuntimeDecision) => digest([r.status, r.environment, r.draft, r.patch, r.tests, r.failed, r.issues, r.urlDifferences ?? []]);
  requireValid(first.status === "incompatible" && first.failed.length > 0 && same(first) === same(repeat));
  return {
    locked: true,
    issues: [
      ...(first.urlDifferences?.length ? ["The installed RN and Node URL.pathname or URL.search differ on fixed controls. Check dot segments, encoded segments, empty query and fragment boundaries where applicable."] : []),
      "Node passed. Repeated failures with the installed React Native " +
        first.environment.rn +
        " implementations of URL, URLSearchParams and FormData. Check platform-specific API behavior. Keep the product contract and all tests unchanged.",
    ],
    cases: first.failed.map((v) => v.name),
  };
}



export function runtimeHeld(tasks: Pick<TaskQueue, "events">, job: Task, receipt: string) {
  return tasks
    .events(0, job.reqId, -1)
    .some(
      (e) =>
        e.kind === holdEvent &&
        e.jobId === job.jobId &&
        e.revision === job.revision &&
        JSON.parse(e.detail).receipt === receipt
    );
}

// Trusted local diagnostic hook only. A late negative finding can withdraw a
// receipt, never grant approval, alter a measured result, or dispatch a job.
export function holdRuntime(tasks: TaskQueue, jobId: string, receipt: string, patch: string, evidence: string) {
  return tasks.transaction(() => {
    const job = tasks.get(jobId),
      rt = tasks.nativeRead<RuntimeDecision>(jobId, "runtime");
    requireValid(
      job.status === "completed" &&
        !!job.body.target &&
        tasks.nativeDeliveryReceipt(job)?.hash === receipt &&
        rt?.status === "pass" &&
        rt.patch === patch &&
        /^[a-f0-9]{64}$/.test(evidence)
    );
    if (runtimeHeld(tasks, job, receipt)) return false;
    tasks.as("system", () => recordFinding(tasks,job,receipt,patch,evidence,"target",
      "补充验证发现目标环境不兼容","复验原负例并保留已通过的行为"));
    return true;
  });
}
