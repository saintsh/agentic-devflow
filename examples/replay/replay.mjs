// Only a disposable copy is modified. The child cannot resolve a real Codex binary.
import { copyFileSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { delimiter, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const scratch = join(here, '.amw');
if (scratch.includes(delimiter)) throw new Error('Use a checkout path without the PATH separator');
mkdirSync(scratch, { recursive: true, mode: 0o700 });
const dir = mkdtempSync(join(scratch, 'simulation-'));
for (const file of ['amw.yaml', 'route.mjs', 'route.check.mjs']) {
  copyFileSync(join(here, file), join(dir, file));
}
const bin = join(dir, 'bin');
mkdirSync(bin);
symlinkSync(process.execPath, join(bin, 'node'));
writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
import fs from 'node:fs';
const file = 'route.mjs';
fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(": 'checkout'", ": 'store'"));
console.log('Applied a known test fixture change. No AI was called.');
`, { mode: 0o700 });

console.log('Simulation · the first check of the empty cart is expected to fail.');
const result = spawnSync(process.execPath, [
  fileURLToPath(new URL('../../dist/cli.js', import.meta.url)), 'run', '--repair',
  '-f', relative(process.cwd(), join(dir, 'amw.yaml')),
], { stdio: 'inherit', env: { PATH: bin } });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
