import { constants, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { loadSnapshot, readLocal } from './server.mjs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const uri = (type, text) => `data:${type};base64,${Buffer.from(text).toString('base64')}`;
const logo = uri('image/svg+xml', read('mark.svg'));
const policy = "default-src 'none'; script-src data:; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

// Only embed modules from the fixed list for each page. Report fields never select files.
export function bundle(page, style, sources, dataId, data) {
  const modules = new Map();
  for (const name of sources) {
    const source = read(name + '.mjs').replace(/from '\.\/([\w-]+)\.mjs'/g, (_, id) => {
      if (!modules.has(id)) throw new Error('Unknown Workbench module: ' + id);
      return `from '${modules.get(id)}'`;
    }).replaceAll('src="mark.svg"', 'src="' + logo + '"');
    modules.set(name, uri('text/javascript', source));
  }
  const entry = sources.at(-1);
  const payload = JSON.stringify(data).replaceAll('<', '\\u003c');
  return read(page)
    .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="${policy}">`)
    .replaceAll('"mark.svg"', `"${logo}"`)
    .replace(`<link rel="stylesheet" href="${style}">`, () => `<style>${read(style)}</style>`)
    .replace(`<script type="module" src="${entry}.mjs"></script>`, () =>
      `<script type="application/json" id="${dataId}">${payload}</script>\n  <script type="module" src="${modules.get(entry)}"></script>`);
}

function appendix(report, file) {
  let task;
  try { task = JSON.parse(readLocal(file)); }
  catch { throw new Error('Cannot read the retest request'); }
  const hash = createHash('sha256').update(JSON.stringify(task)).digest('hex');
  const ref = report.retest;
  if (!ref || hash !== ref.requestSha256 || task?.format !== 'amw.retest.v1' ||
      task.workflow !== report.workflow || !Object.keys(ref.from).every(k => ref.from[k] === task.build?.[k]) ||
      !Array.isArray(task.returns) || task.returns.length !== ref.roles.length ||
      task.returns.some((item, i) => item?.role !== ref.roles[i] || typeof item.note !== 'string' ||
        !item.note.trim() || item.note.length > 360 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(item.note))) {
    throw new Error('The retest request does not match this replacement');
  }
  return task.returns.map(({ role, note }) => ({ role, note: note.trim() }));
}

export function viewer(reports, requestFile) {
  const id = requestFile ? 'offline-retest' : Array.isArray(reports) ? 'pilot-runs' : reports ? 'offline-report' : 'offline-sample';
  const payload = requestFile ? { report: reports, notes: appendix(reports, requestFile) } : reports;
  return bundle('index.html', 'style.css', ['report', 'review', 'build-review', 'build-view', 'app'],
    id, payload ?? JSON.parse(read('sample.json')));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, request, extra] = process.argv.slice(2);
  if (extra !== undefined) throw new Error('Expected a report and an optional retest request');
  if (file !== undefined) {
    const report = loadSnapshot(file);
    const html = viewer(report, request);
    // Private reports must never be included in dist or replace the generic viewer.
    mkdirSync('.amw', { recursive: true, mode: 0o700 });
    const output = join(mkdtempSync(join('.amw', 'offline-')), 'Workbench.html');
    writeFileSync(output, html, { flag: 'wx', mode: 0o600 });
    if (request) console.warn('Private HTML includes return notes. Inspect before sharing.');
    console.log(output);
  } else {
    mkdirSync('dist', { recursive: true });
    const output = join('dist', 'AMW-Workbench.html');
    writeFileSync(output, viewer(), { flag: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW });
    console.log(output);
  }
}
