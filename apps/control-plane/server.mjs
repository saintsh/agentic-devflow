import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { latestDemo, loadSnapshot } from '../../workbench/server.mjs';
import { Workspace, InvalidAction } from './workspace.mjs';

const host = '127.0.0.1';
const dist = new URL('../web-workbench/dist/', import.meta.url);
const now = () => new Date().toISOString();

function assets() {
  const index = readFileSync(new URL('index.html', dist));
  const files = new Map();
  for (const file of readdirSync(new URL('assets/', dist), { withFileTypes: true })) {
    if (!file.isFile() || !/^[\w.-]+\.(js|css)$/.test(file.name)) continue;
    const key = 'assets/' + file.name;
    files.set('/' + key, readFileSync(new URL(key, dist)));
  }
  return { index, files };
}

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new InvalidAction('Expected JSON');
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 96 * 1024) throw new InvalidAction('Request too large');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (data && !Array.isArray(data) && typeof data === 'object') return data;
  } catch {}
  throw new InvalidAction('Invalid JSON');
}

// The rollout never invokes deployment tools or accepts production credentials.
function rollout(release, op, body) {
  if (op === 'start') {
    release.rollouts = [{ ...release.rollouts[0], stagePct: 1, status: 'ROLLING',
      actionsLog: [], rolloutId: randomUUID(), createdAt: now() }];
  }
  const r = release.rollouts[0];
  if (op !== 'start' && body.rolloutId !== r.rolloutId) throw new InvalidAction('请重新核对灰度编号');
  if (op === 'step' && r.status === 'ROLLING') {
    if (body.mode === 'p0_crash_spike') r.status = 'HALTED_AUTONOMOUSLY';
    else if (body.mode !== 'healthy') throw new InvalidAction('请选择演示场景');
    else if (r.stagePct === 20) r.status = 'AWAITING_PROD_APPROVAL';
    else r.stagePct = r.stagePct === 1 ? 5 : 20;
  } else if (op === 'approve' && r.status === 'AWAITING_PROD_APPROVAL') {
    r.status = 'COMPLETED';
    r.stagePct = 100;
  } else if (op !== 'start') throw new InvalidAction('请核对当前灰度阶段');
  r.actionsLog.push({ timestamp: now(), autonomy: '演示', action: op, reason: r.status });
  return { rollout: r };
}

export async function preview({ port = 0, report, retestDemo = false } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port');
  if (retestDemo) {
    if (report !== undefined) throw new Error('Choose a single report');
    const { runRetestDemo } = await import('../../examples/retest/demo.mjs');
    report = (await runRetestDemo()).file;
  }
  const input = report ? loadSnapshot(report) : null;
  const workspace = new Workspace(input);
  const { index, files } = assets();
  const { release, roi } = JSON.parse(readFileSync(new URL('release-sample.json', import.meta.url), 'utf8'));
  release.gateReport.evaluatedAt = now();
  rollout(release, 'start', {});
  const streams = new Set();
  const data = { team: false, releases: false, projectReplays: 0 };
  const server = createServer(async (req, res) => {
    const origin = 'http://' + host + ':' + server.address().port;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const json = (code, value) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };
    const ok = value => json(200, value);
    try {
      if (req.headers.host !== origin.slice(7) ||
          (req.headers.origin !== undefined && req.headers.origin !== origin) ||
          (req.method === 'POST' && req.headers.origin !== origin)) return json(403, { error: 'Local origin required' });
      const url = new URL(req.url, origin);
      if (url.origin !== origin) return json(403, { error: 'Local requests only' });
      const path = url.pathname;
      if (req.method === 'GET') {
        if (files.has(path)) {
          res.writeHead(200, { 'Content-Type': path.endsWith('.js') ? 'text/javascript' : 'text/css' });
          return res.end(files.get(path));
        }
        if (path === '/api/session') return ok(data);
        if (path === '/api/requirements') return ok({ ...data, requirements: [...workspace.records.values()].reverse(),
          nativeIntake: false, nativeModules: [] });
        if (path === '/api/workspace/overview') return ok(workspace.overview(url.searchParams.get('role') || 'all'));
        const cursor = workspace.events.at(-1)?.seq ?? 0;
        if (path === '/api/activity') return ok({ cursor, running: [], queued: [],
          worker: { max: 4, pollMs: 500, lastTick: Date.now() }, counts: { running: 0, queued: 0 } });
        if (path === '/api/events') {
          const after = Number(url.searchParams.get('after') || 0);
          const events = url.searchParams.has('tail') ? workspace.events.slice(-200) :
            workspace.events.filter(e => e.seq > after).slice(0, 100);
          return ok({ events, oldest: 1, hasMore: false, cursor: events.at(-1)?.seq ?? cursor });
        }
        if (path === '/api/events/stream') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
          res.write('event: connected\ndata: {}\n\n');
          streams.add(res);
          res.on('close', () => streams.delete(res));
          return;
        }
        const history = /^\/api\/requirements\/([\w.-]+)\/history$/.exec(path);
        if (history) return ok({ events: workspace.history.get(history[1]) ?? [] });
        if (path === '/api/release/overview') return ok(release);
        if (path === '/api/roi') return ok(roi);
        if (path === '/api/doctor') return ok({ timestamp: now(), cliDrivers: [],
          toolchains: [{ name: 'Node.js', version: process.version, category: 'runtime', installed: true }] });
        if (path === '/api/devices') return ok({ android: { adbReady: false, devices: [] },
          ios: { simctlReady: false, simulators: [] }, harmonyos: { hdcReady: false, hvigorwReady: false, devices: [] } });
        if (path === '/api/kmp/contracts') return ok({ stackPack: '本地演示 · 未连接工程',
          report: { passed: false, checks: [], overallScore: 0, commonCodeRatio: 0, targetsDetected: [] },
          verificationPlan: [], designTokens: {}, tier0Svg: null, figmaSpec: {
            source: '演示', frameName: '未接入', widthPx: 0, heightPx: 0, designNotes: [] } });
        if (path === '/favicon.ico') { res.writeHead(204); return res.end(); }
        if (path === '/' || /^\/(inbox|requirements|release|insights|settings)(\/|$)/.test(path)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(index);
        }
      } else if (req.method === 'POST') {
        if (workspace.readOnly) return json(403, { error: 'CLI 报告仅供查看，不能在此修改或签收。' });
        const body = await readBody(req);
        const action = /^\/api\/requirements(?:\/(.+))?$/.exec(path);
        if (action) {
          const result = workspace.act(action[1] ?? '', body);
          const event = JSON.stringify(workspace.events.at(-1));
          for (const stream of streams) stream.write('event: lifecycle_event\ndata: ' + event + '\n\n');
          return ok(result);
        }
        if (path.startsWith('/api/release/canary/')) return ok(rollout(release, path.split('/').at(-1), body));
        return json(409, { error: '本地演示未连接外部执行器，请在终端运行对应的检查。' });
      }
      return json(404, { error: 'Not found' });
    } catch (err) {
      if (err instanceof InvalidAction) return json(409, { error: err.message });
      json(500, { error: 'Operation failed' });
    }
  });
  await new Promise((done, reject) => { server.once('error', reject); server.listen(port, host, done); });
  const url = 'http://' + host + ':' + server.address().port;
  return { url, entry: url + (!input ? '/inbox' :
      '/requirements/tasks' + (input.status === 'passed' ? '?taskStatus=history' : '')),
    close: () => new Promise(done => {
      for (const stream of streams) stream.end();
      server.close(done);
      server.closeAllConnections();
    })
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { port: { type: 'string' }, report: { type: 'string' },
      'latest-demo': { type: 'boolean' }, 'retest-demo': { type: 'boolean' } } });
    const retestDemo = values['retest-demo'];
    if ((values.report !== undefined && (!values.report.trim() || values['latest-demo'] || retestDemo)) ||
        (values['latest-demo'] && retestDemo)) throw Error('Choose one of --report, --latest-demo or --retest-demo');
    const report = values['latest-demo'] ? latestDemo() : values.report;
    const service = await preview({ port: Number(values.port ?? 4310), report, retestDemo });
    console.log(report || retestDemo ? 'DevFlow · Local CLI report, read-only' : 'DevFlow · 本地演示，停止后清空 · In-memory demo');
    console.log(service.entry);
    const stop = async () => { await service.close(); process.exit(0); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (err) {
    console.error(err.code === 'EADDRINUSE' ? 'Port in use. Append --port 0 to the startup arguments for a free port.' : err.message);
    process.exitCode = 1;
  }
}
