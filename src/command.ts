import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { closeSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { Step } from './workflow.js';

export type Outcome = {
  status: 'passed' | 'failed' | 'error' | 'timeout' | 'cancelled';
  code: number | null;
  durationMs: number;
  tail: string;
};

// Each check owns a process group so cancellation also reaches nested build tools.
export async function execute(step: Step, cwd: string, dir: string, log: string, input?: string,
    gate?: { dir: string; artifact?: string }): Promise<Outcome> {
  const start = Date.now();
  const [executable, ...args] = step.run;
  const group = process.platform !== 'win32';
  const fd = openSync(join(dir, log), 'wx', 0o600);
  let tail = '';
  function capture(chunk: Buffer) {
    writeSync(fd, chunk);
    tail = (tail + chunk.toString()).slice(-4000);
  }
  try {
    // Some launch failures (e.g. ENOEXEC on macOS) throw before a child exists.
    // Record them as setup errors, just like an asynchronous ENOENT.
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(executable!, args, {
        cwd, detached: group, shell: false, env: {
          ...process.env, AMW_RUN_DIR: dir, AMW_GATE_DIR: gate?.dir, AMW_GATE_ARTIFACT: gate?.artifact,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      const cause = error as NodeJS.ErrnoException;
      const hint = cause.code === 'ENOEXEC' ? ' Check the executable format and installation.' : '';
      capture(Buffer.from(`${cause.message}${hint}\n`));
      return { status: 'error', code: null, durationMs: Date.now() - start, tail };
    }
    let status: Outcome['status'] | undefined;
    let escalation: NodeJS.Timeout | undefined;
    function signal(sig: NodeJS.Signals) {
      if (!child.pid) return;
      try {
        if (group) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e;
      }
    }
    function stop(reason: 'timeout' | 'cancelled') {
      if (status) return;
      status = reason;
      signal('SIGTERM');
      escalation = setTimeout(() => signal('SIGKILL'), 1500);
    }
    const cancel = () => stop('cancelled');
    process.on('SIGINT', cancel);
    process.on('SIGTERM', cancel);
    const timer = setTimeout(() => stop('timeout'), step.timeout * 1000);
    try {
      const code = await new Promise<number | null>((resolve) => {
        child.stdout.on('data', capture);
        child.stderr.on('data', capture);
        child.on('error', error => {
          status = 'error';
          capture(Buffer.from(error.message));
        });
        child.once('close', resolve);
        child.stdin.on('error', () => {}); // A failing CLI can exit before reading its prompt.
        child.stdin.end(input);
      });
      return {
        status: status ?? (code === null ? 'error' : code === 0 ? 'passed' : 'failed'),
        code, durationMs: Date.now() - start, tail,
      };
    } finally {
      clearTimeout(timer);
      clearTimeout(escalation);
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
  } finally {
    closeSync(fd);
  }
}
