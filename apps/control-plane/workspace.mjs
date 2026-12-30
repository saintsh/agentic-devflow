// One in-memory local rehearsal. No driver, credentials, device or production store.
import { randomUUID } from 'node:crypto';
import { applyContract, clarify } from './acceptance.mjs';
import { readiness, workspaceOverview } from './inbox.mjs';
import { seed, comment } from './seed.mjs';

const targets = ['android', 'ios', 'harmonyos'];
const now = () => new Date().toISOString();
const uid = () => randomUUID().slice(0, 8).toUpperCase();

export class InvalidAction extends Error {}
function requireState(ok, message = '请核对当前版本和操作参数') {
  if (!ok) throw new InvalidAction(message);
}
function text(value, limit = 4000) {
  requireState(typeof value === 'string' && value.trim() && value.length <= limit);
  return value.trim();
}
function fresh(input, reqId) {
  const title = text(input.title, 300);
  const prdMarkdown = text(input.prdMarkdown, 24000);
  requireState(Array.isArray(input.platforms) && input.platforms.length && input.platforms.every(p => targets.includes(p)));
  return {
    reqId, title, prdMarkdown, platforms: [...new Set(input.platforms)],
    targetModule: input.targetModule ? text(input.targetModule, 200) : 'shared',
    revision: 1, sequence: 0, execution: 'NOT_RUN', detail: '等待需求确认', interventions: [],
    figmaUrl: input.figmaUrl ? text(input.figmaUrl, 2000) : '', figmaFrameName: '',
    currentStage: 'intake_clarify', clarifications: clarify(title + '\n' + prdMarkdown, 'standard'),
    techDesign: null, codeReview: null, uiIssues: [], qaBugs: [], testCases: [],
    createdAt: now(), updatedAt: now(), cockpit: { role: 'pm', pendingDependencies: [], tasks: [], ready: false }
  };
}

function confirm(r, answers, only, confirmed = true) {
  requireState(!r.candidate && !r.techDesign, '本版需求已经确认');
  if (only) requireState(r.clarifications.some(c => c.id === only));
  for (const c of r.clarifications) {
    if (only && c.id !== only) continue;
    c.answer = text(answers?.[c.id] ?? c.answer ?? c.aiRecommendation);
    c.status = confirmed ? 'confirmed' : 'pending';
    c.updatedAt = now();
  }
  if (r.clarifications.every(c => c.status === 'confirmed')) {
    applyContract(r);
    r.detail = '等待运行开发任务';
  }
}

function simulate(r) {
  requireState(r.techDesign && !r.reportOnly, '请先确认需求');
  r.execution = 'SIMULATED';
  r.detail = '演示数据，未执行真实构建';
  const runId = 'demo-' + uid();
  r.candidate = {
    id: r.reqId + '-v' + r.revision + '-rc' + (++r.sequence), revision: r.revision,
    runId, simulated: true, sourceHash: '', needsReview: false, createdAt: now(),
    checks: r.platforms.map(platform => ({ platform, status: 'SIMULATED', detail: r.detail }))
  };
  r.codeReview = { linkedRunId: runId, driverUsed: 'mock', passed: false,
    antiHackPassed: false, tier0GradlePassed: false, changedFiles: [], unifiedDiff: '', comments: [] };
  // A different candidate always needs new decisions.
  for (const item of [...r.uiIssues, ...r.qaBugs]) {
    if (['accepted', 'closed'].includes(item.status)) item.status = item.issueId ? 'ready_for_designer' : 'ready_for_qa';
    delete item.signedBy;
    delete item.acceptedOn;
  }
}

function review(r, path, body) {
  requireState(r.candidate?.simulated && body.candidateId === r.candidate.id && !body.attemptId,
    '候选已更新，请重新核对当前版本');
  const visual = path.startsWith('ui-issues');
  const items = visual ? r.uiIssues : r.qaBugs;
  const key = visual ? 'issueId' : 'bugId';
  const expected = visual ? 'ready_for_designer' : 'ready_for_qa';
  const role = visual ? 'designer' : 'qa';
  const [ref, action] = path.split('/').slice(visual ? 1 : 2);
  if (!ref) {
    requireState(r.platforms.includes(body.platform) && items.length < 100);
    const title = text(visual ? body.note : body.title);
    const item = {
      [key]: (visual ? 'UI-' : 'BUG-') + uid(), platform: body.platform, iterations: 1,
      comments: [comment(role, title)], status: expected, createdAt: now(), humanSummary: r.detail
    };
    if (visual) {
      requireState([body.pinX, body.pinY].every(x => Number.isFinite(x) && x >= 0 && x <= 100));
      requireState(['light', 'dark'].includes(body.theme) && Number.isFinite(body.fontScale));
      Object.assign(item, { note: title, theme: body.theme, fontScale: body.fontScale, pinX: body.pinX, pinY: body.pinY });
    } else {
      requireState(['P0', 'P1', 'P2', 'P3'].includes(body.severity));
      Object.assign(item, { title, description: text(body.description), severity: body.severity, reproTransition: 'NONE' });
    }
    items.push(item);
    simulate(r);
    return { [visual ? 'issue' : 'bug']: item };
  }
  const item = items.find(i => i[key] === ref);
  const takeover = action === 'rd-resolve';
  requireState(item?.status === (takeover ? 'escalated_l2' : expected), '此记录不在当前待办中');
  if (action === (visual ? 'accept' : 'close')) {
    item.signedBy = 'local-demo';
    item.acceptedOn = r.candidate.id;
    item.status = visual ? 'accepted' : 'closed';
    item.comments.push(comment(role, '本地模拟验收 · ' + r.candidate.id));
    return {};
  }
  requireState(action === 'reject' || takeover);
  item.comments.push(comment(takeover ? 'rd' : role, text(takeover ? body.rdSummary : body.feedback)));
  item.iterations++;
  if (!takeover && item.iterations > 2) {
    item.status = 'escalated_l2';
    item.humanSummary = '多次退回，等待研发接管';
  } else {
    simulate(r);
    item.status = expected;
    item.humanAssisted = takeover;
    item.humanSummary = '模拟换包 · ' + r.candidate.id;
    item.comments.push(comment('ai', item.humanSummary));
  }
  return {};
}

// Group the measured checks without copying free-form measurements or feedback.
function gateSummary(gate) {
  if (!gate?.checks) return;
  return [['qa', 'QA'], ['design', '设计']].flatMap(([role, label]) => {
    const items = gate.checks.filter(c => c.id.startsWith(role + '.'));
    return items.length ? [label + ' ' + items.filter(c => c.status === 'passed').length + '/' + items.length] : [];
  }).join(' · ');
}

// Import validated CLI data only as task history. A successful CLI run is never a signed build.
function fromReport(report) {
  const { build, entries, workflow, startedAt, retest } = report;
  const ticket = build?.ticket ?? 'LOCAL';
  const number = build ? ' · #' + build.number : '';
  const last = entries.at(-1);
  const replayed = retest && last.attempt === 2;
  const original = retest?.originalChecks && new Set(retest.originalChecks);
  const returned = retest?.roles.map(role => role === 'qa' ? 'QA' : '设计').join('、');
  function scope(step) {
    if (!original || step.kind !== 'check' || step.attempt !== last.attempt) return;
    if (step === last) return '交付文件核对';
    return original.has(step.check) ? '原清单' : '本轮新增';
  }
  const r = fresh({ title: workflow.slice(0, 218) + number, prdMarkdown: 'DevFlow 本机检查报告，仅供核对。',
    platforms: build && targets.includes(build.platform) ? [build.platform] : ['android'] }, 'RUN-' + ticket);
  r.reportOnly = true;
  r.targetModule = 'DevFlow CLI';
  r.platforms = build && targets.includes(build.platform) ? [build.platform] : [];
  r.createdAt = r.updatedAt = startedAt;
  r.clarifications = [];
  r.currentStage = 'kmp_dev_cr';
  r.detail = 'CLI 检查' + (report.status === 'passed' ? '通过' : '未通过') + '，不计入正式验收';
  r.prdMarkdown = [r.detail, build && build.platform + ' · ' + ticket + number, build && 'SHA-256 ' + build.sha256,
    retest && '复验自 #' + retest.from.number + ' · ' + returned + ' 退回，仍需人工复验',
    original && '原清单 ' + original.size + ' 项 · 本轮新增 ' + (last.check - 1 - original.size) + ' 项',
  ].filter(Boolean).join('\n');
  r.cockpit.role = 'rd';
  r.cockpit.tasks = entries.map((step, n) => ({
    jobId: 'CLI-' + (n + 1), label: step.name, node: step.kind, revision: 1, attempt: step.attempt,
    createdAt: startedAt, actor: 'local', executor: 'DevFlow', owner: 'DevFlow CLI',
    verifier: 'CLI', approver: '未签收', status: step.status === 'passed' ? 'completed' :
      step.status === 'cancelled' ? 'cancelled' : 'failed',
    summary: [step.status, step.durationMs + ' ms',
      step.fileScope === 'blocked' && '文件范围检查未通过', step.fileScope === 'matched' && '文件范围检查通过',
      replayed && step.attempt === 1 ? '首轮' : build && build.platform + number,
      replayed && step.attempt === 2 && '修复后', step === last && build?.dirty && '含未提交改动',
      retest && '复验自 #' + retest.from.number, returned && returned + ' 退回', scope(step), gateSummary(step.gate),
    ].filter(Boolean).join(' · '),
    ...(step.kind === 'check' && { inputHash: String(step.check) })
  }));
  r.readiness = readiness(r);
  return r;
}

export class Workspace {
  records = new Map();
  events = [];
  history = new Map();
  constructor(report) {
    if (report) {
      if (report.status === 'running') throw Error('Wait for the CLI run to finish before opening this report');
      if (!report.entries.length) throw Error('No completed steps in this report');
      const r = fromReport(report);
      this.records.set(r.reqId, r);
      this.readOnly = true;
      this.record(r, 'changed', r.detail);
    } else seed(this);
  }
  overview(role) {
    return workspaceOverview(this.readOnly ? [] : [...this.records.values()], role);
  }
  record(r, kind, detail) {
    const seq = (this.events.at(-1)?.seq ?? 0) + 1;
    this.events.push({ seq, reqId: r.reqId, revision: r.revision, at: r.updatedAt, actor: 'local', kind, detail });
    if (this.events.length > 1000) this.events.shift();
    const history = this.history.get(r.reqId) ?? [];
    history.unshift({ seq, kind, at: r.updatedAt, candidateId: r.candidate?.id,
      snapshot: { revision: r.revision }, decision: r.readiness });
    this.history.set(r.reqId, history.slice(0, 100));
  }
  createRequirement(input, id = 'REQ-' + uid()) {
    requireState(!this.readOnly && this.records.size < 100 && !this.records.has(id));
    const r = fresh(input, id);
    r.readiness = readiness(r);
    this.records.set(id, r);
    this.record(r, 'created', '创建需求');
    return r;
  }
  confirmClarifications(id) { this.mutate(id, r => confirm(r)); }
  mutate(id, apply, kind = 'changed') {
    requireState(!this.readOnly && this.records.has(id));
    const r = structuredClone(this.records.get(id));
    const extra = apply(r);
    r.updatedAt = now();
    r.readiness = readiness(r);
    const visual = r.uiIssues.some(i => i.status === 'ready_for_designer');
    r.currentStage = !r.techDesign ? 'intake_clarify' : !r.candidate ? 'design_contract' : visual ? 'ui_walkthrough' : 'qa_test_bugfix';
    r.cockpit.role = !r.techDesign ? 'pm' : visual ? 'designer' : r.candidate ? 'qa' : 'rd';
    this.records.set(id, r);
    this.record(r, kind, r.detail);
    return { requirement: r, ...extra };
  }
  act(path, body) {
    requireState(!this.readOnly, 'CLI 报告仅供查看，请在命令行重新执行检查。');
    requireState(body && typeof body === 'object' && !Array.isArray(body));
    requireState(!body.runLiveTier0Gradle && (!body.driverMode || ['mock', 'mock-triad'].includes(body.driverMode)),
      '浏览器仅支持演示。请在终端中使用 amw 运行真实任务。');
    if (!path) return { requirement: this.createRequirement(body) };
    const [id, ...parts] = path.split('/');
    const action = parts.join('/');
    const kind = action.endsWith('/close') ? 'qa-signoff' : action.endsWith('/accept') ? 'ui-signoff' : 'changed';
    return this.mutate(id, r => {
      requireState(body.revision === undefined || body.revision === r.revision, '需求已更新');
      if (action === 'clarify' || /^clarifications\/[\w-]+$/.test(action)) {
        const only = parts[1];
        confirm(r, only ? { [only]: body.answer } : body.answers, only, body.confirm !== false);
        if (r.techDesign && (body.autoDevelop || body.autoAdvance)) simulate(r);
      } else if (action === 'dev' || action === 'automation' && body.command === 'start') {
        simulate(r);
      } else if (action === 'revision') {
        const next = fresh({ title: r.title, platforms: r.platforms, targetModule: r.targetModule,
          prdMarkdown: body.prdMarkdown, figmaUrl: body.figmaUrl ?? r.figmaUrl }, r.reqId);
        next.revision = r.revision + 1;
        next.createdAt = r.createdAt;
        next.plan = r.plan;
        for (const key of Object.keys(r)) delete r[key];
        Object.assign(r, next);
      } else if (action === 'plan') {
        const plan = { dependsOn: [] };
        for (const key of ['owner', 'version', 'due', 'priority', 'epic']) {
          if (body[key]) plan[key] = text(body[key], 120);
        }
        requireState(!body.dependsOn?.length, '演示不处理跨需求依赖');
        r.plan = plan;
      } else if (/^(ui-issues|qa\/bugs)(\/[\w-]+\/(accept|close|reject|rd-resolve))?$/.test(action)) {
        return review(r, action, body);
      } else {
        throw new InvalidAction('此操作需要已接入的工程。演示不会执行外部命令。');
      }
    }, kind);
  }
}
