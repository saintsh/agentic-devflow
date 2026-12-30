import { formatSuite, renderEntrySuite } from "./entry-cases.js";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  AutoEntryMissionSchema, type AutoEntryMission, ChangePlanSchema, EntryMissionSchema, EntrySamplesSchema, priorChanges,
  type EntryTrace, type EntryMission, type ChangeReview, type ChangePlan, type PreviousChange,
} from "@client-agent-os/core-types";
import { digest, sha256 } from "./manifest.js";
import { git, regularFile } from "./project-snapshot.js";
import { traceEntryRoutes } from "./entry-trace.js";
import { preparePage, type AdapterModels } from "./page-adapter.js";
import { checkChangeWorkspace } from "./project-change.js";

type Input = Pick<EntryMission, "title" | "scenario" | "contract"> & { trace: EntryTrace; original?: string };
export type GenerateSamples = (input: Input) => Promise<{ json: unknown; usage: ChangeReview["proposal"]["generation"] }>;

// Only a successfully reviewed predecessor can account for pre-existing modified files.
export function checkStart(repo: string, m: AutoEntryMission, prior?: ChangeReview): PreviousChange | undefined {
  if (git(repo, "rev-parse", "HEAD").toString().trim() !== m.head ||
      git(repo, "rev-parse", "--show-toplevel").toString().trim() !== repo)
    throw Error("业务工程版本不符");
  if (!prior) {
    if (git(repo, "status", "--porcelain=v1", "--untracked-files=all").length)
      throw Error("存在未归属的改动，请核对基线");
    return;
  }
  const { proposal: p, receipt } = prior;
  if (!prior.audit || !prior.result.passed || p.plan.appDir !== m.appDir ||
      p.plan.head !== m.head || p.plan.project !== m.project) throw Error("前序变更未通过或工程不符");
  checkChangeWorkspace(repo, prior);
  const sources = [p.plan.source, ...(p.plan.caller ? [p.plan.caller.source] : [])];
  const ancestors = priorChanges(p.plan.entry?.previous);
  if (sources.includes(m.source) || ancestors.some(r => r.sources.some(s => s.path === m.source))) throw Error("不能覆盖前序变更的源码");
  return {
    ...(ancestors.length && { ancestors }),
    run: p.id, receiptSha256: digest(receipt), fingerprint: receipt.fingerprint,
    sources: sources.map(path => ({ path, sha256: sha256(regularFile(join(repo, m.appDir), path, 512 * 1024)) })),
    test: { path: p.plan.test, sha256: p.plan.testSha256 },
    ios: receipt.ios.sha256, android: receipt.android.sha256,
  };
}

export async function prepareEntryChange(options: {
  repoRoot: string; mission: unknown; generate: GenerateSamples; prior?: ChangeReview;
} & ({ harness: Buffer; adapter?: never } | { harness?: never; adapter: AdapterModels })) {
  const input = options.adapter
    ? { mission: AutoEntryMissionSchema.parse(options.mission), adapter: options.adapter }
    : { mission: EntryMissionSchema.parse(options.mission), harness: options.harness };
  const m = input.mission;
  if (m.appDir !== "apps/reference" || m.testRoot !== "RN" || !m.test.startsWith("RN/") || !m.test.includes("/__tests__/") ||
      !/\.test\.[jt]sx?$/.test(m.test) || !m.source.startsWith("RN/") || !m.source.endsWith(".ts"))
    throw Error("入口适配器、业务或测试路径无效");
  const repo = realpathSync(options.repoRoot);
  const app = join(repo, m.appDir);
  const path = join(app, m.test);
  const check = () => {
    if (realpathSync(dirname(path)) !== dirname(path) || existsSync(path)) throw Error("测试目录不安全或目标文件已存在");
    return checkStart(repo, m, options.prior);
  };
  const previous = check();
  const stable = () => {
    if (digest(check() ?? null) !== digest(previous ?? null)) throw Error("用例生成期间基线变化");
  };
  const suites = [...new Set([...m.suites, ...priorChanges(previous).map(r => r.test.path)])];
  const freeze = ({ plan, test }: { plan: ChangePlan; test: Buffer }) => {
    stable();
    writeFileSync(path, test, { flag: "wx" });
    return plan;
  };
  if (input.adapter) {
    if (options.harness) throw Error("自动适配与已有适配器不能同时启用");
    return freeze(await preparePage(repo, { ...m, suites }, previous, options.generate, input.adapter, stable));
  }
  const { harnessSha256, contract, preserve, learning, binding, ...fields } = input.mission;
  if (sha256(input.harness) !== harnessSha256 || input.harness.length > 20 * 1024) throw Error("入口适配器摘要或大小无效");
  const trace = traceEntryRoutes(repo, m, binding);
  const { json, usage } = await options.generate({ title: m.title, scenario: m.scenario, contract, trace });
  let rows = json;
  if (preserve) {
    if (!json || typeof json !== "object" || Object.keys(json).length !== 1 ||
        !("samples" in json) || !Array.isArray(json.samples) || !json.samples.length) throw Error("缺少补充用例");
    rows = { samples: [...preserve, ...json.samples] };
  }
  const { probes, code, samplesSha256 } = renderEntrySuite(input.harness.toString(), trace, rows);
  const test = formatSuite(app, m.test, code);
  const plan: ChangePlan = ChangePlanSchema.parse({
    ...fields, probes, testSha256: sha256(test), suites,
    entry: { trace, harnessSha256, samplesSha256, generation: usage, previous, binding,
      learning: learning && { ...learning, samples: EntrySamplesSchema.parse(rows).samples,
        bytes: test.length, testSha256: sha256(test) } },
  });
  return freeze({ plan, test });
}
