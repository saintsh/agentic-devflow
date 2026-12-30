import { chromium } from 'playwright';
import { mkdtempSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { preview } from '../../apps/control-plane/server.mjs';

async function visit(t, report) {
  const server = await preview({ report });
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
