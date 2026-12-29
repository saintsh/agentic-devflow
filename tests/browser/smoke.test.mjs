import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1280, height: 930 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => {
    if (!req.url().startsWith(url) && !req.url().startsWith('blob:')) errors.push(req.url());
  });
  t.after(async () => {
    await page.close();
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
