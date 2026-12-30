import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import type { NativeManifest, ReleaseProof, ReleaseWork } from "@client-agent-os/core-types";
import { digest, sha256 } from "@client-agent-os/verifier-engine";
import type { NativeWork, NativeCheck } from "@client-agent-os/verifier-engine/native";
import { probesFor, type Registry } from "./native-registry.js";

export function blob(root: string, hash: string) {
  assert.match(hash, /^[a-f0-9]{64}$/);
  const file = join(root, hash);
  assert.equal(realpathSync(file), file);
  const bytes = readFileSync(file);
  assert.equal(sha256(bytes), hash);
  return bytes;
}
export function candidateInputs(
  objects: string,
  m: NativeManifest
): {
  checked: { visible: NativeCheck; independent: NativeCheck };
  draft: NonNullable<NativeWork["draft"]>;
  rows: string[][];
} {
  const p = m.receipt.proof,
    s = p.ticket.subject;
  const saved = JSON.parse(blob(objects, p.evidence).toString());
  const draft = JSON.parse(blob(objects, s.proposal).toString()) as NonNullable<NativeWork["draft"]>;
  assert.equal(digest(draft), s.proposal);
  assert.deepEqual(saved.ticket, p.ticket);
  assert.deepEqual(saved.first.actual, saved.second.actual);
  assert.equal(saved.first.actual.treeHash, p.treeHash);
  const checked = saved.first.checked as { visible: NativeCheck; independent: NativeCheck };
  assert.equal(digest([checked.visible, checked.independent]), s.checks);
  const rows = saved.first.actual.rows as string[][];
  assert.equal(digest(rows), p.results.methods);
  assert.equal(rows.length, p.results.regression + p.results.tests);
  return { checked, draft, rows };
}
export function unionRows(groups: string[][][]) {
  return [...new Set(groups.flat().map((row) => JSON.stringify(row)))].sort().map((row) => JSON.parse(row) as string[]);
}

export function auditIntegration(
  reg: Registry,
  { ticket, manifests }: ReleaseWork,
  proof: Extract<ReleaseProof, { status: "verified" }>
) {
  const { objects } = reg.config;
  const get = (hash: string) => blob(objects, hash);
  const { actual, checks, combination, scope } = JSON.parse(get(proof.evidence).toString());
  assert.equal(scope, digest(ticket));
  for (const key of ["treeHash", "ios", "android", "fingerprint", "resources", "resourceCount", "methods"] as const)
    assert.deepEqual(actual[key], proof[key]);
  const rows = unionRows(manifests.map((m) => candidateInputs(objects, m).rows));
  assert.deepEqual(unionRows([actual.rows]), rows);
  assert.equal(digest(actual.rows), proof.methods);
  assert.equal(actual.rows.length, proof.tests);
  assert.equal(proof.tests, rows.length);
  assert.equal(proof.suites, new Set(rows.map((r) => r[0])).size);
  const expected = manifests.map((m) => {
    const r = m.receipt.proof.results;
    return {
      manifestHash: m.manifestHash,
      tests: r.regression + r.tests,
      published: r.published,
      independent: r.independent,
      callers: r.callers.length,
    };
  });
  assert.deepEqual(proof.members, expected);
  assert.deepEqual(checks, expected);
  const probes = probesFor(
    reg.config,
    manifests.map((m) => m.receipt.proof.ticket.subject.module)
  );
  assert.deepEqual(
    proof.probes,
    probes.map((p) => ({ id: digest(p), methods: p.methods }))
  );
  assert.deepEqual(combination, proof.probes);
  assert.equal(
    get(ticket.patch).toString(),
    manifests.map((m) => (m.patch.endsWith("\n") ? m.patch : m.patch + "\n")).join("")
  );
  const tree = JSON.parse(get(proof.treeHash).toString());
  const base = JSON.parse(get(ticket.baseline).toString());
  assert.equal(tree.head, ticket.head);
  assert.equal(base.head, ticket.head);
  const paths = (t: typeof tree) =>
    new Map<string, string>(t.changes.map((f: { path: string; sha256: string }) => [f.path, f.sha256]));
  const files = paths(tree),
    target = paths(base);
  for (const m of manifests) {
    const p = m.receipt.proof.files;
    target.set("apps/reference/RN/" + p.source, p.sourceHash);
    target.set("apps/reference/RN/" + p.test, p.testHash);
  }
  for (const platform of ["ios", "android"] as const) {
    const bundle = proof[platform],
      name = platform === "ios" ? "iOS/EmbeddedRN/main.jsbundle" : "Android/app/src/main/assets/index.android.bundle";
    target.set("apps/reference/" + name, bundle.sha256);
    const b = get(bundle.sha256);
    assert.equal(b.length, bundle.size);
    assert.equal(b.subarray(0, 8).toString("hex"), "c61fbc03c103191f");
    const path = "apps/reference/scripts/.rn-" + platform + "-bundle.hash";
    const marker = files.get(path)!;
    assert.equal(get(marker).toString().trim(), proof.fingerprint);
    target.set(path, marker);
  }
  assert.deepEqual(files, target);
  assert.equal(files.size, tree.changes.length);
  for (const hash of new Set(files.values())) get(hash);
}
