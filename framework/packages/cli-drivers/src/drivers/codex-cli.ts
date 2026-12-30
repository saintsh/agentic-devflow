import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DriverEntryConfig } from "@client-agent-os/core-types";
import { BaseCliDriver, buildSanitizedEnv, probeBinary } from "../base-driver.js";
import type {
  CliCommandSpec,
  CliExecutionRequest,
  DriverProbeResult,
  ParsedLineOutcome,
  StreamParseContext,
} from "../types.js";

const execFileAsync = promisify(execFile);

const CODEX_AUTH_ENV_KEYS = [
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_ORG_ID",
  "CODEX_HOME",
  "AZURE_OPENAI_API_KEY",
];

export class CodexCliDriver extends BaseCliDriver {
  readonly id = "codex-cli" as const;

  constructor(
    config: DriverEntryConfig = {
      command: "codex",
      auth_mode: "local-login",
      timeout_sec: 900,
      sandbox: "workspace-write",
    },
  ) {
    super(config);
  }

  async probe(): Promise<DriverProbeResult> {
    const probed = await probeBinary(this.config.command, ["--version"]);
    const hasApiKey = Boolean(process.env.OPENAI_API_KEY);
    let loggedIn = false;

    if (probed.installed && this.config.auth_mode === "local-login") {
      try {
        const { stdout, stderr } = await execFileAsync(
          this.config.command,
          ["login", "status"],
          { timeout: 4000 },
        );
        const text = `${stdout}\n${stderr}`;
        loggedIn = /logged in/i.test(text) && !/not logged in/i.test(text);
      } catch {
        loggedIn = false;
      }
    }

    const ready =
      probed.installed &&
      (this.config.auth_mode === "local-login" ? loggedIn || hasApiKey : hasApiKey);

    return {
      driverId: this.id,
      command: this.config.command,
      installed: probed.installed,
      binaryPath: probed.binaryPath,
      version: probed.version,
      authMode: this.config.auth_mode,
      ready,
      note: !probed.installed
        ? "Install OpenAI Codex CLI (`npm i -g @openai/codex`)."
        : !ready
          ? this.config.auth_mode === "local-login"
            ? "Installed, but not logged in. Run `codex login` or set OPENAI_API_KEY."
            : "Set OPENAI_API_KEY for API/server mode."
          : "Ready for headless JSONL execution.",
    };
  }

  buildCommand(request: CliExecutionRequest): CliCommandSpec {
    const composedPrompt = request.systemPrompt
      ? `${request.systemPrompt}\n\n---\n\n${request.prompt}`
      : request.prompt;

    const args: string[] = ["exec"];

    if (request.textOnly) {
      if (request.resumeSessionId || request.isolatedSandbox) throw Error("文本请求必须使用全新只读会话");
      args.push("--ephemeral", "--ignore-user-config", "--disable", "shell_tool", "--disable", "apps");
    }
    if (request.resumeSessionId) {
      // `codex exec resume` inherits sandbox/cwd from process.cwd() and rejects `--cd`/`--sandbox`
      args.push(
        "resume",
        "--json",
        "--skip-git-repo-check",
        "-c",
        'approval_policy="never"',
        request.resumeSessionId,
        composedPrompt,
      );
    } else {
      args.push("--json", "--cd", request.cwd, "--skip-git-repo-check");
      if (request.isolatedSandbox) {
        args.push("--sandbox", this.config.sandbox ?? "workspace-write");
      } else {
        args.push("--sandbox", "read-only");
      }
      args.push("-c", 'approval_policy="never"', composedPrompt);
    }

    return {
      command: this.config.command,
      args,
      cwd: request.cwd,
      env: buildSanitizedEnv(CODEX_AUTH_ENV_KEYS),
    };
  }

  parseStreamLine(line: string, ctx: StreamParseContext): ParsedLineOutcome {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const type = String(obj.type ?? "");
      const sessionId =
        typeof obj.thread_id === "string" ? obj.thread_id : undefined;

      if (type === "thread.started" && sessionId) {
        return {
          sessionId,
          events: [
            this.makeEvent(ctx, "session", `Codex thread started (${sessionId})`, {
              sessionId,
            }),
          ],
        };
      }

      if (type === "item.completed" && obj.item && typeof obj.item === "object") {
        const item = obj.item as Record<string, unknown>;
        const itemType = String(item.type ?? "");
        if (itemType === "agent_message" && typeof item.text === "string") {
          return {
            sessionId,
            completedMessage: item.text,
            events: [
              this.makeEvent(ctx, "final", item.text.slice(0, 300)),
            ],
          };
        }
        if (itemType === "file_change") {
          return {
            sessionId,
            events: [
              this.makeEvent(ctx, "file_edit", "Codex applied file patch", {
                changes: item.changes,
              }),
            ],
          };
        }
        if (itemType === "command_execution") {
          return {
            sessionId,
            events: [
              this.makeEvent(
                ctx,
                "tool_call",
                `Shell: ${String(item.command ?? "").slice(0, 120)}`,
                { exitCode: item.exit_code },
              ),
            ],
          };
        }
      }

      if (type === "turn.completed" && obj.usage && typeof obj.usage === "object") {
        const usage = obj.usage as Record<string, unknown>;
        return {
          sessionId,
          tokenUsage: {
            inputTokens:
              typeof usage.input_tokens === "number"
                ? usage.input_tokens
                : undefined,
            outputTokens:
              typeof usage.output_tokens === "number"
                ? usage.output_tokens
                : undefined,
          },
          events: [
            this.makeEvent(ctx, "usage", "Codex turn completed", { usage }),
          ],
        };
      }

      if (type === "error" || type === "turn.failed") {
        return {
          sessionId,
          events: [
            this.makeEvent(
              ctx,
              "error",
              String(obj.message ?? "Codex turn failed"),
            ),
          ],
        };
      }

      return { sessionId, events: [] };
    } catch {
      return {
        finalTextChunk: line,
        events: [this.makeEvent(ctx, "thought", line.slice(0, 240))],
      };
    }
  }
}
