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
} from "../types.js";

export interface MockDriverBehavior {
  /** Driver ID impersonated (useful for testing Triad routing & fallback) */
  id?: CliDriverId;
  /** Return failure for the first N calls */
  failCount?: number;
  /** Custom responder given request & attempt number (1-indexed) */
  responder?: (
    request: CliExecutionRequest,
    attempt: number,
  ) => {
    success?: boolean;
    finalText: string;
    parsedJson?: unknown;
    editedFiles?: string[];
  };
}

export class MockCliDriver implements CliAgentDriver {
  readonly id: CliDriverId;
  readonly config: DriverEntryConfig;
  private attempts = 0;
  private readonly behavior: MockDriverBehavior;

  constructor(behavior: MockDriverBehavior = {}) {
    this.id = behavior.id ?? "mock";
    this.behavior = behavior;
    this.config = {
      command: "mock-cli",
      auth_mode: "local-login",
      timeout_sec: 60,
    };
  }

  async probe(): Promise<DriverProbeResult> {
    return {
      driverId: this.id,
      command: "mock-cli",
      installed: true,
      binaryPath: "builtin://mock",
      version: "0.1.0-mock",
      authMode: "local-login",
      ready: true,
      note: "Built-in deterministic mock driver for offline testing & demos.",
    };
  }

  buildCommand(request: CliExecutionRequest): CliCommandSpec {
    return {
      command: "mock-cli",
      args: ["--role", request.role],
      cwd: request.cwd,
      env: {},
    };
  }

  parseStreamLine(line: string, ctx: StreamParseContext): ParsedLineOutcome {
    return {
      finalTextChunk: line,
      events: [
        {
          timestamp: new Date().toISOString(),
          runId: ctx.runId,
          stepId: ctx.stepId,
          driver: this.id,
          type: "thought",
          summary: line,
        },
      ],
    };
  }

  async execute(request: CliExecutionRequest): Promise<CliExecutionResult> {
    this.attempts += 1;
    const startedAt = Date.now();
    const sessionId =
      request.resumeSessionId ?? `${this.id}-session-${this.attempts}`;
    const events: FlightRecorderEvent[] = [];

    const push = (
      type: FlightRecorderEvent["type"],
      summary: string,
      payload?: Record<string, unknown>,
    ) => {
      const ev: FlightRecorderEvent = {
        timestamp: new Date().toISOString(),
        runId: request.runId,
        stepId: request.stepId,
        driver: this.id,
        type,
        summary,
        payload,
      };
      events.push(ev);
      request.onEvent?.(ev);
    };

    push("session", `Mock ${this.id} session started (${sessionId})`, {
      role: request.role,
    });

    if (this.behavior.failCount && this.attempts <= this.behavior.failCount) {
      push(
        "error",
        `Simulated failure on attempt ${this.attempts} for driver ${this.id}`,
      );
      return {
        driverId: this.id,
        exitCode: 1,
        success: false,
        sessionId,
        finalText: `Mock failure attempt ${this.attempts}`,
        events,
        durationMs: Date.now() - startedAt,
        stderr: "simulated cli failure",
        timedOut: false,
      };
    }

    if (this.behavior.responder) {
      const custom = this.behavior.responder(request, this.attempts);
      for (const f of custom.editedFiles ?? []) {
        push("file_edit", `Edited ${f}`, { file: f });
      }
      push("final", custom.finalText.slice(0, 240));
      return {
        driverId: this.id,
        exitCode: custom.success === false ? 1 : 0,
        success: custom.success !== false,
        sessionId,
        finalText: custom.finalText,
        parsedJson: custom.parsedJson,
        events,
        durationMs: Date.now() - startedAt,
        tokenUsage: { inputTokens: 1200, outputTokens: 450, costUsd: 0.02 },
        stderr: "",
        timedOut: false,
      };
    }

    const defaultSummary = `[${this.id}] Completed role=${request.role} step=${request.stepId}`;
    push("thought", `Analyzing context for ${request.stepId}`);
    push("final", defaultSummary);

    return {
      driverId: this.id,
      exitCode: 0,
      success: true,
      sessionId,
      finalText: defaultSummary,
      events,
      durationMs: Date.now() - startedAt,
      tokenUsage: { inputTokens: 1000, outputTokens: 350, costUsd: 0.015 },
      stderr: "",
      timedOut: false,
    };
  }
}
