// Local integration regression. Never attach to a user's running session or submit a decision.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from '../../scripts/preview.mjs';

const output = process.env.WORKBENCH_SCREENSHOTS && resolve(process.env.WORKBENCH_SCREENSHOTS);
if (output) await mkdir(output, { recursive: true });
const checks = [], errors = [];
const pass = label => { checks.push(label); console.log('✓', label); };
const service = await preview();
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({
    locale: 'zh-CN', colorScheme: 'light', viewport: { width: 1440, height: 950 }
  });
  page.setDefaultTimeout(8000);
  page.on('pageerror', err => errors.push(err.message));
  page.on('response', response => {
    if (response.status() >= 400) errors.push(response.status() + ' ' + new URL(response.url()).pathname);
  });
  const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
  const nav = page.getByRole('navigation', { name: '工作台导航' });
  const tabs = page.getByRole('tablist', { name: '需求进度与分区' });
  const ticket = text => page.locator('#inbox-queue .flow-ticket').filter({ hasText: text });
  const search = page.getByLabel('搜索待办');
  const filtered = '/inbox?q=REQ-CHECKOUT';
  const detail = '/requirements/REQ-CHECKOUT/';
  const screenshot = async name => {
    if (output) await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
  };
  const widthOK = async () => assert.ok(await page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth), '页面不应出现横向滚动');
  const activeTab = async (name, id) => {
    await tabs.getByRole('tab', { name, selected: true }).waitFor();
    await page.locator('#flow-tab').getByText(id).first().waitFor();
  };
  const labels = ['收件箱', '需求', '发布', '洞察', '设置'];
  const navLabels = () => nav.getByRole('link').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')));
  await page.goto(service.url + '/');
  await page.locator('.presence-pill').filter({ hasText: '空闲' }).waitFor();
  await search.waitFor();
  assert.equal(await page.locator('meta[name="delivery-product"],meta[name="delivery-enterprise"]').count(), 0);
  assert.deepEqual(await navLabels(), labels);
  assert.deepEqual(await nav.getByRole('link').evaluateAll(links => links.map(a => a.getAttribute('href'))),
    ['/inbox', '/requirements', '/release/overview', '/insights/efficiency', '/settings/engine']);
  assert.deepEqual(await page.evaluate(() => {
    const style = s => getComputedStyle(document.querySelector(s));
    return [
      style('.wb-side').width, style('.wb-header').height, style('.workbench').backgroundColor,
      style('.wb-nav[aria-current]').backgroundColor, style('.wb-title h1').fontSize
    ];
  }), ['250px', '56px', 'rgb(244, 243, 239)', 'rgb(238, 240, 255)', '22px']);
  await widthOK();
  await screenshot('inbox');
  pass('默认入口、五组主导航、侧栏和顶栏尺寸、背景、选中色及标题字号');

  await button('收起侧栏').click();
  assert.equal((await page.locator('.wb-side').boundingBox()).width, 68);
  await button('展开侧栏').click();
  await button('切换暗色').click();
  await page.locator('html[data-theme="dark"]').waitFor();
  await button('切换浅色').click();
  await page.locator('html[data-theme="light"]').waitFor();
  pass('收起与展开侧栏、深浅主题切换');

  await search.fill('REQ-CHECKOUT');
  await page.waitForURL(service.url + filtered);
  await button('显示摘要').click();
  assert.equal(await button('收起摘要').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#inbox-queue .flow-ticket').count(), 3);
  await screenshot('checkout');
  const roles = page.getByRole('region', { name: '切换工作视角' });
  assert.deepEqual((await roles.getByRole('button').allInnerTexts()).map(text => text.split('\n')[0]),
    ['全员视角', '产品 PM', 'UI 设计', 'QA 测试', '研发 L2']);
  await roles.getByRole('button', { name: /QA 测试/ }).click();
  await page.waitForURL(u => u.searchParams.get('role') === 'qa');
  await ticket('BUG-201').waitFor();
  assert.equal(await page.locator('#inbox-queue .flow-ticket').count(), 1);
  await roles.getByRole('button', { name: /全员视角/ }).click();
  await page.waitForURL(service.url + filtered);
  pass('搜索、摘要、工作视角切换和筛选条件保留');

  await ticket('BUG-201').click();
  await page.waitForURL(service.url + detail + 'qa?item=BUG-201');
  await activeTab(/缺陷测试/, /BUG-201/);
  assert.deepEqual(await tabs.getByRole('tab').evaluateAll(nodes =>
    nodes.map(n => n.getAttribute('aria-label').split(' ')[0])),
    ['概览', '需求澄清', '验收契约', '开发自检', '视觉走查', '缺陷测试', '提包集成']);
  await button(/复测未通过/).waitFor();
  await screenshot('qa');
  pass('打开 QA 复测、定位原记录和七个需求分区');

  await button('上一项').click();
  await page.waitForURL(service.url + detail + 'walkthrough?item=UI-101');
  await activeTab(/视觉走查/, /UI-101/);
  await button('左右对比').click();
  assert.equal(await button('左右对比').getAttribute('aria-pressed'), 'true');
  await button('卷帘').click();
  assert.equal(await button('卷帘').getAttribute('aria-pressed'), 'true');
  await screenshot('walkthrough');
  await button('下一项').click();
  await activeTab(/缺陷测试/, /BUG-201/);
  await page.locator('.flow-footer').getByText('返回收件箱').click();
  await page.waitForURL(service.url + filtered);
  assert.equal(await search.inputValue(), 'REQ-CHECKOUT');
  pass('上一项与下一项、走查对比模式、返回原收件箱');

  await ticket('BUG-202').focus();
  await page.keyboard.press('ArrowDown');
  assert.match(await page.locator(':focus').getAttribute('data-ticket'), /UI-101$/);
  await page.keyboard.press('Enter');
  await activeTab(/视觉走查/, /UI-101/);
  await page.keyboard.press('6');
  await activeTab(/缺陷测试/, /BUG-201/);
  await page.keyboard.press('Escape');
  await page.waitForURL(service.url + filtered);
  await page.keyboard.press('Control+k');
  await page.getByLabel('快速查找内容').fill('UI-101');
  await page.getByLabel('查找结果').getByText(/UI-101/).first().waitFor();
  await page.keyboard.press('Enter');
  await activeTab(/视觉走查/, /UI-101/);
  await page.keyboard.press('Escape');
  await search.waitFor();
  pass('键盘选待办、数字键切分区、Esc 返回和快速查找');

  await page.locator('.wb-header .presence-pill').click();
  const activity = page.getByRole('tablist', { name: 'Agent 活动视图' });
  await activity.getByRole('tab', { name: /历史/ }).click();
  await page.getByLabel('搜索历史事件').waitFor();
  await activity.getByRole('tab', { name: /现在/ }).click();
  await page.keyboard.press('Escape');
  await activity.waitFor({ state: 'hidden' });
  pass('Agent 活动抽屉与历史事件切换');

  await nav.getByRole('link', { name: '需求', exact: true }).click();
  await button('列表').click();
  await page.waitForURL(service.url + '/requirements/list');
  await button('看板').click();
  await page.waitForURL(service.url + '/requirements');
  await screenshot('board');
  pass('迭代需求的列表与看板切换');

  await page.setViewportSize({ width: 390, height: 844 });
  await button('打开导航').click();
  const menu = page.getByRole('dialog', { name: '工作台菜单' });
  await menu.waitFor();
  assert.deepEqual(await navLabels(), labels);
  await menu.getByRole('link', { name: '收件箱', exact: true }).click();
  await menu.waitFor({ state: 'hidden' });
  await search.fill('REQ-CHECKOUT');
  await page.waitForURL(service.url + filtered);
  await widthOK();
  await screenshot('mobile');
  await ticket('UI-101').click();
  await activeTab(/视觉走查/, /UI-101/);
  await widthOK();
  await button(/关闭需求工作区/).click();
  await page.waitForURL(service.url + filtered);
  assert.deepEqual(errors, []);
  pass('390 px 菜单、走查详情、关闭后返回与页面宽度');
  if (output) await writeFile(join(output, 'interactions.json'),
    JSON.stringify({ app: 'apps/web-workbench/src/App.tsx', browser: browser.version(), data: 'demo', checks }, null, 2) + '\n');
} finally {
  try { await browser?.close(); } finally { await service.close(); }
}
