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

function readGate(gate, status, code) {
  requireValid(gate && typeof gate === 'object' && !Array.isArray(gate));
  if (gate.error !== undefined) {
    requireValid(['command', 'evidence', 'artifact'].includes(gate.error) &&
      ['timeout', 'cancelled', 'error'].includes(status) && gate.checks === undefined);
    return { error: gate.error };
  }
  requireValid(Array.isArray(gate.checks) && gate.checks.length > 0 && gate.checks.length <= 32);
  const ids = new Set();
  const checks = gate.checks.map(item => {
    requireValid(item && typeof item === 'object');
    const { id, status, detail } = item;
    requireValid(typeof id === 'string' && /^(qa|design)\.[a-z][a-z0-9_-]{0,47}$/.test(id) && !ids.has(id));
    ids.add(id);
    requireValid(['passed', 'failed'].includes(status) && label(detail).length <= 240);
    return { id, status, detail };
  });
  const failed = checks.some(c => c.status === 'failed');
  requireValid(failed ? status === 'failed' && code === 1 : status === 'passed' && code === 0);
  const { sha256 } = gate;
  requireValid(sha256 === undefined || (typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256)));
  return { checks, sha256 };
}

function readBuild(data) {
  requireValid(data && typeof data === 'object' && !Array.isArray(data));
  const { id, number, platform, ticket, revision, dirty, sha256, bytes } = data;
  requireValid([number, ticket].every(v => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(v)));
  requireValid(['android', 'ios', 'harmonyos', 'web'].includes(platform));
  requireValid(typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id));
  requireValid(typeof revision === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision));
  requireValid(typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256));
  requireValid(typeof dirty === 'boolean' && Number.isSafeInteger(bytes) && bytes > 0);
  return { id, number, platform, ticket, revision, dirty, sha256, bytes };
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
    const entry = { kind, name, attempt, status: result, code, durationMs, check };
    if (item.fileScope !== undefined) {
      requireValid((kind === 'repair' || (kind === 'task' && name === 'Codex feedback fix')) &&
        ((item.fileScope === 'matched' && result === 'passed') || (item.fileScope === 'blocked' && result === 'error')));
      entry.fileScope = item.fileScope;
    }
    if (item.artifactError !== undefined) {
      requireValid(item.artifactError === 'unchanged' && kind === 'check' && result === 'error' &&
        name === 'AMW · Inspect build artifact' && code === null);
      entry.artifactError = item.artifactError;
    }
    if (item.gate !== undefined) {
      requireValid(kind === 'check' && name !== 'AMW · Inspect build artifact');
      entry.gate = readGate(item.gate, result, code);
    }
    return entry;
  });
  const last = entries.at(-1);
  const gates = entries.filter(entry => entry.gate);
  for (const entry of gates) {
    const following = entries[entries.indexOf(entry) + 1];
    if (entry.status === 'passed' && following) {
      requireValid(following === last && following.name === 'AMW · Inspect build artifact');
    }
    const repeated = entries.find(other => other.attempt === 2 && other.check === entry.check);
    if (entry.attempt === 1 && repeated) {
      requireValid(repeated.gate && (repeated.gate.error || entry.gate.checks.every((c, i) =>
        repeated.gate.checks[i]?.id === c.id) && entry.gate.checks.length === repeated.gate.checks.length));
    }
  }
  if (status === 'passed') {
    requireValid(last?.kind === 'check' && last.status === 'passed');
    if (phase === 2) requireValid(names[1].length >= names[0].length);
    if (gates.length) requireValid(gates.at(-1).status === 'passed');
  }
  if (status === 'failed') requireValid(last && last.status !== 'passed');
  const report = { workflow, startedAt, status, entries };
  if (data.build !== undefined) {
    requireValid(!isCheckoutSample(report) && status === 'passed' && last?.name === 'AMW · Inspect build artifact' &&
      last.check > 1 && data.build && typeof data.build === 'object');
    report.build = readBuild(data.build);
    if (gates.length) requireValid(gates.at(-1) === entries.at(-2) && gates.at(-1).gate.sha256 === report.build.sha256);
  }
  if (data.retest !== undefined) {
    const { from, roles, requestSha256, originalChecks } = data.retest ?? {};
    const prior = readBuild(from);
    const next = report.build;
    requireValid(next && prior.ticket === next.ticket && prior.platform === next.platform &&
      prior.number !== next.number && prior.id !== next.id && prior.sha256 !== next.sha256);
    if (phase === 2) {
      // A repaired retest needs both the rejected measurement and a different, verified file.
      requireValid(gates.length === 2 && gates[0].status === 'failed' && gates[0].gate.sha256 &&
        gates[0].gate.sha256 !== next.sha256);
    }
    requireValid(typeof from.startedAt === 'string' && Number.isFinite(Date.parse(from.startedAt)) &&
      new Date(from.startedAt).toISOString() === from.startedAt && from.startedAt < startedAt);
    requireValid(Array.isArray(roles) && roles.length >= 1 && roles.length <= 2 &&
      new Set(roles).size === roles.length && roles.every(r => r === 'qa' || r === 'design'));
    requireValid(typeof requestSha256 === 'string' && /^[a-f0-9]{64}$/.test(requestSha256));
    report.retest = { from: { ...prior, startedAt: from.startedAt }, roles, requestSha256 };
    // Old reports have no scope map. Do not guess which steps were added.
    if (originalChecks !== undefined) {
      requireValid(Array.isArray(originalChecks) && originalChecks.length > 0 &&
        originalChecks.every((n, i) => Number.isSafeInteger(n) && n > (originalChecks[i - 1] ?? 0) && n < last.check));
      report.retest.originalChecks = originalChecks;
    }
  }
  return report;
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

function isCheckoutSample(report) {
  return report.workflow === 'Checkout links · simulation';
}

// The retest exercise really builds a fixture. Its QA decisions are still simulated.
export function isSimulation(report) {
  return isCheckoutSample(report) ||
    (report.workflow === 'QA retest demo · 模拟复验' && report.build?.ticket === 'DEMO-42');
}

export const isRepair = e => e.kind === 'repair' || (e.kind === 'task' && e.name === 'Codex feedback fix');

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
      isRepair(e) ? t('Repair', '修复') : t('Task', '开发');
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
