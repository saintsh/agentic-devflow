import type {
  CliDriverId,
  DriverEntryConfig,
  ExecutionRole,
  FlightRecorderEvent,
} from "@client-agent-os/core-types";

export interface CliCommandSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
}

export interface CliExecutionRequest {
  runId: string;
  stepId: string;
  role: ExecutionRole;
  cwd: string;
  prompt: string;
  systemPrompt?: string;
  resumeSessionId?: string;
  mcpConfigPath?: string;
  jsonSchema?: Record<string, unknown>;
  /** True only when cwd is an isolated git worktree / ephemeral container sandbox */
  isolatedSandbox: boolean;
  /** Fresh Codex structured text request without shell or app access. */
  textOnly?: boolean;
  timeoutSec?: number;
  maxBudgetUsd?: number;
  onEvent?: (event: FlightRecorderEvent) => void;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

export interface CliExecutionResult {
  driverId: CliDriverId;
  exitCode: number;
  success: boolean;
  sessionId?: string;
  finalText: string;
  parsedJson?: unknown;
  events: FlightRecorderEvent[];
  durationMs: number;
  tokenUsage?: TokenUsage;
  stderr: string;
  timedOut: boolean;
}

export interface DriverProbeResult {
  driverId: CliDriverId;
  command: string;
  installed: boolean;
  binaryPath?: string;
  version?: string;
  authMode: DriverEntryConfig["auth_mode"];
  ready: boolean;
  note: string;
}

export interface StreamParseContext {
  runId: string;
  stepId: string;
}

export interface ParsedLineOutcome {
  events: FlightRecorderEvent[];
  sessionId?: string;
  /** A complete message supersedes earlier progress messages. Streaming drivers may still emit deltas. */
  completedMessage?: string;
  finalTextChunk?: string;
  tokenUsage?: TokenUsage;
}

export interface CliAgentDriver {
  readonly id: CliDriverId;
  readonly config: DriverEntryConfig;
  probe(): Promise<DriverProbeResult>;
  buildCommand(request: CliExecutionRequest): CliCommandSpec;
  parseStreamLine(line: string, ctx: StreamParseContext): ParsedLineOutcome;
  execute(request: CliExecutionRequest): Promise<CliExecutionResult>;
}
