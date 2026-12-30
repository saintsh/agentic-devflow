// A simulated QA return using the real CLI, a disposable project and a known fix.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { feedback, retestRequest, revise } from '../../workbench/build-review.mjs';
import { viewer } from '../../workbench/offline.mjs';
import { loadSnapshot } from '../../workbench/inputs.mjs';

const write = (file, data) => writeFileSync(file, data, { mode: 0o600 });
const root = fileURLToPath(new URL('../../', import.meta.url));

// The Web Workbench uses the exact run created here. It never scans for a recent report.
export async function runRetestDemo() {
  const scratch = join(root, '.amw', 'demos');
  mkdirSync(scratch, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(scratch, 'retest-'));
  const cwd = join(dir, 'app');
  mkdirSync(cwd);
  const path = name => join(cwd, name);
  const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const exec = (program, ...args) => execFileSync(program, args, { cwd, env, encoding: 'utf8' });
  const git = (...args) => exec('git', ...args);
  const cli = (...args) => exec(process.execPath, join(root, 'dist/cli.js'), ...args);
  function build(number, ...options) {
    const log = cli('run', '--artifact', 'route.mjs', '--build', number, ...options);
    const file = path(log.match(/^Report  (.+)$/m)[1]);
    return { file, report: loadSnapshot(file) };
  }

  for (const name of ['route.mjs', 'route.check.mjs']) copyFileSync(join(root, 'examples/replay', name), path(name));
  const steps = [
    { name: 'Check syntax', run: ['node', '--check', 'route.mjs'] },
    { name: 'Full cart', run: ['node', '--test', '--test-name-pattern=full', 'route.check.mjs'] },
  ];
  function workflow() {
    write(path('amw.yaml'), JSON.stringify({ name: 'QA retest demo · 模拟复验', steps }));
  }
  function commit(message) {
    git('add', '-f', 'amw.yaml', 'route.mjs', 'route.check.mjs');
    git('-c', 'user.email=demo@example.invalid', '-c', 'user.name=AMW Example', 'commit', '-qm', message);
  }

  console.log('Simulation · disposable Git project. No model or device is used.');
  workflow();
  git('init', '--template=', '-q');
  commit('Initial checkout example');
  const { file: firstFile, report: first } = build('101', '--ticket', 'DEMO-42', '--platform', 'web');
  const route = path('route.mjs');
  const { checkout } = await import(pathToFileURL(route));
  assert.equal(checkout([]), 'checkout');
  console.log('#101 · Automated checks passed. QA reproduced the empty cart issue.');
  const rounds = revise(first, revise(first, [], { kind: 'start' }), { kind: 'record', decision: {
    role: 'qa', result: 'return', reviewer: 'Simulated QA',
    note: 'Empty cart opens checkout. Expected the store. / 空购物车错误地进入结算页，应返回商店。',
  } });
  const qaFile = join(dir, 'amw-feedback-qa.json');
  write(qaFile, JSON.stringify(feedback(first, rounds), null, 2));

  write(route, readFileSync(route, 'utf8').replace(": 'checkout'", ": 'store'"));
  steps.push({ name: 'Empty cart regression', run: ['node', '--test', '--test-name-pattern=empty', 'route.check.mjs'] });
  workflow();
  commit('Fix the empty cart and include its regression test');
  const { file, report: second } = build('102', '--report', firstFile, '--feedback', qaFile);
  assert.deepEqual(second.retest.originalChecks, [1, 2]);
  assert.equal(second.retest.from.id, first.build.id);
  console.log('#102 · Both original checks and the empty cart regression passed. Human review remains pending.');
  return { dir, file, second, first, rounds };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { dir, file, second, first, rounds } = await runRetestDemo();
  // The separate offline viewer can optionally include private notes after the run.
  const request = join(dir, 'amw-retest.json');
  write(request, JSON.stringify(retestRequest(first, rounds), null, 2));
  const page = join(dir, 'Workbench.html');
  write(page, viewer(second, request));
  console.log('Tasks  npm start -- --report ' + relative(root, file));
  console.log('Workbench  ' + relative(process.cwd(), page));
  if (process.stdout.isTTY) console.log('Open in a browser  ' + pathToFileURL(page).href);
}
