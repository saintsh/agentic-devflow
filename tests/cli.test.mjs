import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

function project(t, steps) {
  const cwd = mkdtempSync(join(tmpdir(), 'amw project '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = name => join(cwd, name);
  const write = (name, body) => writeFileSync(file(name), body, { mode: 0o700 });
  if (steps) write('amw.yaml', JSON.stringify({ name: 'Sample', steps }));
  // Always intercept optional Codex invocations. Never contact an agent service in tests.
  write('codex', '#!/usr/bin/env node\nprocess.exit(42);');
  function invoke(...args) {
    return spawnSync(process.execPath, [cli, ...args], {
      cwd, encoding: 'utf8', timeout: 12000,
      env: { ...process.env, PATH: cwd + delimiter + process.env.PATH },
    });
  }
  function report() {
    const runs = file('.amw/runs');
    const run = join(runs, readdirSync(runs)[0]);
    const summary = JSON.parse(readFileSync(join(run, 'report.json'), 'utf8'));
    return { ...summary, read: entry => readFileSync(join(run, entry.log), 'utf8') };
  }
  return { invoke, file, write, report };
}

const ok = { name: 'ok', run: ['node', '--version'] };
const fail = { name: 'bad', run: ['node', '-e', 'console.error("expected failure");process.exit(7)'] };

test('init is non-destructive and plan never runs a command', t => {
  const p = project(t);
  assert.equal(p.invoke('init').status, 0);
  assert.match(p.invoke('plan').stdout, /assembleDebug/);
  p.write('amw.yaml', JSON.stringify({ name: 'Keep', steps: [fail] }));
  assert.equal(p.invoke('init').status, 2);
  assert.match(p.invoke('plan').stdout, /Keep/);
  assert.ok(!existsSync(p.file('.amw')));
});

test('init can create a Node.js workflow while preserving the Android default', t => {
  const p = project(t);
  assert.match(p.invoke('--help').stdout, /Agentic DevFlow/);
  assert.equal(p.invoke('init', '--template', 'unknown').status, 2);
  assert.equal(p.invoke('init', '--template', 'node').status, 0);
  assert.equal(p.invoke('init', '--template', 'android').status, 2);
  assert.match(p.invoke('plan').stdout, /\["npm","test"\]/);
  assert.equal(p.invoke('run', '--template', 'node').status, 2);
  assert.ok(!existsSync(p.file('.amw')));
  assert.equal(p.invoke('init', '-f', 'app.yaml', '--template', 'android').status, 0);
  assert.match(p.invoke('plan', '-f', 'app.yaml').stdout, /assembleDebug/);
});

test('invalid workflows are rejected before the first command', t => {
  const p = project(t);
  for (const steps of [[], [ok, ok], [ok, fail, { ...fail, run: '' }], [{ ...ok, timeout: 0 }],
    [{ ...ok, run: 'node --version' }], [{ ...ok, timout: 8 }], [{ ...ok, run: [] }]]) {
    p.write('amw.yaml', JSON.stringify({ name: 'Invalid', steps }));
    assert.equal(p.invoke('run').status, 2);
    assert.ok(!existsSync(p.file('.amw')));
  }
});

test('commands preserve literal arguments, relative paths and evidence', t => {
  const p = project(t);
  const run = ['node', '-e', 'console.log(process.argv[1])', '$(whoami) *; $HOME'];
  p.write('custom.yml', JSON.stringify({ name: 'Demo', steps: [{ name: 'echo', run }] }));
  assert.equal(p.invoke('run', '-f', 'custom.yml', '--repair').status, 0);
  const r = p.report();
  assert.equal(r.status, 'passed');
  assert.equal(r.entries.length, 1);
  assert.equal(r.read(r.entries[0]).trim(), run[3]);
});

test('failure stops subsequent checks and never requests repair by default', t => {
  const p = project(t, [fail, ok]);
  assert.equal(p.invoke('run').status, 1);
  const r = p.report();
  assert.equal(r.status, 'failed');
  assert.deepEqual(r.entries.map(e => e.code), [7]);
  assert.match(r.read(r.entries[0]), /expected failure/);
});

test('a missing executable is reported without asking for an edit', t => {
  const p = project(t, [{ name: 'missing', run: ['no-such-command-amw-test'] }]);
  assert.equal(p.invoke('run', '--repair').status, 1);
  assert.deepEqual(p.report().entries.map(e => e.status), ['error']);
});

test('timeouts are recorded separately and never trigger repair', t => {
  const p = project(t, [{ name: 'wait', run: ['node', '-e', 'setInterval(()=>{}, 10000)'], timeout: 1 }]);
  assert.equal(p.invoke('run', '--repair').status, 1);
  assert.deepEqual(p.report().entries.map(e => e.status), ['timeout']);
});

test('a successful repair must pass every check again', t => {
  const p = project(t, [ok, { name: 'file', run: ['node', '-e', 'require("fs").readFileSync("fixed")'] }]);
  p.write('codex', `#!/usr/bin/env node
const fs = require('node:fs');
const prompt = fs.readFileSync(0, 'utf8');
if (!prompt.includes("ENOENT") || !process.argv.includes("workspace-write")) process.exit(3);
fs.writeFileSync('fixed', 'ok');`);
  const result = p.invoke('run', '--repair');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(p.report().entries.map(e => [e.kind, e.attempt, e.status]), [
    ['check', 1, 'passed'], ['check', 1, 'failed'], ['repair', 1, 'passed'],
    ['check', 2, 'passed'], ['check', 2, 'passed'],
  ]);
});

test('agent success cannot override a failing check or cause an endless loop', t => {
  const p = project(t, [fail]);
  p.write('codex', '#!/usr/bin/env node\nrequire("node:fs").readFileSync(0);');
  assert.equal(p.invoke('run', '--repair').status, 1);
  const r = p.report();
  assert.equal(r.status, 'failed');
  assert.deepEqual(r.entries.map(e => e.kind), ['check', 'repair', 'check']);
});

test('an explicit task reaches Codex on stdin before verification', t => {
  const p = project(t, [ok]);
  p.write('codex', '#!/usr/bin/env node\nconsole.log(require("node:fs").readFileSync(0, "utf8"));');
  assert.equal(p.invoke('run', '--task', 'fix navigation').status, 0);
  const r = p.report();
  assert.deepEqual(r.entries.map(e => e.kind), ['task', 'check']);
  assert.match(r.read(r.entries[0]), /fix navigation/);
});

test('agent errors stop the workflow', t => {
  const p = project(t, [ok]);
  assert.equal(p.invoke('run', '--task', 'add a button').status, 1);
  assert.deepEqual(p.report().entries.map(e => e.code), [42]);
});
