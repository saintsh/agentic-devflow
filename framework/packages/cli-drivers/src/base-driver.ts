import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type {
  CliDriverId,
  DriverEntryConfig,
  FlightRecorderEvent,
} from "@client-agent-os/core-types";
import type {
  CliAgentDriver,
  CliCommandSpec,
  CliExecutionRequest,
  CliExecutionResult,
  DriverProbeResult,
  ParsedLineOutcome,
  StreamParseContext,
  TokenUsage,
} from "./types.js";

const execFileAsync = promisify(execFile);

/**
 * Env vars strictly safe to pass into a sandboxed CLI subprocess.
 * Host release/git secrets (GITHUB_TOKEN, APPLE_KEY, KEYSTORE_*, etc.) are stripped by default.
 */
const BASE_SAFE_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TERM",
  "TMPDIR",
  "JAVA_HOME",
  "ANDROID_HOME",
  "ANDROID_SDK_ROOT",
  "GRADLE_USER_HOME",
  "OHOS_SDK_HOME",
  "DEVECO_SDK_HOME",
];

export function buildSanitizedEnv(
  allowedExtraKeys: string[],
  overrides: Record<string, string> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  const allowSet = new Set([...BASE_SAFE_ENV_KEYS, ...allowedExtraKeys]);
  for (const key of allowSet) {
    const val = process.env[key];
    if (typeof val === "string") {
      env[key] = val;
    }
  }
  return { ...env, ...overrides };
}

export async function probeBinary(
  command: string,
  versionArgs: string[] = ["--version"],
): Promise<{ installed: boolean; binaryPath?: string; version?: string }> {
  try {
    const whichCmd = process.platform === "win32" ? "where" : "which";
    const { stdout: whichOut } = await execFileAsync(whichCmd, [command], {
      timeout: 3000,
    });
    const binaryPath = whichOut.trim().split(/\r?\n/)[0];
    if (!binaryPath) {
      return { installed: false };
    }
    try {
      const { stdout, stderr } = await execFileAsync(command, versionArgs, {
        timeout: 5000,
      });
      const firstLine = (stdout || stderr).trim().split(/\r?\n/)[0] ?? "";
      return { installed: true, binaryPath, version: firstLine };
    } catch {
      return { installed: true, binaryPath, version: "installed (version unknown)" };
    }
  } catch {
    return { installed: false };
  }
}

export abstract class BaseCliDriver implements CliAgentDriver {
  abstract readonly id: CliDriverId;
  readonly config: DriverEntryConfig;

  constructor(config: DriverEntryConfig) {
    this.config = config;
  }

  abstract probe(): Promise<DriverProbeResult>;
  abstract buildCommand(request: CliExecutionRequest): CliCommandSpec;
  abstract parseStreamLine(
    line: string,
    ctx: StreamParseContext,
  ): ParsedLineOutcome;

  protected makeEvent(
    ctx: StreamParseContext,
    type: FlightRecorderEvent["type"],
    summary: string,
    payload?: Record<string, unknown>,
  ): FlightRecorderEvent {
    return {
      timestamp: new Date().toISOString(),
      runId: ctx.runId,
      stepId: ctx.stepId,
      driver: this.id,
      type,
      summary,
      payload,
    };
  }

  async execute(request: CliExecutionRequest): Promise<CliExecutionResult> {
    const startedAt = Date.now();
    const spec = this.buildCommand(request);
    const timeoutMs = (request.timeoutSec ?? this.config.timeout_sec) * 1000;
    const events: FlightRecorderEvent[] = [];
    const textChunks: string[] = [];
    let completedMessage: string | undefined;
    let stderr = "";
    let sessionId = request.resumeSessionId;
    let tokenUsage: TokenUsage | undefined;
    let timedOut = false;

    const emit = (ev: FlightRecorderEvent) => {
      events.push(ev);
      request.onEvent?.(ev);
    };

    return new Promise<CliExecutionResult>((resolve) => {
      const child = spawn(spec.command, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdoutBuffer = "";

      const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line) return;
        const parsed = this.parseStreamLine(line, {
          runId: request.runId,
          stepId: request.stepId,
        });
        for (const ev of parsed.events) {
          emit(ev);
        }
        if (parsed.sessionId) {
          sessionId = parsed.sessionId;
        }
        if (parsed.completedMessage !== undefined) completedMessage = parsed.completedMessage;
        if (parsed.finalTextChunk) {
          textChunks.push(parsed.finalTextChunk);
        }
        if (parsed.tokenUsage) {
          tokenUsage = {
            inputTokens:
              (tokenUsage?.inputTokens ?? 0) +
              (parsed.tokenUsage.inputTokens ?? 0),
            outputTokens:
              (tokenUsage?.outputTokens ?? 0) +
              (parsed.tokenUsage.outputTokens ?? 0),
            costUsd:
              parsed.tokenUsage.costUsd ?? tokenUsage?.costUsd,
          };
        }
      };

      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBuffer += chunk.toString("utf-8");
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() ?? "";
        for (const line of lines) {
          processLine(line);
        }
      });

      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf-8");
      });

      const timer = setTimeout(() => {
        timedOut = true;
        emit(
          this.makeEvent(
            { runId: request.runId, stepId: request.stepId },
            "error",
            `CLI execution exceeded wall-clock timeout (${timeoutMs}ms); terminating process.`,
          ),
        );
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 3000).unref();
      }, timeoutMs);

      child.on("error", (err) => {
        clearTimeout(timer);
        emit(
          this.makeEvent(
            { runId: request.runId, stepId: request.stepId },
            "error",
            `Failed to launch ${spec.command}: ${err.message}`,
          ),
        );
        resolve({
          driverId: this.id,
          exitCode: 127,
          success: false,
          sessionId,
          finalText: "",
          events,
          durationMs: Date.now() - startedAt,
          tokenUsage,
          stderr: `${stderr}\n${err.message}`.trim(),
          timedOut,
        });
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        if (stdoutBuffer.trim()) {
          processLine(stdoutBuffer);
        }
        const exitCode = code ?? (timedOut ? 124 : 1);
        const finalText = (completedMessage ?? textChunks.join("\n")).trim();
        let parsedJson: unknown;
        if (finalText.startsWith("{") || finalText.startsWith("[")) {
          try {
            parsedJson = JSON.parse(finalText);
          } catch {
            // Keep finalText as plain text when not pure JSON
          }
        }
        resolve({
          driverId: this.id,
          exitCode,
          success: exitCode === 0 && !timedOut,
          sessionId,
          finalText,
          parsedJson,
          events,
          durationMs: Date.now() - startedAt,
          tokenUsage,
          stderr: stderr.trim(),
          timedOut,
        });
      });
    });
  }
}
