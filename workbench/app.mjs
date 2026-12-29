import { handoff, isRepair, isSimulation, maxBytes, overview, readReport, statusText } from './report.mjs';
import { actions, newReview, tickets, transition } from './review.mjs';
import { checkFile, feedback, ledger, retestRequest, temporaryLedger } from './build-review.mjs';
import { buildSummary, buildView, matchText, problem, retestPanel } from './build-view.mjs';

const $ = selector => document.querySelector(selector);
const embedded = $('#offline-sample') ?? $('#pilot-runs') ?? $('#offline-report') ?? $('#offline-retest');
const pilot = embedded?.id === 'pilot-runs' ? JSON.parse(embedded.textContent)
  .map(data => readReport(JSON.stringify(data))) : null;
const records = embedded ? temporaryLedger() : ledger;
let zh = navigator.language.startsWith('zh');
let view = 'run';
let report, sample, selected, noticeTimer;
let reviewNotes;
let review = newReview();
let ticket = 0;
let local, activity = 0, importTarget;
let comparison = 'idle', checkId = 0, artifactTarget;
const bound = () => report?.build && !sample;
const t = (en, cn) => zh ? cn : en;
const stepStatus = value => statusText(value, zh);
const ms = n => n < 1000 ? n + ' ms' : (n / 1000).toFixed(2) + ' s';
const pad = n => String(n).padStart(2, '0');
const stamp = iso => new Date(iso).toLocaleString(zh ? 'zh-CN' : 'en-GB', {
  year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
// The only free text from reports is rendered as escaped text, never URLs or markup.
const escapeText = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const glyphs = {
  run: 'M4 4h16v16H4z M8 9h8 M8 14h4',
  group: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  open: 'M4 11V5h6l2 3h8v3 M2 11h20l-3 8H5z',
  download: 'M12 3v12 M7 10l5 5 5-5 M4 16v4h16v-4',
  lock: 'M5 10h14v10H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v2',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',
  replay: 'M3 10a9 9 0 1 1 2 8 M3 4v6h6',
  check: 'M5 12l4 4L19 6',
  close: 'M6 6l12 12 M18 6 6 18',
  arrow: 'M5 12h14 M13 6l6 6-6 6',
  chevron: 'M9 6l6 6-6 6',
  files: 'M8 8h12v13H8z M15 4H4v12',
  tool: 'M14 4a5 5 0 0 0-5 7l-6 6a2.8 2.8 0 0 0 4 4l6-6a5 5 0 0 0 7-5l-4 2-4-4z',
  layers: 'M3 7l9-4 9 4-9 4z M3 12l9 4 9-4 M3 17l9 4 9-4',
  alert: 'M12 8v5 M12 16v.1 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  flow: 'M4 5h10 M8 12h12 M4 19h9 M17 5h3',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M3 12h18 M12 3c-5 5-5 13 0 18 5-5 5-13 0-18',
};
function icon(id) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${glyphs[id]}"/></svg>`;
}

const badge = (kind, text) => `<span class="badge ${kind}"><i></i>${text}</span>`;
const action = (id, text, glyph, style = 'button') => `<button class="${style}" data-action="${id}">${glyph ? icon(glyph) : ''}${text}</button>`;

function render() {
  document.documentElement.lang = zh ? 'zh-CN' : 'en';
  $('#header').innerHTML = `<div class="bar wrap">
    <div class="brand"><img width="34" height="34" src="mark.svg" alt=""><strong>Agentic DevFlow</strong><span>Workbench</span></div>
    <nav>
      <button data-action="run" aria-pressed="${view === 'run'}">${icon('flow')}${t('Run report', '运行报告')}</button>
      <button data-action="review" aria-pressed="${view === 'review'}">${icon('group')}${bound() ? t('Build review', '构建验收') : t('Review demo', '协作演示')}</button>
    </nav>
    <div class="tools">
      <span class="local">${icon('lock')}${t('Local only', '仅本机')}</span>
      ${action('lang', t('中文', 'EN'), 'globe', 'plain')}
      ${pilot ? '' : action('open', t('Open report', '打开报告'), 'open', 'button primary')}
    </div>
    </div>`;
  $('#main').className = 'wrap';
  $('#main').innerHTML = view === 'run' ? runView() : bound() ? buildView(report, local, t, !!embedded, !!pilot, reviewNotes) : reviewView();
  if (pilot) $('#main').insertAdjacentHTML('afterbegin', `<div class="pilot-pick">
    <b>${t('Team pilot', '团队试用')}</b>
    ${pilot.map((run, i) => `<button class="button" data-pilot="${i}" aria-pressed="${run === report}">
      ${i ? t('Retest', '换包复验') : t('Initial', '首次提测')} #${run.build.number}</button>`).join('')}
    <small>${t('After retesting, export both rounds together.', '复验后可将本页两轮反馈一并导出。')}</small></div>`);
  paintComparison();
}

function metric(glyph, label, value, color) {
  return `<div class="metric"><span class="tile ${color}">${icon(glyph)}</span><div><small>${label}</small><strong>${value}</strong></div></div>`;
}

function gatePanel() {
  const rounds = report.entries.filter(e => e.gate);
  const last = rounds.at(-1);
  if (!last) return '';
  const ready = report.status === 'passed';
  const state = ready ? badge('passed', t('Checks passed', '自动检查通过')) :
    report.status === 'running' ? badge('running', t('In progress', '执行中')) :
      badge('failed', t('Handoff blocked', '暂缓提测'));
  const title = `<div class="section-heading"><h2>${t('Preflight', '提测前检查')}</h2>${state}</div>`;
  if (last.gate.error) {
    const message = {
      command: t('The check could not complete. Inspect the test environment and command log.',
        '检查未完成，请核对测试设备和执行日志。'),
      evidence: t('Missing or inconsistent measurements. Check every required ID and the exit code.',
        '检查数据不完整或相互矛盾，请核对必测项和退出码。'),
      artifact: t('Could not match the tested file with the handoff package. Rebuild and recheck.',
        '无法确认实测文件与待交付安装包一致，请重新构建并检查。'),
    }[last.gate.error];
    return `<section class="panel preflight">${title}<p>${message} ${t('No repair for this error.', '本次异常未触发修复。')}</p></section>`;
  }
  const prior = rounds.length > 1 ? rounds[0].gate.checks : [];
  const groups = ['qa', 'design'].map(group => {
    const checks = last.gate.checks.filter(c => c.id.startsWith(group + '.'));
    if (!checks.length) return '';
    const count = checks.filter(c => c.status === 'passed').length;
    return `<div class="gate-group"><b>${group === 'qa' ? 'QA' : t('Design', '设计')} · ${count} / ${checks.length}</b>
      ${checks.map(c => {
        const before = prior.find(entry => entry.id === c.id);
        const changed = before && (before.status !== c.status || before.detail !== c.detail);
        return `<div class="gate-item"><div><code>${escapeText(c.id)}</code>
          <div dir="auto">${escapeText(c.detail)}</div>
          ${changed ? `<small>${t('First attempt', '首次检查')} · ${stepStatus(before.status)} · ${escapeText(before.detail)}</small>` : ''}
          </div>${badge(c.status, stepStatus(c.status))}</div>`;
      }).join('')}</div>`;
  }).join('');
  return `<section class="panel preflight">${title}
    <div class="gate-groups">${groups}</div>
    <small>${t('Latest measured attempt', '最近完成测量的轮次')} ${last.attempt}
      ${last.gate.sha256 ? ' · SHA-256 ' + last.gate.sha256.slice(0, 12) + '…' : ''}
      · ${t('Automated checks only. Human review remains separate.', '自动检查不代表人工签收。')}</small></section>`;
}

function runView() {
  const summary = overview(report);
  const replay = sample || isSimulation(report);
  const name = isSimulation(report) ? (report.build ? t('Empty cart retest', '空购物车复验') :
    t('Checkout links', '结算页链接跳转')) : escapeText(report.workflow);
  const verdict = summary.repaired ? t('Passed on retry', '复验通过') : stepStatus(report.status);
  return `<div class="intro">
      <div><div class="meta">
        <span class="source ${replay ? 'demo' : ''}">${replay ? t('Simulation', '模拟示例') : t('Local report', '本地报告')}</span>
        <span>${stamp(report.startedAt)}</span>
      </div>
      <div class="title"><h1>${name}</h1>${badge(report.status, verdict)}</div></div>
      ${action('export', t('Export handoff', '导出交接摘要'), 'download')}
    </div>
    <section class="metrics panel">
      ${metric('check', t('Latest checks passed', '本轮通过检查'), summary.passed + ' / ' + summary.checks, 'green')}
      ${metric('replay', t('Attempts', '检查轮次'), summary.attempts, 'purple')}
      ${metric('clock', t('Total step time', '步骤累计耗时'), ms(summary.duration), 'blue')}
      ${metric('tool', t('Repair calls', '修复调用'), report.entries.filter(isRepair).length, 'orange')}
    </section>
    ${bound() ? retestPanel(report, reviewNotes, t) : ''}
    ${gatePanel()}
    <div class="split">
      <section class="panel trace">
        <div class="section-heading"><h2>${icon('flow')}${t('Execution trace', '执行记录')}</h2>
          <small>${report.entries.length} ${t('steps', '个步骤')}</small>
        </div>
        ${rows()}
      </section>
      <aside>${details()}
        <section class="panel scope">
          <h2>${icon('layers')}${t('Verification scope', '验证范围')}</h2>
          ${bound() ? buildSummary(report, t) : `<p>${replay ? t('This example uses a test double. No model or device was used.', '示例使用测试替身，未调用模型或连接设备。') :
            t('This snapshot shows local checks. Verify the build and target environment separately.', '这是本地检查快照。请另行核对构建版本和目标环境。')}</p>
          <div class="line"><span>${t('Build & environment', '构建与环境')}</span>${t('Not provided', '未提供')}</div>
          <div class="line"><span>${t('QA & design', 'QA 与设计')}</span>${t('No sign-off', '未签收')}</div>`}
        </section>
      </aside>
    </div>
    <footer>${icon('lock')}${t('Drop a report.json here to inspect it locally. No logs are opened or uploaded.', '拖入 report.json 即可本地查看。不会读取或上传日志。')}</footer>`;
}

function stepLabel(name) {
  // Keep wire identifiers and user-defined labels intact in the underlying report.
  if (report.build && name === 'AMW · Inspect build artifact') return t('Verify build file', '核对交付文件');
  if (report.build && isSimulation(report) && zh) {
    if (name === 'Check syntax') return '检查语法';
    if (name === 'Full cart') return '有商品时进入结算页';
    if (name === 'Empty cart regression') return '空购物车回归检查';
  }
  return escapeText(name);
}

function rows() {
  const { entries } = report;
  if (!entries.length) return `<p class="empty">${t('No finished steps in this snapshot.', '此快照还没有完成的步骤。')}</p>`;
  const longest = Math.max(1, ...entries.map(e => e.durationMs));
  return entries.map((e, i) => {
    const last = entries[i - 1];
    const group = e.kind === 'check' ? t('Attempt ', '检查轮次 ') + pad(e.attempt) :
      isRepair(e) ? t('Repair', '修复') : t('Implementation', '开发');
    const title = !last || last.attempt !== e.attempt || last.kind !== e.kind
      ? `<div class="group">${group}</div>` : '';
    const mark = e.status !== 'passed' ? 'close' : e.kind === 'check' ? 'check' : 'tool';
    return `${title}<button class="row ${e.status} ${e.kind}" data-step="${i}" aria-pressed="${selected === i}">
      <span class="step-id">${pad(i + 1)}</span>
      <span class="symbol">${icon(mark)}</span>
      <span class="step-name" dir="auto">${stepLabel(e.name)}</span>
      <span class="outcome">${stepStatus(e.status)}</span>
      <progress aria-hidden="true" max="${longest}" value="${e.durationMs}"></progress>
      <span class="duration">${ms(e.durationMs)}</span>${icon('chevron')}
    </button>`;
  }).join('');
}

function details() {
  const e = report.entries[selected];
  if (!e) return '';
  const match = e.kind === 'check' ? report.entries.findIndex(other =>
    other.kind === 'check' && e.check === other.check && e.attempt !== other.attempt) : -1;
  const other = report.entries[match];
  const reference = other ? `<button class="reference" data-step="${match}">
      ${icon('replay')}<span>${e.attempt === 1 ? t('Retest', '复验') : t('First attempt', '首次检查')} · ${stepStatus(other.status)}
      <small>${t('Step ', '步骤 ')}${pad(match + 1)} · ${ms(other.durationMs)}</small></span>${icon('arrow')}
    </button>` : '';
  const issue = e.status === 'passed' ? '' : `<p>${{
    timeout: t('Step exceeded its time limit. No automatic repair.', '步骤超时，未触发自动修复。'),
    cancelled: t('Run was interrupted. Review before retrying.', '执行中断，重试前请检查运行环境。'),
    error: e.artifactError === 'unchanged' ? t('This file is identical to the returned build. Rebuild after the fix and check the file path.',
      '安装包与退回时完全相同。请在修复后重新打包，核对待交付文件的路径。') :
      t('The command could not finish. Check the executable and environment.', '命令未正常完成，请检查可执行文件和环境。'),
    failed: other ? t('Compare this failure with the same check in the next attempt.', '可以对比下一轮相同检查的复验结果。') :
      t('No matching retest in this snapshot. Inspect the local log before retrying.', '快照中没有匹配的复测结果。请在重试前检查本地日志。'),
  }[e.status]}</p>`;
  return `<section class="panel detail">
    <div class="section-heading"><h2>${t('Step details', '步骤详情')}</h2><span class="step-id">#${pad(selected + 1)}</span></div>
    <h3 dir="auto">${stepLabel(e.name)}</h3>${badge(e.status, stepStatus(e.status))}
    <div class="facts"><div><small>${t('Exit code', '退出码')}</small><b>${e.code ?? '—'}</b></div>
      <div><small>${t('Duration', '耗时')}</small><b>${ms(e.durationMs)}</b></div></div>
    ${issue}${reference}</section>`;
}

const choices = {
  approve: ['Approve', '复验通过'], return: ['Send back', '退回修复'],
  take: ['Take ownership', '研发接管'], replace: ['Deliver new build', '交付新构建'],
};
const labels = {
  pending: ['Review', '待复验'], approved: ['Approved', '已通过'], returned: ['Returned', '待修复'],
  owned: ['In progress', '处理中'], fixed: ['Addressed', '已处理'], blocked: ['Escalated', '待接管'],
};

function reviewView() {
  const current = tickets[ticket];
  const lang = zh ? 1 : 0;
  const open = review.states.filter(s => !['approved', 'fixed'].includes(s)).length;
  const stateBadge = i => badge(review.states[i], labels[review.states[i]][lang]);
  return `<div class="intro">
    <div><div class="meta"><span class="source demo">${t('Simulation', '模拟示例')}</span> REQ-CHECKOUT · ${t('Build', '构建')} ${pad(review.build)}</div>
      <div class="title"><h1>${t('Checkout review', '结算页协作验收')}</h1></div>
    </div>
    ${action('reset', t('Reset demo', '重置演示'), 'replay')}</div>
    <p class="hint">${icon('alert')}${t('Practice a handoff. Replacing a build resets earlier approvals. This exercise never changes your report.',
      '试着先复验，再交付新构建。换包后旧的签收会失效。演示操作不会改动运行报告。')}</p>
    <div class="split review"><section class="panel">
    <div class="section-heading"><h2>${icon('group')}${t('Team queue', '团队待办')}</h2>
      <small>${open} ${t('open', '项待处理')}</small></div>
    ${tickets.map((item, i) => `<button class="ticket" data-ticket="${i}" aria-pressed="${i === ticket}">
        <span><small>${item.id} · ${item.platform} · ${item.role[lang]}</small>
        <b>${item.title[lang]}</b></span>${stateBadge(i)}${icon('chevron')}</button>`).join('')}
    </section>
    <aside><section class="panel scope">
      <div class="section-heading"><h2>${current.id} · ${current.role[lang]}</h2>${stateBadge(ticket)}</div>
      <h3>${current.title[lang]}</h3><p>${current.how[lang]}</p>
      <div class="controls">${actions(review, ticket).map((key, i) =>
        action(key, choices[key][lang], null, i ? 'button' : 'button primary')).join('')}
      </div></section></aside>
    </div>
    <section class="panel history"><h2>${icon('replay')}${t('Build history', '验收历史')}</h2>
      ${review.history.map(entry => `<div class="line"><span>${t('Build', '构建')} ${pad(entry.build)} · ${entry.ticket}</span>
         ${choices[entry.action][lang]}</div>`).join('') || `<p>${t('Select a ticket and take an action to start.', '选择一项待办并操作，即可查看历史。')}</p>`}
    </section>`;
}

function preview() {
  const panel = $('#handoff');
  panel.innerHTML = `<div class="section-heading">
    <h2 id="export-title">${t('Retest handoff', '复测交接摘要')}</h2>
    ${action('dismiss', t('Close', '关闭'), 'close', 'plain')}</div>
    <p>${t('Preview the Markdown before sharing. Names, logs, paths, screenshots and identifiers are omitted.',
      '分享前请预览 Markdown。默认不包含名称、日志、路径、截图和设备标识。')}</p>
    <pre tabindex="0"></pre><div class="controls">
    ${action('copy', t('Copy text', '复制文本'), 'files')}
    ${action('save', t('Save Markdown', '保存 Markdown'), 'download', 'button primary')}</div>`;
  panel.querySelector('pre').textContent = handoff(report, { sample, zh });
  panel.showModal();
}

function notice(text) {
  const element = $('#message');
  element.textContent = text;
  element.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => element.hidden = true, 5000);
}

function load(value, fixture, notes) {
  activity++;
  checkId++;
  comparison = 'idle';
  artifactTarget = null;
  local = importTarget = undefined;
  report = value;
  reviewNotes = notes;
  sample = fixture;
  const firstFailure = overview(report).failure;
  selected = firstFailure < 0 ? report.entries.length - 1 : firstFailure;
  view = 'run';
  render();
}

function download(text, type, filename) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function paintComparison() {
  const output = $('#match-status');
  if (!output) return;
  output.textContent = matchText(comparison, t);
  output.dataset.state = comparison;
  for (const button of document.querySelectorAll('[data-build=pass], [data-build=return]')) {
    button.disabled = ['checking', 'mismatch'].includes(comparison);
  }
}

$('#artifact-picker').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || !bound() || artifactTarget !== report) return;
  const attempt = ++checkId;
  comparison = 'checking';
  paintComparison();
  const state = await checkFile(report.build, file).catch(() => 'error');
  if (attempt === checkId) {
    comparison = state;
    paintComparison();
  }
};

async function buildAction(key, file) {
  if (!bound()) return;
  if (key === 'check') {
    artifactTarget = report;
    return $('#artifact-picker').click();
  }
  if (key === 'import') {
    importTarget = { report, version: local.version };
    return $('#feedback-picker').click();
  }
  if (key === 'forget' && !confirm(t(
    'Remove all local decisions for this ticket, platform and workflow? This cannot be undone.',
    '确认清除此需求在当前平台和工作流下的全部本机记录？此操作不可撤销。'))) return;
  const owner = report;
  const before = local?.version;
  const id = ++activity;
  try {
    let change;
    if (key === 'receive') {
      if (importTarget?.report !== owner || importTarget.version !== before) throw new Error('stale');
      if (file.size > 16384) throw new Error('invalid');
      change = { kind: 'import', file: JSON.parse(await file.text()) };
    }
    if (key === 'pass' || key === 'return') {
      const input = $('#minutes').value.trim();
      if (input && !/^\d{1,4}(?:\.\d{1,2})?$/.test(input)) throw new Error('minutes');
      change = { kind: 'record', decision: {
        result: key, role: $('#role').value, reviewer: $('#reviewer').value, note: $('#note').value,
        handoffMinutes: input ? Number(input) : undefined,
      } };
    }
    if (key === 'start' || key === 'forget') change = { kind: key };
    if (id !== activity) return;
    const data = await records(owner, before, change);
    if (id !== activity) return;
    if (key === 'retest') {
      if (data.version !== before) throw new Error('stale');
      const request = retestRequest(owner, data.rounds);
      return download(JSON.stringify(request, null, 2), 'application/json', 'amw-retest.json');
    }
    if (key === 'download' || key === 'export-pair') {
      if (data.version !== before) throw new Error('stale');
      const current = feedback(owner, data.rounds);
      const pair = pilot && key === 'export-pair';
      const payload = pair ? { format: 'amw.feedback-pair.v1', files: [
        feedback(pilot[0], data.rounds.slice(0, 1)), current,
      ] } : current;
      const role = current.decisions.length === 1 ? current.decisions[0].role : 'merged';
      const fileName = pilot ? `amw-feedback-${pair ? 'pair' : owner.build.number}-${role}.json` : 'amw-feedback.json';
      return download(JSON.stringify(payload, null, 2), 'application/json', fileName);
    }
    local = data;
    if (key === 'receive') notice(before === data.version ? t('Already imported', '已导入过这份反馈') : t('Feedback merged', '反馈已合并'));
  } catch (error) {
    if (id !== activity) return;
    notice(problem(error instanceof SyntaxError ? 'invalid' : error.message, t));
    if (key !== 'refresh') return;
    local = null;
  }
  view = 'review';
  render();
}

$('#feedback-picker').onchange = event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) buildAction('receive', file);
};

async function importFile(file) {
  try {
    if (!file || file.size > maxBytes) throw new Error();
    const next = readReport(await file.text());
    load(next, false);
    notice(t('Report opened locally', '报告已在本地打开'));
  } catch {
    notice(t('Cannot open this file. Choose a DevFlow report.json up to 1 MiB.', '无法打开。请选择不超过 1 MiB 的有效 DevFlow report.json。'));
  }
}

$('#picker').onchange = event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) importFile(file);
};
document.ondragover = event => event.preventDefault();
document.ondrop = event => {
  event.preventDefault();
  if (!pilot && !$('#handoff').open) importFile(event.dataTransfer.files[0]);
};

document.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button) return;
  const data = button.dataset;
  const key = data.action;
  if (pilot && data.pilot !== undefined) {
    const next = pilot[Number(data.pilot)];
    if (next === report && view === 'review') return;
    if (next !== report) load(next, false);
    return buildAction('refresh');
  }
  if (data.build) return buildAction(data.build);
  if (key === 'review' && bound()) return buildAction('refresh');
  if (key === 'run') activity++;
  if (key === 'open') return $('#picker').click();
  if (key === 'export') return preview();
  if (key === 'dismiss') return $('#handoff').close();
  if (key === 'copy') {
    try {
      await navigator.clipboard.writeText($('#handoff pre').textContent);
      button.textContent = t('Copied', '已复制');
    } catch {
      button.textContent = t('Select text to copy', '请手动复制');
    }
    return;
  }
  if (key === 'save') {
    download($('#handoff pre').textContent, 'text/markdown', 'amw-handoff.md');
    return;
  }
  if (data.step !== undefined) {
    selected = Number(data.step);
    document.querySelectorAll('.row').forEach(el => el.setAttribute('aria-pressed', String(Number(el.dataset.step) === selected)));
    $('.detail').outerHTML = details();
    if (window.matchMedia('(max-width: 800px)').matches) $('.detail').scrollIntoView({ block: 'nearest' });
    else $('.row[aria-pressed=true]').focus({ preventScroll: true });
    return;
  }
  if (key === 'lang') zh = !zh;
  if (key === 'review' || key === 'run') view = key;
  if (data.ticket !== undefined) ticket = Number(data.ticket);
  if (key === 'reset') { review = newReview(); ticket = 0; }
  if (Object.hasOwn(choices, key)) review = transition(review, ticket, key);
  render();
  const target = data.ticket !== undefined || Object.hasOwn(choices, key) ? `[data-ticket="${ticket}"]` : `[data-action="${key}"]`;
  $(target)?.focus({ preventScroll: true });
});

try {
  if (pilot) {
    load(pilot[0], false);
    await buildAction('refresh');
  } else if (embedded?.id === 'offline-retest') {
    const { report, notes } = JSON.parse(embedded.textContent);
    load(readReport(JSON.stringify(report)), false, notes);
  } else {
    const initial = embedded ? { sample: embedded.id === 'offline-sample', report: JSON.parse(embedded.textContent) }
      : await (await fetch('initial.json')).json();
    load(readReport(JSON.stringify(initial.report)), initial.sample);
  }
} catch {
  $('#main').textContent = t('The report could not be loaded. Restart the local server.', '未能载入报告，请重新启动本地工作台。');
}
