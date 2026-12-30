// Local, read-only workbench receipt integration. No endpoint accepts source,
// raw diffs, test programs or untrusted checkout paths.
import { join } from "node:path";
import { mediaComposition } from "./media-composition.js";
import { digest, sha256, freezeRnWorkspace, withRnCheckout } from "@client-agent-os/verifier-engine";
import {
  appendTests,
  callerFixtures,
  checkIntegratedPatch,
  checkout,
  flowPatch,
  methodKey,
  nativeSnapshot,
  perturb,
  physicalJestRows,
  provenReuse,
  replayJest,
  sharedPlan,
  targetRuntime,
  type EvidenceRow,
  type ProjectRule,
} from "@client-agent-os/verifier-engine/native";
import { readBoundCandidate } from "./target-acceptance.js";
import { compareMethods, readFlow } from "./native-flow.js";

export type Member = { directory: string; receipt: string };
type Capability = {
  path: string;
  test: string;
  symbol: string;
  version: string;
  digest: string;
  source: string;
  suite: string;
  install: boolean;
};
type Candidate = { module: string; receipt: string; patch: string; capability: Capability; pair: [string, string][] };
function requireMatch(value: unknown, reason: string): asserts value {
  if (!value) throw Error("integration-" + reason);
}

// Decide conflicts before applying any member. Two exports may legitimately
// share a module, but they must agree on its entire reviewed source and tests.
export function mergeShared(entries: Candidate[]) {
  requireMatch(entries.length >= 2 && entries.length <= 6, "count");
  for (const key of ["module", "receipt"] as const)
    requireMatch(new Set(entries.map((e) => e[key])).size === entries.length, "duplicate-member");
  const functions = new Map<string, Capability>(),
    modules = new Map<string, Capability>();
  const common = new Set<string>(),
    paths = new Set<string>(),
    pair: [string, string][] = [];
  for (const { capability: c } of entries) {
    const id = c.path + "#" + c.symbol;
    const old = functions.get(id),
      owner = modules.get(c.path);
    if (old) {
      requireMatch(c.version === old.version, "version-conflict");
      requireMatch(c.digest === old.digest, "contract-drift");
    }
    if (owner) {
      requireMatch(owner.install === c.install, "provider-conflict");
      requireMatch(owner.source === c.source, "implementation-conflict");
      requireMatch(owner.test === c.test && owner.suite === c.suite, "suite-conflict");
    } else {
      for (const file of [c.path, c.test]) {
        requireMatch(!common.has(file.toLowerCase()), "overlapping-provider");
        common.add(file.toLowerCase());
      }
    }
    functions.set(id, c);
    modules.set(c.path, c);
  }
  let removed = 0;
  for (const { pair: edits, capability: c } of entries) {
    const business = c.install ? edits.slice(0, -2) : edits;
    requireMatch(business.length === 4, "scope");
    for (const item of business) {
      const k = item[0].toLowerCase();
      requireMatch(!paths.has(k) && !common.has(k), "business-conflict");
      paths.add(k);
      pair.push(item);
    }
    if (c.install) {
      const [src, suite] = edits.slice(-2);
      requireMatch(src?.[0] === c.path && sha256(src[1]) === c.source, "implementation-conflict");
      requireMatch(suite?.[0] === c.test && sha256(suite[1]) === c.suite, "suite-conflict");
      if (paths.has(c.path.toLowerCase())) removed += 2;
      else {
        paths.add(c.path.toLowerCase());
        pair.push(src, suite);
      }
    }
  }
  requireMatch(pair.length <= 24, "scope");
  return { pair, removed, capabilities: [...functions.values()], providers: modules.size };
}

export function verifyComposition(members: Member[], denied: string[]) {
  requireMatch(members.length >= 2 && members.length <= 6, "count");
  const rows = members
    .map((entry) => {
      const p = readFlow(join(entry.directory, "profile.json"));
      const member = readBoundCandidate(entry, p);
      const provider = sharedPlan(p),
        runtime = member.runtime;
      requireMatch(
        provider &&
          member.review &&
          runtime?.status === "pass" &&
          runtime.draft === member.turn.hash &&
          runtime.patch === member.patch &&
          runtime.tests === member.baseline.length + member.added.length &&
          runtime.reuse &&
          provenReuse(p, runtime.reuse),
        "unverified-reuse"
      );
      const { pair } = flowPatch(p, member.turn.proposal);
      const capability: Capability = {
        path: provider.path,
        test: provider.test,
        symbol: provider.symbol,
        version: p.units[0]!.shared!.version,
        digest: provider.digest,
        source: sha256(provider.source),
        suite: sha256(provider.suite),
        install: provider.install,
      };
      return { p, member, provider, capability, pair, module: p.module, receipt: member.receipt, patch: member.patch };
    })
    .sort((a, b) => a.module.localeCompare(b.module));
  const { repo, head, tree } = rows[0]!.p;
  const environment = targetRuntime(repo);
  const snapshot = () => {
    requireMatch(
      digest(nativeSnapshot(repo)) === digest({ head, tree }) && digest(targetRuntime(repo)) === digest(environment),
      "snapshot"
    );
  };
  snapshot();
  requireMatch(
    rows.every(
      (r) =>
        r.p.repo === repo &&
        r.p.head === head &&
        r.p.tree === tree &&
        digest(r.member.runtime.environment) === digest(environment)
    ),
    "incompatible-base"
  );
  const { pair, ...merged } = mergeShared(rows);
  const { diff } = checkIntegratedPatch(repo, pair, pair[0]![0], 200);
  const all = new Map<string, string>(),
    probes = new Map<string, string>(),
    sources = new Map<string, string>(),
    loads = new Set<string>();
  const faults: EvidenceRow[] = [],
    controls = new Map<string, EvidenceRow>(),
    checks: string[] = [];
  const mutations = new Map<string, Map<string, ProjectRule>>();
  const fixtures = new Map<string,string>();
  const files = new Map(pair),
    modified = new Map<string, string>();
  for (const { member: m, p, provider: c } of rows) {
    sources.set(c.path, c.source);
    if (c.rule) {
      const set = mutations.get(c.path) ?? new Map<string, ProjectRule>();
      set.set(c.symbol, c.rule);
      mutations.set(c.path, set);
    } else modified.set(c.path, c.mutant);
    if (c.install) {
      const fixture = checkout(repo, c.test);
      const test = c.suite.slice(fixture.length).trimStart();
      requireMatch(appendTests(fixture, test) === c.suite, "host-test");
      all.set(c.test, test);
    }
    for(const [suite,bytes] of callerFixtures(p,c))fixtures.set(suite,bytes);
    p.units.forEach((u, i) => {
      const test = m.turn.proposal.files[i]!.tests;
      requireMatch(files.get(u.test) === appendTests(fixtures.get(u.test)??checkout(repo, u.test), test), "test-mismatch");
      sources.set(u.source, files.get(u.source)!);
      all.set(u.test, test);
    });
    for (const x of [...m.baseline, ...m.added]) {
      requireMatch(x.kind === "pass", "red-control");
      controls.set(methodKey(x), x);
      if (!all.has(x.suite)) all.set(x.suite, "");
    }
    for (const suite of [p.published, p.independent]) {
      probes.set(suite.suite, suite.tests);
      suite.loads.forEach((path) => loads.add(path));
      checks.push(...suite.cases.map((x) => methodKey({ suite: suite.suite, method: x.method })));
    }
    faults.push(...m.runtime.reuse!.rows);
  }
  for (const [path, rules] of mutations) {
    const group = [...rules.values()];
    requireMatch(!modified.has(path), "mutation-overlap");
    modified.set(path, perturb(sources.get(path)!, checkout(repo, group[0]!.suite), group));
  }
  const expected = [...controls.values()];
  const probeKeys = [
    ...rows.flatMap(({ member }) => member.baseline.filter((x) => probes.has(x.suite)).map(methodKey)),
    ...checks,
  ];
  const replay = replayJest(repo, denied, "jest-read-v7", true);
  let application: ReturnType<typeof mediaComposition>;
  function verify(tests: Map<string, string>, expectedKeys: string[], flip: boolean) {
    const bytes = new Map(sources);
    if (flip) for (const [path, src] of modified) bytes.set(path, src);
    const [first, ...rest] = [...sources.keys()];
    const ctx = replay(
      first!,
      [...tests.keys()],
      tests,
      [...new Set([...rest, ...(tests === probes ? loads : [])])].filter((p) => p !== first), fixtures
    );
    const primary = bytes.get(first!)!;
    bytes.delete(first!);
    const res = ctx.run(primary, bytes);
    requireMatch(
      res.status === "complete" && res.fixture === ctx.fixture && res.implementation === sha256(primary),
      "missing-evidence"
    );
    const keys = res.rows.map(methodKey).sort();
    requireMatch(
      new Set(keys).size === keys.length && digest(keys) === digest(expectedKeys.slice().sort()),
      "test-identity"
    );
    const failed = res.rows.filter((r) => r.kind !== "pass");
    requireMatch(
      digest(failed.map(methodKey).sort()) === digest(flip ? faults.map(methodKey).sort() : []) &&
        failed.every((r) => r.kind === "assertion" && r.via === "structured" && r.matcher === "toEqual"),
      flip ? "reuse-not-observed" : "compatibility"
    );
    if (tests === probes && !flip) {
      application = mediaComposition(rows.map(({p, provider, member}) =>
        ({p, rule:provider.rule, reuse:member.runtime.reuse!})), res.rows);
    }
    return {
      tests: keys.length,
      failures: failed.length,
      fixture: res.fixture,
      proof: digest(res.rows.slice().sort((a, b) => methodKey(a).localeCompare(methodKey(b)))),
    };
  }
  const regression = verify(all, expected.map(methodKey), false);
  const normal = verify(probes, probeKeys, false);
  const reversed = verify(probes, probeKeys, true);
  snapshot();
  const body = {
    version: "reference.integration.v1",
    head,
    tree,
    environment: environment.fingerprint,
    members: rows.map(({ module, receipt, patch }) => ({ module, receipt, patch })),
    ...merged,
    paths: pair.length,
    patch: sha256(diff),
    regression,
    normal,
    reversed,
    ...(application ? {application}:{}),
  };
  const report = { ...body, id: digest(body) };
  return { report, repo, pair, diff, expected, suites: [...all.keys()] };
}

export async function rebuildComposition(members: Member[], objects: string, denied: string[], guard?:()=>void) {
  const { repo, diff, pair, suites, expected, report } = verifyComposition(members, denied);
  const current = () => {
    guard?.();
    requireMatch(
      digest(nativeSnapshot(repo)) === digest({ head: report.head, tree: report.tree }) &&
        targetRuntime(repo).fingerprint === report.environment,
      "snapshot"
    );
    for (const entry of members) {
      const m = readBoundCandidate(entry, readFlow(join(entry.directory, "profile.json")));
      requireMatch(
        m.review && report.members.some((x) => x.receipt === entry.receipt && x.patch === m.patch),
        "stale-member"
      );
    }
  };
  const tree = freezeRnWorkspace(repo, objects, report.head);
  current();
  const built = await withRnCheckout(repo, objects, tree, denied, async (ctx) => {
    requireMatch(targetRuntime(ctx.root).fingerprint === report.environment, "environment");
    return ctx.integrate(
      tree,
      diff,
      pair,
      suites,
      (raw, version, fixtures) => physicalJestRows(raw, version, fixtures, { root: ctx.root, base: repo, expected }),
      (rows) => {
        current();
        compareMethods(rows, expected);
      },
      "overlap"
    );
  });
  current();
  compareMethods(built.rows, expected);
  const { rows, ...artifacts } = built;
  const proof = { integration: report.id, patch: report.patch, baseline: digest(tree), tests: rows.length, artifacts };
  return { report, diff, proof: { ...proof, id: digest(proof) } };
}
