import { describe, expect, it } from "vitest";
import {
  ClaudeCodeDriver,
  CodexCliDriver,
  CrossHarnessExecutor,
  GeminiCliDriver,
  MockCliDriver,
  TriadRouter,
} from "@client-agent-os/cli-drivers";
import { createDefaultConfig } from "@client-agent-os/core-types";

describe("CLI-First Triad Drivers", () => {
  it("builds strict sandboxed Claude Code command and strips host secrets", () => {
    process.env.GITHUB_TOKEN = "fixture_should_be_stripped";
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-key";

    const driver = new ClaudeCodeDriver({
      command: "claude",
      auth_mode: "api-key",
      timeout_sec: 600,
      max_budget_usd: 1.5,
      bare_in_api_mode: true,
      strict_mcp_config: true,
    });

    const spec = driver.buildCommand({
      runId: "run-1",
      stepId: "fix",
      role: "coding_and_fix",
      cwd: "/tmp/sandbox",
      prompt: "Fix checkout bug",
      resumeSessionId: "sess-abc",
      mcpConfigPath: "/tmp/scoped-mcp.json",
      isolatedSandbox: true,
    });

    expect(spec.command).toBe("claude");
    expect(spec.args).toContain("--bare");
    expect(spec.args).toContain("--strict-mcp-config");
    expect(spec.args).toContain("--resume");
    expect(spec.args).toContain("sess-abc");
    expect(spec.args).toContain("--max-budget-usd");
    expect(spec.args).toContain("1.5");
    expect(spec.args).toContain("--dangerously-skip-permissions");
    expect(spec.env.ANTHROPIC_API_KEY).toBe("sk-ant-test-key");
    expect(spec.env.GITHUB_TOKEN).toBeUndefined();

    delete process.env.GITHUB_TOKEN;
    delete process.env.ANTHROPIC_API_KEY;
  });

  it("builds headless Codex CLI and Gemini CLI commands with resume support", () => {
    const codex = new CodexCliDriver();
    const codexFresh = codex.buildCommand({
      runId: "run-2",
      stepId: "repro",
      role: "repro_and_audit",
      cwd: "/tmp/sandbox",
      prompt: "Write failing test",
      isolatedSandbox: true,
    });
    expect(codexFresh.args.slice(0, 4)).toEqual(["exec", "--json", "--cd", "/tmp/sandbox"]);
    expect(codexFresh.args).toContain("workspace-write");
    expect(codexFresh.args).toContain('approval_policy="never"');
    expect(codexFresh.args).not.toContain("--full-auto");

    const codexResume = codex.buildCommand({
      runId: "run-2",
      stepId: "repro-2",
      role: "repro_and_audit",
      cwd: "/tmp/sandbox",
      prompt: "Refine failing test",
      resumeSessionId: "thread-99",
      isolatedSandbox: true,
    });
    expect(codexResume.args.slice(0, 3)).toEqual(["exec", "resume", "--json"]);
    expect(codexResume.args).toContain("thread-99");
    expect(codexResume.args).not.toContain("--cd");

    const gemini = new GeminiCliDriver();
    const geminiSpec = gemini.buildCommand({
      runId: "run-3",
      stepId: "spec",
      role: "spec_and_visual",
      cwd: "/tmp/sandbox",
      prompt: "Analyze Figma & PRD",
      resumeSessionId: "gem-42",
      isolatedSandbox: true,
    });
    expect(geminiSpec.args).toContain("--output-format");
    expect(geminiSpec.args).toContain("stream-json");
    expect(geminiSpec.args).toContain("--resume");
    expect(geminiSpec.args).toContain("gem-42");
  });

  it("parses NDJSON Flight Recorder streams across all 3 Triad CLIs", () => {
    const ctx = { runId: "r1", stepId: "s1" };
    const claude = new ClaudeCodeDriver();
    const cOut = claude.parseStreamLine(
      JSON.stringify({
        type: "result",
        session_id: "c-sess-1",
        result: "Patched CheckoutReducer.kt",
        total_cost_usd: 0.12,
        usage: { input_tokens: 1500, output_tokens: 300 },
      }),
      ctx,
    );
    expect(cOut.sessionId).toBe("c-sess-1");
    expect(cOut.tokenUsage?.costUsd).toBe(0.12);
    expect(cOut.events[0]?.type).toBe("final");

    const codex = new CodexCliDriver();
    const xOut = codex.parseStreamLine(
      JSON.stringify({
        type: "item.completed",
        thread_id: "t-1",
        item: { type: "file_change", changes: ["CheckoutReducerTest.kt"] },
      }),
      ctx,
    );
    expect(xOut.sessionId).toBe("t-1");
    expect(xOut.events[0]?.type).toBe("file_edit");

    const gemini = new GeminiCliDriver();
    const gOut = gemini.parseStreamLine(
      JSON.stringify({
        type: "tool_use",
        session_id: "g-1",
        tool_name: "write_file",
        parameters: { path: "CheckoutScreen.kt" },
      }),
      ctx,
    );
    expect(gOut.sessionId).toBe("g-1");
    expect(gOut.events[0]?.type).toBe("file_edit");
  });

  it("routes Triad roles accurately and executes Cross-CLI Fallback on failure", async () => {
    const config = createDefaultConfig();
    const router = new TriadRouter(config);

    expect(router.resolvePrimary("spec_and_visual")).toBe("gemini-cli");
    expect(router.resolvePrimary("coding_and_fix")).toBe("claude-code");
    expect(router.resolvePrimary("repro_and_audit")).toBe("codex-cli");

    const executor = new CrossHarnessExecutor(router, {
      "claude-code": new MockCliDriver({ id: "claude-code", failCount: 5 }),
      "codex-cli": new MockCliDriver({ id: "codex-cli" }),
      "gemini-cli": new MockCliDriver({ id: "gemini-cli" }),
    });

    const outcome = await executor.runWithFallback({
      role: "coding_and_fix",
      maxInnerIterations: 2,
      baseRequest: {
        runId: "run-fallback",
        stepId: "fix",
        cwd: process.cwd(),
        prompt: "Fix state bug",
        isolatedSandbox: false,
      },
      verify: async (res) => ({ passed: res.success }),
    });

    expect(outcome.passed).toBe(true);
    expect(outcome.driverUsed).toBe("codex-cli");
    expect(outcome.fallbackDriversAttempted).toEqual(["claude-code"]);
  });
});
