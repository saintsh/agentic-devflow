import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { before, after, test } from 'node:test';
import { chromium } from 'playwright';
import { serve } from '../../workbench/server.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
let server, url, browser;
before(async () => {
  ({ server, url } = await serve());
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});
async function open(t) {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 930 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => {
    if (!req.url().startsWith(url) && !req.url().startsWith('blob:')) errors.push(req.url());
  });
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(5000);
  await page.goto(url);
  await page.locator('.trace').waitFor();
  return page;
}
const click = (page, action) => page.click(`[data-action="${action}"]`);
const upload = (page, data) => page.setInputFiles('#picker', {
  name: 'report.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
});

test('the sample links the first failure to its matching retest', async t => {
  const page = await open(t);
  assert.equal(await page.title(), 'Agentic DevFlow Workbench');
  assert.match(await page.locator('.brand').innerText(), /Agentic DevFlow/);
  assert.equal(await page.locator('.row').count(), 7);
  assert.match(await page.locator('.source').innerText(), /simulation/i);
  assert.equal(await page.locator('.detail .badge').innerText(), 'Failed');
  await page.click('.reference');
  assert.equal(await page.locator('.detail .badge').innerText(), 'Passed');
  await page.click('.reference');
  assert.equal(await page.locator('.detail .step-id').innerText(), '#03');
  await click(page, 'export');
  assert.match(await page.locator('pre').innerText(), /Simulation only/);
  await click(page, 'dismiss');
});

test('import a real CLI run and download sanitized Markdown without sharing filenames or labels', async t => {
  const page = await open(t);
  const output = execFileSync(process.execPath, [
    'dist/cli.js', 'run', '-f', 'examples/quickstart/amw.yaml',
  ], { cwd: root, encoding: 'utf8' });
  const actual = new URL('../../' + output.match(/^Report  (.+)$/m)[1], import.meta.url);
  const requests = [];
  page.on('request', req => requests.push(req.url()));
  await page.setInputFiles('#picker', fileURLToPath(actual));
  await page.getByRole('heading', { name: 'Product links and API' }).waitFor();
  assert.equal(await page.locator('.row').count(), 2);
  assert.equal(await page.locator('.title .badge').innerText(), 'Passed');
  await click(page, 'export');
  const downloading = page.waitForEvent('download');
  await click(page, 'save');
  const download = await downloading;
  assert.equal(download.suggestedFilename(), 'amw-handoff.md');
  const markdown = readFileSync(await download.path(), 'utf8');
  assert.match(markdown, /Check 2/);
  assert.match(markdown, /^# Agentic DevFlow · Retest handoff/);
  assert.doesNotMatch(markdown, /Product links and API|Test product API|Test product routes|\.log|\.amw/);
  assert.deepEqual(requests.filter(u => !u.startsWith('blob:')), []);
  await click(page, 'dismiss');
  await upload(page, { status: 'passed' });
  await page.locator('#message').filter({ hasText: 'Cannot open' }).waitFor();
  assert.equal(await page.locator('h1').innerText(), 'Product links and API');
});

test('review exercise keeps old decisions in history and resets approvals on a new build', async t => {
  const page = await open(t);
  await click(page, 'review');
  await click(page, 'approve');
  await page.click('[data-ticket="1"]');
  await click(page, 'approve');
  await page.click('[data-ticket="2"]');
  await click(page, 'take');
  await click(page, 'replace');
  assert.match(await page.locator('.meta').innerText(), /Build 02/);
  assert.deepEqual(await page.locator('.ticket .badge').allInnerTexts(), ['Review', 'Review', 'Addressed']);
  assert.equal(await page.locator('.history .line').count(), 4);
  await click(page, 'lang');
  await click(page, 'run');
  assert.equal(await page.locator('.title .badge').innerText(), '复验通过');
  await click(page, 'review');
  await click(page, 'reset');
  assert.equal(await page.locator('.history .line').count(), 0);
});

test('step names stay plain text and both languages fit the viewport', async t => {
  const page = await open(t);
  const data = JSON.parse(readFileSync(new URL('../../workbench/sample.json', import.meta.url)));
  data.workflow = '<strong>demo</strong>' + 'a'.repeat(90);
  data.entries[0].name = data.entries[4].name = '<b>label</b>' + 'x'.repeat(120);
  await upload(page, data);
  await page.getByText(data.workflow).waitFor();
  assert.equal(await page.locator('h1 strong, .step-name b').count(), 0);
  for (const width of [320, 390, 800, 820, 982, 1180]) {
    await page.setViewportSize({ width, height: 844 });
    for (const tab of ['run', 'review']) {
      await click(page, tab);
      for (const lang of ['en', 'zh']) {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width} ${tab} ${lang}`);
        await click(page, 'lang');
      }
    }
  }
});

// Synthetic metadata only. The CLI tests generate real file digests independently.
function boundRun(n = 1) {
  const run = JSON.parse(readFileSync(new URL('../../workbench/sample.json', import.meta.url)));
  run.workflow = 'Browser example';
  run.entries = run.entries.slice(0, 2);
  run.entries[1].name = 'AMW · Inspect build artifact';
  run.startedAt = `2026-01-0${n}T08:00:00.000Z`;
  run.build = {
    id: `af4e570a-c2ba-4a75-a35c-11437ec4999${n}`, number: '10' + n, ticket: 'APP-42',
    platform: 'android', revision: 'd'.repeat(40), sha256: String(n).repeat(64), bytes: 65, dirty: false,
  };
  return run;
}
async function openBuild(page, n = 1) {
  await upload(page, boundRun(n));
  await page.click('.build-link');
  await page.locator('.build-review').waitFor();
}
const op = (page, name) => page.click(`[data-build="${name}"]`);
async function decide(page, role, result, note) {
  await page.selectOption('#role', role);
  await page.fill('#reviewer', 'Local test');
  await page.fill('#note', note);
  await op(page, result);
  await page.getByText(note, { exact: true }).first().waitFor();
}
async function exportDecisions(page) {
  const download = page.waitForEvent('download');
  await op(page, 'download');
  return (await download).path();
}
async function importDecisions(page, path) {
  await op(page, 'import');
  await page.setInputFiles('#feedback-picker', path);
}

test('browser checks same-size packages locally and prevents recording a decision on a mismatch', async t => {
  const page = await open(t);
  const data = boundRun();
  const bytes = Buffer.from('good');
  data.build.sha256 = createHash('sha256').update(bytes).digest('hex');
  data.build.bytes = bytes.length;
  await upload(page, data);
  await page.click('.build-link');
  await op(page, 'start');
  await page.fill('#reviewer', 'QA');
  const requests = [];
  page.on('request', req => requests.push(req.url()));
  for (const [buffer, state] of [[Buffer.from('oops'), 'mismatch'], [bytes, 'match']]) {
    await op(page, 'check');
    await page.setInputFiles('#artifact-picker', { name: 'app.apk', mimeType: 'application/octet-stream', buffer });
    await page.locator(`#match-status[data-state="${state}"]`).waitFor();
    for (const key of ['pass', 'return']) {
      assert.equal(await page.isDisabled(`[data-build="${key}"]`), state === 'mismatch');
    }
    assert.equal(await page.inputValue('#reviewer'), 'QA');
  }
  assert.deepEqual(requests, []);
});

test('review decisions survive reload, merge across isolated browsers and never follow an older build', async t => {
  const qa = await open(t);
  const design = await open(t);
  for (const page of [qa, design]) {
    await openBuild(page);
    await op(page, 'start');
  }
  await decide(design, 'design', 'pass', 'Checked the title');
  await decide(qa, 'qa', 'return', '<b>Unexpected count</b>');
  const note = await exportDecisions(design);
  await importDecisions(qa, note);
  await qa.getByText('Checked the title').waitFor();
  assert.equal(await qa.locator('.decision p b').count(), 0);
  assert.equal(await qa.locator('.build-review > section > .section-heading .badge').innerText(), 'Changes requested');
  await qa.reload();
  await openBuild(qa, 2);
  await op(qa, 'start');
  await qa.locator('.history').waitFor();
  assert.deepEqual(await qa.locator('.build-review .decision .badge').allInnerTexts(), ['Pending', 'Pending']);
  assert.deepEqual(await qa.locator('.history .decision .badge').allInnerTexts(), ['Changes requested', 'Passed locally']);
  await importDecisions(qa, note);
  await qa.getByText(/different run/).waitFor();
  await decide(qa, 'qa', 'pass', 'Fixed');
  await decide(qa, 'design', 'pass', 'Verified again');
  for (const width of [320, 390, 1024]) {
    await qa.setViewportSize({ width, height: 850 });
    assert.ok(await qa.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await openBuild(qa, 1);
  await qa.getByText('Read only').waitFor();
  assert.equal(await qa.locator('[data-build=pass]').count(), 0);
  await openBuild(qa, 2);
  await qa.getByText('Verified again').waitFor();
  qa.once('dialog', dialog => dialog.accept());
  await op(qa, 'forget');
  await qa.getByText('Start local review').waitFor();
});

test('a portable Workbench exchanges decisions offline and forgets them on reload', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'amw portable '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  execFileSync(process.execPath, [join(root, 'workbench/offline.mjs')], { cwd });
  const file = pathToFileURL(join(cwd, 'dist/AMW-Workbench.html')).href;
  const context = await browser.newContext({ offline: true, locale: 'zh-CN' });
  t.after(() => context.close());
  const errors = [];
  const page = await context.newPage();
  page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.goto(file);
  await page.locator('.trace').waitFor();
  await openBuild(page);
  assert.match(await page.innerText('.temporary'), /关闭前请导出反馈/);
  await op(page, 'start');
  await decide(page, 'qa', 'return', 'Expected one tap');
  const result = await exportDecisions(page);
  await page.reload();
  await page.locator('.trace').waitFor();
  await openBuild(page);
  await op(page, 'start');
  assert.equal(await page.locator('.decision p').count(), 0);
  await importDecisions(page, result);
  await page.getByText('Expected one tap', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('offline pilot merges two role exports, restores a private draft and excludes names from CSV', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'amw team '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const files = [1, 2].map(n => {
    const name = join(cwd, n + '.json');
    writeFileSync(name, JSON.stringify(boundRun(n)));
    return name;
  });
  const log = execFileSync(process.execPath, [join(root, 'workbench/pilot-pack.mjs'), ...files], { cwd, encoding: 'utf8' });
  const folder = join(cwd, log.match(/^Pilot  (.+)$/m)[1]);
  const errors = [];
  t.after(() => assert.deepEqual(errors, []));
  async function participant(name, locale) {
    const context = await browser.newContext({ offline: true, locale });
    t.after(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
    await page.goto(pathToFileURL(join(folder, name + '.html')).href);
    await page.waitForSelector('h1');
    for (const width of [320, 820, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    return page;
  }
  async function download(page, selector) {
    const pending = page.waitForEvent('download');
    await page.click(selector);
    return (await pending).path();
  }
  const packets = [];
  for (const role of ['qa', 'design']) {
    const page = await participant('Review', role === 'qa' ? 'zh-CN' : 'en-US');
    await op(page, 'start');
    await page.fill('#minutes', '1.5');
    await decide(page, role, role === 'qa' ? 'pass' : 'return', 'Private first round');
    await page.click('[data-pilot="1"]');
    await op(page, 'start');
    await page.fill('#minutes', '0.5');
    await decide(page, role, 'pass', 'Private second round');
    packets.push(await download(page, '[data-build=export-pair]'));
  }
  const p = await participant('Summary', 'zh-CN');
  await p.setInputFiles('#files', packets);
  await p.locator('#cards .return').waitFor();
  assert.equal(await p.locator('#cards .pass').count(), 3);
  assert.equal(await p.locator('input[readonly]').count(), 4);
  assert.equal(await p.isDisabled('#csv'), true);
  await p.fill('[id="0-amw-prepare"]', '2');
  const path = await download(p, '#save');
  await p.reload();
  await p.setInputFiles('#files', [path, ...packets]);
  await p.locator('#cards .return').waitFor();
  assert.equal(await p.inputValue('[id="0-amw-prepare"]'), '2');
  for (const input of await p.locator('.table input:not([readonly])').all()) await input.fill('2');
  await p.fill('#setup', '6');
  assert.ok(await p.isDisabled('#csv'));
  await p.check('#confirmed');
  assert.match(await p.innerText('#output'), /节省 4 人分钟.*多用 2 人分钟/s);
  assert.deepEqual(await p.locator('#output tbody td:last-child').allInnerTexts(), ['0', '2', '2', '0']);
  const csv = readFileSync(await download(p, '#csv'), 'utf8');
  assert.match(csv, /handoff_person_minutes,16.00,12.00,4.00/);
  assert.doesNotMatch(csv, /Private|APP-42|Local test|Browser example/);
  await p.fill('#setup', '-1');
  assert.ok(await p.isDisabled('#csv'));
});

test('a stale tab cannot write a decision after another tab has submitted a replacement', async t => {
  const first = await open(t);
  await openBuild(first);
  await op(first, 'start');
  await first.fill('#reviewer', 'QA');
  const second = await first.context().newPage();
  second.setDefaultTimeout(5000);
  await second.goto(url);
  await second.locator('.trace').waitFor();
  await openBuild(second, 2);
  await op(second, 'start');
  await second.locator('#role').waitFor();
  await op(first, 'pass');
  await first.getByText(/Another tab updated/).waitFor();
  await op(first, 'refresh');
  await first.getByText('Read only').waitFor();
  await op(second, 'refresh');
  await second.locator('.build-review').waitFor();
  assert.deepEqual(await second.locator('.decision .badge').allInnerTexts(), ['Pending', 'Pending', 'Pending', 'Pending']);
});

test('preflight renders safe measurements and distinguishes a device error from an app failure', async t => {
  const page = await open(t);
  const data = boundRun();
  const detail = '<img src=x> ' + '长'.repeat(200);
  data.entries[0].gate = { sha256: data.build.sha256, checks: [
    { id: 'qa.tap', status: 'passed', detail },
    { id: 'design.title', status: 'passed', detail: '9 px' },
  ] };
  await upload(page, data);
  const panel = page.locator('.preflight');
  await panel.waitFor();
  assert.equal(await panel.locator('img').count(), 0);
  assert.ok((await panel.innerText()).includes(detail));
  assert.match(await panel.innerText(), /Design · 1 \/ 1/);
  for (const width of [320, 810, 1280]) {
    await page.setViewportSize({ width, height: 840 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await click(page, 'lang');
  assert.match(await panel.innerText(), /自动检查不代表人工签收/);
  delete data.build;
  data.entries.pop();
  data.status = 'failed';
  Object.assign(data.entries[0], { code: 2, status: 'error', gate: { error: 'command' } });
  await upload(page, data);
  await panel.getByText('暂缓提测').waitFor();
  assert.match(await panel.innerText(), /测试设备/);
  assert.equal(await page.locator('.build-link').count(), 0);
});

test('a private offline snapshot opens the measured run without bundling log paths or altering dist', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'amw snapshot '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const render = (...args) => execFileSync(process.execPath, [join(root, 'workbench/offline.mjs'), ...args],
    { cwd, encoding: 'utf8' }).trim();
  const generic = join(cwd, render());
  const original = readFileSync(generic, 'utf8');
  const run = boundRun();
  run.entries[0].log = 'private-path.log';
  const detail = '</script><img src=x> Measured 12 px';
  run.entries[0].gate = { sha256: run.build.sha256, checks: [{ id: 'design.title', status: 'passed', detail }] };
  writeFileSync(join(cwd, 'report.json'), JSON.stringify(run));
  const file = render('report.json');
  assert.ok(file.startsWith('.amw/'));
  assert.notEqual(render('report.json'), file);
  assert.equal(readFileSync(generic, 'utf8'), original);
  assert.doesNotMatch(readFileSync(join(cwd, file), 'utf8'), /private-path\.log/);
  const page = await browser.newPage({ offline: true, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(5000);
  await page.goto(pathToFileURL(join(cwd, file)).href);
  await page.locator('.build-link').waitFor();
  await page.getByText(detail, { exact: true }).waitFor();
  assert.equal(await page.locator('.preflight img').count(), 0);
});

test('a returned build exports the request and the replacement opens with both roles pending', async t => {
  const page = await open(t);
  await openBuild(page);
  await op(page, 'start');
  await decide(page, 'qa', 'pass', 'Confidential passed note');
  assert.equal(await page.locator('[data-build=retest]').count(), 0);
  const note = 'Button overlaps </script><img src=x>';
  await decide(page, 'design', 'return', note);
  const downloading = page.waitForEvent('download');
  await op(page, 'retest');
  const download = await downloading;
  assert.equal(download.suggestedFilename(), 'amw-retest.json');
  const raw = readFileSync(await download.path(), 'utf8');
  const request = JSON.parse(raw);
  assert.deepEqual(request.returns, [{ role: 'design', note }]);
  assert.deepEqual(request.checks, ['Check syntax']);
  assert.doesNotMatch(raw, /Local test|Confidential passed note|reviewer/);
  const next = boundRun(2);
  next.retest = { from: request.build, roles: ['design'],
    requestSha256: createHash('sha256').update(JSON.stringify(request)).digest('hex') };
  await upload(page, next);
  await page.locator('.retest-line').waitFor();
  assert.match(await page.locator('.retest-line').innerText(), /#101 → #102/);
  await page.click('.build-link');
  await op(page, 'start');
  await page.locator('.decision').first().waitFor();
  assert.deepEqual(await page.locator('.build-review .decision .badge').allTextContents(), ['Pending', 'Pending']);
  assert.deepEqual(await page.locator('.history .decision .badge').allTextContents(), ['Passed locally', 'Changes requested']);
  assert.equal(await page.locator('[data-build=retest]').count(), 0);

  const cwd = mkdtempSync(join(tmpdir(), 'amw private retest '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'next.json'), JSON.stringify(next));
  writeFileSync(join(cwd, 'task.json'), raw);
  const file = execFileSync(process.execPath, [join(root, 'workbench/offline.mjs'), 'next.json', 'task.json'],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const local = await browser.newPage({ offline: true, locale: 'zh-CN' });
  const errors = [];
  local.on('pageerror', e => errors.push(e.message));
  local.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
  t.after(async () => { await local.close(); assert.deepEqual(errors, []); });
  local.setDefaultTimeout(5000);
  await local.goto(pathToFileURL(join(cwd, file)).href);
  await local.locator('.retest-line').waitFor();
  assert.equal(await local.locator('.retest-line img').count(), 0);
  assert.ok((await local.locator('.retest-line').innerText()).includes(note));
  for (const tab of ['run', 'review']) {
    await click(local, tab);
    for (const width of [320, 800, 1240]) {
      await local.setViewportSize({ width, height: 865 });
      assert.ok(await local.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
  }
  await upload(local, boundRun(3));
  await local.locator('.retest-line').waitFor({ state: 'detached' });
  assert.ok(!(await local.locator('main').innerText()).includes(note));
});

test('the standalone retest demo labels simulated QA in both views and handoff languages', async t => {
  const log = execFileSync(process.execPath, ['examples/retest/demo.mjs'], { cwd: root, encoding: 'utf8' });
  const file = pathToFileURL(join(root, log.match(/^Workbench  (.+)$/m)[1])).href;
  const page = await browser.newPage({ offline: true, locale: 'en-US', viewport: { width: 390, height: 850 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(5000);
  await page.goto(file);
  await page.locator('.retest-line').waitFor();
  for (const [source, marker, name] of [
    ['Simulation', 'Simulation only', 'Empty cart regression'], ['模拟示例', '仅为模拟示例', '空购物车回归检查'],
  ]) {
    assert.equal(await page.locator('.source').textContent(), source);
    assert.equal(await page.locator('.row .step-name').nth(2).innerText(), name);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await click(page, 'export');
    const markdown = await page.locator('pre').innerText();
    assert.ok(markdown.includes(marker));
    assert.doesNotMatch(markdown, /DEMO-42|Empty cart opens|空购物车错误/);
    await click(page, 'dismiss');
    await click(page, 'review');
    await page.locator('.build-review').waitFor();
    assert.equal(await page.locator('.source').textContent(), source);
    await click(page, 'run');
    await click(page, 'lang');
  }
});
