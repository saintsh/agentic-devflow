import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { priorBuild, readLocalJson, type PriorBuild } from './build.js';
import { readLocal, requestFromFeedback } from '../workbench/inputs.mjs';
import { gateIds } from './gate.js';
import { loadWorkflow, parseWorkflow, type Workflow } from './workflow.js';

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

// Return the one-based positions of the required steps, allowing insertions.
function requireChecks(workflow: Workflow, names: string[], requiredGate: string[], local = false) {
  const steps = workflow.steps.map(s => s.name);
  const hint = 'Review the additional checks and select -f retest.yaml for both plan and run.';
  let cursor = 0;
  const positions = names.map(name => {
    const at = steps.indexOf(name, cursor);
    if (at < 0) throw new Error(local ? 'Missing or reordered local retest step. ' + hint :
      'Retest must keep the original check names in order');
    cursor = at + 1;
    return cursor;
  });
  if (requiredGate.length) {
    const { name, gate } = workflow.steps.at(-1)!;
    if (!gate || name !== names.at(-1) || requiredGate.some(id => !gate.includes(id))) {
      throw new Error(local ? 'Missing local retest gate checks. ' + hint :
        'Retest must keep all original preflight checks');
    }
  }
  return positions;
}

// Only a local, same-name retest.yaml can set the extra checklist. Never
// switch executable workflows on the user's behalf or take paths from notes.
export function retestWorkflow(path: string): Workflow {
  const reference = join(dirname(path), 'retest.yaml');
  if (!lstatSync(reference, { throwIfNoEntry: false })) return loadWorkflow(path);
  let expected: Workflow;
  try {
    expected = parseWorkflow(readLocal(reference));
  } catch {
    throw new Error('Cannot check local retest.yaml. Use a valid regular workflow file up to 1 MiB, without symlinks.');
  }
  if (path === reference) return expected;
  const selected = loadWorkflow(path);
  if (selected.name === expected.name) {
    requireChecks(selected, expected.steps.map(step => step.name), expected.steps.at(-1)!.gate ?? [], true);
  }
  return selected;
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

  const originalChecks = requireChecks(workflow, data.checks, data.gate.length ? gateIds(data.gate) : []);
  // Bind an optional private appendix without copying review text to the run report.
  const requestSha256 = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  return { from, returns, requestSha256, originalChecks };
}
