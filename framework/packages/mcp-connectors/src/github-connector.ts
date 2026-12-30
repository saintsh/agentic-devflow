import type { EvidenceCard } from "@client-agent-os/core-types";

export interface GitHubPrDraft {
  owner: string;
  repo: string;
  headBranch: string;
  baseBranch: string;
  title: string;
  bodyMarkdown: string;
}

export interface GitHubPrResult {
  mode: "live-github-api" | "dry-run-preview";
  url?: string;
  number?: number;
  draft: GitHubPrDraft;
}

export function renderEvidenceCardPrMarkdown(card: EvidenceCard): string {
  const lines: string[] = [
    `## ClientAgentOS Evidence Card (\`${card.runId}\`)`,
    "",
    `| Dimension | Result |`,
    `| :--- | :--- |`,
    `| **Workflow** | \`${card.workflowKind}\` |`,
    `| **Autonomy Level** | **${card.autonomyLevel}** |`,
    `| **Decision** | \`${card.decision}\` |`,
    `| **CLI Driver Used** | \`${card.driverUsed}\` ${card.fallbackDriversAttempted.length > 0 ? `(fallback from ${card.fallbackDriversAttempted.join(" -> ")})` : ""} |`,
    `| **Repro Transition** | \`${card.reproTransition}\` |`,
    `| **Anti-Reward-Hacking** | ${card.antiHackVerdict.passed ? "PASSED (0 errors)" : `BLOCKED (${card.antiHackVerdict.violations.length} violation(s))`} |`,
  ];

  if (card.visualCritique) {
    lines.push(
      `| **Dual-Engine Visual Critique** | ${card.visualCritique.passed ? "PASSED" : "FAILED"} (score=${card.visualCritique.score}) |`,
    );
  }

  if (card.tier0Verification?.executed) {
    lines.push(
      `| **Tier-0 KMP Gradle** | ${card.tier0Verification.passed ? "PASSED" : "FAILED"} (${card.tier0Verification.durationMs}ms) |`,
    );
  }

  lines.push("", "### Summary", card.summary, "");

  if (card.changedFiles.length > 0) {
    lines.push("### Changed Files");
    for (const f of card.changedFiles) {
      lines.push(`- \`${f}\``);
    }
    lines.push("");
  }

  if (card.artifacts.length > 0) {
    lines.push("### Verification Artifacts");
    for (const a of card.artifacts) {
      lines.push(`- \`${a}\``);
    }
    lines.push("");
  }

  if (card.escalationDossier) {
    lines.push(
      "### L2 Human R&D Escalation Dossier",
      `- **Reason**: ${card.escalationDossier.reason}`,
      `- **IDE Handoff Command**: \`${card.escalationDossier.handoffCommand}\``,
      "",
    );
  }

  return lines.join("\n");
}

export async function createOrPreviewGitHubPr(
  card: EvidenceCard,
  options: {
    owner: string;
    repo: string;
    headBranch: string;
    baseBranch?: string;
    title?: string;
  },
): Promise<GitHubPrResult> {
  const draft: GitHubPrDraft = {
    owner: options.owner,
    repo: options.repo,
    headBranch: options.headBranch,
    baseBranch: options.baseBranch ?? "main",
    title: options.title ?? `[ClientAgentOS ${card.autonomyLevel}] ${card.summary.slice(0, 72)}`,
    bodyMarkdown: renderEvidenceCardPrMarkdown(card),
  };

  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    return { mode: "dry-run-preview", draft };
  }

  const res = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(draft.owner)}/${encodeURIComponent(draft.repo)}/pulls`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: draft.title,
        head: draft.headBranch,
        base: draft.baseBranch,
        body: draft.bodyMarkdown,
      }),
    },
  );

  if (!res.ok) {
    return { mode: "dry-run-preview", draft };
  }

  const created = (await res.json()) as { html_url?: string; number?: number };
  return {
    mode: "live-github-api",
    url: created.html_url,
    number: created.number,
    draft,
  };
}
