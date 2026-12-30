import assert from 'node:assert/strict';
import test from 'node:test';
import { InvalidAction, Workspace } from '../apps/control-plane/workspace.mjs';

const ticket = 'REQ-CHECKOUT';
const qa = ticket + '/qa/bugs/BUG-201/close';
const design = ticket + '/ui-issues/UI-101/';
const current = w => w.records.get(ticket);
const version = w => ({ revision: 1, candidateId: current(w).candidate.id });

test('the seeded workspace never grants live delivery or exports an APK', () => {
  const w = new Workspace();
  const initial = w.overview('all');
  assert.deepEqual(initial.roleCounts, { pm: 1, designer: 2, qa: 1, rd: 1 });
  assert.equal(initial.metrics.total, 0);
  assert.equal(w.overview('qa').inbox[0].itemRefId, 'BUG-201');
  assert.equal(current(w).testCases.length, 6);
  w.act(qa, version(w));
  w.act(design + 'accept', version(w));
  assert.equal(w.overview('qa').inbox.length, 0);
  assert.deepEqual(w.overview('all').previewBuilds, []);
  for (const field of ['codeVerified','readyForQa','readyForIntegration','readyForRelease','released']) {
    assert.equal(current(w).readiness[field], false);
  }
});

test('a return invalidates previous decisions, preserves notes and rejects stale approvals', () => {
  const w = new Workspace();
  const first = version(w);
  w.act(qa, first);
  w.act(design + 'reject', { ...first, feedback: '请核对大字体' });
  assert.notEqual(first.candidateId, version(w).candidateId);
  assert.equal(current(w).qaBugs[0].status, 'ready_for_qa');
  assert.equal(current(w).qaBugs[0].acceptedOn, undefined);
  assert.equal(current(w).uiIssues[0].comments.at(-2).content, '请核对大字体');
  assert.throws(() => w.act(qa, first), InvalidAction);
  assert.throws(() => w.act(design + 'accept', first), InvalidAction);
  assert.equal(current(w).uiIssues[0].status, 'ready_for_designer');
  w.act(qa, version(w));
  assert.equal(current(w).qaBugs[0].status, 'closed');
});

test('a second return goes to engineering, and takeover restores design review', () => {
  const w = new Workspace();
  for (let i = 0; i < 2; i++) w.act(design + 'reject', { ...version(w), feedback: '退回' });
  assert.ok(w.overview('rd').inbox.some(t => t.itemRefId === 'UI-101'));
  w.act(design + 'rd-resolve', { ...version(w), rdSummary: '接管后复核' });
  assert.ok(w.overview('designer').inbox.some(t => t.itemRefId === 'UI-101'));
  assert.equal(current(w).uiIssues[0].humanAssisted, true);
});

test('local rehearsal supports intake, clarification, simulated development and revision', () => {
  const w = new Workspace();
  const { requirement } = w.act('', { title: '购物车', prdMarkdown: '空购物车不能提交', platforms: ['android'] });
  const id = requirement.reqId;
  assert.throws(() => w.act(id + '/dev', {}), InvalidAction);
  const { requirement: next } = w.act(id + '/clarify', { autoDevelop: true });
  assert.equal(next.candidate.simulated, true);
  assert.ok(next.techDesign && next.testCases.length && next.techDesign.goldenMatrix.length);
  const { requirement: revised } = w.act(id + '/revision', { revision: 1, prdMarkdown: '新需求内容' });
  assert.equal(revised.revision, 2);
  assert.equal(revised.candidate, undefined);
  assert.equal(revised.techDesign, null);
  assert.throws(() => w.act(id + '/clarify', { revision: 1 }), InvalidAction);
  assert.equal(w.history.get(id).length, 3);
});

test('live drivers, stale IDs and unsupported actions do not mutate the rehearsal', () => {
  const w = new Workspace();
  const first = version(w);
  const before = structuredClone(current(w));
  for (const [action, body] of [
    [design + 'reject', { ...first, driverMode: 'codex-cli', feedback: 'no' }],
    [qa, { candidateId: 'other' }], [qa, { ...first, attemptId: 'other' }],
    [ticket + '/ui-issues', { ...first, note: 'bug', platform: 'ios', pinX: -1 }],
    [ticket + '/dev', { runLiveTier0Gradle: true }],
    [ticket + '/dev', { driverMode: 'triad' }], [ticket + '/ci-verify', {}]
  ]) assert.throws(() => w.act(action, body), InvalidAction);
  assert.deepEqual(current(w), before);
});

test('a partial or empty CLI run is never presented as a completed task', () => {
  assert.throws(() => new Workspace({ status: 'running', entries: [{}] }), /finish/);
  assert.throws(() => new Workspace({ status: 'failed', entries: [] }), /No completed steps/);
});
