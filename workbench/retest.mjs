import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSnapshot, readLocal } from './server.mjs';
import { retestRequest, revise } from './build-review.mjs';

try {
  const [path, ...files] = process.argv.slice(2);
  if (!path || files.length < 1 || files.length > 2) {
    throw new Error('Usage: npm run retest -- report.json feedback.json [other-feedback.json]');
  }
  const report = loadSnapshot(path);
  let rounds = revise(report, [], { kind: 'start' });
  for (const file of files) rounds = revise(report, rounds, { kind: 'import', file: JSON.parse(readLocal(file, 16384)) });
  const request = retestRequest(report, rounds);
  const root = join('.amw', 'retests');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const out = join(mkdtempSync(join(root, 'request-')), 'amw-retest.json');
  writeFileSync(out, JSON.stringify(request, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log('Retest  ' + out);
  console.log('Private file with return notes. Preview it with amw plan --retest ' + out);
} catch (error) {
  const messages = {
    'no-return': 'No role requested changes. No retest request created.',
    mismatch: 'Feedback belongs to a different build.',
    duplicate: 'Conflicting decisions from one role.',
    unbound: 'Expected a successful build report.',
  };
  const reason = error instanceof SyntaxError ? 'Invalid JSON' : error.message;
  console.error('DevFlow retest:', Object.hasOwn(messages, reason) ? messages[reason] : reason);
  process.exitCode = 2;
}
