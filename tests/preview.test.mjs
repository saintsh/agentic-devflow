import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const cli = join(root, 'dist/cli.js');
const pack = join(root, 'scripts/preview-pack.mjs');

test('the CLI reports the package version without running project commands', () => {
  for (const arg of ['-v', '--version']) {
    assert.equal(execFileSync(process.execPath, [cli, arg], { encoding: 'utf8' }).trim(), pkg.version);
  }
  assert.equal(spawnSync(process.execPath, [cli, 'run', '--version']).status, 2);
});

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'devflow source '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (file, content) => writeFileSync(join(cwd, file), content);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = (...files) => {
    git('add', '-f', ...files);
    git('-c', 'commit.gpgSign=false', '-c', 'user.name=Example', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture');
  };
  const run = () => spawnSync(process.execPath, [pack], { cwd, encoding: 'utf8', timeout: 12000 });
  git('init', '-q', '--template=');
  const identity = { name: pkg.name, version: '0.2.0-preview.1' };
  write('package.json', JSON.stringify(identity));
  write('package-lock.json', JSON.stringify({ ...identity, packages: { '': identity } }));
  write('README.md', 'Source');
  commit('package.json', 'package-lock.json', 'README.md');
  return { cwd, write, git, commit, run };
}

test('packaging uses the exact commit, ignores local output and never reuses a destination', t => {
  const { cwd, write, git, run } = fixture(t);
  mkdirSync(join(cwd, '.amw'));
  write('.amw/report.json', 'Private');
  write('untracked.txt', 'Private');
  const before = git('rev-parse', 'HEAD');
  const generate = () => {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    return join(cwd, result.stdout.match(/^Preview  (.+)$/m)[1]);
  };
  const folder = generate();
  const read = name => readFileSync(join(folder, name));
  const manifest = JSON.parse(read('SOURCE.json'));
  assert.equal(manifest.revision, before);
  assert.deepEqual(manifest.files, ['README.md', 'package-lock.json', 'package.json']);
  const zip = read(`${pkg.name}-${manifest.version}.zip`);
  assert.equal(zip.subarray(0, 2).toString(), 'PK');
  assert.ok(!zip.includes('untracked.txt') && !zip.includes('report.json'));
  assert.ok(read('SHA256SUMS').toString().startsWith(createHash('sha256').update(zip).digest('hex')));
  assert.notEqual(folder, generate());
  assert.equal(git('rev-parse', 'HEAD'), before);
  assert.equal(git('tag', '--list'), '');
});

test('packaging stops before writing on tracked edits, private outputs or version drift', t => {
  const { cwd, write, commit, run } = fixture(t);
  write('README.md', 'Uncommitted change');
  assert.match(run().stderr, /tracked edits/);
  write('counter.apk', 'Fixture');
  commit('README.md', 'counter.apk');
  assert.match(run().stderr, /private output/);
  write('package-lock.json', '{}');
  commit('package-lock.json');
  assert.match(run().stderr, /matching DevFlow preview/);
  assert.equal(existsSync(join(cwd, '.amw')), false);
});

test('source previews reject framework state and operator profiles even if staged forcefully', t => {
  for (const name of ['framework/.agentic-os/records.json', 'framework/agentic.config.yaml',
    'framework/config/target.json', 'framework/team.local.json']) {
    const { cwd, write, commit, run } = fixture(t);
    mkdirSync(join(cwd, name, '..'), { recursive: true });
    write(name, '{}');
    commit(name);
    const result = run();
    assert.equal(result.status, 2);
    assert.match(result.stderr, /private output/);
    assert.equal(existsSync(join(cwd, '.amw')), false);
  }
});
