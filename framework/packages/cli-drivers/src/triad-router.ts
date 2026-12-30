import type {
  AgenticConfig,
  CliDriverId,
  ExecutionRole,
  FlightRecorderEvent,
} from "@client-agent-os/core-types";
import { AntigravityCliDriver } from "./drivers/antigravity-cli.js";
import { ClaudeCodeDriver } from "./drivers/claude-code.js";
import { CodexCliDriver } from "./drivers/codex-cli.js";
import { CursorAgentDriver } from "./drivers/cursor-agent.js";
import { GeminiCliDriver } from "./drivers/gemini-cli.js";
import { MockCliDriver } from "./drivers/mock-driver.js";
import type {
  CliAgentDriver,
  CliExecutionRequest,
  CliExecutionResult,
} from "./types.js";

export type DriverRegistry = Partial<Record<CliDriverId, CliAgentDriver>>;

export function createDriverRegistry(config: AgenticConfig): DriverRegistry {
  const drivers = config.execution.drivers;
  return {
    "agy-cli": new AntigravityCliDriver(drivers["agy-cli"]),
    "gemini-cli": new GeminiCliDriver(drivers["gemini-cli"]),
    "claude-code": new ClaudeCodeDriver(drivers["claude-code"]),
    "codex-cli": new CodexCliDriver(drivers["codex-cli"]),
    "cursor-agent": new CursorAgentDriver(drivers["cursor-agent"]),
    mock: new MockCliDriver(),
  };
}

export class TriadRouter {
  constructor(private readonly config: AgenticConfig) {}

  resolvePrimary(role: ExecutionRole, override?: CliDriverId): CliDriverId {
    if (override) return override;
    if (
      this.config.execution.preset === "single-cli" &&
      this.config.execution.single_cli_driver
    ) {
      return this.config.execution.single_cli_driver;
    }
    return this.config.execution.role_routing[role];
  }

  resolveExecutionChain(
    role: ExecutionRole,
    override?: CliDriverId,
  ): CliDriverId[] {
    const primary = this.resolvePrimary(role, override);
    if (primary === "mock") {
      return ["mock"];
    }
    const chain = [primary, ...this.config.execution.fallback_chain];
    return [...new Set(chain)];
  }
}

export interface VerificationHookResult {
  passed: boolean;
  feedbackPrompt?: string;
}

export interface CrossHarnessOptions {
  role: ExecutionRole;
  overrideDriver?: CliDriverId;
  maxInnerIterations: number;
  baseRequest: Omit<CliExecutionRequest, "role" | "resumeSessionId">;
  verify: (
    result: CliExecutionResult,
    driverId: CliDriverId,
    iteration: number,
  ) => Promise<VerificationHookResult>;
  onEvent?: (event: FlightRecorderEvent) => void;
}

export interface CrossHarnessOutcome {
  passed: boolean;
  driverUsed: CliDriverId;
  fallbackDriversAttempted: CliDriverId[];
  lastResult?: CliExecutionResult;
  attemptsSummary: string[];
}

export class CrossHarnessExecutor {
  constructor(
    private readonly router: TriadRouter,
    private readonly registry: DriverRegistry,
    private readonly beforeAttempt?: (runId: string, driver: CliDriverId) => void,
  ) {}

  async runWithFallback(
    options: CrossHarnessOptions,
  ): Promise<CrossHarnessOutcome> {
    const chain = this.router.resolveExecutionChain(
      options.role,
      options.overrideDriver,
    );
    const attempted: CliDriverId[] = [];
    const attemptsSummary: string[] = [];
    let lastResult: CliExecutionResult | undefined;

    for (const driverId of chain) {
      const driver = this.registry[driverId];
      if (!driver) {
        attemptsSummary.push(`Skipped unregistered driver: ${driverId}`);
        continue;
      }

      attempted.push(driverId);
      let sessionId: string | undefined;
      let currentPrompt = options.baseRequest.prompt;

      for (let iter = 1; iter <= options.maxInnerIterations; iter++) {
        this.beforeAttempt?.(options.baseRequest.runId, driverId);
        const result = await driver.execute({
          ...options.baseRequest,
          role: options.role,
          prompt: currentPrompt,
          resumeSessionId: sessionId,
          onEvent: options.onEvent,
        });
        lastResult = result;
        sessionId = result.sessionId ?? sessionId;

        if (!result.success) {
          attemptsSummary.push(
            `${driverId} iter#${iter}: CLI exit=${result.exitCode} (${result.stderr || "error"})`,
          );
          break;
        }

        const verdict = await options.verify(result, driverId, iter);
        if (verdict.passed) {
          return {
            passed: true,
            driverUsed: driverId,
            fallbackDriversAttempted: attempted.slice(0, -1),
            lastResult: result,
            attemptsSummary,
          };
        }

        attemptsSummary.push(
          `${driverId} iter#${iter}: verification rejected (${verdict.feedbackPrompt ?? "failed gate"})`,
        );
        currentPrompt =
          verdict.feedbackPrompt ??
          "External verification failed. Inspect the diagnostics and fix the root cause without weakening tests.";
      }

      // Emit handoff event before falling back to the next CLI in the Triad
      if (attempted.length < chain.length) {
        options.onEvent?.({
          timestamp: new Date().toISOString(),
          runId: options.baseRequest.runId,
          stepId: options.baseRequest.stepId,
          driver: "system",
          type: "verifier",
          summary: `Driver ${driverId} exhausted inner budget; handing off to next CLI in fallback chain.`,
        });
      }
    }

    return {
      passed: false,
      driverUsed: attempted[attempted.length - 1] ?? chain[0] ?? "mock",
      fallbackDriversAttempted: attempted,
      lastResult,
      attemptsSummary,
    };
  }
}
