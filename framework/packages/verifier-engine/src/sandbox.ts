import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";

const gitExec = promisify(execFile);

export interface CandidateSource {
  baseRevision: string;
  patch: string;
}

export interface SandboxWorkspace {
  runId: string;
  cwd: string;
  baseRevision?: string;
  baselineTree?: string;
  treeForPatch?(patch: string): Promise<string>;
  isGitWorktree: boolean;
  getUnifiedDiff(cumulative?: boolean): Promise<string>;
  cleanup(): Promise<void>;
}

/** Resolve the enclosing repo also for monorepo targets. Never run a live driver in the user's checkout. */
export async function createIsolatedSandbox(
  repoRoot: string,
  runId: string,
  worktreesRoot = resolve(homedir(), ".codex", "worktrees"),
  parent?: CandidateSource,
): Promise<SandboxWorkspace> {
  const git = async (cwd: string, ...args: string[]) =>
    (await gitExec("git", args, { cwd, maxBuffer: 32 * 1024 * 1024 })).stdout;
  const project = resolve(repoRoot);
  const root = (await git(project, "rev-parse", "--show-toplevel")).trim();
  const prefix = (await git(project, "rev-parse", "--show-prefix")).trim();
  const baseRevision = parent?.baseRevision ?? (await git(root, "rev-parse", "HEAD")).trim();
  if (!/^[a-f0-9]{40,64}$/.test(baseRevision)) throw new Error("Invalid candidate base revision");
  await mkdir(worktreesRoot, { recursive: true });
  const dir = await mkdtemp(join(worktreesRoot, "aos-"));
  const checkout = join(dir, basename(root));
  const cwd = join(checkout, prefix);
  let created = false;
  const cleanup = async () => {
    if (created) await git(root, "worktree", "remove", "--force", checkout);
    await rm(dir, { recursive: true, force: true });
  };
  try {
    await git(root, "worktree", "add", "--detach", checkout, baseRevision);
    created = true;
    if (parent?.patch) {
      const file = join(dir, "parent.patch");
      await writeFile(file, parent.patch, { mode: 0o600 });
      await git(checkout, "apply", "--index", ...(prefix ? ["--directory=" + prefix] : []), file);
    }
    const baseline = (await git(checkout, "write-tree")).trim();
    return {
      runId, cwd, baseRevision, baselineTree: baseline, isGitWorktree: true, cleanup,
      async treeForPatch(patch) {
        // Use a private index so freezing a cumulative patch never stages the working copy.
        const env = { ...process.env, GIT_INDEX_FILE: join(dir, "candidate.index") };
        const run = async (...args: string[]) => (await gitExec("git", args, { cwd: checkout, env })).stdout;
        const file = join(dir, "candidate.patch");
        await writeFile(file, patch, { mode: 0o600 });
        await run("read-tree", baseRevision);
        await run("apply", "--cached", ...(prefix ? ["--directory=" + prefix] : []), file);
        return (await run("write-tree")).trim();
      },
      async getUnifiedDiff(cumulative = false) {
        const untracked = (await git(cwd, "ls-files", "-z", "--others", "--exclude-standard"))
          .split("\0").filter((path) => path && !/(^|\/)(\.gradle|build|\.kotlin|node_modules|\.agentic-os|dist)\//.test(path));
        if (untracked.length) await git(cwd, "add", "-N", "--", ...untracked);
        // Both the verification diff and the replay patch are relative to the KMP project.
        return git(cwd, "diff", "--binary", "--relative", "--no-ext-diff", cumulative ? baseRevision : baseline, "--", ".");
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
