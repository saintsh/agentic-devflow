import { resolve } from "node:path";
import { loadAgenticConfig } from "@client-agent-os/core-types";
import { SqliteWorkflowStore } from "@client-agent-os/durable-engine";
import {
  fetchFigmaFrameSpec,
  renderEvidenceCardPrMarkdown,
} from "@client-agent-os/mcp-connectors";
import { KmpOhosStackPack } from "@client-agent-os/stack-pack-kmp-ohos";
import {
  evaluateAntiRewardHacking,
  runKmpTier0Verification,
} from "@client-agent-os/verifier-engine";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface PlatformMcpServerOptions {
  sqlitePath?: string;
  repoRoot?: string;
  configPath?: string;
}

const TOOL_DEFINITIONS = [
  {
    name: "aos_list_runs",
    description:
      "List recent ClientAgentOS lifecycle runs (Spec2KmpFeature, UIWalkthroughFix, Bug2VerifiedPR) and their autonomy decisions.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Max runs to return (default 15)" },
      },
    },
  },
  {
    name: "aos_claim_l2_run",
    description:
      "Claim a workflow run (especially ESCALATED_L2 or READY_FOR_RND_REVIEW) inside a developer's AI IDE (Cursor / Windsurf / Antigravity / Claude Code), returning the full Repro Bundle, step timeline, failed attempts, unified diff, and PR markdown.",
    inputSchema: {
      type: "object",
      properties: {
        runId: { type: "string", description: "Workflow run ID to claim" },
      },
      required: ["runId"],
    },
  },
  {
    name: "aos_validate_kmp_contracts",
    description:
      "Validate a KMP (Android + iOS + HarmonyOS) project against the 6 AI-Ready Architecture Contracts and return the verification pyramid plan.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: {
          type: "string",
          description: "Path to KMP project root (defaults to configured repo_root)",
        },
      },
    },
  },
  {
    name: "aos_audit_diff_anti_hack",
    description:
      "Run host-side Anti-Reward-Hacking static audit on a unified git diff (checks deleted assertions, @Ignore, empty catch, raw hex/magic dp, high-risk blocked paths).",
    inputSchema: {
      type: "object",
      properties: {
        unifiedDiff: { type: "string", description: "Unified git diff string" },
        matchKind: {
          type: "string",
          description: "Autonomy rule kind (qa_bug_fix | ui_token_fix | spec_to_feature)",
        },
      },
      required: ["unifiedDiff"],
    },
  },
  {
    name: "aos_fetch_figma_spec",
    description:
      "Fetch Figma frame geometry & DesignTokens (live Figma API if FIGMA_ACCESS_TOKEN is set, otherwise local design-tokens.json fallback).",
    inputSchema: {
      type: "object",
      properties: {
        fileKey: { type: "string" },
        nodeId: { type: "string" },
      },
      required: ["fileKey", "nodeId"],
    },
  },
  {
    name: "aos_run_tier0_kmp_tests",
    description:
      "Execute Tier-0 fast KMP verification (`./gradlew :shared:jvmTest --build-cache`) and return pass/fail status + generated visual snapshot artifacts.",
    inputSchema: {
      type: "object",
      properties: {
        projectDir: { type: "string" },
      },
    },
  },
];

export class PlatformMcpServer {
  private readonly config;
  private readonly sqlitePath: string;
  private readonly repoRoot: string;

  constructor(options: PlatformMcpServerOptions = {}) {
    this.config = loadAgenticConfig(options.configPath);
    this.sqlitePath = resolve(
      options.sqlitePath ??
        process.env.AOS_SQLITE_PATH ??
        this.config.storage.sqlite_path,
    );
    this.repoRoot = resolve(
      options.repoRoot ??
        process.env.AOS_REPO_ROOT ??
        this.config.project.repo_root,
    );
  }

  async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const id = req.id ?? null;

    if (req.method === "notifications/initialized") {
      return null;
    }

    if (req.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: "client-agent-os-mcp",
            version: "0.1.0-alpha.0",
          },
        },
      };
    }

    if (req.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: TOOL_DEFINITIONS },
      };
    }

    if (req.method === "tools/call") {
      const name = String(req.params?.name ?? "");
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      try {
        const data = await this.callTool(name, args);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(data, null, 2),
              },
            ],
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: err instanceof Error ? err.message : String(err),
              },
            ],
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32601,
        message: `Method not found: ${req.method}`,
      },
    };
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (name === "aos_list_runs") {
      const store = new SqliteWorkflowStore(this.sqlitePath);
      try {
        const limit = typeof args.limit === "number" ? args.limit : 15;
        const runs = store.listRuns(limit).map((r) => ({
          ...r,
          decision: store.getEvidenceCard(r.runId)?.decision ?? "IN_PROGRESS",
        }));
        return { sqlitePath: this.sqlitePath, runs };
      } finally {
        store.close();
      }
    }

    if (name === "aos_claim_l2_run") {
      const runId = String(args.runId ?? "");
      const store = new SqliteWorkflowStore(this.sqlitePath);
      try {
        const run = store.getRun(runId);
        if (!run) {
          throw new Error(`Workflow run not found: ${runId}`);
        }
        const steps = store.listSteps(runId);
        const events = store.listEvents(runId);
        const card = store.getEvidenceCard(runId);
        return {
          handoffMode: "L2_AI_IDE_TAKEOVER",
          run: {
            ...run,
            input: JSON.parse(run.inputJson),
          },
          steps,
          eventsCount: events.length,
          recentEvents: events.slice(-15),
          evidenceCard: card,
          prPreviewMarkdown: card ? renderEvidenceCardPrMarkdown(card) : null,
          ideInstructions:
            "Review the Repro Bundle, failed attempts, and anti-hack/visual diagnostics above. Apply the fix in KMP commonMain using DesignTokens, then run aos_run_tier0_kmp_tests and aos_audit_diff_anti_hack before opening PR.",
        };
      } finally {
        store.close();
      }
    }

    if (name === "aos_validate_kmp_contracts") {
      const target = resolve(
        typeof args.projectDir === "string" ? args.projectDir : this.repoRoot,
      );
      const pack = new KmpOhosStackPack();
      return {
        report: pack.validateContracts(target),
        verificationPlan: pack.planVerification(this.config.project.targets),
      };
    }

    if (name === "aos_audit_diff_anti_hack") {
      const diff = String(args.unifiedDiff ?? "");
      const matchKind = String(args.matchKind ?? "qa_bug_fix");
      const rule = this.config.autonomy.rules.find(
        (r) => r.match_kind === matchKind,
      );
      return evaluateAntiRewardHacking(
        diff,
        this.config.verification.anti_reward_hacking,
        rule?.blocked_paths ?? [],
      );
    }

    if (name === "aos_fetch_figma_spec") {
      return fetchFigmaFrameSpec({
        fileKey: String(args.fileKey ?? ""),
        nodeId: String(args.nodeId ?? ""),
        localTokensPath: resolve(this.repoRoot, "design-tokens.json"),
      });
    }

    if (name === "aos_run_tier0_kmp_tests") {
      const target = resolve(
        typeof args.projectDir === "string" ? args.projectDir : this.repoRoot,
      );
      return runKmpTier0Verification(target);
    }

    throw new Error(`Unknown MCP tool: ${name}`);
  }
}
