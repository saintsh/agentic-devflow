import type { Build, PriorBuild } from '../src/build.js';

export function readLocal(file: string, limit?: number): string;
export function loadSnapshot(file: string): { build?: Build };
export function requestFromFeedback(reportFile: string, files: readonly string[]): {
  format: 'amw.retest.v1';
  workflow: string;
  build: PriorBuild;
  checks: string[];
  gate: string[];
  returns: { role: 'qa' | 'design'; note: string }[];
};
