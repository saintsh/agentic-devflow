import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';

export type BuildInput = { ticket: string; platform: string; number: string; artifact: string };
export type Build = Omit<BuildInput, 'artifact'> & {
  id: string; revision: string; dirty: boolean; sha256: string; bytes: number;
};
export type PriorBuild = Build & { startedAt: string };
export const artifactStep = 'AMW · Inspect build artifact';
const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function buildInput(args: {
  ticket?: string; platform?: string; build?: string; artifact?: string;
}): BuildInput | undefined {
  const { ticket, platform, build, artifact } = args;
  if ([ticket, platform, build, artifact].every(v => v === undefined)) return;
  if (!ticket || !build || !platform || !artifact?.trim()) {
    throw new Error('Build review needs --ticket, --platform, --build and --artifact together');
  }
  if (![ticket, build].every(s => identifier.test(s))) {
    throw new Error('Use short ticket and build IDs with letters, numbers, dots, hyphens or underscores');
  }
  if (!['android', 'ios', 'harmonyos', 'web'].includes(platform)) {
    throw new Error('Use --platform android, ios, harmonyos or web');
  }
  return { ticket, platform, number: build, artifact };
}

export function sourceState(cwd: string) {
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024,
  }).trim();
  try {
    const revision = git('rev-parse', '--verify', 'HEAD');
    const dirty = git('status', '--porcelain=v1', '--untracked-files=normal').length > 0;
    return { revision, dirty };
  } catch {
    throw new Error('Build review needs a readable Git checkout with a commit');
  }
}

// Hash an open file, never a path from a received report. Stream large mobile packages.
export async function fingerprint(file: string) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size <= 0n) throw new Error('Expected a non-empty artifact file');
    const digest = createHash('sha256');
    let bytes = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      digest.update(chunk);
      bytes += chunk.length;
    }
    const after = await handle.stat({ bigint: true });
    if (before.size !== BigInt(bytes) || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw new Error('Artifact changed while it was being read');
    }
    return { sha256: digest.digest('hex'), bytes };
  } finally {
    await handle.close();
  }
}

export async function captureBuild(input: BuildInput, cwd: string, start: ReturnType<typeof sourceState>): Promise<Build> {
  const { artifact, ...identity } = input;
  const snapshot = await fingerprint(resolve(cwd, artifact));
  const end = sourceState(cwd);
  if (start.revision !== end.revision) throw new Error('Git revision changed during checks. Rerun on one revision.');
  return { id: randomUUID(), ...identity, ...snapshot, revision: end.revision, dirty: start.dirty || end.dirty };
}

export async function readLocalJson(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Expected a regular JSON file up to 1 MiB');
    try { return JSON.parse(await file.readFile('utf8')); }
    catch { throw new Error('Cannot read the selected JSON file'); }
  } finally {
    await file.close();
  }
}

export function priorBuild(input: PriorBuild): PriorBuild {
  const { ticket, number, platform, id, revision, dirty, bytes, sha256, startedAt } = input ?? {};
  if (![ticket, number].every(v => typeof v === 'string' && identifier.test(v)) ||
      !['android', 'ios', 'harmonyos', 'web'].includes(platform) ||
      typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id) ||
      typeof revision !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision) ||
      typeof dirty !== 'boolean' || !Number.isSafeInteger(bytes) || bytes < 1 ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) ||
      typeof startedAt !== 'string' || !Number.isFinite(Date.parse(startedAt)) ||
      new Date(startedAt).toISOString() !== startedAt) {
    throw new Error('Invalid original build identity');
  }
  return { ticket, number, platform, id, revision, dirty, bytes, sha256, startedAt };
}

export class UnchangedArtifact extends Error {}

export function checkReplacement(previous: PriorBuild, candidate: Build, startedAt: string) {
  if (candidate.ticket !== previous.ticket || candidate.platform !== previous.platform ||
      candidate.id === previous.id || candidate.number === previous.number || startedAt <= previous.startedAt) {
    throw new Error('Expected a newer build of the same ticket and platform with a fresh number');
  }
  if (candidate.sha256 === previous.sha256) throw new UnchangedArtifact('The artifact is identical to the returned build');
}

export async function verifyArtifact(reportFile: string, artifact: string) {
  const report = await readLocalJson(reportFile);
  const build = report?.build;
  const entries = report?.entries;
  const last = Array.isArray(entries) ? entries.at(-1) : undefined;
  if (report?.status !== 'passed' || last?.kind !== 'check' || last?.name !== artifactStep ||
      last.status !== 'passed' || last.code !== 0 || entries.at(-2)?.kind !== 'check' ||
      entries.at(-2).status !== 'passed' || !build || typeof build.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(build.sha256) || !Number.isSafeInteger(build.bytes) || build.bytes < 1) {
    throw new Error('Expected a passing AMW report with an artifact fingerprint');
  }
  const measured = entries.at(-2).gate;
  if (measured !== undefined && (measured?.sha256 !== build.sha256 || !Array.isArray(measured.checks) ||
      !measured.checks.length || measured.checks.some((c: { status?: string }) => c?.status !== 'passed'))) {
    throw new Error('Inconsistent preflight measurements');
  }
  if (report.retest !== undefined) {
    const { roles, requestSha256 } = report.retest ?? {};
    if (typeof requestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(requestSha256) ||
        !Array.isArray(roles) || !roles.length || roles.length > 2 || new Set(roles).size !== roles.length ||
        roles.some(role => role !== 'qa' && role !== 'design')) throw new Error('Invalid retest metadata');
    const current = priorBuild({ ...build, startedAt: report.startedAt });
    checkReplacement(priorBuild(report.retest?.from), current, current.startedAt);
  }
  const actual = await fingerprint(artifact);
  return actual.sha256 === build.sha256 && actual.bytes === build.bytes;
}
