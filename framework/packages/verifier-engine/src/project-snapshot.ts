import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { ProjectReplayProfile } from "@client-agent-os/core-types";
import { digest, sha256 } from "./manifest.js";

export function git(repo: string, ...args: string[]) {
  return execFileSync("git", ["--no-replace-objects", ...args], {
    cwd: repo, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_OPTIONAL_LOCKS: "0", GIT_LITERAL_PATHSPECS: "1" },
  });
}

export function regularFile(repo: string, file: string, limit: number) {
  const path = join(repo, file);
  const stat = lstatSync(path);
  if (realpathSync(path) !== path || !stat.isFile() || !stat.size || stat.size > limit)
    throw Error("工程输入不是普通文件或超出大小限制");
  return readFileSync(path);
}

function localOutput(app: string, p: ProjectReplayProfile) {
  const path = p.android.outputMetadata;
  if (!path) return "missing" as const;
  try {
    const { applicationId } = JSON.parse(regularFile(app, path, 64 * 1024).toString());
    if (!applicationId) return "unreadable" as const;
    // Even a matching ID in old local metadata never establishes build provenance.
    return applicationId === p.android.appId ? "id-only" as const : "id-mismatch" as const;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" as const : "unreadable" as const;
  }
}

export function projectSnapshot(repo: string, p: ProjectReplayProfile) {
  const ref = (name: string) => git(repo, "rev-parse", "--verify", name).toString().trim();
  if (git(repo, "rev-parse", "--show-toplevel").toString().trim() !== repo) throw Error("必须指定业务工程 Git 根目录");
  const app = join(repo, p.appDir);
  if (realpathSync(app) !== app) throw Error("应用目录不能使用软链接");
  const inputs = new Map<string, string>();
  function checkSnapshot() {
    if (ref("HEAD") !== p.head || git(repo, "status", "--porcelain=v1", "--untracked-files=all").length)
      throw Error("业务工程版本不符或工作区有未提交改动");
    for (const [file, hash] of inputs)
      if (sha256(regularFile(repo, file, 64 * 1024 * 1024)) !== hash) throw Error("运行期间工程输入已变化");
  }
  checkSnapshot();
  git(repo, "merge-base", "--is-ancestor", p.fix, p.head);
  const parent = ref(p.fix + "^");
  const src = join(p.appDir, p.source);
  const before = git(repo, "show", parent + ":" + src);
  function pinned(file: string) {
    const bytes = regularFile(repo, file, 64 * 1024 * 1024);
    const hash = sha256(bytes);
    if (hash !== sha256(git(repo, "show", p.head + ":" + file))) throw Error("工程文件与指定提交不一致");
    inputs.set(file, hash);
    return bytes;
  }
  const read = (file: string) => pinned(join(p.appDir, file));
  const after = read(p.source);
  if (after.equals(before) || !after.equals(git(repo, "show", p.fix + ":" + src)))
    throw Error("修复提交未改变指定文件或当前文件已偏离修复版本");
  const reactNative = JSON.parse(read("package.json").toString()).dependencies?.["react-native"];
  if (typeof reactNative !== "string" || !reactNative) throw Error("未找到 React Native 依赖");
  pinned(p.lockfile);
  for (const file of p.suites) read(file);
  if (!read(p.design.source).toString().includes(p.design.node)) throw Error("源码未引用此设计节点");
  if (!new RegExp("\\b" + p.environment + "\\b").test(read(p.environmentFile).toString()))
    throw Error("未找到目标环境声明");
  function host(platform: "android" | "ios") {
    const spec = p[platform];
    const project = read(spec.project);
    const pattern = platform === "android" ? /^\s*applicationId\s*=?\s*["']([\w.-]+)["']/gm :
      /^\s*PRODUCT_BUNDLE_IDENTIFIER\s*=\s*"?([\w.-]+)"?;/gm;
    if (![...project.toString().matchAll(pattern)].some(m => m[1] === spec.appId))
      throw Error(platform + " 宿主声明与应用 ID 不符");
    return { projectSha256: sha256(project), bundleSha256: sha256(read(spec.bundle)), marker: read(spec.marker).toString().trim() };
  }
  const android = { ...host("android"), localOutput: localOutput(app, p) };
  const ios = host("ios");
  return {
    before, after, checkSnapshot,
    facts: { tree: ref(p.head + "^{tree}"), parent, beforeSha256: sha256(before), afterSha256: sha256(after),
      inputsSha256: digest([...inputs]), reactNative, android, ios },
  };
}
