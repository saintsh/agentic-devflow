// Keep React and Vite out of CLI-only installs. npm start runs this via prestart.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const web = new URL('../apps/web-workbench/', import.meta.url);
const modules = new URL('node_modules/', web);
const stamp = new URL('.devflow-lock', modules);
const lock = createHash('sha256').update(readFileSync(new URL('package-lock.json', web))).digest('hex');
function npm(...args) {
  const run = spawnSync(process.execPath, [process.env.npm_execpath, ...args],
    { cwd: fileURLToPath(web), stdio: 'inherit', shell: false });
  if (run.error) throw run.error;
  if (run.status !== 0) process.exit(run.status ?? 1);
}
if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== lock ||
    !existsSync(new URL('vite/package.json', modules))) {
  console.log('Installing the optional Workbench in apps/web-workbench');
  npm('ci', '--include=dev', '--no-audit', '--no-fund');
  writeFileSync(stamp, lock);
}
npm('run', 'build');
