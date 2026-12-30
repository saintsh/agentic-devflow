import { randomBytes } from 'node:crypto';
import { constants, closeSync, fstatSync, openSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { maxBytes, readReport } from './report.mjs';

const host = '127.0.0.1';
const assets = new Map([
  ['', 'text/html'], ['style.css', 'text/css'], ['app.mjs', 'text/javascript'],
  ['review.mjs', 'text/javascript'], ['report.mjs', 'text/javascript'], ['mark.svg', 'image/svg+xml'],
  ['build-review.mjs', 'text/javascript'], ['build-view.mjs', 'text/javascript'],
]);

export function readLocal(file, limit = maxBytes) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > limit) throw new Error('Expected a regular JSON file within the size limit');
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

export function loadSnapshot(file) {
  return readReport(readLocal(file));
}

export function latestDemo() {
  const dir = fileURLToPath(new URL('../examples/quickstart/.amw/runs/', import.meta.url));
  const last = readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory())
    .map(d => d.name).sort().at(-1);
  if (!last) throw new Error('Run npm run demo first');
  return join(dir, last, 'report.json');
}

// No filesystem paths from HTTP. A selected report is parsed once, before listening.
export function serve({ snapshot = null, port = 0 } = {}) {
  const prefix = snapshot ? '/' + randomBytes(18).toString('hex') + '/' : '/';
  const report = snapshot ?? loadSnapshot(new URL('./sample.json', import.meta.url));
  const initial = JSON.stringify({ sample: !snapshot, report });
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    const route = req.url.startsWith(prefix) ? req.url.slice(prefix.length) : null;
    const authority = host + ':' + server.address().port;
    if (req.headers.host !== authority || (req.headers.origin && req.headers.origin !== 'http://' + authority) ||
        req.method !== 'GET' || (route !== 'initial.json' && !assets.has(route))) {
      res.writeHead(404).end();
      return;
    }
    if (route === 'initial.json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(initial);
      return;
    }
    res.writeHead(200, { 'Content-Type': assets.get(route) + '; charset=utf-8' });
    res.end(readFileSync(new URL(route || 'index.html', import.meta.url)));
  });
  return new Promise((accept, reject) => {
    server.once('error', reject).listen(port, host, () => {
      accept({ server, url: 'http://' + host + ':' + server.address().port + prefix });
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [argument, extra] = process.argv.slice(2);
    if (extra || (argument?.startsWith('-') && argument !== '--latest-demo')) {
      throw new Error('Usage: npm run workbench [-- --latest-demo | path/to/report.json]');
    }
    const file = argument === '--latest-demo' ? latestDemo() : argument;
    const { url } = await serve({ snapshot: file ? loadSnapshot(file) : null, port: Number(process.env.AMW_PORT ?? 4317) });
    console.log('Agentic DevFlow Workbench  ' + url + '\nLocal only · Ctrl+C to stop');
  } catch (error) {
    const hint = error.code === 'EADDRINUSE' ? 'Port in use. Try AMW_PORT=0 npm run workbench.' :
      error.code === 'ENOENT' ? 'Missing report. Check the path or run npm run demo first.' :
      error instanceof SyntaxError ? 'Expected a JSON report.' : error.message;
    console.error('Agentic DevFlow Workbench · ' + hint);
    process.exitCode = 1;
  }
}
