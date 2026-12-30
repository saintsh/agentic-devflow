import { chromium } from 'playwright';
import { mkdtempSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { preview } from '../../apps/control-plane/server.mjs';

async function visit(t, report, retestDemo = false) {
  const server = await preview({ report, retestDemo });
  const browser = await chromium.launch();
  const errors = [];
  t.after(async () => {
    await browser.close();
    await server.close();
    assert.deepEqual(errors, []);
  });
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 950 } });
  page.setDefaultTimeout(7500);
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => { if (new URL(req.url()).origin !== server.url) errors.push('external request'); });
  await page.goto(server.entry);
  await page.locator('.wb-header').waitFor();
  return { page, server };
}
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'devflow-preview-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('QA closure is reopened after a design return in the actual Web Workbench', async t => {
  const { page, server } = await visit(t);
  const ticket = id => page.locator('.flow-ticket').filter({ hasText: id });
  const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
  const submitted = async action => {
    const sent = page.waitForResponse(r => r.request().method() === 'POST');
    await action.click();
    const res = await sent;
    assert.ok(res.ok());
    return (await res.json()).requirement;
  };
  await ticket('BUG-201').click();
  await button(/复测通过并关闭/).first().click();
  const before = await submitted(button('确认关闭'));
  assert.equal(before.qaBugs[0].status, 'closed');
  await page.goto(server.entry);
  await ticket('UI-101').click();
  await button('退回并自动修复').click();
  await page.locator('#flow-tab textarea:visible').fill('核对大字体');
  const next = await submitted(button('退回并自动修复').last());
  assert.notEqual(next.candidate.id, before.candidate.id);
  assert.equal(next.readiness.readyForIntegration, false);
  await page.goto(server.entry);
  await ticket('BUG-201').waitFor();
  await ticket('UI-101').waitFor();
  await page.goto(server.url + '/requirements/builds');
  await page.getByText(/暂无可下载的提测包/).waitFor();
});

test('an actual CLI run opens as read-only tasks with no logs, arbitrary file reads or sign-off', async t => {
  const dir = scratch(t);
  writeFileSync(join(dir, 'amw.yaml'), 'name: Browser checks\nsteps:\n  - name: Links\n    run: ["node","-e","console.log(123456789)"]\n');
  execFileSync(process.execPath, [fileURLToPath(new URL('../../dist/cli.js', import.meta.url)), 'run'], { cwd: dir });
  const folder = join(dir, '.amw/runs');
  const file = join(folder, readdirSync(folder)[0], 'report.json');
  const { server, page } = await visit(t, file);
  await page.locator('.dl-job').filter({ hasText: 'Links' }).click();
  await page.locator('#flow-tab').getByText(/CLI 检查通过/).first().waitFor();
  const json = await (await fetch(server.url + '/api/requirements')).json();
  assert.doesNotMatch(JSON.stringify(json), /123456789|check\.log|amw\.yaml/);
  assert.equal(json.requirements[0].readiness.readyForRelease, false);
  assert.deepEqual((await (await fetch(server.url + '/api/workspace/overview')).json()).inbox, []);
  const post = origin => fetch(server.url + '/api/requirements', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}'
  });
  assert.equal((await post(server.url)).status, 403);
  assert.equal((await post('https://example.org')).status, 403);
  assert.equal((await fetch(server.url + '/package.json')).status, 404);
  assert.equal((await fetch(server.url + '/api/report?file=report.json')).status, 404);
});

test('a failed report shows a blocker and a malformed report never starts a server', async t => {
  const file = join(scratch(t), 'report.json');
  writeFileSync(file, '{}');
  await assert.rejects(preview({ report: file }), /Invalid/);
  writeFileSync(file, JSON.stringify({ workflow: 'Web', status: 'failed', startedAt: new Date().toISOString(),
    entries: [{ name: 'Broken step', kind: 'check', attempt: 1, status: 'failed', code: 1, durationMs: 4 }] }));
  const { page } = await visit(t, file);
  await page.locator('.dl-job').filter({ hasText: 'Broken step' }).waitFor();
  assert.match(await page.locator('.dl-job').first().innerText(), /执行失败/);
});

test('the actual retest demo shows original and added checks in read-only tasks without private text', async t => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const log = execFileSync(process.execPath, ['examples/retest/demo.mjs'], { cwd: root, encoding: 'utf8' });
  const report = join(root, log.match(/^Tasks  npm start -- --report (.+)$/m)[1]);
  const { page, server } = await visit(t, report);
  const jobs = page.locator('.dl-job');
  await jobs.nth(3).waitFor();
  const lines = await jobs.allInnerTexts();
  assert.equal(lines.length, 4);
  for (const line of lines) assert.match(line, /#102.*复验自 #101 · QA 退回/s);
  assert.match(lines[0], /原清单/);
  assert.match(lines[1], /原清单/);
  assert.match(lines[2], /Empty cart regression.*本轮新增/s);
  assert.match(lines[3], /交付文件核对/);
  const api = await (await fetch(server.url + '/api/requirements')).text();
  assert.doesNotMatch(api, /Simulated QA|Empty cart opens checkout|空购物车错误|amw-feedback|amw-retest\.json/);
  const req = JSON.parse(api).requirements[0];
  assert.equal(req.readiness.readyForRelease, false);
  assert.match(req.prdMarkdown, /仍需人工复验.*原清单 2 项 · 本轮新增 1 项/s);
  await page.getByLabel('搜索任务').fill('本轮新增');
  await jobs.filter({ hasText: '原清单' }).first().waitFor({ state: 'hidden' });
  assert.equal(await jobs.count(), 1);
  assert.match(await jobs.first().innerText(), /Empty cart regression/);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test('the one-command retest opens its own fresh report and keeps approvals disabled', async t => {
  const { page, server } = await visit(t, undefined, true);
  assert.match(server.entry, /\/requirements\/tasks\?taskStatus=history$/);
  const jobs = page.locator('.dl-job');
  await jobs.nth(3).waitFor();
  assert.equal(await jobs.count(), 4);
  assert.match(await jobs.nth(2).innerText(), /Empty cart regression.*#102.*复验自 #101.*本轮新增/s);
  const result = await fetch(server.url + '/api/requirements', { method: 'POST',
    headers: { Origin: server.url, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(result.status, 403);
  assert.doesNotMatch(await (await fetch(server.url + '/api/requirements')).text(),
    /Simulated QA|Empty cart opens checkout|空购物车错误|\.amw\//);
});

test('conflicting startup modes fail before looking up a report or running a demo', () => {
  const entry = fileURLToPath(new URL('../../apps/control-plane/server.mjs', import.meta.url));
  for (const other of [['--latest-demo'], ['--report', 'does-not-exist.json']]) {
    const result = spawnSync(process.execPath, [entry, '--retest-demo', ...other], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Choose one/);
    assert.equal(result.stdout, '');
  }
});
