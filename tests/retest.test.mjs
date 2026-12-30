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
import { Workspace } from '../apps/control-plane/workspace.mjs';
import { fixScope } from '../dist/fix-scope.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const collect = fileURLToPath(new URL('../workbench/retest.mjs', import.meta.url));
const start = { kind: 'start' };
const record = (role, result, note) => ({ kind: 'record',
  decision: { reviewer: 'Private alias', handoffMinutes: 7.5, role, result, note } });
const reason = 'Button under the bar </script><img src=x>';
const flags = ['--retest', '.amw/task.json', '--build', '102', '--artifact', 'app.dat'];

function project(t, extraStep) {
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
  if (extraStep) {
    write('retest.yaml', { ...workflow, steps: [...workflow.steps, extraStep] });
    git('add', '-f', 'retest.yaml');
  }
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

test('both retest inputs reject the shorter local workflow before executing or printing notes', t => {
  const p = project(t, {name: 'Rotate', run: ['node', '--version']});
  for (const source of [flags.slice(0, 2), ['--report', '.amw/first.json', '--feedback', '.amw/design.json']]) {
    for (const args of [['plan'], ['plan', '-f', 'amw.yaml'],
      ['run', '--fix-feedback', '--build', '102', '--artifact', 'app.dat']]) {
      const r = p.invoke(cli, ...args, ...source);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /-f retest\.yaml/);
      assert.doesNotMatch(r.stdout + r.stderr, /Button under|Private alias|Report  /);
    }
    const plan = p.invoke(cli, 'plan', '-f', 'retest.yaml', ...source);
    assert.equal(plan.status, 0, plan.stderr);
    assert.match(plan.stdout, /\[added\] Rotate/);
  }
  assert.equal(p.invoke(cli, 'plan').status, 0);
  assert.equal(p.read('.amw/order'), '');
  assert.equal(existsSync(p.file('.amw/prompt')), false);
});

test('a local retest can add measurements to the last step without changing the step names', t => {
  const p = project(t);
  const plan = (...args) => p.invoke(cli, 'plan', ...flags.slice(0, 2), ...args);
  const reference = structuredClone(p.workflow);
  reference.steps.at(-1).gate = ['qa.tap', 'design.title'];
  p.write('retest.yaml', reference);
  p.workflow.steps.at(-1).gate = ['qa.tap'];
  p.write('other.yaml', p.workflow);
  assert.equal(plan('-f', 'other.yaml').status, 2);
  p.workflow.steps.at(-1).gate.push('design.title', 'qa.rotation');
  p.write('other.yaml', p.workflow);
  assert.equal(plan('-f', 'other.yaml').status, 0);
  p.write('retest.yaml', { ...reference, name: 'Unrelated' });
  assert.equal(plan().status, 0);
  assert.equal(p.read('.amw/order'), '');
});

test('the selected file alone supplies commands, even when a local checklist is present', t => {
  const p = project(t);
  const other = { name: p.workflow.name, steps: p.workflow.steps.map(s => ({
    name: s.name, run: ['node', '-e', "require('node:fs').writeFileSync('unexpected', 'x')"],
  })) };
  p.write('retest.yaml', other);
  p.write('app.dat', 'fixed');
  const run = p.invoke(cli, 'run', ...flags);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(p.read('.amw/order'), 'Build Tap ');
  assert.equal(existsSync(p.file('unexpected')), false);
});

test('the sibling retest file cannot leak malformed YAML or follow a link', t => {
  const p = project(t);
  const plan = () => p.invoke(cli, 'plan', ...flags.slice(0, 2));
  p.write('retest.yaml', 'private_marker: [');
  const invalid = plan();
  assert.equal(invalid.status, 2);
  assert.doesNotMatch(invalid.stderr, /private_marker/);
  p.write('retest.yaml', ' '.repeat(1024 * 1024 + 1));
  assert.equal(plan().status, 2);
  rmSync(p.file('retest.yaml'));
  symlinkSync('amw.yaml', p.file('retest.yaml'));
  assert.equal(plan().status, 2);
  assert.equal(p.invoke(cli, 'plan', '-f', 'retest.yaml', ...flags.slice(0, 2)).status, 2);
  assert.equal(p.read('.amw/order'), '');
});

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

const direct = ['--report', '.amw/first.json', '--feedback', '.amw/design.json'];
const both = [...direct, '--feedback', '.amw/qa.json'];
const replacement = ['--build', '102', '--artifact', 'app.dat'];

test('direct input matches the exported request, labels scope and writes no intermediate file', t => {
  const p = project(t);
  p.workflow.steps.splice(1, 0, p.step('Rotation'));
  p.write('amw.yaml', p.workflow);
  const plan = p.invoke(cli, 'plan', ...both);
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(plan.stdout, p.invoke(cli, 'plan', '--retest', '.amw/task.json').stdout);
  assert.match(plan.stdout, /1\. \[original\] Build.*\n2\. \[added\] Rotation.*\n3\. \[original\] Tap/);
  assert.match(plan.stdout, /design · "Button/);
  assert.doesNotMatch(plan.stdout, /Private alias|Private pass note/);
  assert.equal(p.read('.amw/order'), '');
  p.write('app.dat', 'new build');
  const run = p.invoke(cli, 'run', ...both, ...replacement);
  assert.equal(run.status, 0, run.stderr);
  const next = p.report(run);
  assert.equal(p.read('.amw/order'), 'Build Rotation Tap ');
  assert.deepEqual(next.retest.originalChecks, [1, 3]);
  assert.deepEqual(next.retest.roles, ['design']);
  assert.equal(next.retest.from.id, p.first.build.id);
  // The optional private appendix also works if the same feedback is exported later.
  assert.match(viewer(next, p.file('.amw/task.json')), /Button under/);
  assert.doesNotMatch(run.stdout + run.stderr + p.read(run.stdout.match(/^Report  (.+)$/m)[1]),
    /Button under|Private alias|Private pass note|\.amw\/design|\.amw\/first/);
  assert.equal(existsSync(p.file('.amw/retests')), false);
  assert.equal(existsSync(p.file('.amw/prompt')), false);
  assert.deepEqual(revise(next, p.rounds, start).at(-1).decisions, []);
  for (const positions of [[], [0], [1, 1], [3, 2], [4], [1.5], 'all', [null]]) {
    const invalid = { ...next, retest: { ...next.retest, originalChecks: positions } };
    assert.throws(() => readReport(JSON.stringify(invalid)), /Invalid/);
  }
  delete next.retest.originalChecks;
  assert.equal(readReport(JSON.stringify(next)).retest.originalChecks, undefined);
});

test('two direct returns reach an explicitly requested feedback edit in stable role order', t => {
  const p = project(t);
  const qa = JSON.parse(p.read('.amw/qa.json'));
  qa.decisions[0].result = 'return';
  qa.decisions[0].note = 'Lost state';
  p.write('.amw/qa.json', qa);
  const plan = p.invoke(cli, 'plan', ...both);
  assert.equal(plan.stdout, p.invoke(cli, 'plan', '--report', '.amw/first.json',
    '--feedback', '.amw/qa.json', '--feedback', '.amw/design.json').stdout);
  const run = p.invoke(cli, 'run', ...both, ...replacement, '--fix-feedback');
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(p.report(run).retest.roles, ['qa', 'design']);
  assert.deepEqual(JSON.parse(p.read('.amw/prompt').trimEnd().split('\n').at(-1)), {
    returns: [{ role: 'qa', note: 'Lost state' }, { role: 'design', note: reason }],
  });
  assert.doesNotMatch(p.read('.amw/prompt'), /Private alias|handoffMinutes|APP-42/);
  assert.equal(p.read('.amw/order'), 'Build Tap ');
});

test('direct retests stop before commands on mismatched, conflicting or malformed inputs', t => {
  const p = project(t);
  const edited = JSON.parse(p.read('.amw/design.json'));
  edited.decisions[0].note = 'conflicting response';
  p.write('.amw/conflict.json', edited);
  edited.build.sha256 = 'a'.repeat(64);
  p.write('.amw/other.json', edited);
  p.write('.amw/invalid', '{"data":PRIVATE_MARKER}');
  p.write('.amw/oversized', ' '.repeat(16385));
  symlinkSync('design.json', p.file('.amw/link'));
  const take = file => ['--report', '.amw/first.json', '--feedback', '.amw/' + file];
  const refuse = (...args) => {
    const r = p.invoke(cli, 'run', ...args, ...replacement);
    assert.equal(r.status, 2, args.join(' '));
    assert.doesNotMatch(r.stdout + r.stderr, /PRIVATE_MARKER|Button under|Private alias|Private pass note|Report  /);
  };
  for (const file of ['qa.json', 'invalid', 'other.json', 'oversized', 'link', 'nonexistent']) refuse(...take(file));
  for (const extra of [['--feedback', '.amw/conflict.json'], ['--retest', '.amw/task.json'],
    ['--report', '.amw/first.json'], ['--task', 'edit'], ['--repair'], ['--feedback', '']]) refuse(...direct, ...extra);
  refuse('--feedback', '.amw/design.json');
  refuse('--report', '.amw/first.json');
  refuse(...both, '--feedback', '.amw/qa.json');
  refuse('--report', '.amw/invalid', '--feedback', '.amw/design.json');
  refuse(...direct, '--platform', 'ios');
  p.write('amw.yaml', { ...p.workflow, steps: [p.step('Build')] });
  refuse(...direct);
  p.write('.amw/first.json', { ...p.first, status: 'failed' });
  refuse(...direct);
  assert.equal(p.read('.amw/order'), '');
  assert.equal(existsSync(p.file('.amw/prompt')), false);
});

test('a direct return still rejects unchanged bytes and accepts an identical reimport only once', t => {
  const p = project(t);
  const args = [...direct, '--feedback', '.amw/design.json', ...replacement];
  const unchanged = p.invoke(cli, 'run', ...args);
  assert.equal(unchanged.status, 1, unchanged.stderr);
  assert.equal(p.report(unchanged).entries.at(-1).artifactError, 'unchanged');
  assert.equal(p.report(unchanged).build, undefined);
  p.write('app.dat', 'updated');
  const next = p.report(p.invoke(cli, 'run', ...args));
  assert.deepEqual(next.retest.roles, ['design']);
});

test('direct feedback cannot drop prior QA or design gates and never runs commands from a file', t => {
  const p = project(t);
  const first = structuredClone(p.first);
  const ids = ['qa.tap', 'design.button'];
  first.entries[1].gate = {
    sha256: first.build.sha256, checks: ids.map(id => ({ id, status: 'passed', detail: 'private measurement' })),
  };
  p.write('.amw/first.json', first);
  const design = JSON.parse(p.read('.amw/design.json'));
  design.run = ['node', '-e', "require('fs').writeFileSync('unexpected', '')"];
  p.write('.amw/design.json', design);
  const plan = () => p.invoke(cli, 'plan', ...direct);
  assert.equal(plan().status, 2);
  p.workflow.steps[1].gate = ['qa.tap'];
  p.write('amw.yaml', p.workflow);
  assert.equal(p.invoke(cli, 'run', ...direct, ...replacement).status, 2);
  p.workflow.steps[1].gate.push('design.button', 'qa.rotation');
  p.write('amw.yaml', p.workflow);
  const out = plan();
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /Gate  qa.tap, design.button, qa.rotation/);
  assert.doesNotMatch(out.stdout, /unexpected|private measurement/);
  assert.equal(existsSync(p.file('unexpected')), false);
  assert.equal(p.read('.amw/order'), '');
});

// Run a real CLI with a local, deterministic stand-in. Only the final step measures the built file.
function measuredProject(t, mode = 'repair') {
  const p = project(t, {name: 'Display', gate: ['qa.tap', 'design.counter_text'], run: ['node', '-e', `
    const fs = require('node:fs');
    const mode = ${JSON.stringify(mode)};
    const second = fs.existsSync('.amw/repair');
    const ok = mode === 'passing' || (second && mode !== 'still failing');
    const sha256 = require('node:crypto').createHash('sha256').update(fs.readFileSync('app.dat')).digest('hex');
    if (mode === 'dirty') fs.writeFileSync('unexpected', 'edit');
    if (mode === 'missing evidence') process.exit(1);
    const checks = [
      { id: 'qa.tap', status: 'passed', detail: 'private passing observation' },
      { id: 'design.counter_text', status: ok ? 'passed' : 'failed', detail: ok ? '105 rows' : '66 rows' },
    ];
    const result = { format: 'amw.gate.v1', sha256: mode === 'wrong file' ? '0'.repeat(64) : sha256, checks };
    fs.writeFileSync(process.env.AMW_GATE_DIR + '/result.json', JSON.stringify(result));
    process.exitCode = ok ? 0 : 1;
  `] });
  p.write('../codex', `#!/usr/bin/env node
const fs = require('node:fs');
const prompt = fs.readFileSync(0, 'utf8');
const isRepair = prompt.includes('"failedChecks"');
fs.writeFileSync(isRepair ? '.amw/repair' : '.amw/edit', prompt, {flag:'wx'});
if (${JSON.stringify(mode)} === 'model error') { console.error(prompt); process.exit(1); }
const unchanged = isRepair && ${JSON.stringify(mode)} === 'unchanged';
if (!unchanged) fs.writeFileSync('app.dat', isRepair ? 'fixed' : 'candidate');
`);
  return p;
}

const gated = ['run', '-f', 'retest.yaml', '--repair'];

test('a passing gate after the feedback edit never requests another edit', t => {
  const p = measuredProject(t, 'passing');
  const result = p.invoke(cli, ...gated, ...both, ...replacement, '--fix-feedback');
  assert.equal(result.status, 0, result.stderr);
  assert.match(p.read('.amw/edit'), /Preserve existing typography/);
  assert.equal(existsSync(p.file('.amw/repair')), false);
  assert.equal(p.report(result).entries.at(-1).attempt, 1);
});

test('opt-in retest repair receives only the failed measurement, rechecks all steps and retains both attempts', t => {
  const p = measuredProject(t);
  const result = p.invoke(cli, ...gated, ...both, ...replacement);
  assert.equal(result.status, 0, result.stderr);
  const report = p.report(result);
  assert.deepEqual(report.entries.map(e => e.name),
    ['Build', 'Tap', 'Display', 'Codex repair', 'Build', 'Tap', 'Display', 'AMW · Inspect build artifact']);
  assert.equal(p.read('.amw/order'), 'Build Tap Build Tap ');
  assert.deepEqual(report.retest.originalChecks, [1, 2]);
  assert.equal(report.build.dirty, true);
  const prompt = p.read('.amw/repair');
  assert.match(prompt, /design.counter_text.*66 rows/);
  assert.doesNotMatch(prompt, /Button under|Private alias|private passing|qa\.tap/);
  assert.equal(existsSync(p.file('.amw/edit')), false);
  assert.doesNotMatch(JSON.stringify(report), /Button under|Private alias/);
  assert.equal(report.entries[2].gate.sha256, p.first.build.sha256);
  assert.equal(report.entries[6].gate.sha256, report.build.sha256);
  const record = [...new Workspace(report).records.values()][0];
  const jobs = record.cockpit.tasks;
  assert.match(jobs[2].summary, /首轮.*设计 0\/1/);
  assert.doesNotMatch(jobs[2].summary, /#102/);
  assert.match(jobs[6].summary, /#102.*修复后.*本轮新增.*设计 1\/1/);
  assert.match(jobs[7].summary, /含未提交改动/);
  assert.equal(record.readiness.readyForRelease, false);
  for (const missingOrSame of [undefined, report.build.sha256]) {
    const edited = structuredClone(report);
    edited.entries[2].gate.sha256 = missingOrSame;
    assert.throws(() => readReport(JSON.stringify(edited)), /Invalid/);
  }
});

test('both flags request separate edits and never loop on a second failure or hand off the same failed file', t => {
  for (const mode of ['repair', 'still failing', 'unchanged']) {
    const p = measuredProject(t, mode);
    const result = p.invoke(cli, ...gated, ...flags, '--fix-feedback');
    assert.equal(result.status, mode === 'repair' ? 0 : 1, result.stderr);
    const report = p.report(result);
    assert.match(p.read('.amw/edit'), /Button under/);
    assert.doesNotMatch(p.read('.amw/repair'), /Button under/);
    assert.equal(report.entries.filter(e => e.kind === 'repair').length, 1);
    assert.equal(p.read('.amw/order'), 'Build Tap Build Tap ');
    if (mode !== 'repair') assert.equal(report.build, undefined);
    if (mode === 'unchanged') assert.match(result.stderr, /identical to the failed gate/);
  }
});

test('dirty checkouts, changes during checks and incomplete measurements cannot authorize retest repair', t => {
  for (const mode of ['dirty start', 'dirty', 'missing evidence', 'wrong file']) {
    const p = measuredProject(t, mode);
    if (mode === 'dirty start') p.write('app.dat', 'local work');
    const result = p.invoke(cli, ...gated, ...direct, ...replacement);
    assert.equal(result.status, mode === 'dirty start' ? 2 : 1, result.stderr);
    if (mode === 'dirty start') assert.equal(p.read('.amw/order'), '');
    else assert.equal(p.report(result).build, undefined);
    assert.equal(existsSync(p.file('.amw/repair')), false);
  }
});

test('failed Codex transcripts stay in private logs', t => {
  const p = measuredProject(t, 'model error');
  const result = p.invoke(cli, ...gated, ...flags, '--fix-feedback');
  assert.equal(result.status, 1);
  assert.equal(p.report(result).entries.length, 1);
  assert.match(result.stderr, /1-task\.log/);
  assert.doesNotMatch(result.stdout + result.stderr, /Button under|Private alias/);
  assert.equal(p.read('.amw/order'), '');
});

const scoped = [...direct, ...replacement, '--fix-feedback', '--fix-file', 'app.dat'];
const reportDir = run => run.stdout.match(/^Report  (.+)\/report\.json$/m)[1];

test('a scoped retest previews exact relative paths and keeps the change inventory private', t => {
  const p = project(t);
  const plan = p.invoke(cli, 'plan', ...direct, '--fix-file', './app.dat');
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, /Allowed edits  \["app.dat"\]/);
  assert.ok(!existsSync(p.file('.amw/prompt')));
  const run = p.invoke(cli, 'run', ...scoped);
  assert.equal(run.status, 0, run.stderr);
  const dir = reportDir(run);
  const summary = p.report(run);
  assert.equal(summary.entries[0].fileScope, 'matched');
  const review = JSON.parse(p.read(dir + '/1-file-review.json'));
  assert.deepEqual(review.allowed, ['app.dat']);
  assert.equal(review.changes[0].sha256, summary.build.sha256);
  assert.equal(review.matched, true);
  assert.match(p.read('.amw/prompt'), /"files":\["app.dat"\]/);
  assert.doesNotMatch(p.read(dir + '/report.json') + run.stdout + run.stderr, /app\.dat|Button under/);
  assert.doesNotMatch(JSON.stringify(review), /replacement|Button under/);
  summary.entries[0].fileScope = 'blocked';
  assert.throws(() => readReport(JSON.stringify(summary)), /Invalid/);
});

test('invalid edit targets and conflicting flags stop before Codex or checks', t => {
  const p = project(t);
  symlinkSync('../app.dat', p.file('.amw/link'));
  for (const path of ['', '.', 'amw.yaml', '../codex', p.file('app.dat'), './app.dat', '.amw/link', 'missing',
    '.amw/qa.json', 'app.*', 'a/../app.dat']) {
    assert.equal(p.invoke(cli, 'run', ...scoped, '--fix-file', path).status, 2, path);
  }
  for (const options of [['init'], ['run', '--repair'], ['plan'], ['run', ...both, ...replacement]]) {
    assert.equal(p.invoke(cli, ...options, '--fix-file', 'app.dat').status, 2);
  }
  assert.equal(p.read('.amw/order'), '');
  assert.ok(!existsSync(p.file('.amw/prompt')));
});

test('the file check stops unexpected, staged, deleted, missing or redirected edits before workflow execution', t => {
  for (const body of [
    "fs.writeFileSync('amw.yaml', 'altered workflow')",
    "fs.writeFileSync('private name.txt', 'new file')",
    "fs.unlinkSync('app.dat')",
    "fs.chmodSync('app.dat', 0o755)",
    "fs.unlinkSync('app.dat'); fs.symlinkSync('amw.yaml', 'app.dat')",
    "require('node:child_process').execFileSync('git',['add','app.dat'])",
    "fs.writeFileSync('app.dat', 'old')",
  ]) {
    const p = project(t);
    p.write('../codex', `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync('app.dat', 'edited');
${body};`);
    const run = p.invoke(cli, 'run', ...scoped);
    assert.equal(run.status, 1, run.stderr);
    const report = p.report(run);
    assert.equal(report.build, undefined);
    assert.equal(report.entries.length, 1);
    assert.equal(report.entries[0].fileScope, 'blocked');
    assert.equal(p.read('.amw/order'), '');
    assert.doesNotMatch(run.stdout + run.stderr, /private name/);
    assert.match(run.stderr, /File review blocked/);
    assert.equal(JSON.parse(p.read(reportDir(run) + '/1-file-review.json')).matched, false);
  }
});

test('a nested workflow checks literal names against the entire repository and original revision', async t => {
  const p = project(t);
  const git = (...args) => execFileSync('git', args, { cwd: p.file('.'), encoding: 'utf8' }).trim();
  const commit = () => git('-c', 'commit.gpgSign=false', '-c', 'user.email=test@example.invalid',
    '-c', 'user.name=Test', 'commit', '-qm', 'Example');
  mkdirSync(p.file('client'));
  const files = ['file one.js', '中文[2].js'];
  for (const name of [...files, 'amw.yaml']) p.write('client/' + name, 'original');
  git('add', '-f', 'client');
  commit();
  const revision = git('rev-parse', 'HEAD');
  const scope = fixScope(p.file('client/amw.yaml'), files);
  for (const name of files) p.write('client/' + name, 'new');
  assert.equal(await scope.review(revision, p.file('.amw/first-review.json')), true);
  assert.equal(await scope.unchanged(revision), true);
  p.write('app.dat', 'outside workflow directory');
  assert.equal(await scope.unchanged(revision), false);
  assert.equal(await scope.review(revision, p.file('.amw/outside.json')), false);
  git('add', '-u');
  commit();
  p.write('client/file one.js', 'another edit');
  assert.equal(await scope.review(revision, p.file('.amw/head.json')), false);
});

test('the second opt-in edit needs a new in-scope change and cannot silently rerun unchanged code', t => {
  for (const mode of ['repair', 'unchanged']) {
    const p = measuredProject(t, mode);
    const run = p.invoke(cli, ...gated, ...scoped);
    assert.equal(run.status, mode === 'repair' ? 0 : 1, run.stderr);
    const report = p.report(run);
    assert.equal(report.entries[0].fileScope, 'matched');
    assert.equal(report.entries[4].fileScope, mode === 'repair' ? 'matched' : 'blocked');
    assert.equal(p.read('.amw/order'), mode === 'repair' ? 'Build Tap Build Tap ' : 'Build Tap ');
    assert.ok(existsSync(p.file(reportDir(run) + '/5-file-review.json')));
    assert.ok(!p.read('.amw/repair').includes('Button under'));
  }
});

test('tracked changes made by workflow commands invalidate the previous inspection', t => {
  const p = project(t, {name: 'Rewrite', run: ['node','-e',"require('fs').writeFileSync('app.dat','replaced again')"]});
  const run = p.invoke(cli, 'run', '-f', 'retest.yaml', ...scoped);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /no longer match/);
  assert.equal(p.report(run).build, undefined);
});
