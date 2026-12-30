import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { parseJUnit, type Execution } from "./test-evidence.js";

const execFileAsync = promisify(execFile);

export interface KmpTier0Result {
  executed: boolean;
  passed: boolean;
  exitCode: number;
  durationMs: number;
  command: string;
  snapshotArtifacts: string[];
  outputTail: string;
  failedTests: string[];
  passedTests: string[];
  executions: Execution[];
  reportErrors: string[];
}

/** Use Gradle JUnit records, never the process exit code alone, as evidence of a failing test. */
function testResults(dir: string, startedAt: number) {
  const failedTests: string[] = [];
  const passedTests: string[] = [];
  const executions: Execution[] = [];
  const reportErrors: string[] = [];
  const resultsDir = join(dir, "shared/build/test-results/jvmTest");
  if (existsSync(resultsDir)) {
    for (const file of readdirSync(resultsDir).filter((name) => /^TEST-.*\.xml$/.test(name))) {
      const path = join(resultsDir, file);
      if (statSync(path).mtimeMs < startedAt - 1) continue;
      try {
        executions.push(...parseJUnit(readFileSync(path)));
      } catch {
        reportErrors.push(file + " 缺少有效 JUnit 方法");
      }
    }
  }
  const seen = new Set<string>();
  for (const t of executions) {
    if (seen.has(t.method)) reportErrors.push(t.method + " 重复");
    seen.add(t.method);
    if (t.status === "passed") passedTests.push(t.method);
    if (t.status === "failed") failedTests.push(t.method);
    if (t.status === "error") reportErrors.push(t.method + " 执行错误");
  }
  return { failedTests, passedTests, executions, reportErrors };
}

export async function runKmpTier0Verification(
  projectDir: string,
  timeoutMs = 180_000,
): Promise<KmpTier0Result> {
  const absDir = resolve(projectDir);
  const gradlewPath = join(absDir, process.platform === "win32" ? "gradlew.bat" : "gradlew");
  const commandStr = "./gradlew :shared:jvmTest --rerun --no-build-cache";

  if (!existsSync(gradlewPath)) {
    return {
      executed: false,
      passed: false,
      failedTests: [], passedTests: [], executions: [], reportErrors: [],
      exitCode: -1,
      durationMs: 0,
      command: commandStr,
      snapshotArtifacts: [],
      outputTail: "gradlew not found in projectDir; skipped live Gradle execution.",
    };
  }

  const startedAt = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(
      gradlewPath,
      [":shared:jvmTest", "--rerun", "--no-build-cache", "--console=plain"],
      {
        cwd: absDir,
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
      },
    );

    const snapshotDir = join(absDir, "shared/build/reports/tier0-snapshots");
    const snapshots = existsSync(snapshotDir)
      ? readdirSync(snapshotDir)
          .filter((f) => /\.(svg|png|json)$/i.test(f))
          .map((f) => join(snapshotDir, f))
      : [];

    const combined = `${stdout}\n${stderr}`.trim();
    const tail = combined.split(/\r?\n/).slice(-20).join("\n");

    const results = testResults(absDir, startedAt);
    return {
      ...results,
      executed: true,
      passed: results.passedTests.length > 0 && !results.failedTests.length && !results.reportErrors.length,
      exitCode: 0,
      durationMs: Date.now() - startedAt,
      command: commandStr,
      snapshotArtifacts: snapshots,
      outputTail: tail,
    };
  } catch (err) {
    const execErr = err as {
      code?: number;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    const combined = `${execErr.stdout ?? ""}\n${execErr.stderr ?? ""}\n${execErr.message ?? ""}`.trim();
    const tail = combined.split(/\r?\n/).slice(-25).join("\n");
    return {
      ...testResults(absDir, startedAt),
      executed: true,
      passed: false,
      exitCode: typeof execErr.code === "number" ? execErr.code : 1,
      durationMs: Date.now() - startedAt,
      command: commandStr,
      snapshotArtifacts: [],
      outputTail: tail,
    };
  }
}
