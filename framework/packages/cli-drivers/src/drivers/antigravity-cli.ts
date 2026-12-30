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

const AGY_AUTH_ENV_KEYS = [
  "ANTIGRAVITY_API_KEY",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
];

/**
 * First-class driver for Google Antigravity CLI (`agy`).
 * Reuses the user's personal Antigravity subscription directly (zero API key required)
 * and emits structured `stream-json` NDJSON events with multi-turn `--resume` support.
 */
export class AntigravityCliDriver extends BaseCliDriver {
  readonly id = "agy-cli" as const;

  constructor(
    config: DriverEntryConfig = {
      command: "agy",
      auth_mode: "local-login",
      timeout_sec: 900,
    },
  ) {
    super(config);
  }

  async probe(): Promise<DriverProbeResult> {
    const probed = await probeBinary(this.config.command, ["--version"]);
    let authenticated = false;
    let quotaSummary = "";

    if (probed.installed) {
      try {
        const { stdout, stderr } = await execFileAsync(
          this.config.command,
          ["usage"],
          { timeout: 10_000 },
        );
        const text = `${stdout}\n${stderr}`;
        authenticated =
          /Quota:|Limit Remaining/i.test(text) &&
          !/not logged in|authentication required|unauthenticated/i.test(text);
        const gemLine = text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => /Gemini Models.*Weekly/i.test(l));
        if (gemLine) {
          quotaSummary = ` (${gemLine.replace(/\s+/g, " ")})`;
        }
      } catch {
        authenticated = false;
      }
    }

    return {
      driverId: this.id,
      command: this.config.command,
      installed: probed.installed,
      binaryPath: probed.binaryPath,
      version: probed.version,
      authMode: this.config.auth_mode,
      ready: probed.installed && authenticated,
      note: !probed.installed
        ? "Install Antigravity CLI (`~/.gemini/bin/agy`) and link it into PATH."
        : !authenticated
          ? "Installed, but Antigravity session not authenticated. Run `agy` once to sign in."
          : `Ready via Antigravity personal subscription (no API key needed)${quotaSummary}.`,
    };
  }

  buildCommand(request: CliExecutionRequest): CliCommandSpec {
    const composedPrompt = request.systemPrompt
      ? `${request.systemPrompt}\n\n---\n\n${request.prompt}`
      : request.prompt;

    const args: string[] = ["--output-format", "stream-json"];

    if (request.isolatedSandbox) {
      args.push(
        "--mode",
        "auto",
        "--dangerously-skip-permissions",
        "--disable-slash-commands",
      );
    } else {
      args.push("--mode", "plan");
    }

    if (this.config.model) {
      args.push("--model", this.config.model);
    }
    if (request.resumeSessionId) {
      args.push("--resume", request.resumeSessionId);
    }
    if (request.jsonSchema) {
      args.push("--json-schema", JSON.stringify(request.jsonSchema));
    }

    args.push("-p", composedPrompt);

    const extraEnv: Record<string, string> = {};
    if (request.mcpConfigPath) {
      extraEnv.CLIENT_AGENT_OS_MCP_CONFIG = request.mcpConfigPath;
    }

    return {
      command: this.config.command,
      args,
      cwd: request.cwd,
      env: buildSanitizedEnv(AGY_AUTH_ENV_KEYS, extraEnv),
    };
  }

  parseStreamLine(line: string, ctx: StreamParseContext): ParsedLineOutcome {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const event = String(obj.event ?? obj.type ?? "");
      const topSessionId =
        typeof obj.conversation_id === "string" ? obj.conversation_id : undefined;

      if (event === "init") {
        const initObj = obj.init as Record<string, unknown> | undefined;
        const sessionId =
          topSessionId ??
          (typeof initObj?.conversation_id === "string"
            ? initObj.conversation_id
            : undefined);
        return {
          sessionId,
          events: [
            this.makeEvent(
              ctx,
              "session",
              `Antigravity session initialized (${sessionId ?? "local"})`,
              { sessionId, permissionMode: initObj?.permission_mode },
            ),
          ],
        };
      }

      if (event === "step_update" && obj.step_update && typeof obj.step_update === "object") {
        const step = obj.step_update as Record<string, unknown>;
        const sessionId =
          typeof step.conversation_id === "string"
            ? step.conversation_id
            : topSessionId;
        const stepType = String(step.step_type ?? "");
        const state = String(step.state ?? "");
        const toolName =
          typeof step.tool_name === "string"
            ? step.tool_name
            : typeof step.tool === "string"
              ? step.tool
              : undefined;

        if (toolName && state === "DONE") {
          const isEdit = /write|edit|replace|patch|sed_file/i.test(toolName);
          return {
            sessionId,
            events: [
              this.makeEvent(ctx, isEdit ? "file_edit" : "tool_call", toolName, {
                stepType,
              }),
            ],
          };
        }

        if (
          stepType === "agent_response" &&
          state === "DONE" &&
          typeof step.text_delta === "string" &&
          step.text_delta.trim()
        ) {
          return {
            sessionId,
            events: [this.makeEvent(ctx, "thought", step.text_delta.trim().slice(0, 240))],
          };
        }

        return { sessionId, events: [] };
      }

      if (event === "result" && obj.result && typeof obj.result === "object") {
        const res = obj.result as Record<string, unknown>;
        const sessionId =
          typeof res.conversation_id === "string" ? res.conversation_id : topSessionId;
        const responseText =
          typeof res.response === "string" ? res.response : undefined;
        const usage = res.usage as Record<string, unknown> | undefined;
        const status = String(res.status ?? "SUCCESS");
        const isError = status.toUpperCase() !== "SUCCESS";

        return {
          sessionId,
          finalTextChunk: responseText,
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
              isError ? "error" : "final",
              responseText ? responseText.trim().slice(0, 300) : `Antigravity run ${status}`,
              { status, numTurns: res.num_turns },
            ),
          ],
        };
      }

      if (event === "error") {
        return {
          sessionId: topSessionId,
          events: [
            this.makeEvent(ctx, "error", String(obj.message ?? obj.error ?? "Antigravity CLI error")),
          ],
        };
      }

      return { sessionId: topSessionId, events: [] };
    } catch {
      return {
        finalTextChunk: line,
        events: [this.makeEvent(ctx, "thought", line.slice(0, 240))],
      };
    }
  }
}
