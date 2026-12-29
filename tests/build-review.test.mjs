import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readReport, handoff } from '../workbench/report.mjs';
import { checkFile, revise, feedback, phase, verdict } from '../workbench/build-review.mjs';

test('browser comparison sends large files to CLI verification without reading their contents', async () => {
  const size = 129 * 1024 * 1024;
  const file = { size, arrayBuffer: () => assert.fail('unexpected file read') };
  assert.equal(await checkFile({ bytes: size }, file), 'large');
  assert.equal(await checkFile({ bytes: size + 1 }, file), 'mismatch');
});

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const flags = ['--ticket', 'CART-42', '--platform', 'android', '--build', '101', '--artifact', 'app.apk'];

function project(t, failure = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'AMW build '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const file = name => join(cwd, name);
  git('init', '-q');
  writeFileSync(file('amw.yaml'), JSON.stringify({ name: 'Example', steps: [
    { name: 'Run tests', run: ['node', '-e', failure ? 'process.exit(1)' : 'process.exit(0)'] },
  ] }));
  writeFileSync(file('app.apk'), 'sample bytes');
  git('add', '-f', 'app.apk', 'amw.yaml');
  git('-c', 'commit.gpgSign=false', '-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', 'commit', '-qm', 'Fixture');
  const invoke = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 15000 });
  function run(...extra) {
    const result = invoke('run', ...flags, ...extra);
    const path = resolve(cwd, result.stdout.match(/^Report  (.+)$/m)[1]);
    const raw = readFileSync(path, 'utf8');
    return { result, path, raw, report: readReport(raw) };
  }
  return { cwd, file, git, run, invoke };
}

test('opt-in metadata binds bytes and Git state without putting artifact paths in the report', t => {
  const { run, git, file, invoke, cwd } = project(t);
  const { report, result, path, raw } = run();
  assert.equal(result.status, 0);
  assert.equal(report.build.revision, git('rev-parse', 'HEAD'));
  assert.equal(report.build.dirty, false);
  assert.equal(report.build.bytes, 12);
  assert.equal(report.build.sha256, createHash('sha256').update('sample bytes').digest('hex'));
  assert.ok(!raw.includes(cwd) && !raw.includes('app.apk'));
  assert.doesNotMatch(handoff(report), /CART-42|app.apk|sha256/);
  const verify = () => invoke('verify-artifact', '--report', path, '--artifact', 'app.apk');
  assert.equal(verify().status, 0);
  writeFileSync(file('app.apk'), 'tamper bytes');
  assert.equal(verify().status, 1);
  assert.equal(run().report.build.dirty, true);
});

test('the CLI refuses byte checks without a successful final inspection', t => {
  const { run, invoke } = project(t);
  const { path, raw } = run();
  const data = JSON.parse(raw);
  const verify = () => invoke('verify-artifact', '--report', path, '--artifact', 'app.apk').status;
  for (const change of [{ status: 'failed' }, { entries: data.entries.slice(0, 1) },
    { entries: data.entries.slice(-1) }, { entries: [] }]) {
    writeFileSync(path, JSON.stringify({ ...data, ...change }));
    assert.equal(verify(), 2);
  }
});

test('a commit made by a workflow step invalidates the build metadata', t => {
  const { file, run } = project(t);
  writeFileSync(file('amw.yaml'), JSON.stringify({ name: 'Moving HEAD', steps: [
    { name: 'Change revision', run: ['git', '-c', 'commit.gpgSign=false', '-c', 'user.email=test@example.invalid',
      '-c', 'user.name=Test', 'commit', '--allow-empty', '-qm', 'Second fixture commit'] },
  ] }));
  const { report, result } = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Git revision changed/);
  assert.equal(report.build, undefined);
});

test('invalid options are caught before execution and non-review runs remain compatible', t => {
  const { invoke, cwd } = project(t);
  assert.equal(invoke('run', '--build', '101').status, 2);
  assert.equal(invoke('run', ...flags.map(x => x === 'android' ? 'invalid' : x)).status, 2);
  assert.equal(invoke('plan', ...flags).status, 2);
  assert.equal(invoke('verify-artifact', '--report', 'foo').status, 2);
  const normal = invoke('run');
  assert.equal(normal.status, 0);
  const raw = readFileSync(resolve(cwd, normal.stdout.match(/^Report  (.+)$/m)[1]), 'utf8');
  assert.equal('build' in JSON.parse(raw), false);
  assert.equal('build' in readReport(raw), false);
});

test('missing, empty or symlink artifacts fail as inspection errors and cannot enter review', t => {
  const { run, file } = project(t);
  rmSync(file('app.apk'));
  for (const scenario of ['missing', 'empty', 'symlink']) {
    if (scenario === 'empty') writeFileSync(file('app.apk'), '');
    if (scenario === 'symlink') {
      rmSync(file('app.apk'));
      symlinkSync(file('amw.yaml'), file('app.apk'));
    }
    const { report, result } = run('--repair');
    assert.equal(result.status, 1);
    assert.equal(report.status, 'failed');
    assert.equal(report.entries.at(-1).status, 'error');
    assert.equal(report.build, undefined);
    assert.deepEqual(report.entries.map(e => e.kind), ['check', 'check']);
  }
});

test('failed workflow never binds an existing file', t => {
  const { report, result } = project(t, true).run();
  assert.equal(result.status, 1);
  assert.equal(report.build, undefined);
  assert.equal(report.entries.length, 1);
});

test('invalid build details, unverified checks and recorded simulations cannot enter review', t => {
  const { raw } = project(t).run();
  for (const mutation of [{ number: '<b>' }, { revision: 'abc' }, { id: '' }, { platform: 'unknown' },
    { ticket: 'two\nlines' }, { bytes: 0 }, { dirty: 'true' }, { sha256: 'a'.repeat(63) }]) {
    const data = JSON.parse(raw);
    Object.assign(data.build, mutation);
    assert.throws(() => readReport(JSON.stringify(data)));
  }
  const data = JSON.parse(raw);
  assert.throws(() => readReport(JSON.stringify({ ...data, workflow: 'Checkout links · simulation' })));
  assert.throws(() => readReport(JSON.stringify({ ...data, status: 'running' })));
  data.entries.pop();
  assert.throws(() => readReport(JSON.stringify(data)));
});

const report = (id, value, startedAt) => ({
  workflow: 'Counter', status: 'passed', startedAt,
  build: { id, number: id, sha256: value, platform: 'android', ticket: 'TAP-42', revision: 'b'.repeat(40),
    dirty: false, bytes: 10 },
});
const a = report('101', 'a'.repeat(64), '2026-01-01T10:00:00.000Z');
const b = report('102', 'b'.repeat(64), '2026-01-01T11:00:00.000Z');
const start = { kind: 'start' };
const record = (role, result, note = '') => ({ kind: 'record', decision: { role, result, note, reviewer: 'Review' } });
const merge = file => ({ kind: 'import', file });

test('returns need evidence, stay on the old build and invalidate both prior outcomes on replacement', () => {
  let rounds = revise(a, [], start);
  assert.throws(() => revise(a, rounds, record('qa', 'return', '  ')), /missing/);
  rounds = revise(a, rounds, record('design', 'pass'));
  rounds = revise(a, rounds, record('qa', 'return', 'Two taps'));
  assert.equal(verdict(rounds[0]), 'returned');
  const prior = feedback(a, rounds);
  assert.throws(() => revise(a, rounds, record('qa', 'pass')), /duplicate/);
  assert.equal(phase(b, rounds), 'replace');
  rounds = revise(b, rounds, start);
  assert.equal(phase(a, rounds), 'history');
  assert.throws(() => revise(a, rounds, record('design', 'pass')), /stale/);
  assert.throws(() => revise(b, rounds, merge(prior)), /mismatch/);
  assert.equal(verdict(rounds[1]), 'pending');
  assert.equal(rounds[1].decisions.length, 0);
  assert.equal(rounds[0].decisions[1].note, 'Two taps');
});

test('a new label alone, an old timestamp, reused IDs and another platform cannot replace a build', () => {
  const rounds = revise(a, [], start);
  for (const change of [{ id: a.build.id }, { number: a.build.number }, { sha256: a.build.sha256 },
    { platform: 'ios' }, { ticket: 'DIFFERENT' }]) {
    assert.throws(() => revise({ ...b, build: { ...b.build, ...change } }, rounds, start));
  }
  assert.throws(() => revise({ ...b, startedAt: a.startedAt }, rounds, start));
});

test('two reviewers can exchange matching decisions in either order, with atomic conflict rejection', () => {
  const empty = revise(b, [], start);
  const qa = revise(b, empty, record('qa', 'pass'));
  const design = revise(b, empty, record('design', 'pass'));
  const imported = feedback(b, design);
  const both = revise(b, qa, merge(imported));
  assert.equal(verdict(both[0]), 'approved');
  assert.equal(verdict(revise(b, design, merge(feedback(b, qa)))[0]), 'approved');
  assert.equal(revise(b, both, merge(imported)), both);
  const conflict = feedback(b, both);
  const back = revise(b, empty, record('design', 'return', 'clipped'));
  assert.throws(() => revise(b, back, merge(conflict)), /duplicate/);
  assert.equal(back[0].decisions.length, 1);
  assert.throws(() => revise(b, qa, merge({ ...imported, decisions: [{ ...imported.decisions[0], role: 'other' }] })));
  for (const field of Object.keys(b.build)) {
    const wrong = { ...imported, build: { ...imported.build, [field]: null } };
    assert.throws(() => revise(b, qa, merge(wrong)), /mismatch/);
  }
});

test('handoff requires the tested bytes, including when every individual check passed', t => {
  const p = project(t);
  const digest = createHash('sha256').update('sample bytes').digest('hex');
  function measure(sha256) {
    const data = { format: 'amw.gate.v1', sha256,
      checks: [{ id: 'qa.tap', status: 'passed', detail: 'Private measurement' }] };
    const script = `const { AMW_GATE_DIR, AMW_GATE_ARTIFACT }=process.env;
      if(AMW_GATE_ARTIFACT!==require('node:path').resolve('app.apk')) process.exit(2);
      require('node:fs').writeFileSync(require('node:path').join(AMW_GATE_DIR,'result.json'),
        ${JSON.stringify(JSON.stringify(data))})`;
    writeFileSync(p.file('amw.yaml'), JSON.stringify({ name: 'Sample', steps: [
      { name: 'Preflight', run: ['node', '-e', script], gate: ['qa.tap'] },
    ] }));
    return p.run();
  }
  for (const hash of [undefined, 'a'.repeat(64)]) {
    const { report, result } = measure(hash);
    assert.equal(result.status, 1);
    assert.deepEqual(report.entries.at(-1).gate, { error: 'artifact' });
    assert.equal(report.build, undefined);
  }
  const { report, raw, result, path } = measure(digest);
  assert.equal(result.status, 0);
  assert.equal(report.build.sha256, digest);
  assert.equal(report.entries[0].gate.sha256, digest);
  assert.doesNotMatch(handoff(report), /Private measurement/);
  const altered = JSON.parse(raw);
  altered.entries[0].gate.sha256 = 'a'.repeat(64);
  assert.throws(() => readReport(JSON.stringify(altered)));
  writeFileSync(path, JSON.stringify(altered));
  const verify = p.invoke('verify-artifact', '--report', path, '--artifact', 'app.apk');
  assert.notEqual(verify.status, 0);
});
