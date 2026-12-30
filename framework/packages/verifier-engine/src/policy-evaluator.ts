import type {
  AgenticConfig,
  AntiHackVerdict,
  AutonomyLevel,
  EvidenceDecision,
  VisualCritiqueResult,
  WorkflowKind,
} from "@client-agent-os/core-types";

export interface DecisionInput {
  config: AgenticConfig;
  workflowKind: WorkflowKind;
  matchKind: string;
  executionPassed: boolean;
  reproTransition: "NONE" | "RED_TO_GREEN" | "FAILED_TO_REPRO" | "STILL_RED";
  antiHackVerdict: AntiHackVerdict;
  visualCritique?: VisualCritiqueResult;
}

export interface PolicyOutcome {
  autonomyLevel: AutonomyLevel;
  decision: EvidenceDecision;
  reason: string;
}

export function evaluateAutonomyDecision(input: DecisionInput): PolicyOutcome {
  const matchedRule = input.config.autonomy.rules.find(
    (r) => r.match_kind === input.matchKind,
  );
  const configuredLevel: AutonomyLevel =
    matchedRule?.level ?? input.config.autonomy.default_level;

  if (!input.executionPassed || !input.antiHackVerdict.passed) {
    return {
      autonomyLevel: "L1",
      decision: "ESCALATED_L2",
      reason: !input.antiHackVerdict.passed
        ? `Blocked by Anti-Reward-Hacking guard (${input.antiHackVerdict.violations.length} violation(s)).`
        : "Execution or verification gates failed after retry & cross-CLI fallback.",
    };
  }

  if (input.antiHackVerdict.blockedPathHits.length > 0) {
    return {
      autonomyLevel: "L2",
      decision: "READY_FOR_RND_REVIEW",
      reason: `Touched high-risk path (${input.antiHackVerdict.blockedPathHits.join(", ")}); downgraded to human R&D review.`,
    };
  }

  if (
    matchedRule?.require_repro_red_to_green &&
    input.reproTransition !== "RED_TO_GREEN"
  ) {
    return {
      autonomyLevel: "L1",
      decision: "ESCALATED_L2",
      reason: `Policy requires Repro-First RED->GREEN transition (actual: ${input.reproTransition}).`,
    };
  }

  if (matchedRule?.require_visual_pass && !input.visualCritique?.passed) {
    return {
      autonomyLevel: "L1",
      decision: "ESCALATED_L2",
      reason: "Visual critique gate did not pass threshold.",
    };
  }

  if (configuredLevel === "L4") {
    return {
      autonomyLevel: "L4",
      decision: "AUTO_DELIVERED",
      reason: "Passed all deterministic & visual gates under L4 Zero-Touch policy.",
    };
  }

  if (configuredLevel === "L3") {
    return {
      autonomyLevel: "L3",
      decision: "READY_FOR_QA_DESIGNER",
      reason: "Passed machine gates under L3 policy; delivered directly to QA/Designer for verification (Zero-Dev-Touch).",
    };
  }

  return {
    autonomyLevel: "L2",
    decision: "READY_FOR_RND_REVIEW",
    reason: "Passed verification gates under L2 policy; Evidence Card ready for concise R&D approval.",
  };
}
