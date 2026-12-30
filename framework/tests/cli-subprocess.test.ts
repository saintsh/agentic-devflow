import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AntigravityCliDriver,
  ClaudeCodeDriver,
  CodexCliDriver,
  CrossHarnessExecutor,
  CursorAgentDriver,
  GeminiCliDriver,
  TriadRouter,
} from "@client-agent-os/cli-drivers";
import { loadAgenticConfig } from "@client-agent-os/core-types";
import { writeScopedMcpConfig } from "@client-agent-os/mcp-connectors";

const tempDirs: string[] = [];

function makeExecutableScript(dir: string, filename: string, body: string): string {
  const scriptPath = join(dir, filename);
  writeFileSync(scriptPath, `#!${process.execPath}\n${body}\n`, "utf-8");
  chmodSync(scriptPath, 0o755);
  return scriptPath;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Real CLI Subprocess Execution Harness (Claude / Codex / Gemini + Scoped MCP)", () => {
  it("runs ClaudeCodeDriver over a real subprocess with env stripping, --strict-mcp-config, --bare, and --resume", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aos-claude-subproc-"));
    tempDirs.push(dir);

    const mcpPath = writeScopedMcpConfig({
      runId: "run-subproc-1",
      outputPath: join(dir, "scoped-mcp.json"),
      platformMcpEntry: resolve("packages/platform-mcp-server/dist/bin.js"),
      sqlitePath: join(dir, "db.sqlite"),
      repoRoot: resolve("examples/kmp-showcase-app"),
    });

    const fakeClaude = makeExecutableScript(
      dir,
      "fake-claude.mjs",
      `
const args = process.argv.slice(2);
const leaked = ["GITHUB_TOKEN", "APPLE_KEY", "KEYSTORE_PASSWORD"].filter((k) => Boolean(process.env[k]));
if (leaked.length > 0) {
  console.error("LEAKED_ENV:" + leaked.join(","));
  process.exit(9);
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.error("MISSING_ANTHROPIC_API_KEY");
  process.exit(10);
}
const hasResume = args.includes("--resume");
const sessionId = hasResume ? args[args.indexOf("--resume") + 1] : "sess-claude-42";
const payload = {
  receivedArgs: args,
  hasStrictMcp: args.includes("--strict-mcp-config"),
  hasBare: args.includes("--bare"),
  hasDangerSkip: args.includes("--dangerously-skip-permissions"),
  resumed: hasResume,
};
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: sessionId }));
console.log(JSON.stringify({
  type: "assistant",
  session_id: sessionId,
  message: { content: [{ type: "tool_use", name: "Edit", input: { file: "CheckoutScreen.kt" } }] },
}));
console.log(JSON.stringify({
  type: "result",
  session_id: sessionId,
  result: JSON.stringify(payload),
  usage: { input_tokens: 1200, output_tokens: 350 },
  total_cost_usd: 0.018,
  is_error: false,
}));
`,
    );

    const prevGithub = process.env.GITHUB_TOKEN;
    const prevApple = process.env.APPLE_KEY;
    const prevKeystore = process.env.KEYSTORE_PASSWORD;
    const prevAnthropic = process.env.ANTHROPIC_API_KEY;
    process.env.GITHUB_TOKEN = "fixture_host_secret_must_not_leak";
    process.env.APPLE_KEY = "apple_private_key_must_not_leak";
    process.env.KEYSTORE_PASSWORD = "keystore_pw_must_not_leak";
    process.env.ANTHROPIC_API_KEY = "sk-ant-sandbox-test";

    try {
      const driver = new ClaudeCodeDriver({
        command: fakeClaude,
        auth_mode: "api-key",
        timeout_sec: 15,
        max_budget_usd: 1.5,
        bare_in_api_mode: true,
        strict_mcp_config: true,
      });

      const turn1 = await driver.execute({
        runId: "run-subproc-1",
        stepId: "kmp_codegen",
        role: "kmp_coder",
        cwd: dir,
        prompt: "Fix CheckoutScreen token radius",
        mcpConfigPath: mcpPath,
        isolatedSandbox: true,
      });

      expect(turn1.success).toBe(true);
      expect(turn1.sessionId).toBe("sess-claude-42");
      expect(turn1.tokenUsage?.inputTokens).toBe(1200);
      expect(turn1.tokenUsage?.outputTokens).toBe(350);
      expect(turn1.tokenUsage?.costUsd).toBe(0.018);
      expect(turn1.events.some((e) => e.type === "file_edit")).toBe(true);
      const parsed1 = turn1.parsedJson as {
        hasStrictMcp: boolean;
        hasBare: boolean;
        hasDangerSkip: boolean;
        resumed: boolean;
      };
      expect(parsed1.hasStrictMcp).toBe(true);
      expect(parsed1.hasBare).toBe(true);
      expect(parsed1.hasDangerSkip).toBe(true);
      expect(parsed1.resumed).toBe(false);

      // Turn 2 with --resume
      const turn2 = await driver.execute({
        runId: "run-subproc-1",
        stepId: "kmp_codegen_retry",
        role: "kmp_coder",
        cwd: dir,
        prompt: "Apply reviewer feedback",
        resumeSessionId: turn1.sessionId,
        isolatedSandbox: true,
      });
      expect(turn2.success).toBe(true);
      expect(turn2.sessionId).toBe("sess-claude-42");
      expect((turn2.parsedJson as { resumed: boolean }).resumed).toBe(true);
    } finally {
      if (prevGithub === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = prevGithub;
      if (prevApple === undefined) delete process.env.APPLE_KEY;
      else process.env.APPLE_KEY = prevApple;
      if (prevKeystore === undefined) delete process.env.KEYSTORE_PASSWORD;
      else process.env.KEYSTORE_PASSWORD = prevKeystore;
      if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevAnthropic;
    }
  });

  it("runs CodexCliDriver and GeminiCliDriver over real subprocesses and parses JSONL/stream-json", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aos-codex-gemini-subproc-"));
    tempDirs.push(dir);

    const fakeCodex = makeExecutableScript(
      dir,
      "fake-codex.mjs",
      `
const args = process.argv.slice(2);
if (process.env.GITHUB_TOKEN) process.exit(9);
const threadId = args.includes("resume") ? args[args.indexOf("resume") + 1] : "thr-codex-77";
console.log(JSON.stringify({ type: "thread.started", thread_id: threadId }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: '{"methodHints":[]}' } }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "file_change", changes: ["CheckoutContract.kt"] } }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "command_execution", command: "./gradlew :shared:jvmTest", exit_code: 0 } }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ ok: true, threadId, sandboxWrite: args.includes("workspace-write") }) } }));
console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 900, output_tokens: 210 } }));
`,
    );

    const fakeGemini = makeExecutableScript(
      dir,
      "fake-gemini.mjs",
      `
const args = process.argv.slice(2);
if (process.env.GITHUB_TOKEN) process.exit(9);
console.log(JSON.stringify({ type: "init", session_id: "gem-sess-11", model: "gemini-2.5-pro" }));
console.log(JSON.stringify({ type: "tool_use", tool_name: "read_file", parameters: { path: "design-tokens.json" } }));
console.log(JSON.stringify({ type: "message", role: "assistant", content: JSON.stringify({ yolo: args.includes("yolo"), mcpEnv: Boolean(process.env.CLIENT_AGENT_OS_MCP_CONFIG) }) }));
console.log(JSON.stringify({ type: "result", status: "success", stats: { input_tokens: 600, output_tokens: 180 } }));
`,
    );

    const codex = new CodexCliDriver({
      command: fakeCodex,
      auth_mode: "local-login",
      timeout_sec: 15,
      sandbox: "workspace-write",
    });
    const codexRes = await codex.execute({
      runId: "run-codex-1",
      stepId: "bug_fix",
      role: "bug_fixer",
      cwd: dir,
      prompt: "Fix coupon race",
      isolatedSandbox: true,
    });
    expect(codexRes.success).toBe(true);
    expect(codexRes.sessionId).toBe("thr-codex-77");
    expect(codexRes.tokenUsage?.inputTokens).toBe(900);
    expect(codexRes.events.some((e) => e.type === "file_edit")).toBe(true);
    expect(codexRes.events.filter(e => e.type === "final")).toHaveLength(2);
    expect(codexRes.finalText).not.toContain("methodHints");
    expect((codexRes.parsedJson as { sandboxWrite: boolean }).sandboxWrite).toBe(true);

    const gemini = new GeminiCliDriver({
      command: fakeGemini,
      auth_mode: "local-login",
      timeout_sec: 15,
      sandbox: "workspace-only",
    });
    const geminiRes = await gemini.execute({
      runId: "run-gem-1",
      stepId: "visual_critic",
      role: "visual_critic",
      cwd: dir,
      prompt: "Audit visual tokens",
      mcpConfigPath: join(dir, "mcp.json"),
      isolatedSandbox: true,
    });
    expect(geminiRes.success).toBe(true);
    expect(geminiRes.sessionId).toBe("gem-sess-11");
    expect((geminiRes.parsedJson as { yolo: boolean; mcpEnv: boolean })).toEqual({
      yolo: true,
      mcpEnv: true,
    });

    const fakeCursor = makeExecutableScript(
      dir,
      "fake-cursor.mjs",
      `
const args = process.argv.slice(2);
if (process.env.GITHUB_TOKEN) process.exit(9);
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "cur-sess-88" }));
console.log(JSON.stringify({ type: "tool_call", name: "edit_file", subtype: "completed" }));
console.log(JSON.stringify({
  type: "result",
  session_id: "cur-sess-88",
  result: JSON.stringify({ hasForce: args.includes("--force"), hasTrust: args.includes("--trust") }),
  usage: { input_tokens: 420, output_tokens: 130 },
  is_error: false,
}));
`,
    );
    const cursor = new CursorAgentDriver({
      command: fakeCursor,
      auth_mode: "local-login",
      timeout_sec: 15,
      sandbox: "enabled",
    });
    const cursorRes = await cursor.execute({
      runId: "run-cur-1",
      stepId: "ui_fix",
      role: "coding_and_fix",
      cwd: dir,
      prompt: "Fix card radius",
      isolatedSandbox: true,
    });
    expect(cursorRes.success).toBe(true);
    expect(cursorRes.sessionId).toBe("cur-sess-88");
    expect(cursorRes.events.some((e) => e.type === "file_edit")).toBe(true);
    expect((cursorRes.parsedJson as { hasForce: boolean; hasTrust: boolean })).toEqual({
      hasForce: true,
      hasTrust: true,
    });

    const fakeAgy = makeExecutableScript(
      dir,
      "fake-agy.mjs",
      `
const args = process.argv.slice(2);
if (process.env.GITHUB_TOKEN) process.exit(9);
const convId = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : "agy-conv-55";
console.log(JSON.stringify({ event: "init", conversation_id: convId, init: { cwd: process.cwd(), permission_mode: "auto" } }));
console.log(JSON.stringify({ event: "step_update", step_update: { conversation_id: convId, step_type: "tool_call", state: "DONE", tool_name: "replace_file_content" } }));
console.log(JSON.stringify({
  event: "result",
  result: {
    conversation_id: convId,
    status: "SUCCESS",
    response: JSON.stringify({ hasSkipPerms: args.includes("--dangerously-skip-permissions"), hasModel: args.includes("gemini-4-neon-medium") }),
    usage: { input_tokens: 800, output_tokens: 90 },
  },
}));
`,
    );
    const agy = new AntigravityCliDriver({
      command: fakeAgy,
      auth_mode: "local-login",
      model: "gemini-4-neon-medium",
      timeout_sec: 15,
    });
    const agyRes = await agy.execute({
      runId: "run-agy-1",
      stepId: "spec_plan",
      role: "spec_and_visual",
      cwd: dir,
      prompt: "Plan checkout contract",
      isolatedSandbox: true,
    });
    expect(agyRes.success).toBe(true);
    expect(agyRes.sessionId).toBe("agy-conv-55");
    expect(agyRes.tokenUsage?.inputTokens).toBe(800);
    expect(agyRes.events.some((e) => e.type === "file_edit")).toBe(true);
    expect((agyRes.parsedJson as { hasSkipPerms: boolean; hasModel: boolean })).toEqual({
      hasSkipPerms: true,
      hasModel: true,
    });
  });

  it("terminates timed-out CLI subprocesses cleanly and falls back across real child processes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aos-timeout-fallback-"));
    tempDirs.push(dir);

    const hangingScript = makeExecutableScript(
      dir,
      "hanging-cli.mjs",
      `setTimeout(() => console.log("too late"), 30000);`,
    );
    const failingPrimary = makeExecutableScript(
      dir,
      "failing-claude.mjs",
      `console.error("simulated rate limit 429"); process.exit(1);`,
    );
    const succeedingFallback = makeExecutableScript(
      dir,
      "ok-codex.mjs",
      `console.log(JSON.stringify({ type: "thread.started", thread_id: "thr-fallback" }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Recovered via Codex fallback" } }));`,
    );

    const timeoutDriver = new ClaudeCodeDriver({
      command: hangingScript,
      auth_mode: "local-login",
      timeout_sec: 1,
    });
    const timeoutRes = await timeoutDriver.execute({
      runId: "run-timeout",
      stepId: "step-timeout",
      role: "kmp_coder",
      cwd: dir,
      prompt: "hang",
      timeoutSec: 0.4,
    });
    expect(timeoutRes.timedOut).toBe(true);
    expect(timeoutRes.success).toBe(false);
    expect(timeoutRes.exitCode).toBe(124);

    // CrossHarnessExecutor live fallback from real failing Claude subprocess to real succeeding Codex subprocess
    const config = loadAgenticConfig("agentic.config.example.yaml");
    const router = new TriadRouter(config);
    const executor = new CrossHarnessExecutor(router, {
      "claude-code": new ClaudeCodeDriver({
        command: failingPrimary,
        auth_mode: "local-login",
        timeout_sec: 10,
      }),
      "codex-cli": new CodexCliDriver({
        command: succeedingFallback,
        auth_mode: "local-login",
        timeout_sec: 10,
      }),
    });

    const execOut = await executor.runWithFallback({
      role: "kmp_coder",
      maxInnerIterations: 1,
      baseRequest: {
        runId: "run-fallback",
        stepId: "kmp_codegen",
        cwd: dir,
        prompt: "Implement feature",
        isolatedSandbox: true,
      },
      verify: async (res) => ({ passed: res.success }),
    });
    expect(execOut.passed).toBe(true);
    expect(execOut.lastResult?.success).toBe(true);
    expect(execOut.driverUsed).toBe("codex-cli");
    expect(execOut.fallbackDriversAttempted).toEqual(["claude-code"]);
    expect(execOut.lastResult?.finalText).toContain("Recovered via Codex fallback");
  });

  it("performs a live STDIO JSON-RPC 2.0 initialize & tools/list handshake with platform-mcp-server via scoped mcp.json", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aos-mcp-stdio-"));
    tempDirs.push(dir);

    const mcpConfigPath = writeScopedMcpConfig({
      runId: "run-mcp-handshake",
      outputPath: join(dir, "mcp.json"),
      platformMcpEntry: resolve("packages/platform-mcp-server/dist/bin.js"),
      sqlitePath: join(dir, "mcp.sqlite"),
      repoRoot: resolve("examples/kmp-showcase-app"),
    });

    const parsedConfig = JSON.parse(readFileSync(mcpConfigPath, "utf-8")) as {
      mcpServers: {
        "client-agent-os": { command: string; args: string[]; env: Record<string, string> };
      };
    };
    const serverSpec = parsedConfig.mcpServers["client-agent-os"];

    const responses = await new Promise<Array<Record<string, unknown>>>((resolvePromise, reject) => {
      const child = spawn(serverSpec.command, serverSpec.args, {
        env: { ...process.env, ...serverSpec.env },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const collected: Array<Record<string, unknown>> = [];
      let buf = "";
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error("MCP server handshake timed out"));
      }, 8000);

      child.stdout.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf-8");
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          collected.push(JSON.parse(line) as Record<string, unknown>);
          if (collected.length >= 2) {
            clearTimeout(timer);
            child.kill("SIGTERM");
            resolvePromise(collected);
          }
        }
      });

      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });

      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
        }) + "\n",
      );
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        }) + "\n",
      );
    });

    expect(responses).toHaveLength(2);
    const listResp = responses.find((r) => r.id === 2) as {
      result?: { tools?: Array<{ name: string }> };
    };
    const toolNames = (listResp.result?.tools ?? []).map((t) => t.name);
    expect(toolNames).toContain("aos_list_runs");
    expect(toolNames).toContain("aos_claim_l2_run");
    expect(toolNames).toContain("aos_validate_kmp_contracts");
    expect(toolNames).toContain("aos_audit_diff_anti_hack");
    expect(toolNames.length).toBeGreaterThanOrEqual(6);
  });
});
