import type { PlatformTarget } from "@client-agent-os/core-types";

export interface ContractCheckItem {
  contractId: string;
  name: string;
  passed: boolean;
  score: number;
  details: string[];
}

export interface ArchitectureValidationReport {
  stackPackId: string;
  projectRoot: string;
  passed: boolean;
  overallScore: number;
  commonCodeRatio: number;
  targetsDetected: PlatformTarget[];
  checks: ContractCheckItem[];
}

export interface VerificationCommandStep {
  tier: "tier0" | "tier1";
  target: "jvm-skiko" | PlatformTarget;
  name: string;
  command: string;
  args: string[];
  estimatedSec: number;
}

export interface StackPack {
  readonly id: string;
  readonly displayName: string;
  readonly supportedTargets: PlatformTarget[];
  validateContracts(projectRoot: string): ArchitectureValidationReport;
  planVerification(targets: PlatformTarget[]): VerificationCommandStep[];
}
