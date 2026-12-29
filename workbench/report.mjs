// Only the fields returned here may cross from a report into the viewer.
// Log references, extra metadata and command output are intentionally discarded.
export const maxBytes = 1024 * 1024;
const states = ['passed', 'failed', 'error', 'timeout', 'cancelled'];

function requireValid(condition) {
  if (!condition) throw new Error('Invalid or inconsistent DevFlow report');
}

function label(value) {
  requireValid(typeof value === 'string' && value.trim() && value.length <= 512 &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value));
  return value;
}

export function readReport(text) {
  requireValid(typeof text === 'string' && new TextEncoder().encode(text).length <= maxBytes);
  const data = JSON.parse(text);
  requireValid(data && Array.isArray(data.entries) && data.entries.length <= 2000);
  const { status, startedAt } = data;
  requireValid(['running', 'passed', 'failed'].includes(status));
  requireValid(typeof startedAt === 'string' && Number.isFinite(Date.parse(startedAt)) &&
    new Date(startedAt).toISOString() === startedAt);
  const workflow = label(data.workflow);
  const names = [[], []];
  let phase = 1;
  let next = 'start';
  const entries = data.entries.map((item, i) => {
    requireValid(item && typeof item === 'object');
    const { kind, name, attempt, code, durationMs, status: result } = item;
    label(name);
    requireValid(states.includes(result) && attempt === phase && next !== 'stop');
    requireValid(Number.isSafeInteger(durationMs) && durationMs >= 0 && durationMs <= 86400000 * 2);
    // Node may return a negative OS error code when the executable is missing.
    const minimum = result === 'error' ? -65535 : 0;
    requireValid(code === null || (Number.isSafeInteger(code) && code >= minimum && code <= 255));
    if (result === 'passed') requireValid(code === 0);
    if (result === 'failed') requireValid(code !== null && code !== 0);
    let check = null;
    if (kind === 'task') {
      requireValid(i === 0);
      next = result === 'passed' ? 'check' : 'stop';
    } else if (kind === 'repair') {
      requireValid(next === 'repair');
      next = result === 'passed' ? 'check' : 'stop';
      phase = 2;
    } else {
      requireValid(kind === 'check' && (next === 'start' || next === 'check'));
      const seen = names[attempt - 1];
      requireValid(!seen.includes(name));
      // Replays must start over and match the prefix up to the original failure.
      if (attempt === 2 && seen.length < names[0].length) requireValid(names[0][seen.length] === name);
      check = seen.push(name);
      next = result === 'passed' ? 'check' : result === 'failed' && attempt === 1 ? 'repair' : 'stop';
    }
    return { kind, name, attempt, status: result, code, durationMs, check };
  });
  const last = entries.at(-1);
  if (status === 'passed') {
    requireValid(last?.kind === 'check' && last.status === 'passed');
    if (phase === 2) requireValid(names[1].length >= names[0].length);
  }
  if (status === 'failed') requireValid(last && last.status !== 'passed');
  return { workflow, startedAt, status, entries };
}

export function overview(report) {
  const entries = report.entries;
  const finalAttempt = entries.some(e => e.attempt === 2) ? 2 : 1;
  const checks = entries.filter(e => e.kind === 'check' && e.attempt === finalAttempt);
  return {
    checks: checks.length,
    passed: checks.filter(e => e.status === 'passed').length,
    attempts: entries.some(e => e.kind === 'check') ? finalAttempt : 0,
    duration: entries.reduce((sum, e) => sum + e.durationMs, 0),
    repaired: finalAttempt === 2 && report.status === 'passed',
    failure: entries.findLastIndex(e => e.status !== 'passed'),
  };
}

export function isSimulation(report) {
  return report.workflow === 'Checkout links · simulation';
}

// Never interpolate workflow/step names, user strings, timestamps or paths here.
// Share stable check numbers so two attempts can be compared without revealing labels.
export function handoff(report, { sample = false, zh = false } = {}) {
  const t = (en, cn) => zh ? cn : en;
  const state = overview(report);
  const result = state.repaired ? t('passed on retry', '复验通过') : statusText(report.status, zh);
  const lines = [
    t('# Agentic DevFlow · Retest handoff', '# Agentic DevFlow · 复测交接'),
    '',
    sample || isSimulation(report)
      ? t('> Simulation only. No sign-off.', '> 仅为模拟示例，不能作为签收。')
      : t('> Local snapshot. No independent verification or sign-off.', '> 本地报告快照，未经独立验证或签收。'),
    '',
    t('Result', '结果') + ' · ' + result,
    '',
    t('| Attempt | Step | Status | Exit | Time (ms) |', '| 轮次 | 步骤 | 状态 | 退出码 | 耗时 (ms) |'),
    '| --- | --- | --- | --- | --- |',
  ];
  for (const e of report.entries) {
    const step = e.kind === 'check' ? t('Check ', '检查 ') + e.check :
      e.kind === 'repair' ? t('Repair', '修复') : t('Task', '开发');
    lines.push(`| ${e.attempt} | ${step} | ${statusText(e.status, zh)} | ${e.code ?? '—'} | ${e.durationMs} |`);
  }
  lines.push('', t('## Manual follow-up', '## 人工确认'), '',
    t('- [ ] Identify the commit, build and test environment.', '- [ ] 确认代码提交、构建版本和测试环境。'),
    t('- [ ] Repeat the check in the target environment and record the result.', '- [ ] 在目标环境复测并记录结果。'),
    t('- [ ] Request QA and design review where applicable.', '- [ ] 按需请 QA 和设计验收当前构建。'), '');
  return lines.join('\n');
}

export function statusText(status, zh) {
  const copy = {
    passed: ['Passed', '通过'], failed: ['Failed', '失败'], running: ['Running', '执行中'],
    timeout: ['Timed out', '超时'], cancelled: ['Cancelled', '已取消'], error: ['Error', '执行错误'],
  };
  return copy[status][zh ? 1 : 0];
}
