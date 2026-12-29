import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSnapshot } from './server.mjs';
import { phase, revise } from './build-review.mjs';
import { bundle, viewer } from './offline.mjs';

try {
  const paths = process.argv.slice(2);
  if (paths.length !== 2) throw new Error('Usage: npm run pilot -- initial/report.json replacement/report.json');
  const reports = paths.map(loadSnapshot);
  const [first, second] = reports;
  if (!first.build || !second.build || first.workflow !== second.workflow ||
      phase(second, revise(first, [], { kind: 'start' })) !== 'replace') {
    throw new Error('Expected an initial build and a newer replacement for the same workflow, ticket and platform');
  }

  const summary = bundle('pilot.html', 'pilot.css', ['build-review', 'pilot', 'pilot-view'], 'pilot-runs',
    reports.map(({ build, startedAt, status }) => ({ build, startedAt, status })));
  const review = viewer(reports);
  const root = join('.amw', 'pilots');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const folder = mkdtempSync(join(root, 'pilot-'));
  for (const [file, content] of [['Review.html', review], ['Summary.html', summary]]) {
    writeFileSync(join(folder, file), content, { flag: 'wx', mode: 0o600 });
  }
  console.log('Pilot  ' + folder);
  console.log('Review.html contains both reports. Inspect before sharing privately. Keep Summary.html with the coordinator.');
} catch (error) {
  console.error('DevFlow pilot:', error.message);
  process.exitCode = 2;
}
