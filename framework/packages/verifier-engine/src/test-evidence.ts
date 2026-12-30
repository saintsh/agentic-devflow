import { SaxesParser } from "saxes";
import type { CandidateManifest, PlatformTarget } from "@client-agent-os/core-types";
import { sha256 } from "./manifest.js";

export interface Execution {
  method: string;
  status: "passed" | "failed" | "skipped" | "error";
  reportSha256: string;
  durationMs?: number;
}

export interface CaseResult {
  caseId: string;
  version: number;
  status: "passed" | "failed" | "uncovered" | "not_run" | "blocked";
  methods: Array<{ scope: "shared" | PlatformTarget; method: string; execution?: Execution }>;
  durationMs?: number;
  reason?: string;
}

// Do not infer per-method durations or success from the suite result.
export function parseJUnit(bytes: Buffer): Execution[] {
  const reportSha256 = sha256(bytes);
  const results: Execution[] = [];
  const parser = new SaxesParser();
  let current: Execution | undefined;
  let suites = 0;
  parser.on("doctype", () => { throw new Error("不支持带 DTD 的测试报告"); });
  parser.on("opentag", ({ name, attributes: a }) => {
    if (name === "testsuite") suites++;
    if (name === "testcase") {
      if (!suites || current || !a.classname || !a.name) throw new Error("测试方法缺失或嵌套");
      const seconds = a.time?.trim() ? Number(a.time) : NaN;
      current = { method: a.classname + "#" + a.name, reportSha256, status: "passed",
        durationMs: Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : undefined };
      const status = (a.status ?? a.result ?? "").toLowerCase();
      if (["notrun", "skipped", "suppressed", "disabled", "ignored"].includes(status)) current.status = "skipped";
      else if (status && !["run", "passed", "success", "completed"].includes(status)) current.status = "error";
    }
    if (!current) return;
    if (name === "skipped" && current.status === "passed") current.status = "skipped";
    if (name === "error") current.status = "error";
    if (name === "failure") current.status = /Assertion(Error|FailedError)/.test(a.type ?? "") ? "failed" : "error";
  });
  parser.on("closetag", ({ name }) => {
    if (name === "testsuite") suites--;
    if (name === "testcase" && current) {
      results.push(current);
      current = undefined;
    }
  });
  parser.write(bytes.toString("utf8")).close();
  if (!results.length) throw new Error("没有实际执行的测试方法");
  return results;
}

export function caseResults(manifest: CandidateManifest, platform: PlatformTarget,
  shared: Execution[], native: Execution[]): CaseResult[] {
  return manifest.cases.map(({ caseId, version }) => {
    const mappings = manifest.plan.mappings.filter(m => m.caseId === caseId && (m.scope === "shared" || m.scope === platform));
    const methods: CaseResult["methods"] = [];
    let duplicate = false;
    for (const { method, scope } of mappings) {
      const found = (scope === "shared" ? shared : native).filter(t => t.method === method);
      if (found.length > 1) duplicate = true;
      methods.push({ method, scope, execution: found.length === 1 ? found[0] : undefined });
    }
    const result = { caseId, version, methods };
    if (!methods.length) return { ...result, status: "uncovered", reason: "未覆盖，缺少用例映射" };
    if (duplicate) return { ...result, status: "blocked", reason: "测试方法重复" };
    if (methods.some(t => t.execution?.status === "failed" || t.execution?.status === "error"))
      return { ...result, status: "failed", reason: "断言失败或执行错误" };
    if (methods.some(t => !t.execution || t.execution.status === "skipped"))
      return { ...result, status: "not_run", reason: "缺少执行结果或测试被跳过" };
    return { ...result, status: "passed",
      durationMs: methods.every(m => m.execution?.durationMs != null)
        ? methods.reduce((n, m) => n + m.execution!.durationMs!, 0) : undefined };
  });
}
