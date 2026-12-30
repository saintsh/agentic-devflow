import type { Task, TaskQueue } from "@client-agent-os/durable-engine";
import type { RuntimeDecision } from "./target-acceptance.js";
import type { DeliveryProgress } from "./enterprise-client.js";

type Check = { status: string; issues?: string[]; semanticChecks?: string[] };
type Meter = { usage?: { input: number | null; cached: number | null; output: number | null }; elapsedMs?: number };
const valid = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

// Only project evidence states and validated counts. Never return a generated file,
// runner output, credential, or the contents of independent acceptance tests.
export function deliveryProgress(tasks: Pick<TaskQueue, "nativeRead">, j: Task): DeliveryProgress {
  const read = <T>(k: string) => tasks.nativeRead<T>(j.jobId, k);
  const turn = read<Meter>("turn-1");
  const raw = turn?.usage;
  const usage =
    raw &&
    valid(raw.input) &&
    valid(raw.output) &&
    valid(raw.cached) &&
    raw.cached <= raw.input &&
    Number.isSafeInteger(raw.input + raw.output) &&
    j.calls === 1
      ? { input: raw.input, cached: raw.cached, output: raw.output, total: raw.input + raw.output }
      : null;
  const calibrated = !!read("calibration");
  const pub = read<{ check: Check }>(calibrated ? "calibrated-public" : "public-1")?.check;
  const blind = read<Check>("independent");
  const runtime = read<RuntimeDecision>("runtime");
  const parent = read<{ receipt: string }>("runtime-parent");
  const origin = read<RuntimeDecision>("origin-target");
  const proof = read<{ rebuildMs?: number; phases?: { bundleQueueMs?: number; bundleMs?: number } }>("physical");
  const failed = !["queued", "running", "cancelling", "completed"].includes(j.status);
  const stage =
    !turn && parent && !j.calls
      ? "target"
      : !turn
      ? j.calls
        ? "generation"
        : "queue"
      : pub?.status !== "pass"
      ? "public"
      : j.body?.target && runtime?.status !== "pass"
      ? "target"
      : blind?.status !== "pass"
      ? "independent"
      : !proof
      ? "rebuild"
      : "receipt";
  let reason: string | null = null;
  const outcome = read<{ status: string }>("outcome");
  if (failed || (outcome && outcome.status !== "review")) {
    const issues = pub?.issues ?? [];
    const hints = pub?.semanticChecks ?? [];
    reason =
      j.error === "复建用例身份不完整"
        ? "复建测试与登记清单不一致，请核对参数化用例、样本和堆栈路径。"
        : stage === "queue"
        ? "派发前置条件未满足，请核对需求、授权与基线。"
        : stage === "generation"
        ? "未取得有效生成稿，请核对执行器与调用回执。"
        : stage === "target"
        ? runtime?.status === "incompatible"
          ? "Node 已通过，工程内的 React Native 实现未通过。交接已阻断，请复验原稿。"
          : runtime?.status === "blocked"
          ? "目标环境验收未通过，交接已阻断。"
          : "目标环境证据不足，请核对工程依赖、用例清单和复验结果。"
        : stage === "independent"
        ? "独立验收未通过，请研发核对需求边界与回归行为。"
        : stage === "rebuild"
        ? "工程复建未通过，请核对源码基线、测试、类型及双端内置包。"
        : stage === "receipt"
        ? "交付证据不完整，请核对候选和回执。"
        : hints.some((x) => x.includes(":check-fixture-priority:"))
        ? "新断言在原版和候选均失败，期望与同一测试辅助函数下已有规则有差异。请核对默认值和取值优先级。"
        : hints.some((x) => x.includes(":check-sync-throw:"))
        ? "旧实现同步抛错，请核对异常断言。"
        : hints.some((x) => x.endsWith(":test-call-shape"))
        ? "生成测试的回调调用方式与声明不符。"
        : issues.includes("candidate-regression")
        ? "候选触发既有回归断言，请核对新旧业务规则。"
        : issues.includes("original-missing")
        ? "原版未取得可核实的断言证据，请核对错误来源和测试约束。"
        : issues.includes("jest-setup")
        ? "生成测试的模拟或计时器用法超出当前允许范围。"
        : issues.includes("static")
        ? "生成测试或业务代码未通过静态检查。"
        : issues.some((x) => x.endsWith("-runtime"))
        ? "公开测试运行异常，请核对测试准备条件。"
        : "公开验收缺少有效证据或断言未通过，请核对原版与候选行为。";
  }
  return {
    stage,
    reason,
    calibrated,
    ...(j.body?.target ? { targetRequired: true } : {}),
    ...(parent ? { parentReceipt: parent.receipt, originBlocked: origin?.status === "incompatible" } : {}),
    ...(runtime
      ? {
          runtime: {
            status: runtime.status,
            rn: runtime.environment.rn,
            fingerprint: runtime.environment.fingerprint,
            tests: runtime.tests,
            elapsedMs: runtime.elapsedMs,
          },
        }
      : {}),
    ...(valid(proof?.phases?.bundleQueueMs) && valid(proof.phases.bundleMs)
      ? { bundleQueueMs: proof.phases.bundleQueueMs, bundleMs: proof.phases.bundleMs }
      : {}),
    createdAt: j.createdAt,
    finishedAt: j.finishedAt ?? null,
    agentMs: valid(turn?.elapsedMs) ? turn.elapsedMs : null,
    rebuildMs: valid(proof?.rebuildMs) ? proof.rebuildMs : null,
    usage,
  };
}
