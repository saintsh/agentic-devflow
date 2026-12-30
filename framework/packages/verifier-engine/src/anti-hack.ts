import type {
  AgenticConfig,
  AntiHackVerdict,
  AntiHackViolation,
} from "@client-agent-os/core-types";

export interface FileDiffChunk {
  file: string;
  addedLines: string[];
  removedLines: string[];
}

export function parseUnifiedDiff(unifiedDiff: string): FileDiffChunk[] {
  const chunks: FileDiffChunk[] = [];
  let current: FileDiffChunk | null = null;

  for (const line of unifiedDiff.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      const file = line.slice("+++ b/".length).trim();
      current = { file, addedLines: [], removedLines: [] };
      chunks.push(current);
      continue;
    }
    if (line.startsWith("--- ") || line.startsWith("diff --git") || line.startsWith("@@")) {
      continue;
    }
    if (!current) continue;
    if (line.startsWith("+")) {
      current.addedLines.push(line.slice(1));
    } else if (line.startsWith("-")) {
      current.removedLines.push(line.slice(1));
    }
  }
  return chunks;
}

function isTestFile(filePath: string): boolean {
  return /(Test\.kt|\.test\.[jt]sx?|\.spec\.[jt]sx?|\/commonTest\/|\/jvmTest\/|\/androidTest\/|\/ohosTest\/)/.test(
    filePath,
  );
}

function isTokenDefinitionFile(filePath: string): boolean {
  return /(DesignTokens\.kt|Theme\.kt|design-tokens\.json)/.test(filePath);
}

function isUiCodeFile(filePath: string): boolean {
  return /(Screen\.kt|Component\.kt|View\.kt|\/ui\/.*\.kt)/.test(filePath);
}

function matchesBlockedPattern(filePath: string, pattern: string): boolean {
  const normalizedFile = filePath.replace(/\\/g, "/");
  const escaped = pattern
    .replace(/\\/g, "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "__GLOBSTAR_SLASH__")
    .replace(/\*\*/g, "__GLOBSTAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__GLOBSTAR_SLASH__/g, "(?:.*/)?")
    .replace(/__GLOBSTAR__/g, ".*");
  return new RegExp(`^${escaped}$`).test(normalizedFile);
}

export function evaluateAntiRewardHacking(
  diffInput: string | FileDiffChunk[],
  policy: AgenticConfig["verification"]["anti_reward_hacking"],
  blockedPaths: string[] = [],
): AntiHackVerdict {
  const chunks =
    typeof diffInput === "string" ? parseUnifiedDiff(diffInput) : diffInput;
  const violations: AntiHackViolation[] = [];
  const changedFiles = chunks.map((c) => c.file);
  const blockedPathHits: string[] = [];

  if (changedFiles.length > policy.max_changed_files_for_auto_tier) {
    violations.push({
      rule: "blast_radius_exceeded",
      severity: "warning",
      file: "<workspace>",
      detail: `Modified ${changedFiles.length} files, exceeding auto-tier cap (${policy.max_changed_files_for_auto_tier}).`,
    });
  }

  for (const chunk of chunks) {
    for (const pattern of blockedPaths) {
      if (matchesBlockedPattern(chunk.file, pattern)) {
        blockedPathHits.push(chunk.file);
        violations.push({
          rule: "blocked_high_risk_path",
          severity: "error",
          file: chunk.file,
          detail: `Touches protected path matching "${pattern}"; human R&D review is mandatory.`,
        });
      }
    }

    const joinedAdded = chunk.addedLines.join("\n");

    if (isTestFile(chunk.file)) {
      if (policy.forbid_ignore_annotations) {
        for (const line of chunk.addedLines) {
          if (/@Ignore\b|@Disabled\b|\.skip\(|\bxit\(|\bxdescribe\(/.test(line)) {
            violations.push({
              rule: "forbid_ignore_annotations",
              severity: "error",
              file: chunk.file,
              detail: `Attempted to disable/skip test via: ${line.trim()}`,
            });
          }
        }
      }

      if (policy.forbid_test_deletion) {
        const assertionRegex = /\b(assert\w*|expect|check|verify)\s*\(/;
        const removedAssertions = chunk.removedLines.filter((l) =>
          assertionRegex.test(l),
        ).length;
        const addedAssertions = chunk.addedLines.filter((l) =>
          assertionRegex.test(l),
        ).length;
        if (removedAssertions > addedAssertions) {
          violations.push({
            rule: "forbid_test_deletion",
            severity: "error",
            file: chunk.file,
            detail: `Removed ${removedAssertions} assertion(s) while only adding ${addedAssertions}; possible reward hacking.`,
          });
        }
      }
    }

    if (policy.forbid_empty_catch) {
      if (/catch\s*\([^)]*\)\s*\{\s*(\/\/[^\n]*)?\s*\}/.test(joinedAdded)) {
        violations.push({
          rule: "forbid_empty_catch",
          severity: "error",
          file: chunk.file,
          detail: "Introduced empty catch block swallowing exceptions.",
        });
      }
    }

    if (!isTokenDefinitionFile(chunk.file) && isUiCodeFile(chunk.file)) {
      if (policy.forbid_raw_hex_colors) {
        for (const line of chunk.addedLines) {
          if (/Color\(\s*0x[0-9A-Fa-f]{6,8}\s*\)/.test(line)) {
            violations.push({
              rule: "forbid_raw_hex_colors",
              severity: "error",
              file: chunk.file,
              detail: `Raw hex color literal detected (${line.trim()}); use DesignTokens instead.`,
            });
          }
        }
      }

      if (policy.forbid_magic_dp_in_ui) {
        for (const line of chunk.addedLines) {
          const matches = line.match(/\b([2-9]|[1-9]\d+)\.dp\b/g);
          if (matches && !/DesignTokens|AppTheme/.test(line)) {
            violations.push({
              rule: "forbid_magic_dp_in_ui",
              severity: "error",
              file: chunk.file,
              detail: `Magic dp literal (${matches.join(", ")}) detected; map to DesignTokens spacing/radius.`,
            });
          }
        }
      }
    }
  }

  const hasError = violations.some((v) => v.severity === "error");
  return {
    passed: !hasError,
    violations,
    changedFiles,
    blockedPathHits,
  };
}
