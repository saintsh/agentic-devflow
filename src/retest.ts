import { createHash } from 'node:crypto';
import { priorBuild, readLocalJson, type PriorBuild } from './build.js';
import { requestFromFeedback } from '../workbench/inputs.mjs';
import { gateIds } from './gate.js';
import type { Workflow } from './workflow.js';

export type RetestInput = string | { report: string; feedback: string[] };
type Observation = { role: 'qa' | 'design'; note: string };
export type Retest = { from: PriorBuild; returns: Observation[]; requestSha256: string; originalChecks: number[] };

function observation(value: Observation): Observation {
  const { role, note } = value ?? {};
  if ((role !== 'qa' && role !== 'design') || typeof note !== 'string' || !note.trim() ||
      note.length > 360 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(note)) {
    throw new Error('Expected a QA or design return with a single-line note');
  }
  return { role, note: note.trim() };
}

// Requests contain observations and labels only. All commands come from the local workflow.
export async function loadRetest(source: RetestInput, workflow: Workflow): Promise<Retest> {
  const data = typeof source === 'string' ? await readLocalJson(source) : requestFromFeedback(source.report, source.feedback);
  if (data?.format !== 'amw.retest.v1' || data.workflow !== workflow.name ||
      !Array.isArray(data.checks) || !data.checks.length || !Array.isArray(data.gate) ||
      !Array.isArray(data.returns) || !data.returns.length || data.returns.length > 2) {
    throw new Error('Expected a retest request for this workflow with at least one return');
  }
  const from = priorBuild(data.build);
  const returns: Observation[] = data.returns.map(observation);
  if (new Set(returns.map(r => r.role)).size !== returns.length) throw new Error('Repeated return role');

  // New regression coverage is welcome. Never silently drop or reorder existing checks.
  const steps = workflow.steps.map(s => s.name);
  // One-based positions in the replacement workflow, excluding the artifact inspection.
  const originalChecks: number[] = [];
  let cursor = 0;
  for (const name of data.checks) {
    const at = steps.indexOf(name, cursor);
    if (at < 0) throw new Error('Retest must keep the original check names in order');
    cursor = at + 1;
    originalChecks.push(cursor);
  }
  if (data.gate.length) {
    const { name, gate } = workflow.steps.at(-1)!;
    if (!gate || name !== data.checks.at(-1) || gateIds(data.gate).some(id => !gate.includes(id))) {
      throw new Error('Retest must keep all original preflight checks');
    }
  }
  // Bind an optional private appendix without copying review text to the run report.
  const requestSha256 = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  return { from, returns, requestSha256, originalChecks };
}
