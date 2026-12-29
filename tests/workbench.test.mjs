import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readReport, handoff, overview, maxBytes } from '../workbench/report.mjs';
import { actions, newReview, transition } from '../workbench/review.mjs';
import { loadSnapshot, serve } from '../workbench/server.mjs';

const raw = () => JSON.parse(readFileSync(new URL('../workbench/sample.json', import.meta.url)));
const parse = data => readReport(JSON.stringify(data));

test('the replay uses the existing CLI, reruns all checks and leaves the example untouched', () => {
  const original = readFileSync('examples/replay/route.mjs', 'utf8');
  const run = spawnSync(process.execPath, ['examples/replay/replay.mjs'], { encoding: 'utf8', timeout: 20000 });
  assert.equal(run.status, 0, run.stderr);
  const path = run.stdout.match(/^Report  (.+)$/m)[1];
  const result = loadSnapshot(path);
  const shape = report => report.entries.map(({ durationMs, ...e }) => e);
  assert.deepEqual(shape(result), shape(parse(raw())));
  assert.equal(overview(result).repaired, true);
  assert.equal(readFileSync('examples/replay/route.mjs', 'utf8'), original);
});

test('the failed check and retest share their number, and the latest pass count excludes repair', () => {
  const report = parse(raw());
  const state = overview(report);
  assert.equal(state.failure, 2);
  assert.equal(state.checks, 3);
  assert.equal(state.passed, 3);
  assert.deepEqual(report.entries.map(e => e.check), [1, 2, 3, null, 1, 2, 3]);
  assert.equal(state.attempts, 2);
  assert.equal(state.duration, report.entries.reduce((total, e) => total + e.durationMs, 0));
});

test('a passing repair or partial recheck cannot close the original failure', () => {
  for (const count of [3, 4, 5, 6]) {
    const data = raw();
    data.entries.length = count;
    assert.throws(() => parse(data));
    data.status = 'running';
    assert.equal(overview(parse(data)).repaired, false);
  }
  const data = raw();
  data.entries[6].name = 'Easier check';
  assert.throws(() => parse(data));
});

test('a retry can fail earlier or continue past the original failure', () => {
  const data = raw();
  data.status = 'failed';
  data.entries.length = 5;
  Object.assign(data.entries[4], { status: 'failed', code: 1 });
  assert.equal(overview(parse(data)).failure, 4);
  assert.equal(overview(parse(data)).repaired, false);
  const more = raw();
  more.entries.push({ ...more.entries[6], name: 'Another check' });
  assert.equal(overview(parse(more)).passed, 4);
});

test('running, cancelled, timeout and task failure reports never imply a repair', () => {
  const data = { ...raw(), entries: [], status: 'running' };
  assert.equal(overview(parse(data)).attempts, 0);
  for (const status of ['error', 'timeout', 'cancelled']) {
    data.status = 'failed';
    data.entries = [{ ...raw().entries[0], kind: 'task', status, code: null }];
    const report = parse(data);
    assert.equal(report.entries[0].status, status);
    assert.equal(overview(report).checks, 0);
    assert.equal(overview(report).repaired, false);
    data.entries.push(raw().entries[3]);
    assert.throws(() => parse(data));
  }
});

test('a missing executable can report a negative OS error without a failed check exit', () => {
  const data = raw();
  data.entries.length = 1;
  data.status = 'failed';
  Object.assign(data.entries[0], { status: 'error', code: -2 });
  assert.equal(parse(data).entries[0].code, -2);
  data.entries[0].status = 'failed';
  assert.throws(() => parse(data));
});

test('rejects malformed, oversized, duplicate and contradictory records', () => {
  const invalid = [
    data => { data.status = 'failed'; },
    data => { data.entries = []; },
    data => { data.startedAt = 'never'; },
    data => { data.entries[0].kind = 'repair'; },
    data => { data.entries[0].code = 1; },
    data => { data.entries[1].name = data.entries[0].name; },
    data => { data.entries[2].status = 'timeout'; },
    data => { data.entries[4].attempt = 1; },
    data => { data.entries[5].durationMs = -3; },
    data => { data.workflow = 'two\nlines'; },
    data => { data.entries[0].name = '\u202Ereversed'; },
  ];
  for (const edit of invalid) {
    const data = raw();
    edit(data);
    assert.throws(() => parse(data));
  }
  assert.throws(() => readReport(' '.repeat(maxBytes + 1)));
});

test('only status, check numbers, timing and exit codes enter the exported summary', () => {
  const data = raw();
  data.workflow = 'Secret project';
  data.entries[0].name = data.entries[4].name = '[sensitive](https://example.com)';
  data.entries[1].log = '../../private.log';
  data.entries[0].tail = 'confidential';
  data.deviceId = 'private device';
  const report = parse(data);
  assert.doesNotMatch(JSON.stringify(report), /private|confidential/);
  for (const zh of [false, true]) {
    const out = handoff(report, { zh });
    assert.doesNotMatch(out, /secret|sensitive|example.com|private|confidential|2026-|Codex/i);
    assert.match(out, zh ? /复验通过/ : /passed on retry/);
    assert.match(out, /QA/);
  }
  assert.match(handoff(parse(raw())), /Simulation only/);
});

test('a new build invalidates both reviews and retains the old history', () => {
  let review = newReview();
  for (const [i, action] of [[0, 'approve'], [1, 'approve'], [2, 'take'], [2, 'replace']]) {
    review = transition(review, i, action);
  }
  assert.equal(review.build, 2);
  assert.deepEqual(review.states, ['pending', 'pending', 'fixed']);
  assert.deepEqual(review.history.map(h => h.build), [1, 1, 1, 1]);
  assert.throws(() => transition(review, 0, 'replace'));
  review = transition(review, 1, 'return');
  assert.deepEqual(actions(review, 1), ['take']);
  review = transition(transition(review, 1, 'take'), 1, 'replace');
  assert.equal(review.build, 3);
  assert.equal(review.states[1], 'pending');
});

test('snapshot service is loopback-only and serves the allowlisted static UI, never report paths', async t => {
  const { server, url } = await serve({ snapshot: parse(raw()) });
  t.after(() => server.close());
  assert.equal(server.address().address, '127.0.0.1');
  const response = await fetch(url + 'initial.json');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const data = await response.json();
  assert.equal(data.sample, false);
  assert.equal(data.report.entries.length, 7);
  assert.equal((await fetch(new URL('/initial.json', url))).status, 404);
  for (const path of ['report.json', 'package.json', 'server.mjs', '1-check.log']) {
    assert.equal((await fetch(url + path)).status, 404);
  }
  assert.equal((await fetch(url, { method: 'POST' })).status, 404);
  assert.equal((await fetch(url, { headers: { Origin: 'https://example.com' } })).status, 404);
});

test('rejects symlink inputs and oversized files before parsing', t => {
  const dir = mkdtempSync(join(tmpdir(), 'amw-file-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, 'report.json');
  writeFileSync(source, JSON.stringify(raw()));
  const link = join(dir, 'link.json');
  symlinkSync(source, link);
  assert.throws(() => loadSnapshot(link));
  writeFileSync(source, 'a'.repeat(maxBytes + 1));
  assert.throws(() => loadSnapshot(source));
});

test('preflight retries retain the full checklist and keep observations out of handoff text', () => {
  const data = raw();
  data.workflow = 'Custom';
  const checks = [
    { id: 'qa.tap', status: 'passed', detail: 'Private screen label' },
    { id: 'design.title', status: 'failed', detail: 'Overlap 3 px' },
  ];
  data.entries[2].gate = { checks };
  const retry = data.entries[6];
  retry.gate = { checks: checks.map(c => ({ ...c, status: 'passed', secret: 'omit' })) };
  const report = parse(data);
  assert.equal(report.entries[6].gate.checks[1].status, 'passed');
  assert.doesNotMatch(JSON.stringify(report), /secret/);
  assert.doesNotMatch(handoff(report), /Private screen label|Overlap/);
  const good = retry.gate;
  for (const gate of [undefined, { checks }, { checks: good.checks.slice(1) },
    { checks: [good.checks[0], good.checks[0]] }, { checks: good.checks.toReversed() },
    { checks: [good.checks[0], { ...good.checks[1], id: 'design.other' }] }]) {
    retry.gate = gate;
    assert.throws(() => parse(data));
  }
});
