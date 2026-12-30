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

const CLAUDE_AUTH_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_MODEL",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLOUD_ML_REGION",
  "ANTHROPIC_VERTEX_PROJECT_ID",
  "AWS_REGION",
];

export class ClaudeCodeDriver extends BaseCliDriver {
  readonly id = "claude-code" as const;

  constructor(
    config: DriverEntryConfig = {
      command: "claude",
      auth_mode: "local-login",
      timeout_sec: 900,
      max_budget_usd: 2.0,
      bare_in_api_mode: true,
      strict_mcp_config: true,
    },
  ) {
    super(config);
  }

  async probe(): Promise<DriverProbeResult> {
    const probed = await probeBinary(this.config.command, ["--version"]);
    const hasApiKey = Boolean(process.env.ANTHROPIC_API_KEY);
    let loggedIn = false;

    if (probed.installed && this.config.auth_mode === "local-login") {
      try {
        const { stdout } = await execFileAsync(
          this.config.command,
          ["auth", "status"],
          { timeout: 4000 },
        );
        const match = stdout.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]) as { loggedIn?: boolean };
          loggedIn = Boolean(parsed.loggedIn);
        }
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
        ? "Install Claude Code CLI (`npm i -g @anthropic-ai/claude-code` or native installer)."
        : !ready
          ? this.config.auth_mode === "local-login"
            ? "Installed, but not logged in. Run `claude auth login` or set ANTHROPIC_API_KEY."
            : "Set ANTHROPIC_API_KEY for API/server mode."
          : "Ready for headless stream-json execution.",
    };
  }

  buildCommand(request: CliExecutionRequest): CliCommandSpec {
    const args: string[] = [
      "-p",
      request.prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--exclude-dynamic-system-prompt-sections",
    ];

    if (this.config.auth_mode === "api-key" && this.config.bare_in_api_mode) {
      args.push("--bare");
    }
    if (request.resumeSessionId) {
      args.push("--resume", request.resumeSessionId);
    }
    if (request.systemPrompt) {
      args.push("--append-system-prompt", request.systemPrompt);
    }
    if (request.mcpConfigPath) {
      args.push("--mcp-config", request.mcpConfigPath);
      if (this.config.strict_mcp_config !== false) {
        args.push("--strict-mcp-config");
      }
    }
    if (request.jsonSchema) {
      args.push("--json-schema", JSON.stringify(request.jsonSchema));
    }
    const maxBudget = request.maxBudgetUsd ?? this.config.max_budget_usd;
    if (maxBudget !== undefined) {
      args.push("--max-budget-usd", String(maxBudget));
    }
    if (request.isolatedSandbox) {
      args.push("--dangerously-skip-permissions");
    }

    return {
      command: this.config.command,
      args,
      cwd: request.cwd,
      env: buildSanitizedEnv(CLAUDE_AUTH_ENV_KEYS),
    };
  }

  parseStreamLine(line: string, ctx: StreamParseContext): ParsedLineOutcome {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const type = String(obj.type ?? "");
      const sessionId =
        typeof obj.session_id === "string" ? obj.session_id : undefined;

      if (type === "system" && sessionId) {
        return {
          sessionId,
          events: [
            this.makeEvent(ctx, "session", `Claude session started (${sessionId})`, {
              sessionId,
              subtype: obj.subtype,
            }),
          ],
        };
      }

      if (type === "assistant" && obj.message && typeof obj.message === "object") {
        const msg = obj.message as { content?: Array<Record<string, unknown>> };
        const events = [];
        for (const block of msg.content ?? []) {
          if (block.type === "tool_use") {
            const toolName = String(block.name ?? "unknown");
            const isEdit = ["Edit", "Write", "MultiEdit"].includes(toolName);
            events.push(
              this.makeEvent(
                ctx,
                isEdit ? "file_edit" : "tool_call",
                `${toolName}`,
                { input: block.input },
              ),
            );
          } else if (block.type === "text" && typeof block.text === "string") {
            events.push(
              this.makeEvent(ctx, "thought", block.text.slice(0, 240)),
            );
          }
        }
        return { sessionId, events };
      }

      if (type === "result") {
        const resultText =
          typeof obj.result === "string" ? obj.result : undefined;
        const usage = obj.usage as Record<string, unknown> | undefined;
        const costUsd =
          typeof obj.total_cost_usd === "number" ? obj.total_cost_usd : undefined;
        return {
          sessionId,
          finalTextChunk: resultText,
          tokenUsage: {
            inputTokens:
              typeof usage?.input_tokens === "number"
                ? usage.input_tokens
                : undefined,
            outputTokens:
              typeof usage?.output_tokens === "number"
                ? usage.output_tokens
                : undefined,
            costUsd,
          },
          events: [
            this.makeEvent(
              ctx,
              obj.is_error ? "error" : "final",
              resultText ? resultText.slice(0, 300) : "Claude run completed",
              { costUsd, isError: Boolean(obj.is_error) },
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
