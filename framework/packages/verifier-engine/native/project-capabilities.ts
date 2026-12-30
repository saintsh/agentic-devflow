import { referenceTarget } from "@client-agent-os/core-types";
import ts from "typescript";
import type { NativeFlow } from "@client-agent-os/core-types";
import { DraftScopeError, sha256 } from "./index.js";
import { checkout } from "./reference-jest.js";

// A host-reviewed catalog. A work order specifies a business rule, never code,
// file paths, method names, source hashes or permission to edit the dependency.
// No project fingerprints ship with the framework. The sentinel is never
// accepted as proof and keeps rule IDs deterministic for offline planning.
const unconfigured = { sourcePin: "0".repeat(64), suitePin: "0".repeat(64) };
const client = {
  path: "services/api/clientUtils.ts",
  suite: "services/api/__tests__/clientUtils.test.ts",
  ...(referenceTarget.shared.client ?? unconfigured),
};
const media = {
  path: "services/api/mediaUrl.ts",
  suite: "services/api/__tests__/mediaUrl.test.ts",
  ...(referenceTarget.shared.media ?? unconfigured),
};
type Case = { input: string; expected: boolean | string; baseline: "pass" | "assertion" };
const keep = (input: string, expected: boolean | string = true): Case => ({ input, expected, baseline: "pass" });
const fix = (input: string, expected: boolean | string = false): Case => ({ input, expected, baseline: "assertion" });
const rules = [
  {
    path: "services/api/feedClient.ts",
    suite: "services/api/__tests__/feedClient.test.ts",
    ...(referenceTarget.shared.numeric ?? unconfigured),
    kind: "numeric",
    version: "reference.numeric-role.v1",
    symbol: "normalizeNumericCharacterId",
    label: "角色数字编号",
    cases: [keep("80571"), keep("9223372036854775801"), fix("008911"), fix("42Rk")],
  },
  {
    path: "services/collection/collectionCatalog.ts",
    suite: "services/collection/__tests__/collectionCatalog.test.ts",
    ...(referenceTarget.shared.command ?? unconfigured),
    kind: "command",
    version: "reference.command.v1",
    symbol: "normalizeHeartbeatCommandKey",
    label: "心动玩法指令",
    cases: [
      keep("voice_capsule", "voice_capsule"),
      keep("memory_trail", "memory_trail"),
      fix("Photo-Booth", "photo_booth"),
      fix("WhAt-IF", "what_if"),
    ],
  },
  {
    ...client,
    kind: "author",
    version: "reference.author.v1",
    symbol: "isGenericCreatorAuthorName",
    label: "识别通用创作者署名",
    cases: [keep("Snow 77"), keep("Creator AB"), fix("rEfErEnCe Creator"), fix("ExAmPle UsEr")],
  },
  {
    ...media,
    kind: "cover",
    version: "reference.cover.v1",
    symbol: "feedCoverThumbnailUrl",
    label: "信息流封面缩略图",
    cases: [
      keep("https://cdn.example/cover.png", "https://cdn.example/cover.png"),
      keep(
        "https://img.example.invalid/a?imageMogr2/thumbnail/76x",
        "https://img.example.invalid/a?imageMogr2/thumbnail/76x"
      ),
      fix("https://img.example.invalid/m46.jpg", "https://img.example.invalid/m46.jpg?imageMogr2/thumbnail/600x"),
      fix("https://img.example.invalid/f?x=a%2Bb", "https://img.example.invalid/f?x=a%2Bb&imageMogr2/thumbnail/600x"),
    ],
  },
  {
    ...media,
    kind: "avatar",
    version: "reference.avatar.v1",
    symbol: "avatarThumbnailUrl",
    label: "列表头像缩略图",
    cases: [
      keep("https://cdn.example/avatar.png", "https://cdn.example/avatar.png"),
      keep(
        "https://img.example.invalid/head?imageMogr2/thumbnail/60x",
        "https://img.example.invalid/head?imageMogr2/thumbnail/60x"
      ),
      fix("https://img.example.invalid/avatar.jpg", "https://img.example.invalid/avatar.jpg?imageMogr2/thumbnail/128x"),
      fix("https://img.example.invalid/u?x=12%2B8", "https://img.example.invalid/u?x=12%2B8&imageMogr2/thumbnail/128x"),
    ],
  },
  {
    path: "services/invites/inviteContext.ts",
    suite: "services/invites/__tests__/inviteContext.test.ts",
    ...(referenceTarget.shared.campaign ?? unconfigured),
    kind: "campaign",
    version: "reference.campaign.v1",
    symbol: "isCampaignId",
    label: "活动编号",
    cases: [keep("37"), keep("1234567890123456789"), fix("78x"), fix("10000000000000000000")],
  },
  {
    ...client,
    kind: "nonzero",
    version: "reference.opaque.v1",
    symbol: "nonZeroOpaqueId",
    label: "不透明标识",
    // This primitive accepts multi-zero and serialized placeholders. The business
    // layer must still exclude those. Do not constrain the order of those checks.
    cases: [keep("00579"), keep("Run-5B:K"), keep("90071992547409931"), keep("nUll-44")],
  },
  {
    ...client,
    kind: "display",
    version: "reference.display.v1",
    symbol: "sanitizeChatDisplayName",
    label: "聊天显示名",
    cases: [
      keep("茶茶 77"),
      keep("River".repeat(9) + "123"),
      fix("A proper name left unchanged"),
      fix("This remains unchanged"),
    ],
  },
  {
    ...media,
    kind: "original",
    version: "reference.original.v1",
    symbol: "fullResolutionMediaUrl",
    label: "全分辨率图片",
    cases: [
      keep("https://cdn.example/z.jpg?sig=4%2F6", "https://cdn.example/z.jpg?sig=4%2F6"),
      keep("https://cdn.example/a?resize=128", "https://cdn.example/a?resize=128"),
      fix("https://cdn.example/b?tk=3&imageMogr2/thumbnail/96x", "https://cdn.example/b?tk=3"),
      fix("https://cdn.example/c?imageMogr2/thumbnail/480x&tk=a%2Bb", "https://cdn.example/c?tk=a%2Bb"),
    ],
  },
] as const;
const catalog = rules.map((rule) => ({ ...rule, digest: sha256(JSON.stringify(rule)) }));
export type ProjectRule = (typeof catalog)[number];
type Ref = NonNullable<NativeFlow["units"][number]["shared"]>;
const conflict = (message: string): never => {
  throw new DraftScopeError([message]);
};
export function forRequirement(kinds: string[]) {
  const matches = catalog.filter((x) => kinds.includes(x.kind));
  if (matches.length !== 1) return conflict("shared-rule");
  return matches[0]!;
}
export function projectRule(ref: Ref) {
  const rule = catalog.find((x) => x.version === ref.version);
  if (!rule || rule.digest !== ref.digest) return conflict("shared-version");
  return rule;
}
export function locateExport(rule: ProjectRule, source: string, suite: string) {
  const tree = ts.createSourceFile(rule.path, source, ts.ScriptTarget.Latest, true);
  const declarations = tree.statements.filter(
    (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === rule.symbol
  );
  if (declarations.length !== 1) return conflict("shared-symbol");
  const decl = declarations[0]!;
  if (
    !decl.body ||
    decl.parameters.length !== 1 ||
    !decl.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ||
    decl.modifiers.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword) ||
    !ts.isIdentifier(decl.parameters[0]!.name)
  )
    return conflict("shared-signature");
  if (rule.sourcePin === unconfigured.sourcePin || sha256(source) !== rule.sourcePin || sha256(suite) !== rule.suitePin) return conflict("shared-drift");
  return decl;
}
// For a joint replay, two reviewed exports can live in one file. Every
// insertion is located against the original bytes, before applying any edit.
export function perturb(source: string, suite: string, rules: ProjectRule[]) {
  if (
    !rules.length ||
    new Set(rules.map((x) => x.symbol)).size !== rules.length ||
    rules.some((r) => r.path !== rules[0]!.path)
  )
    return conflict("shared-mutation");
  const edits = rules.map((rule) => {
    const f = locateExport(rule, source, suite),
      arg = f.parameters[0]!.name.getText();
    const rows = rule.cases.map((c) => {
      // A normalizer may legitimately fall back to the original address on
      // undefined. Use another well-formed output to probe a data dependency.
      const value =
        rule.kind === "author"
          ? String(c.expected)
          : rule.kind === "campaign"
          ? String(!c.expected)
          : typeof c.expected === "string"
          ? JSON.stringify(c.expected + (c.expected.includes("?") ? "&" : "?") + "probe=changed")
          : c.expected === false
          ? arg
          : "undefined";
      return "  if (" + arg + " === " + JSON.stringify(c.input) + ") return " + value + ";";
    });
    return { at: f.body!.getStart() + 1, text: "\n" + rows.join("\n") + "\n" };
  });
  return edits.sort((a, b) => b.at - a.at).reduce((s, e) => s.slice(0, e.at) + e.text + s.slice(e.at), source);
}
export function resolveProject(repo: string, ref: Ref) {
  const rule = projectRule(ref),
    source = checkout(repo, rule.path),
    suite = checkout(repo, rule.suite);
  const mutant = perturb(source, suite, [rule]);
  return {
    path: rule.path,
    test: rule.suite,
    symbol: rule.symbol,
    cases: rule.cases,
    source,
    mutant,
    digest: rule.digest,
    install: false,
    suite,
    rule,
  };
}
export const consistencyMethod = (pin: string, unit: number, index: number) =>
  "consistency " + pin + " " + unit + " " + index;
