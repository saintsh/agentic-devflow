import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const sha = data => createHash("sha256").update(data).digest("hex");
const packages = ["apps/cli", "packages/cli-drivers", "packages/core-types",
  "packages/durable-engine", "packages/verifier-engine"];
const required = ["apps/cli/src/requirement-model.ts", "apps/cli/dist/project-change.js",
  "packages/verifier-engine/src/child-count.ts", "packages/verifier-engine/dist/child-count.js",
  "packages/verifier-engine/dist/requirement-delivery.js"];

// Include untracked source and the actual CLI output, even when ignored by Git.
// The lockfile pins declared dependency versions. External providers are out of scope.
export function fingerprint(root) {
  const paths = ["pnpm-lock.yaml", "package.json", "tsconfig.base.json", "pnpm-workspace.yaml"];
  function visit(dir, emitted) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir + "/" + entry.name;
      if (entry.isDirectory()) visit(path, emitted);
      else if (!emitted || /\.[cm]?js$/.test(path)) paths.push(path);
    }
  }
  for (const dir of packages) {
    paths.push(dir + "/package.json", dir + "/tsconfig.json");
    visit(dir + "/src", false);
    visit(dir + "/dist", true);
  }
  for (const path of required) if (!paths.includes(path)) throw Error("Missing template file " + path);
  const files = Object.fromEntries(paths.sort().map(path => {
    const file = join(root, path);
    if (!lstatSync(file).isFile()) throw Error("Unexpected file type " + path);
    return [path, sha(readFileSync(file))];
  }));
  return { digest: sha(JSON.stringify(files)), files };
}

export function checkFreeze(root, expected) {
  const current = fingerprint(root);
  if (current.digest !== expected.digest) throw Error("Frozen template changed");
  return current;
}
