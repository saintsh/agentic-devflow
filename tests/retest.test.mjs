import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { feedback, phase, retestRequest, revise } from '../workbench/build-review.mjs';
import { readReport, handoff } from '../workbench/report.mjs';
import { viewer } from '../workbench/offline.mjs';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const collect = fileURLToPath(new URL('../workbench/retest.mjs', import.meta.url));
const start = { kind: 'start' };
const record = (role, result, note) => ({ kind: 'record',
  decision: { reviewer: 'Private alias', handoffMinutes: 7.5, role, result, note } });
const reason = 'Button under the bar </script><img src=x>';
const flags = ['--retest', '.amw/task.json', '--build', '102', '--artifact', 'app.dat'];

function project(t) {
  const dir = mkdtempSync(join(tmpdir(), 'amw retest '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'app');
  mkdirSync(cwd);
  const file = path => join(cwd, path);
  const write = (path, data) => writeFileSync(file(path), typeof data === 'string' ? data : JSON.stringify(data));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  const env = { ...process.env, PATH: dir + delimiter + process.env.PATH };
  // Tests can never resolve the user's Codex executable.
  writeFileSync(join(dir, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync('.amw/prompt', fs.readFileSync(0), { flag:'wx' });
fs.writeFileSync('app.dat', 'replacement');
`, { mode: 0o700 });
  function invoke(...args) {
    return spawnSync(process.execPath, args, { cwd, env, timeout: 12000, encoding: 'utf8' });
  }
  const step = name => ({ name, run: ['node', '-e', "require('node:fs').appendFileSync('.amw/order','" + name + " ')"] });
  const workflow = { name: 'Example', steps: [step('Build'), step('Tap')] };
  write('amw.yaml', workflow);
  write('app.dat', 'old');
  git('init', '-q');
  git('add', '-f', 'app.dat', 'amw.yaml');
  git('-c', 'commit.gpgSign=false', '-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', 'commit', '-qm', 'Fixture');
  const read = path => readFileSync(file(path), 'utf8');
  const report = result => {
    const path = result.stdout.match(/^Report  (.+)$/m)?.[1];
    assert.ok(path, result.stderr);
    return readReport(read(path));
  };
  const initial = invoke(cli, 'run', '--ticket', 'APP-42', '--platform', 'android', '--build', '101', '--artifact', 'app.dat');
  const first = report(initial);
  assert.equal(first.build.dirty, false);
  const empty = revise(first, [], start);
  const qa = revise(first, empty, record('qa', 'pass', 'Private pass note'));
  const design = revise(first, empty, record('design', 'return', reason));
  const rounds = revise(first, qa, { kind: 'import', file: feedback(first, design) });
  const task = retestRequest(first, rounds);
  write('.amw/task.json', task);
  write('.amw/first.json', first);
  write('.amw/qa.json', feedback(first, qa));
  write('.amw/design.json', feedback(first, design));
  write('.amw/order', '');
  return { file, read, write, report, invoke, task, first, rounds, workflow, step };
}

test('file and Workbench exports agree, keep returns only and reject stale or conflicting feedback', t => {
  const p = project(t);
  const generate = (...inputs) => p.invoke(collect, '.amw/first.json', ...inputs);
  const result = generate('.amw/design.json', '.amw/qa.json');
  assert.equal(result.status, 0, result.stderr);
  const text = p.read(result.stdout.match(/^Retest  (.+)$/m)[1]);
  assert.deepEqual(JSON.parse(text), p.task);
  assert.deepEqual(p.task.returns, [{ role: 'design', note: reason }]);
  assert.doesNotMatch(text, /Private alias|Private pass note|handoffMinutes|reviewer/);
  assert.equal(generate('.amw/qa.json').status, 2);
  const bad = JSON.parse(p.read('.amw/design.json'));
  bad.decisions[0].note = 'Another decision';
  p.write('.amw/conflict.json', bad);
  assert.equal(generate('.amw/design.json', '.amw/conflict.json').status, 2);
  bad.build.number = '99';
  p.write('.amw/wrong.json', bad);
  assert.equal(generate('.amw/design.json', '.amw/wrong.json').status, 2);
});

test('preview runs nothing, inheriting the ticket requires a new build and changed bytes', t => {
  const p = project(t);
  const plan = p.invoke(cli, 'plan', ...flags.slice(0, 2));
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, /design · "Button/);
  assert.equal(p.read('.amw/order'), '');
  for (const args of [flags.slice(0, 2), [...flags, '--platform', 'ios'], [...flags, '--ticket', 'DIFF'],
    flags.map(s => s === '102' ? '101' : s), [...flags, '--task', 'change'], [...flags, '--repair'], ['--fix-feedback']]) {
    assert.equal(p.invoke(cli, 'run', ...args).status, 2);
  }
  assert.equal(p.read('.amw/order'), '');
  const old = p.invoke(cli, 'run', ...flags);
  assert.equal(old.status, 1);
  assert.match(old.stderr, /identical/);
  assert.equal(p.report(old).build, undefined);
  assert.equal(p.report(old).entries.at(-1).artifactError, 'unchanged');
  p.write('app.dat', 'manual fix');
  assert.equal(p.invoke(cli, 'run', ...flags, '--fix-feedback').status, 2);
  const manual = p.invoke(cli, 'run', ...flags);
  assert.equal(manual.status, 0, manual.stderr);
  const next = p.report(manual);
  assert.equal(next.build.ticket, p.first.build.ticket);
  assert.equal(next.build.platform, p.first.build.platform);
  assert.deepEqual(next.retest.roles, ['design']);
  assert.equal(phase(next, p.rounds), 'replace');
  const stale = structuredClone(p.rounds);
  stale[0].decisions[0].result = 'return';
  assert.equal(phase(next, stale), 'conflict');
  assert.deepEqual(revise(next, p.rounds, start)[1].decisions, []);
  assert.equal(existsSync(p.file('.amw/prompt')), false);
});

test('retaining original check order and gate scope allows additional checks', t => {
  const p = project(t);
  const plan = () => p.invoke(cli, 'plan', ...flags.slice(0, 2)).status;
  const original = p.task;
  for (const extra of [{ workflow: 'Other' }, { checks: ['Tap', 'Build'] }, { checks: ['Lost'] },
    { gate: ['qa.tap'] }, { format: 'wrong' }, { returns: [] }, { returns: [...original.returns, ...original.returns] },
    { returns: [{ role: 'qa', note: 'a\nb' }] }, { build: { ...original.build, id: 'bad' } }]) {
    p.write('.amw/task.json', { ...original, ...extra });
    assert.equal(plan(), 2, JSON.stringify(extra));
  }
  p.write('.amw/task.json', { ...original, gate: ['qa.tap', 'design.title'] });
  p.workflow.steps[1].gate = ['qa.tap'];
  p.write('amw.yaml', p.workflow);
  assert.equal(plan(), 2);
  p.workflow.steps.unshift(p.step('Lint'));
  p.workflow.steps[2].gate.push('design.title', 'design.button');
  p.write('amw.yaml', p.workflow);
  assert.equal(plan(), 0);
  symlinkSync('task.json', p.file('.amw/link'));
  assert.equal(p.invoke(cli, 'plan', '--retest', '.amw/link').status, 2);
  p.write('.amw/task.json', ' '.repeat(1024 * 1024 + 1));
  assert.equal(plan(), 2);
  assert.equal(p.read('.amw/order'), '');
});

test('one opt-in edit receives only returns, rechecks everything and keeps ordinary reports private', t => {
  const p = project(t);
  const run = p.invoke(cli, 'run', ...flags, '--fix-feedback');
  assert.equal(run.status, 0, run.stderr);
  const next = p.report(run);
  assert.deepEqual(next.entries.map(e => e.kind), ['task', 'check', 'check', 'check']);
  assert.equal(p.read('.amw/order'), 'Build Tap ');
  const prompt = p.read('.amw/prompt');
  assert.deepEqual(JSON.parse(prompt.trimEnd().split('\n').at(-1)), { returns: p.task.returns });
  assert.doesNotMatch(prompt, /Private alias|Private pass note|APP-42/);
  assert.doesNotMatch(p.read(run.stdout.match(/^Report  (.+)$/m)[1]) + viewer(next) + handoff(next), /Button under|Private alias/);
  const page = viewer(next, p.file('.amw/task.json'));
  assert.match(page, /Button under/);
  assert.doesNotMatch(page, /<img src=x>|Private alias|Private pass note/);
  p.task.returns[0].note = 'different';
  p.write('.amw/task.json', p.task);
  assert.throws(() => viewer(next, p.file('.amw/task.json')), /does not match/);
  const verify = () => p.invoke(cli, 'verify-artifact', '--report', '.amw/out.json', '--artifact', 'app.dat').status;
  p.write('.amw/out.json', next);
  assert.equal(verify(), 0);
  p.write('.amw/out.json', { ...next, retest: { ...next.retest, requestSha256: null } });
  assert.equal(verify(), 2);
  const unrelated = structuredClone(next);
  unrelated.retest.from.id = '12345678-1234-4321-8765-1234567890ab';
  assert.equal(phase(unrelated, p.rounds), 'conflict');
  for (const edit of [{ number: '102' }, { ticket: 'other' }, { sha256: next.build.sha256 },
    { platform: 'ios' }, { startedAt: next.startedAt }]) {
    const altered = structuredClone(next);
    Object.assign(altered.retest.from, edit);
    assert.throws(() => readReport(JSON.stringify(altered)));
    p.write('.amw/out.json', altered);
    assert.equal(verify(), 2);
  }
});
