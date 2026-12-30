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

const CURSOR_AUTH_ENV_KEYS = [
  "CURSOR_API_KEY",
  "CURSOR_API_ENDPOINT",
];

export class CursorAgentDriver extends BaseCliDriver {
  readonly id = "cursor-agent" as const;

  constructor(
    config: DriverEntryConfig = {
      command: "cursor-agent",
      auth_mode: "local-login",
      timeout_sec: 900,
      sandbox: "enabled",
    },
  ) {
    super(config);
  }

  async probe(): Promise<DriverProbeResult> {
    const probed = await probeBinary(this.config.command, ["--version"]);
    const hasApiKey = Boolean(process.env.CURSOR_API_KEY);
    let loggedIn = false;

    if (probed.installed && this.config.auth_mode === "local-login") {
      try {
        const { stdout, stderr } = await execFileAsync(
          this.config.command,
          ["status"],
          { timeout: 5000 },
        );
        const text = `${stdout}\n${stderr}`;
        // Guard against stale/expired local sessions where status warns "unable to fetch user details"
        const expiredOrUnauth =
          /unable to fetch|not logged in|authentication required|please run ['"]?agent login/i.test(
            text,
          );
        const positive = /logged in as|authenticated|login successful/i.test(text);
        loggedIn = positive && !expiredOrUnauth;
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
        ? "Install Cursor CLI (`curl https://cursor.com/install -fsS | bash`)."
        : !ready
          ? this.config.auth_mode === "local-login"
            ? "Installed, but session needs re-auth. Run `cursor-agent login` or set CURSOR_API_KEY."
            : "Set CURSOR_API_KEY for API/server mode."
          : "Ready for headless stream-json execution via Cursor Agent CLI.",
    };
  }

  buildCommand(request: CliExecutionRequest): CliCommandSpec {
    const args: string[] = [
      "-p",
      "--output-format",
      "stream-json",
      "--trust",
      "--workspace",
      request.cwd,
    ];

    if (request.resumeSessionId) {
      args.push("--resume", request.resumeSessionId);
    }
    if (request.isolatedSandbox) {
      args.push("--force");
    } else {
      args.push("--mode", "plan");
    }
    if (this.config.sandbox === "enabled" || this.config.sandbox === "disabled") {
      args.push("--sandbox", this.config.sandbox);
    }
    if (request.mcpConfigPath) {
      args.push("--approve-mcps");
    }

    const composedPrompt = request.systemPrompt
      ? `${request.systemPrompt}\n\n---\n\n${request.prompt}`
      : request.prompt;
    args.push(composedPrompt);

    const extraEnv: Record<string, string> = {};
    if (request.mcpConfigPath) {
      extraEnv.CLIENT_AGENT_OS_MCP_CONFIG = request.mcpConfigPath;
    }

    return {
      command: this.config.command,
      args,
      cwd: request.cwd,
      env: buildSanitizedEnv(CURSOR_AUTH_ENV_KEYS, extraEnv),
    };
  }

  parseStreamLine(line: string, ctx: StreamParseContext): ParsedLineOutcome {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const type = String(obj.type ?? "");
      const sessionId =
        typeof obj.session_id === "string"
          ? obj.session_id
          : typeof obj.chat_id === "string"
            ? obj.chat_id
            : undefined;

      if (type === "system" && sessionId) {
        return {
          sessionId,
          events: [
            this.makeEvent(ctx, "session", `Cursor Agent session started (${sessionId})`, {
              sessionId,
              subtype: obj.subtype,
            }),
          ],
        };
      }

      if (type === "tool_call") {
        const call = (obj.tool_call ?? obj) as Record<string, unknown>;
        const name = String(call.name ?? obj.name ?? "tool_call");
        const isEdit = /write|edit|patch|replace|apply/i.test(name);
        return {
          sessionId,
          events: [
            this.makeEvent(ctx, isEdit ? "file_edit" : "tool_call", name, {
              subtype: obj.subtype,
            }),
          ],
        };
      }

      if (type === "assistant" && obj.message && typeof obj.message === "object") {
        const msg = obj.message as { content?: Array<Record<string, unknown>> };
        const events = [];
        for (const block of msg.content ?? []) {
          if (block.type === "text" && typeof block.text === "string") {
            events.push(this.makeEvent(ctx, "thought", block.text.slice(0, 240)));
          }
        }
        return { sessionId, events };
      }

      if (type === "result") {
        const resultText = typeof obj.result === "string" ? obj.result : undefined;
        const usage = obj.usage as Record<string, unknown> | undefined;
        return {
          sessionId,
          finalTextChunk: resultText,
          tokenUsage: usage
            ? {
                inputTokens:
                  typeof usage.input_tokens === "number" ? usage.input_tokens : undefined,
                outputTokens:
                  typeof usage.output_tokens === "number" ? usage.output_tokens : undefined,
              }
            : undefined,
          events: [
            this.makeEvent(
              ctx,
              obj.is_error ? "error" : "final",
              resultText ? resultText.slice(0, 300) : "Cursor Agent run completed",
              { isError: Boolean(obj.is_error) },
            ),
          ],
        };
      }

      if (type === "error") {
        return {
          sessionId,
          events: [
            this.makeEvent(ctx, "error", String(obj.message ?? "Cursor Agent error")),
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
