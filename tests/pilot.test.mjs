import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare, csv, draft, emptyPilot, mergeFiles, methods, minutes, stages } from '../workbench/pilot.mjs';
import { feedback, revise } from '../workbench/build-review.mjs';

const pair = [1, 2].map(n => ({
  workflow: 'Counter', status: 'passed', startedAt: `2026-01-0${n}T10:00:00.000Z`,
  entries: ['Tests', 'AMW · Inspect build artifact'].map(name =>
    ({ name, kind: 'check', attempt: 1, durationMs: 1, status: 'passed', code: 0, log: 'PRIVATE.log' })),
  build: { ticket: 'APP-10', id: `f08d30a6-229b-4a7a-882c-f095bc38934${n}`, number: String(n),
    platform: 'android', revision: 'c'.repeat(40), dirty: false, sha256: String(n).repeat(64), bytes: n },
}));

function note(i, role, result, handoffMinutes) {
  const report = pair[i];
  const rounds = revise(report, [], { kind: 'start' });
  return feedback(report, revise(report, rounds, {
    kind: 'record', decision: { role, result, reviewer: 'Private', note: '=Internal text', handoffMinutes },
  }));
}
const notes = [
  note(0, 'qa', 'pass', 1.25), note(0, 'design', 'return', 0),
  note(1, 'qa', 'pass', 2.5), note(1, 'design', 'pass', 1),
];

function measured() {
  const state = mergeFiles(pair, emptyPilot(pair), notes);
  for (let i = 0; i < 2; i++) {
    for (const m of methods) {
      for (const k of stages) {
        if (m === 'amw' && ['qa', 'design'].includes(k)) continue;
        state.inputs[`${i}-${m}-${k}`] = m === 'amw' ? '2.1' : '3';
      }
    }
  }
  return state;
}

test('unknown, zero and invalid times are distinct and invalid feedback cannot poison a batch', () => {
  for (const value of ['', undefined]) assert.equal(minutes(value), null);
  assert.equal(minutes('0'), 0);
  assert.equal(minutes('2.15'), 215);
  for (const v of ['0.001', '1440.01', '-1', '1e1', 'NaN', 'Infinity', ' ', null, false]) {
    assert.throws(() => minutes(v));
  }
  for (const value of [-1, 1441, false, '2', 0.001, null]) {
    const bad = structuredClone(notes[1]);
    bad.decisions[0].handoffMinutes = value;
    const base = emptyPilot(pair);
    assert.throws(() => mergeFiles(pair, base, [notes[0], bad]), /minutes/);
    assert.deepEqual(base, emptyPilot(pair));
  }
});

test('feedback for another run, conflicting times or a conflicting role abort the whole import', () => {
  const base = mergeFiles(pair, emptyPilot(pair), [notes[0]]);
  const other = structuredClone(notes[3]);
  other.build.sha256 = 'f'.repeat(64);
  assert.throws(() => mergeFiles(pair, base, [notes[1], other]), /mismatch/);
  assert.throws(() => mergeFiles(pair, base, [notes[1], note(0, 'qa', 'return', 1.25)]), /duplicate/);
  base.inputs['1-amw-qa'] = '1';
  assert.throws(() => mergeFiles(pair, base, [notes[1], notes[2]]), /conflict/);
  assert.equal(base.rounds[0].decisions.length, 1);
  assert.equal(base.rounds[1].decisions.length, 0);
});

test('missing times, pending reviews, unconfirmed samples or a second return cannot produce savings', () => {
  const state = measured();
  assert.equal(compare(state, false).reason, 'confirm');
  assert.throws(() => csv(compare(state, false)), /incomplete/);
  state.rounds[0].decisions[1].result = 'pass';
  assert.equal(compare(state, true).reason, 'outcome');
  state.rounds[0].decisions[1].result = 'return';
  state.rounds[1].decisions[0].result = 'return';
  assert.equal(compare(state, true).reason, 'outcome');
  state.rounds[1].decisions[0].result = 'pass';
  delete state.rounds[1].decisions[0].handoffMinutes;
  assert.equal(compare(state, true).reason, 'times');
  state.rounds[1].decisions.pop();
  assert.equal(compare(state, true).reason, 'feedback');
});

test('effort is measured separately from waiting and extra setup and exported without private fields', () => {
  const state = measured();
  assert.equal(compare(state, true).result.net, null);
  state.inputs.setup = '12';
  state.inputs['0-amw-wait'] = '600';
  const stats = compare(state, true);
  assert.equal(stats.result.baseline, 2400);
  assert.equal(stats.result.amw, 1315);
  assert.equal(stats.result.saving, 1085);
  assert.deepEqual(stats.result.byStage.map(row => row.saving), [180, 225, 500, 180]);
  assert.equal(stats.result.net, -115);
  assert.equal(stats.result.percent, 45.2);
  const file = csv(stats);
  assert.doesNotMatch(file, /Private|Internal|APP-10|Counter|\u0000/);
  assert.match(file, /wait_excluded,,600.00/);
  assert.match(file, /handoff_person_minutes,24.00,13.15,10.85/);
  for (const k of Object.keys(state.inputs)) if (k.includes('baseline')) state.inputs[k] = '0';
  const zero = compare(state, true).result;
  assert.equal(zero.percent, null);
  assert.equal(zero.saving, -1315);
});

test('role files can be merged in any order, saved and resumed without trusting another pilot', () => {
  const packets = [0, 1].map(k => ({ format: 'amw.feedback-pair.v1', files: [notes[k], notes[k + 2]] }));
  const first = mergeFiles(pair, emptyPilot(pair), packets.reverse());
  const restored = mergeFiles(pair, emptyPilot(pair), [JSON.parse(JSON.stringify(draft(pair, first))), ...packets]);
  assert.deepEqual(restored, first);
  const saved = draft(pair, measured());
  assert.deepEqual(mergeFiles(pair, emptyPilot(pair), [saved]), measured());
  assert.throws(() => mergeFiles(pair, first, [{ ...saved, ids: [] }]), /mismatch/);
  assert.throws(() => mergeFiles(pair, first, [{ ...saved, inputs: { notes: 'Private' } }]), /invalid/);
  assert.throws(() => mergeFiles(pair, first, [{ ...packets[0], files: [notes[0], notes[1]] }]), /mismatch/);
});

test('packaging requires two different builds for the same scope, strips log paths and escapes HTML', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'amw paired '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../workbench/pilot-pack.mjs', import.meta.url));
  const files = ['old.json', 'new.json'];
  const set = (i, report) => writeFileSync(join(cwd, files[i]), JSON.stringify(report));
  const reject = () => assert.equal(spawnSync(process.execPath, [script, ...files], { cwd }).status, 2);
  set(0, pair[0]);
  for (const patch of [{ workflow: 'Other' }, { build: undefined }, { build: pair[0].build },
    { startedAt: pair[0].startedAt }, { build: { ...pair[1].build, platform: 'ios' } }]) {
    set(1, { ...pair[1], ...patch });
    reject();
  }
  pair.forEach((report, i) => set(i, { ...report, workflow: '</script><img src=x>' }));
  const run = () => execFileSync(process.execPath, [script, ...files], { cwd, encoding: 'utf8' }).match(/^Pilot  (.+)$/m)[1];
  const first = run();
  assert.notEqual(first, run());
  for (const name of ['Review.html', 'Summary.html']) {
    const page = readFileSync(join(cwd, first, name), 'utf8');
    assert.doesNotMatch(page, /PRIVATE.log|<\/script><img src=x>/);
    assert.ok(page.includes('id="pilot-runs"'));
  }
});
