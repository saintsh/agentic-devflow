import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DriverEntryConfig } from "@client-agent-os/core-types";
import { BaseCliDriver, buildSanitizedEnv, probeBinary } from "../base-driver.js";
import type {
  CliCommandSpec,
  CliExecutionRequest,
  DriverProbeResult,
  ParsedLineOutcome,
  StreamParseContext,
} from "../types.js";

const GEMINI_AUTH_ENV_KEYS = [
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_GENAI_USE_VERTEXAI",
];

export class GeminiCliDriver extends BaseCliDriver {
  readonly id = "gemini-cli" as const;

  constructor(
    config: DriverEntryConfig = {
      command: "gemini",
      auth_mode: "local-login",
      timeout_sec: 900,
      sandbox: "workspace-only",
    },
  ) {
    super(config);
  }

  async probe(): Promise<DriverProbeResult> {
    const probed = await probeBinary(this.config.command, ["--version"]);
    const hasApiKey = Boolean(
      process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY,
    );
    const geminiDir = join(homedir(), ".gemini");
    const hasOauthCreds =
      existsSync(join(geminiDir, "oauth_creds.json")) ||
      existsSync(join(geminiDir, "google_accounts.json"));
    const ready =
      probed.installed &&
      (this.config.auth_mode === "local-login" ? hasOauthCreds || hasApiKey : hasApiKey);

    return {
      driverId: this.id,
      command: this.config.command,
      installed: probed.installed,
      binaryPath: probed.binaryPath,
      version: probed.version,
      authMode: this.config.auth_mode,
      ready,
      note: !probed.installed
        ? "Install Gemini CLI (`npm i -g @google/gemini-cli`)."
        : !ready
          ? this.config.auth_mode === "local-login"
            ? "Installed, but not logged in. Run `gemini` to sign in or set GEMINI_API_KEY."
            : "Set GEMINI_API_KEY (or Vertex env vars) for API/server mode."
          : "Ready for multimodal headless stream-json execution.",
    };
  }

  buildCommand(request: CliExecutionRequest): CliCommandSpec {
    const composedPrompt = request.systemPrompt
      ? `${request.systemPrompt}\n\n---\n\n${request.prompt}`
      : request.prompt;

    const args: string[] = [
      "-p",
      composedPrompt,
      "--output-format",
      "stream-json",
    ];

    if (request.resumeSessionId) {
      args.push("--resume", request.resumeSessionId);
    }
    if (request.isolatedSandbox) {
      args.push("--skip-trust", "--approval-mode", "yolo");
    }

    const extraEnv: Record<string, string> = {};
    if (request.mcpConfigPath) {
      extraEnv.CLIENT_AGENT_OS_MCP_CONFIG = request.mcpConfigPath;
    }

    return {
      command: this.config.command,
      args,
      cwd: request.cwd,
      env: buildSanitizedEnv(GEMINI_AUTH_ENV_KEYS, extraEnv),
    };
  }

  parseStreamLine(line: string, ctx: StreamParseContext): ParsedLineOutcome {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const type = String(obj.type ?? "");
      const sessionId =
        typeof obj.session_id === "string" ? obj.session_id : undefined;

      if (type === "init" && sessionId) {
        return {
          sessionId,
          events: [
            this.makeEvent(ctx, "session", `Gemini session initialized (${sessionId})`, {
              sessionId,
              model: obj.model,
            }),
          ],
        };
      }

      if (type === "tool_use") {
        const name = String(obj.tool_name ?? obj.name ?? "tool");
        const isEdit = /write|edit|replace|patch/i.test(name);
        return {
          sessionId,
          events: [
            this.makeEvent(ctx, isEdit ? "file_edit" : "tool_call", name, {
              parameters: obj.parameters,
            }),
          ],
        };
      }

      if (type === "message" && obj.role === "assistant") {
        const content = typeof obj.content === "string" ? obj.content : "";
        return {
          sessionId,
          finalTextChunk: content,
          events: content
            ? [this.makeEvent(ctx, "thought", content.slice(0, 240))]
            : [],
        };
      }

      if (type === "result") {
        const stats = obj.stats as Record<string, unknown> | undefined;
        return {
          sessionId,
          tokenUsage: {
            inputTokens:
              typeof stats?.input_tokens === "number"
                ? stats.input_tokens
                : undefined,
            outputTokens:
              typeof stats?.output_tokens === "number"
                ? stats.output_tokens
                : undefined,
          },
          events: [
            this.makeEvent(
              ctx,
              obj.status === "error" ? "error" : "final",
              `Gemini run finished (${String(obj.status ?? "success")})`,
              { stats },
            ),
          ],
        };
      }

      if (type === "error") {
        return {
          sessionId,
          events: [
            this.makeEvent(ctx, "error", String(obj.message ?? "Gemini error")),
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
