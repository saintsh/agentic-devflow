import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { fingerprint } from './build.js';
import type { Outcome } from './command.js';

export type Finding = { id: string; status: 'passed' | 'failed'; detail: string };
export type Gate = { checks: Finding[]; sha256?: string } | { error: 'command' | 'evidence' | 'artifact' };

export function gateIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32 ||
      new Set(value).size !== value.length ||
      value.some(id => typeof id !== 'string' || !/^(qa|design)\.[a-z][a-z0-9_-]{0,47}$/.test(id))) {
    throw new Error('gate needs 1–32 distinct IDs such as qa.tap or design.title');
  }
  return value;
}

async function resultFile(dir: string) {
  const file = await open(join(dir, 'result.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 65536) throw new Error('Bad gate output');
    return JSON.parse(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
}

// Exit 1 is actionable only when all requested measurements exist and agree with it.
// Never ask a repair agent to fix an unavailable device, incomplete run or mismatched package.
export async function collectGate(ids: string[], dir: string, outcome: Pick<Outcome, 'status' | 'code'>,
    artifact?: string): Promise<Gate> {
  if (!['passed', 'failed'].includes(outcome.status) || ![0, 1].includes(outcome.code ?? -1)) {
    return { error: 'command' };
  }
  let checks: Finding[];
  let sha256: string | undefined;
  try {
    const data = await resultFile(dir);
    if (data?.format !== 'amw.gate.v1' || !Array.isArray(data.checks) || data.checks.length !== ids.length) {
      return { error: 'evidence' };
    }
    checks = ids.map(id => {
      const { status, detail } = data.checks.find((item: unknown) =>
        typeof item === 'object' && item && 'id' in item && item.id === id) ?? {};
      if ((status !== 'passed' && status !== 'failed') || typeof detail !== 'string' ||
          !detail.trim() || detail.length > 240 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(detail)) {
        throw new Error('Invalid measurement');
      }
      return { id, status, detail: detail.trim() };
    });
    if ((outcome.code === 1) !== checks.some(c => c.status === 'failed')) return { error: 'evidence' };
    sha256 = data.sha256;
    if (sha256 !== undefined && (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256))) {
      return { error: 'evidence' };
    }
  } catch {
    return { error: 'evidence' };
  }
  if (artifact) {
    try {
      if (!sha256 || sha256 !== (await fingerprint(artifact)).sha256) return { error: 'artifact' };
    } catch {
      return { error: 'artifact' };
    }
  }
  return { checks, sha256 };
}
