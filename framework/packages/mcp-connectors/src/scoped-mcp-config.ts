import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export interface ScopedMcpConfigOptions {
  runId: string;
  outputPath: string;
  platformMcpEntry: string;
  sqlitePath: string;
  repoRoot: string;
  includeFigmaEnv?: boolean;
}

/**
 * Generates a least-privilege per-run `mcp.json` passed to `--strict-mcp-config --mcp-config <path>`
 * so any headless CLI (Claude Code / Gemini CLI / Codex CLI) receives scoped platform context & verifiers
 * without exposing host credentials or unrelated user MCP servers.
 */
export function writeScopedMcpConfig(options: ScopedMcpConfigOptions): string {
  const absOut = resolve(options.outputPath);
  mkdirSync(dirname(absOut), { recursive: true });

  const env: Record<string, string> = {
    AOS_SQLITE_PATH: resolve(options.sqlitePath),
    AOS_REPO_ROOT: resolve(options.repoRoot),
    AOS_SCOPED_RUN_ID: options.runId,
  };
  if (options.includeFigmaEnv && process.env.FIGMA_ACCESS_TOKEN) {
    env.FIGMA_ACCESS_TOKEN = process.env.FIGMA_ACCESS_TOKEN;
  }

  const payload = {
    mcpServers: {
      "client-agent-os": {
        command: process.execPath,
        args: [resolve(options.platformMcpEntry)],
        env,
      },
    },
  };

  writeFileSync(absOut, JSON.stringify(payload, null, 2), "utf-8");
  return absOut;
}
