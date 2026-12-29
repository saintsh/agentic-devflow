// Local review notes are not signatures. Never derive the CLI result from a decision.
export const roles = ['qa', 'design'];
const format = 'amw.feedback.v1';
const identity = ['id', 'ticket', 'platform', 'number', 'revision', 'dirty', 'sha256', 'bytes', 'startedAt'];

// Web Crypto takes one entire buffer. Large packages use the streaming CLI instead.
export async function checkFile(build, file) {
  if (file.size !== build.bytes) return 'mismatch';
  if (file.size > 128 * 1024 * 1024) return 'large';
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const hex = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  return hex === build.sha256 ? 'match' : 'mismatch';
}

function target(report) {
  if (report.status !== 'passed' || !report.build) throw new Error('unbound');
  return { ...report.build, startedAt: report.startedAt };
}

function sameBuild(a, b) {
  return identity.every(key => a[key] === b?.[key]);
}

export function phase(report, rounds) {
  const build = target(report);
  const last = rounds.at(-1);
  if (!last) return 'start';
  if (sameBuild(build, last.build)) return 'current';
  if (rounds.some(r => sameBuild(build, r.build))) return 'history';
  if (report.retest && (!sameBuild(last.build, report.retest.from) ||
      last.decisions.some(d => (d.result === 'return') !== report.retest.roles.includes(d.role)))) return 'conflict';
  if (rounds.some(r => r.build.platform !== build.platform || r.build.ticket !== build.ticket ||
      r.build.id === build.id || r.build.number === build.number || r.build.sha256 === build.sha256)) {
    return 'conflict';
  }
  return build.startedAt > last.build.startedAt ? 'replace' : 'older';
}

export function verdict(round) {
  const decisions = round.decisions;
  if (decisions.some(d => d.result === 'return')) return 'returned';
  return roles.every(role => decisions.some(d => d.role === role && d.result === 'pass')) ? 'approved' : 'pending';
}

function textField(value, max) {
  if (typeof value !== 'string' || value.length > max ||
      /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value)) {
    throw new Error('invalid');
  }
  return value.trim();
}

function decision(entry) {
  const { role, result, at } = entry ?? {};
  if (!roles.includes(role) || !['pass', 'return'].includes(result) ||
      typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at) {
    throw new Error('invalid');
  }
  const reviewer = textField(entry.reviewer, 48);
  const note = textField(entry.note, 360);
  if (!reviewer || (result === 'return' && !note)) throw new Error('missing');
  const clean = { role, result, reviewer, note, at };
  const minutes = entry.handoffMinutes;
  if (minutes !== undefined) {
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440 ||
        Math.round(minutes * 100) / 100 !== minutes) throw new Error('minutes');
    clean.handoffMinutes = minutes;
  }
  return clean;
}

// One decision per role and build. A conflicting import cannot undo an earlier return.
export function revise(report, rounds, action) {
  const state = phase(report, rounds);
  if (action.kind === 'start' && ['start', 'replace'].includes(state)) {
    return [...rounds, { build: target(report), decisions: [] }];
  }
  if (state !== 'current') throw new Error('stale');
  const current = rounds.at(-1);
  let incoming;
  if (action.kind === 'record') {
    incoming = [decision({ ...action.decision, at: new Date().toISOString() })];
  } else if (action.kind === 'import') {
    const data = action.file;
    if (data?.format !== format || !sameBuild(current.build, data.build)) throw new Error('mismatch');
    if (!Array.isArray(data.decisions) || data.decisions.length < 1 || data.decisions.length > roles.length) {
      throw new Error('invalid');
    }
    incoming = data.decisions.map(decision);
    if (new Set(incoming.map(d => d.role)).size !== incoming.length) throw new Error('invalid');
  } else {
    throw new Error('invalid');
  }
  const decisions = [...current.decisions];
  for (const entry of incoming) {
    const prior = decisions.find(e => e.role === entry.role);
    if (!prior) decisions.push(entry);
    else if (JSON.stringify(entry) !== JSON.stringify(prior)) throw new Error('duplicate');
  }
  if (decisions.length === current.decisions.length) return rounds;
  return [...rounds.slice(0, -1), { ...current, decisions }];
}

export function feedback(report, rounds) {
  if (phase(report, rounds) !== 'current') throw new Error('stale');
  const { build, decisions } = rounds.at(-1);
  if (!decisions.length) throw new Error('missing');
  return { format, build, decisions };
}

// Export only the rejected observations. Approval notes, aliases and times stay in the review.
export function retestRequest(report, rounds) {
  const { build, decisions } = feedback(report, rounds);
  const returns = roles.flatMap(role => {
    const decision = decisions.find(d => d.role === role && d.result === 'return');
    return decision ? [{ role, note: decision.note }] : [];
  });
  if (!returns.length) throw new Error('no-return');
  const final = report.entries.at(-1).attempt;
  const checks = report.entries.slice(0, -1).filter(e => e.kind === 'check' && e.attempt === final);
  return {
    format: 'amw.retest.v1', workflow: report.workflow, build,
    checks: checks.map(e => e.name),
    gate: checks.at(-1)?.gate?.checks.map(c => c.id) ?? [],
    returns,
  };
}

function connect() {
  return new Promise((ok, fail) => {
    const request = indexedDB.open('amw-review', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('tickets');
    request.onsuccess = () => ok(request.result);
    request.onerror = () => fail(request.error);
  });
}

function scope(report) {
  const build = target(report);
  return [report.workflow, build.ticket, build.platform];
}

function update(value, report, expected, action) {
  if (!action) return value;
  if (expected !== value.version) throw new Error('stale');
  if (action.kind === 'forget') return { version: null, rounds: [] };
  const rounds = revise(report, value.rounds, action);
  return rounds === value.rounds ? value : { version: crypto.randomUUID(), rounds };
}

// File URLs have browser-specific storage semantics. Keep portable reviews in one tab only.
export function temporaryLedger() {
  const records = new Map();
  return async (report, expected, action) => {
    const key = JSON.stringify(scope(report));
    const value = update(records.get(key) ?? { version: null, rounds: [] }, report, expected, action);
    if (value.version) records.set(key, value);
    else records.delete(key);
    return value;
  };
}

// A read and an optional compare-and-write share one transaction even across tabs.
// The key is scoped to this browser origin. We never store the source report or artifact.
export async function ledger(report, expected, action) {
  const key = scope(report);
  const db = await connect();
  try {
    return await new Promise((ok, fail) => {
      const tx = db.transaction('tickets', action ? 'readwrite' : 'readonly');
      const store = tx.objectStore('tickets');
      const read = store.get(key);
      let value;
      tx.oncomplete = () => ok(value);
      tx.onabort = () => fail(new Error('storage'));
      read.onsuccess = () => {
        try {
          const current = read.result ?? { version: null, rounds: [] };
          value = update(current, report, expected, action);
          if (value === current) return;
          if (value.version) store.put(value, key);
          else store.delete(key);
        } catch (error) {
          fail(error);
          tx.abort();
        }
      };
    });
  } finally {
    db.close();
  }
}
