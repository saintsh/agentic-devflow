import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { startControlPlane } from "@client-agent-os/control-plane";
import { writeScopedMcpConfig } from "@client-agent-os/mcp-connectors";
import { PlatformMcpServer } from "@client-agent-os/platform-mcp-server";

describe("MCP Connectors, L2 IDE MCP Server & Control Plane HTTP API", () => {
  it("handles MCP JSON-RPC initialize, tools/list, KMP contract audit & L2 claim", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "aos-mcp-"));
    const sqlitePath = join(tmp, "state.sqlite");
    const repoRoot = resolve(process.cwd(), "examples/kmp-showcase-app");

    try {
      const scopedPath = writeScopedMcpConfig({
        runId: "run-scoped-1",
        outputPath: join(tmp, "mcp.json"),
        platformMcpEntry: resolve(
          process.cwd(),
          "packages/platform-mcp-server/dist/bin.js",
        ),
        sqlitePath,
        repoRoot,
      });
      expect(existsSync(scopedPath)).toBe(true);
      const parsedMcp = JSON.parse(readFileSync(scopedPath, "utf-8")) as {
        mcpServers: Record<string, { env: Record<string, string> }>;
      };
      expect(parsedMcp.mcpServers["client-agent-os"]?.env.AOS_SCOPED_RUN_ID).toBe(
        "run-scoped-1",
      );

      const mcp = new PlatformMcpServer({ sqlitePath, repoRoot });
      const initRes = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
      });
      expect(initRes?.result).toBeDefined();

      const listRes = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      });
      const tools = (listRes?.result as { tools: Array<{ name: string }> }).tools;
      expect(tools.map((t) => t.name)).toContain("aos_claim_l2_run");
      expect(tools.map((t) => t.name)).toContain("aos_validate_kmp_contracts");

      const validateRes = await mcp.handleRequest({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "aos_validate_kmp_contracts",
          arguments: { projectDir: repoRoot },
        },
      });
      const text = (
        validateRes?.result as { content: Array<{ text: string }> }
      ).content[0]!.text;
      const body = JSON.parse(text) as { report: { overallScore: number } };
      expect(body.report.overallScore).toBe(100);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("serves Control Plane REST API and runs Bug2VerifiedPR with Anti-Hack + Cross-CLI Fallback", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "aos-cp-"));
    const sqlitePath = join(tmp, "cp.sqlite");
    const cp = await startControlPlane({
      port: 0,
      sqlitePath,
      configPath: resolve(process.cwd(), "agentic.config.example.yaml"),
    });

    try {
      const healthRes = await fetch(`${cp.url}/api/health`);
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as { ok: boolean; targets: string[] };
      expect(health.ok).toBe(true);
      expect(health.targets).toEqual(["android", "ios", "harmonyos"]);

      const kmpRes = await fetch(`${cp.url}/api/kmp/contracts`);
      expect(kmpRes.status).toBe(200);
      const kmp = (await kmpRes.json()) as {
        report: { overallScore: number };
        tier0Svg: string | null;
      };
      expect(kmp.report.overallScore).toBe(100);
      expect(kmp.tier0Svg).toContain("<svg");

      const fixturesRes = await fetch(`${cp.url}/api/fixtures`);
      const fixtures = (await fixturesRes.json()) as { bugFix: unknown };

      const runRes = await fetch(`${cp.url}/api/runs/bug-fix`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          driverMode: "mock-triad",
          simulateCheatingFallback: true,
          input: fixtures.bugFix,
        }),
      });
      expect(runRes.status).toBe(200);
      const payload = (await runRes.json()) as {
        card: {
          runId: string;
          decision: string;
          driverUsed: string;
          fallbackDriversAttempted: string[];
        };
        prMarkdown: string;
      };

      expect(payload.card.decision).toBe("READY_FOR_QA_DESIGNER");
      expect(payload.card.driverUsed).toBe("codex-cli");
      expect(payload.card.fallbackDriversAttempted).toEqual(["claude-code"]);
      expect(payload.prMarkdown).toContain("ClientAgentOS Evidence Card");

      const detailRes = await fetch(`${cp.url}/api/runs/${payload.card.runId}`);
      expect(detailRes.status).toBe(200);
    } finally {
      await cp.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
