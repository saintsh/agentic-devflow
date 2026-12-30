import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fingerprint } from './build.js';

// An opt-in Git change check, not a filesystem sandbox. Status paths are repository-relative,
// even when the workflow lives in a subdirectory. Keep paths and file hashes out of reports.
export function fixScope(workflow: string, requested: string[]) {
  const cwd = realpathSync(dirname(workflow));
  const git = (...args: string[]) => new TextDecoder('utf-8', { fatal: true }).decode(
    execFileSync('git', ['--literal-pathspecs', ...args], {
      cwd, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024,
    }));
  const names = requested.map(name => name.replace(/^\.\//, ''));
  const allowed = new Map<string, { file: string; mode: number }>();
  try {
    const prefix = git('rev-parse', '--show-prefix').replace(/\n$/, '');
    for (const name of names) {
      const path = prefix + name;
      const file = resolve(cwd, name);
      if (name.split('/').some(p => !p || ['.', '..', '.amw', '.git'].includes(p)) ||
          /[\u0000-\u001f\u007f]/.test(name) || allowed.has(path) ||
          file === realpathSync(workflow) || realpathSync(file) !== file) throw Error();
      const stat = lstatSync(file);
      const index = git('ls-files', '--stage', '--full-name', '-z', '--', name);
      if (!stat.isFile() || !/^100(644|755) [0-9a-f]+ 0\t/.test(index) ||
          index.slice(index.indexOf('\t') + 1) !== path + '\0') throw Error();
      allowed.set(path, { file, mode: stat.mode });
    }
  } catch {
    throw new Error('Use distinct --fix-file paths to tracked regular files below the workflow directory. Exclude the workflow and symlinks.');
  }

  async function inspect(revision: string) {
    const head = git('rev-parse', '--verify', 'HEAD').trim();
    const status = git('status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=none');
    const changes = [];
    for (const entry of status.split('\0').filter(Boolean)) {
      const path = entry.slice(3);
      const target = allowed.get(path);
      const valid = entry.startsWith(' M ') && target && realpathSync(target.file) === target.file &&
        lstatSync(target.file).mode === target.mode;
      changes.push({ path, status: entry.slice(0, 2), sha256: valid ? (await fingerprint(target.file)).sha256 : undefined });
    }
    return { head, changes, valid: head === revision && changes.every(c => c.sha256) };
  }

  // A retry may only start from the same files that the preceding edit left behind.
  let previous = '[]';
  return {
    names,
    async review(revision: string, log: string) {
      const { head, changes, valid } = await inspect(revision);
      const snapshot = JSON.stringify(changes);
      const matched = valid && changes.length > 0 && snapshot !== previous;
      writeFileSync(log, JSON.stringify({ revision, head, allowed: [...allowed.keys()], changes, matched }, null, 2) + '\n',
        { flag: 'wx', mode: 0o600 });
      if (matched) previous = snapshot;
      return matched;
    },
    async unchanged(revision: string) {
      try {
        const { changes, valid } = await inspect(revision);
        return valid && JSON.stringify(changes) === previous;
      } catch {
        return false;
      }
    },
  };
}
