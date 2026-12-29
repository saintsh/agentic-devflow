import { compare, csv, draft, emptyPilot, mergeFiles, methods, minutes, reportedTimes, stages } from './pilot.mjs';

const $ = id => document.getElementById(id);
const reports = JSON.parse($('pilot-runs').textContent);
let state = emptyPilot(reports);
let zh = navigator.language.startsWith('zh');
let timer;
const t = (en, cn) => zh ? cn : en;
const round = i => i ? t('Retest', '换包复验') : t('Initial', '首次提测');
const fmt = amount => Number((amount / 100).toFixed(2));
const errors = {
  invalid: ['Choose up to 12 feedback or draft JSON files, each at most 128 KiB.', '请选择反馈或草稿 JSON，最多 12 份，单份不超过 128 KiB。'],
  mismatch: ['A file belongs to another run. Nothing imported.', '有文件不属于本次试用，整批未导入。'],
  duplicate: ['Conflicting decisions for a role. Nothing imported.', '同一角色结论冲突，整批未导入。'],
  conflict: ['Conflicting times. Check the original records before merging.', '交接用时冲突，整批未导入，请核对原始记录。'],
  minutes: ['Use 0–1440 minutes with up to two decimal places.', '请输入 0 到 1440 分钟，最多两位小数。'],
};
function notice(message) {
  $('message').textContent = message;
  $('message').hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => { $('message').hidden = true; }, 5500);
}
function download(text, name, mime) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type: mime }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function stageNames() {
  return {
    prepare: t('Dev · prepare', '研发 · 整理材料'),
    qa: t('QA · handoff', 'QA · 核包反馈'),
    design: t('Design · handoff', '设计 · 核包反馈'),
    merge: t('Dev · reconcile', '研发 · 汇总及复验范围'),
    wait: t('Wait · excluded', '等待 · 不计入'),
  };
}

function table(i) {
  const labels = stageNames();
  return `<div class="table"><h3>${round(i)}</h3><b>${t('Usual flow', '原流程')}</b><b>DevFlow</b>
    ${[...stages, 'wait'].map(key => `<span>${labels[key]}</span>
      ${methods.map(m => `<input id="${i}-${m}-${key}" aria-label="${round(i)} ${m === 'amw' ? 'DevFlow' : t('Usual flow', '原流程')} ${labels[key]}"
        placeholder="—" maxlength="7" inputmode="decimal" autocomplete="off">`).join('')}`).join('')}</div>`;
}

function render() {
  document.documentElement.lang = zh ? 'zh-CN' : 'en';
  $('brand').textContent = t('Team pilot', '团队试用');
  $('lang').textContent = t('中文', 'EN');
  $('save').textContent = t('Save draft', '保存草稿');
  $('body').innerHTML = `<div class="top"><div><h1>${t('Compare handoff time', '两轮交接用时对比')}</h1>
    <p>${t('Use the same scope for both workflows. Compare one return and one retest.', '按同一验收范围，对比原有 Codex 流程和 DevFlow 各一次提测退回、一次换包复验。')}</p>
    </div><button id="upload" class="primary">${t('Import feedback or draft', '导入反馈或草稿')}</button></div>
    <div class="grid" id="cards"></div>
    <section><div class="heading"><h2>${t('Hands-on effort · person-minutes', '实际交接用时 · 人分钟')}</h2><small id="progress"></small></div>
    <p>${t('Count only preparing materials, identifying the build, exchanging feedback and agreeing what to retest. Exclude coding, product testing, build time and waiting. Green cells come from feedback. Leave unknowns blank.',
      '只计整理材料、核对安装包、沟通反馈和确认复验范围。编码、测试、走查和构建耗时不计入。绿色数值来自反馈文件，未知请留空。')}</p>
    <div class="grid">${table(0)}${table(1)}</div>
    <label class="setup">${t('Extra DevFlow setup · one-time person-minutes (optional)', '首次接入 DevFlow 的额外人分钟（选填）')}<input id="setup" inputmode="decimal" maxlength="7" placeholder="—" autocomplete="off"></label>
    <small>${t('Optional wait is elapsed time per round. Count parallel waits once.', '等待时长选填，每轮按实际经过的分钟数记录，并行等待只记一次。')}</small></section>
    <section><h2>${t('Comparison', '试用结果')}</h2>
    <label class="confirm"><input id="confirmed" type="checkbox">${t('I checked the original records. Both cases had comparable scope and actual reviewers. All times are measured.',
    '我已核对原始记录。两条需求范围可比，均有实际人员参与，用时来自实测。')}</label>
    <div id="output" aria-live="polite"></div>
    <div class="foot"><p>${t('CSV includes only numeric results and fixed labels.', 'CSV 只包含用时、差额和固定分类。')}</p>
    <button id="csv" class="primary" disabled>${t('Export CSV', '导出 CSV')}</button></div></section>
    <p class="bottom">${t('Local page. Save before reloading. Drafts contain feedback, aliases and times. Keep them private. Reviewers and measurements are self-reported.',
      '本页仅临时保存记录。刷新前请保存草稿，草稿含反馈原文、代号和用时，请妥善保管。人员身份和用时由参与人自报。')}</p>`;
  const times = reportedTimes(state.rounds);
  for (const input of document.querySelectorAll('#body input[inputmode]')) {
    input.value = times[input.id] ?? state.inputs[input.id] ?? '';
    input.readOnly = Object.hasOwn(times, input.id);
    input.oninput = () => {
      if (input.readOnly) return;
      state.inputs[input.id] = input.value.trim();
      $('confirmed').checked = false;
      update();
    };
  }
  $('upload').onclick = () => $('files').click();
  $('confirmed').onchange = update;
  $('csv').onclick = () => {
    const result = compare(state, $('confirmed').checked);
    if (result.result) download(csv(result), 'amw-pilot.csv', 'text/csv;charset=utf-8');
  };
  $('cards').innerHTML = state.rounds.map(({ build, decisions }, i) => {
    const role = (key, name) => {
      const d = decisions.find(entry => entry.role === key);
      const status = !d ? t('Pending', '待反馈') : d.result === 'pass' ? t('Pass', '通过') : t('Return', '退回');
      return `<span class="role ${d?.result ?? ''}">${name} · ${status}</span>`;
    };
    return `<div class="report"><div class="heading"><strong>${round(i)} · #${build.number}</strong>
      <span class="chip">${decisions.length} / 2</span></div>
      <small>${build.ticket} · ${build.platform} · SHA-256 ${build.sha256.slice(0, 10)}…</small>
      <div class="review">${role('qa', 'QA')}${role('design', t('Design', '设计'))}</div></div>`;
  }).join('');
  update();
}

function update() {
  const blocked = {
    feedback: t('Waiting for QA and design feedback on both builds.', '等待两轮 QA 和设计反馈，每轮各一份。'),
    outcome: t('This pilot requires a return followed by two passes on the replacement.', '此对比适用于首轮至少一方退回、换包后双方通过的情况。'),
    times: t('Complete all active effort fields. Enter zero only for a measured zero.', '实际交接用时尚未填齐。仅在确认无耗时时填写 0。'),
    confirm: t('Check the source records and confirm the scope above.', '请核对原始计时并确认两次验收范围可比。'),
  };
  $('csv').disabled = $('save').disabled = true;
  let invalid = false;
  for (const input of document.querySelectorAll('#body input[inputmode]')) {
    try { minutes(input.value.trim()); input.removeAttribute('aria-invalid'); }
    catch { input.setAttribute('aria-invalid', 'true'); invalid = true; }
  }
  if (invalid) {
    $('progress').textContent = '';
    $('output').textContent = t(...errors.minutes);
    return;
  }
  $('save').disabled = false;
  const stats = compare(state, $('confirmed').checked);
  $('progress').textContent = `${16 - stats.missing} / 16 ${t('times recorded', '项已录入')}`;
  if (stats.reason) {
    $('output').textContent = blocked[stats.reason];
    return;
  }
  const { baseline, amw, saving, net, percent, byStage } = stats.result;
  const delta = n => n < 0 ? t(`${fmt(-n)} extra person-minutes`, `多用 ${fmt(-n)} 人分钟`)
    : n > 0 ? t(`${fmt(n)} person-minutes saved`, `节省 ${fmt(n)} 人分钟`) : t('No difference', '用时持平');
  const ratio = !percent ? '' : ` (${Math.abs(percent)}%)`;
  const names = stageNames();
  $('output').innerHTML = `<strong>${t('Handoff · ', '交接环节 · ')}${delta(saving)}${ratio}</strong>
    <p>${t('Usual flow', '原流程')} ${fmt(baseline)} · DevFlow ${fmt(amw)} · ${t('After setup', '计入首次接入后')} ${net === null ? t('unknown', '待补接入用时') : delta(net)}</p>
    <table><thead><tr><th>${t('Both rounds', '两轮合计')}</th><th>${t('Usual', '原流程')}</th>
      <th>DevFlow</th><th>${t('Saved', '节省')}</th></tr></thead>
      <tbody>${byStage.map(row => `<tr><td>${names[row.stage]}</td><td>${fmt(row.baseline)}</td>
        <td>${fmt(row.amw)}</td><td class="${row.saving < 0 ? 'extra' : ''}">${fmt(row.saving)}</td></tr>`).join('')}</tbody></table>
    <small>${t('Negative savings mean extra work. ', '节省为负数表示多花了时间。')}</small>
    <small>${t('One self-reported pair. This does not measure total development time.', '仅反映本组自报的交接用时，不能据此推算整个研发周期。')}</small>`;
  $('csv').disabled = false;
}

$('lang').onclick = () => { zh = !zh; render(); };
$('save').onclick = () => download(JSON.stringify(draft(reports, state), null, 2), 'amw-pilot.json', 'application/json');
$('files').onchange = async event => {
  const files = Array.from(event.target.files);
  event.target.value = '';
  if (!files.length) return;
  try {
    if (files.length > 12 || files.some(f => f.size > 131072)) throw new Error('invalid');
    const data = await Promise.all(files.map(async f => JSON.parse(await f.text())));
    state = mergeFiles(reports, state, data);
    render();
    notice(t('Records merged. Identical feedback is counted once.', '记录已合并，相同反馈只计一次。'));
  } catch (error) {
    notice(t(...(Object.hasOwn(errors, error.message) ? errors[error.message] : errors.invalid)));
  }
};
render();
