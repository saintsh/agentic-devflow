import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { requestFromFeedback } from './inputs.mjs';

try {
  const [path, ...files] = process.argv.slice(2);
  if (!path || files.length < 1 || files.length > 2) {
    throw new Error('Usage: npm run retest -- report.json feedback.json [other-feedback.json]');
  }
  const request = requestFromFeedback(path, files);
  const root = join('.amw', 'retests');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const out = join(mkdtempSync(join(root, 'request-')), 'amw-retest.json');
  writeFileSync(out, JSON.stringify(request, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log('Retest  ' + out);
  console.log('Private file with return notes. Preview it with amw plan --retest ' + out);
} catch (error) {
  console.error('DevFlow retest:', error.message);
  process.exitCode = 2;
}
