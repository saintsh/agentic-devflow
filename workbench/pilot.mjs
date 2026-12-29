import { feedback, revise, verdict } from './build-review.mjs';

export const stages = ['prepare', 'qa', 'design', 'merge'];
export const methods = ['baseline', 'amw'];
const keys = [0, 1].flatMap(i => methods.flatMap(m => [...stages, 'wait'].map(k => `${i}-${m}-${k}`)));
const allowedInputs = new Set([...keys, 'setup']);
const format = 'amw.pilot.v1';

export function minutes(value) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^\d{1,4}(?:\.\d{1,2})?$/.test(value) || Number(value) > 1440) {
    throw new Error('minutes');
  }
  // Use integer hundredths of a minute so a small saving cannot change sign from rounding.
  return Math.round(Number(value) * 100);
}

export function emptyPilot(reports) {
  return { rounds: reports.map(report => revise(report, [], { kind: 'start' })[0]), inputs: {} };
}

export function draft(reports, state) {
  return {
    format,
    ids: reports.map(r => r.build.id),
    inputs: state.inputs,
    files: state.rounds.flatMap((round, i) => round.decisions.length ? [feedback(reports[i], [round])] : []),
  };
}

// A failed import returns no partial changes. Identical decisions and times are idempotent.
export function mergeFiles(reports, previous, files) {
  const inputs = { ...previous.inputs };
  const rounds = [...previous.rounds];
  const receive = file => {
    const i = reports.findIndex(r => r.build.id === file?.build?.id);
    if (i < 0) throw new Error('mismatch');
    rounds[i] = revise(reports[i], [rounds[i]], { kind: 'import', file })[0];
  };
  for (const file of files) {
    if (file?.format === 'amw.feedback-pair.v1') {
      if (!Array.isArray(file.files) || file.files.length !== 2 ||
          file.files.some((f, i) => f?.build?.id !== reports[i].build.id)) throw new Error('mismatch');
      file.files.forEach(receive);
      continue;
    }
    if (file?.format !== format) {
      receive(file);
      continue;
    }
    if (JSON.stringify(file.ids) !== JSON.stringify(reports.map(r => r.build.id))) throw new Error('mismatch');
    if (!Array.isArray(file.files) || file.files.length > 2 || !file.inputs ||
        typeof file.inputs !== 'object' || Array.isArray(file.inputs)) throw new Error('invalid');
    for (const [key, value] of Object.entries(file.inputs)) {
      if (!allowedInputs.has(key)) throw new Error('invalid');
      const time = minutes(value);
      if (time === null) continue;
      const current = minutes(inputs[key]);
      if (current !== null && current !== time) throw new Error('conflict');
      inputs[key] = value;
    }
    file.files.forEach(receive);
  }
  for (const [key, value] of Object.entries(reportedTimes(rounds))) {
    const manual = minutes(inputs[key]);
    if (manual !== null && manual !== minutes(value)) throw new Error('conflict');
    delete inputs[key];
  }
  return { inputs, rounds };
}

export function reportedTimes(rounds) {
  const result = {};
  rounds.forEach((round, i) => {
    for (const entry of round.decisions) {
      if (entry.handoffMinutes !== undefined) result[`${i}-amw-${entry.role}`] = String(entry.handoffMinutes);
    }
  });
  return result;
}

export function compare(state, confirmed) {
  const { rounds, inputs } = state;
  const fields = { ...inputs, ...reportedTimes(rounds) };
  const completion = rounds.map(round => round.decisions.length);
  const verdicts = rounds.map(verdict);
  const pairs = [0, 1].flatMap(i => stages.map(stage => {
    const [baseline, amw] = methods.map(method => minutes(fields[`${i}-${method}-${stage}`]));
    return { i, stage, baseline, amw };
  }));
  const missing = pairs.reduce((n, pair) => n + Number(pair.baseline === null) + Number(pair.amw === null), 0);
  const setup = minutes(inputs.setup);
  const waits = [0, 1].map(i => methods.map(method => minutes(inputs[`${i}-${method}-wait`])));
  const reason = completion.some(n => n !== 2) ? 'feedback'
    : verdicts[0] !== 'returned' || verdicts[1] !== 'approved' ? 'outcome'
    : missing ? 'times' : confirmed !== true ? 'confirm' : null;
  const progress = { completion, verdicts, missing, reason };
  if (reason) return progress;
  const totals = rows => {
    const [baseline, amw] = methods.map(k => rows.reduce((total, p) => total + p[k], 0));
    return { baseline, amw, saving: baseline - amw };
  };
  const byStage = stages.map(stage => ({ stage, ...totals(pairs.filter(p => p.stage === stage)) }));
  const { baseline, amw, saving } = totals(pairs);
  return { ...progress, result: {
    baseline, amw, saving, setup, net: setup === null ? null : saving - setup, byStage,
    percent: baseline === 0 ? null : Math.round(1000 * saving / baseline) / 10, pairs, waits,
  } };
}

// Only fixed labels and numeric values are exported. No IDs, aliases, report labels or notes.
export function csv({ result }) {
  if (!result) throw new Error('incomplete');
  const { pairs, waits, baseline, amw, saving, setup, net } = result;
  const decimal = n => n === null ? '' : (n / 100).toFixed(2);
  const rows = [['round', 'activity', 'baseline_minutes', 'amw_minutes', 'saved_minutes']];
  for (const pair of pairs) rows.push([pair.i + 1, pair.stage,
    decimal(pair.baseline), decimal(pair.amw), decimal(pair.baseline - pair.amw)]);
  rows.push(['both', 'handoff_person_minutes', decimal(baseline), decimal(amw), decimal(saving)]);
  rows.push(['once', 'amw_setup', '', decimal(setup), '']);
  rows.push(['both', 'net_after_amw_setup', '', '', decimal(net)]);
  waits.forEach(([a, b], i) => rows.push([i + 1, 'wait_excluded', decimal(a), decimal(b), '']));
  return rows.map(row => row.join(',')).join('\r\n') + '\r\n';
}
