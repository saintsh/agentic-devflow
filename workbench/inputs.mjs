// File selection is local. A report or feedback document can never supply a path.
import { constants, closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { maxBytes, readReport } from './report.mjs';
import { retestRequest, revise } from './build-review.mjs';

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
  try {
    return readReport(readLocal(file));
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Invalid JSON report');
    throw error;
  }
}

// Use the same build, conflict and return rules for direct runs and file export.
export function requestFromFeedback(reportFile, files) {
  if (!reportFile?.trim() || !files?.length || files.length > 2 || files.some(f => !f.trim())) {
    throw new Error('Select one report and one or two feedback files');
  }
  try {
    const report = loadSnapshot(reportFile);
    let rounds = revise(report, [], { kind: 'start' });
    for (const file of files) {
      const data = JSON.parse(readLocal(file, 16384));
      rounds = revise(report, rounds, { kind: 'import', file: data });
    }
    return retestRequest(report, rounds);
  } catch (error) {
    // JSON parse errors can quote private excerpts. Only expose known validation errors.
    const messages = {
      'no-return': 'No role requested changes. No retest request created.',
      mismatch: 'Feedback belongs to a different build.',
      duplicate: 'Conflicting decisions from one role.',
      unbound: 'Expected a successful build report.',
      ENOENT: 'Report or feedback file not found.',
      ELOOP: 'Use regular files, not symbolic links.',
      EACCES: 'Cannot read the selected files.',
    };
    const key = error.code ?? error.message;
    throw new Error(Object.hasOwn(messages, key) ? messages[key] :
      'Invalid report or feedback. Use a completed build report (up to 1 MiB) and feedback files (up to 16 KiB each).');
  }
}
