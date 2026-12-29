import { phase, roles, verdict } from './build-review.mjs';
import { isSimulation } from './report.mjs';

const platform = { android: 'Android', ios: 'iOS', harmonyos: 'HarmonyOS', web: 'Web' };
const safe = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const feedbackNames = {
  minutes: ['Enter 0–1440 minutes, up to two decimals, or leave blank.', '交接用时可留空，或填 0 到 1440 分钟，最多两位小数。'],
  invalid: ['Choose a valid DevFlow feedback file (up to 16 KiB).', '请选择有效的 DevFlow 反馈文件，最大 16 KiB。'],
  missing: ['Enter your name or alias and a reason for any return.', '请填写姓名或代号，退回时必须写明原因。'],
  stale: ['Another tab updated this review. Refresh and check the current build.', '验收记录已更新，请点击刷新并重新核对构建。'],
  mismatch: ['Feedback is for a different run. No changes saved.', '反馈与本次构建不匹配，没有写入。'],
  duplicate: ['A different decision already exists for this role.', '当前角色已有不同结论，无法覆盖。'],
  storage: ['Cannot access local reviews. Check browser storage permissions.', '无法读写本机验收记录，请检查浏览器存储权限。'],
};

export function problem(code, t) {
  return t(...(Object.hasOwn(feedbackNames, code) ? feedbackNames[code] : feedbackNames.storage));
}

export function matchText(state, t) {
  return t(...{
    idle: ['Choose a file to compare locally. No upload.', '选择安装包，在本机比较文件内容，不上传。'],
    checking: ['Checking file…', '正在核对文件…'],
    match: ['File matches the SHA-256 in this report.', '文件与报告中的 SHA-256 一致。'],
    mismatch: ['Wrong file. Select the matching build before recording a decision.', '文件不匹配。请选对安装包后再记录结论。'],
    large: ['Over 128 MiB. Use the streaming CLI below.', '超过 128 MiB，请用下方命令流式核对。'],
    error: ['Could not read this file. Try the CLI below.', '无法读取该文件，请使用下方命令核对。'],
  }[state]);
}

export function retestPanel(report, notes, t) {
  const { retest, build } = report;
  if (!retest) return '';
  const who = retest.roles.map(role => role === 'qa' ? 'QA' : t('Design', '设计')).join(' / ');
  const demo = isSimulation(report);
  return `<section class="retest-line">
    <b>${t('Retest', '换包复验')} · #${safe(retest.from.number)} → #${safe(build.number)}</b>
    <p>${demo ? t('Build #101 missed the empty cart. The demo applied a known fix and added a regression test in #102.',
      '首轮检查漏掉了空购物车。示例脚本修复了跳转逻辑，并在 #102 中补跑这条回归用例。') :
      t(`Returned by ${who}. QA and design review the replacement independently.`,
      `上轮由${who}退回，QA 和设计均需重新验收。`)}</p>
    ${notes?.length ? `<small>${demo ? t('Example feedback', '模拟退回意见') : t('Private return notes', '原退回意见 · 仅供内部复验')}</small>
      ${notes.map(r => `<p dir="auto"><b>${r.role === 'qa' ? 'QA' : t('Design', '设计')}</b>　${safe(r.note)}</p>`).join('')}` : ''}
  </section>`;
}

export function buildSummary({ build }, t) {
  return `<button class="build-link" data-action="review">
    <span><b>${safe(build.ticket)} · ${platform[build.platform]} · #${safe(build.number)}</b>
    <small>Git ${build.revision.slice(0, 9)} · SHA-256 ${build.sha256.slice(0, 12)}…</small></span>
    <strong>${t('Review build', '验收构建')} →</strong>
  </button>`;
}

export function buildView(report, local, t, temporary = false, pilot = false, notes) {
  const { build } = report;
  const { ticket, number, revision, sha256, bytes, dirty } = build;
  const button = (key, copy, style = 'button') =>
    `<button type="button" class="${style}" data-build="${key}">${copy}</button>`;
  const heading = `<div class="intro"><div>
    <div class="meta"><span class="source">${isSimulation(report) ? t('Simulation', '模拟示例') :
      t('Local review', '本机验收')}</span> ${platform[build.platform]} · ${safe(ticket)}</div>
    <div class="title"><h1>${t('Build', '构建')} #${safe(number)}</h1></div></div>
    ${button('refresh', t('Refresh', '刷新'))}</div>${retestPanel(report, notes, t)}`;
  if (!local) return heading + `<p>${problem('storage', t)}</p>`;
  const reminder = temporary ? `<p class="temporary">${t(
    'Offline copy · Export feedback before reloading or closing this tab. Reviews are held in memory only.',
    '离线版 · 本页仅临时保存验收记录，刷新或关闭前请导出反馈。')}</p>` : '';
  const rounds = local.rounds;
  const mode = phase(report, rounds);
  const current = mode === 'current';
  const prior = rounds.at(-1);
  const round = rounds.find(r => r.build.id === build.id && r.build.sha256 === sha256);
  const roleText = role => role === 'qa' ? 'QA' : t('Design', '设计');
  const date = at => new Date(at).toLocaleString(t('en-GB', 'zh-CN'), { dateStyle: 'medium', timeStyle: 'short' });
  const status = {
    pending: t('Pending', '待验收'), approved: t('Passed locally', '本机通过'), returned: t('Changes requested', '已退回'),
  };
  const chip = key => `<span class="badge ${key}"><i></i>${status[key]}</span>`;
  const card = (data, role) => {
    const d = data.decisions.find(item => item.role === role);
    return `<div class="decision"><div class="section-heading"><b>${roleText(role)}</b>
      ${chip(d ? (d.result === 'pass' ? 'approved' : 'returned') : 'pending')}</div>
      ${d ? `<small>${safe(d.reviewer)} · ${date(d.at)}
        ${d.handoffMinutes === undefined ? '' : ' · ' + d.handoffMinutes + t(' min handoff', ' 分钟交接')}</small>
        ${d.note ? `<p dir="auto">${safe(d.note)}</p>` : ''}` : ''}
    </div>`;
  };
  const identity = `<section class="panel build-key">
    <h2>${t('Artifact identity', '安装包信息')}</h2>
    <p>${safe(report.workflow)} · ${date(report.startedAt)}</p>
    <div class="line"><span>Git</span><code>${revision}</code></div>
    <div class="line"><span>SHA-256</span><code>${sha256}</code></div>
    <div class="line"><span>${t('Size', '文件大小')}</span>${bytes.toLocaleString()} B</div>
    ${dirty ? `<p class="warning">${t('The checkout had local changes. The commit alone cannot identify the source.', '工作区有未提交改动，仅凭 Git 提交无法确定源码。')}</p>` : ''}
    <div class="verify-file">${button('check', t('Compare file', '核对安装包'))}
      <span id="match-status" role="status"></span></div>
    <details class="verify-cli"><summary>${t('Verify with the CLI', '用命令行核对')}</summary>
      <code class="cmd">amw verify-artifact --report report.json --artifact &lt;file&gt;</code></details>
  </section>`;

  function panel() {
    if (mode === 'start' || mode === 'replace') {
      const first = mode === 'start';
      return `<h2>${first ? t('Start a review', '开始验收') : t('Review a replacement', '换包复验')}</h2>
        <p>${first ? (temporary ? t('QA and design can record one decision each in this tab.', 'QA 和设计可在本页各记录一次结论。') :
          t('QA and design can record one decision each. Starting a review saves build metadata, aliases and notes in this browser.',
          'QA 和设计各记录一次结论。开始后，构建信息、代号和意见保存在当前浏览器。')) :
          t(`Replace #${prior.build.number} with #${number}? Both roles will need to review again. Previous decisions remain in history.`,
            `将 #${prior.build.number} 更换为 #${number} 后，QA 和设计都需重新验收，旧结论留在历史中。`)}</p>
        <div class="controls">${button('start', first ? t('Start local review', '开始本机验收') :
          t('Replace and retest', '换包并重新验收'), 'button primary')}</div>`;
    }
    if (!current) {
      return `<h2>${t('Read only', '只读记录')}</h2>
        <p>${mode === 'conflict' ? t('Build identity already used or retest no longer matches. Check the previous build and latest returns.',
          '构建信息重复或复验任务已不匹配。请核对上一包及最新退回意见，必要时重新导出复验任务。') :
          t('This run predates the current build. Open the latest report to review.', '此报告属于旧轮次，请打开最新构建报告再验收。')}</p>
        <p>${t('Current build', '当前构建')} #${safe(prior.build.number)}</p>`;
    }
    const available = roles.filter(role => !round.decisions.some(d => d.role === role));
    return `<div class="section-heading"><h2>${t('Review decisions', '验收结论')}</h2>${chip(verdict(round))}</div>
      ${roles.map(role => card(round, role)).join('')}
      ${available.length ? `<div class="review-fields">
        <label>${t('Role', '角色')}<select id="role">${available.map(role =>
          `<option value="${role}">${roleText(role)}</option>`).join('')}</select></label>
        <label>${t('Name or alias', '姓名或代号')}<input id="reviewer" maxlength="48" autocomplete="off" required></label>
        <label>${t('Retest notes · required for returns', '复测说明 · 退回必填')}<input id="note" maxlength="360" autocomplete="off"></label>
        <label>${t('Handoff time in minutes · optional', '交接用时（分钟，选填）')}
          <input id="minutes" inputmode="decimal" maxlength="7" aria-describedby="time-scope" autocomplete="off">
          <small id="time-scope">${t('Only count identifying the build and exchanging feedback. Exclude testing and waiting. Leave unknowns blank.',
            '只计核包和沟通反馈的实际用时，不含测试、走查和等待。未知请留空。')}</small></label>
      </div><div class="controls">${button('pass', t('Record pass', '记录通过'), 'button primary')}
      ${button('return', t('Send back', '退回修复'), 'button danger')}</div>` : ''}
      ${verdict(round) === 'returned' ? `<div class="retest-request"><h3>${t('Prepare a retest', '交给开发复验')}</h3>
        <p>${t('Includes the build, original check list and returned notes only. Review the text before sharing privately.',
          '仅包含原构建信息、检查清单和退回原因。请检查文字内容后私下交给开发。')}</p>
        ${button('retest', t('Export retest request', '导出复验任务'), 'button primary')}
        <code class="cmd">amw plan --retest amw-retest.json</code></div>` : ''}`;
  }

  const exchange = current ? `<section class="panel">
    <h2>${t('Exchange feedback', '交换反馈')}</h2>
    <p>${t('Share feedback JSON privately. It contains build details, aliases, notes and any handoff times.',
      '反馈 JSON 包含构建信息、代号、意见和已填用时。请私下交给汇总人。')}</p>
    <div class="controls">${button('import', t('Import feedback', '导入反馈'))}
      ${round.decisions.length ? button('download', t('Export feedback', '导出反馈')) : ''}
      ${pilot && rounds.length === 2 && rounds.every(r => r.decisions.length)
        ? button('export-pair', t('Export both rounds', '导出两轮反馈'), 'button primary') : ''}
    </div></section>` : '';
  const history = rounds.filter(r => r !== prior).reverse();
  return heading + reminder + `<div class="split build-review">
      <section class="panel">${panel()}</section>
      <aside>${identity}${exchange}</aside>
    </div>
    ${history.length ? `<section class="panel history">
      <h2>${t('Previous builds', '历史构建')}</h2>
      ${history.map((r, i) => `<details ${i === 0 || (mode === 'history' && r === round) ? 'open' : ''}>
        <summary>#${safe(r.build.number)} · ${date(r.build.startedAt)} · SHA-256 ${r.build.sha256.slice(0, 12)}…</summary>
        ${roles.map(role => card(r, role)).join('')}</details>`).join('')}
    </section>` : ''}
    <div class="review-footer"><small>${t('Local records only. Identities and device results are not independently verified.',
      '仅为本地记录，身份和设备结果未经独立核验。')}</small>
      ${current ? button('forget', t('Clear local history', '清除此需求的本机记录'), 'plain') : ''}
    </div>`;
}
