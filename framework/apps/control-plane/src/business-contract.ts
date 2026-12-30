import { NativeFlowSchema, type NativeFlow, type MediaApplication } from "@client-agent-os/core-types";
import { DeliveryError } from "@client-agent-os/durable-engine";
import { digest } from "@client-agent-os/verifier-engine";
import {
  imageCases,
  consistencyMethod,
  imageSuite,
  imageSource,
  sharedImage,
  forRequirement,
  isMediaKind,
  mediaCases,
  mediaChecks,
} from "@client-agent-os/verifier-engine/native";
import { preventionPlan, type Prevention } from "./defect-prevention.js";
import type { RegistrationCard } from "./enterprise-client.js";

// Module adapters are trusted code, supplied by the local host. Neither the
// wire API nor a product brief can choose a file, inject Jest or grant a role.
type Value = number | string;
type Scalar = Value | boolean | null;
type Example = { input: Value; expected: Scalar };
type FieldRule =
  | {
      kind:
        | "trim"
        | "lowercase"
        | "dedupe"
        | "nonzero"
        | "positive"
        | "whole"
        | "https"
        | "thumbnail"
        | "display"
        | "avatar" | "campaign" | "original" | "numeric" | "cover" | "command" | "author";
    }
  | { kind: "exclude"; values: [string, string, string]; valueType?: "string" };
export type CheckFamily = FieldRule | { kind: "scenario" };
export type Surface = {
  // Trusted per-entry examples. The wire request describes the intended
  // behaviour, never the fixture inputs, counterexamples or expected answers.
  scenarios?: { seedExpected: Scalar; changes: Example[]; preserves: Example[] };
  service: string;
  label: string;
  // A seed accepted by the current implementation, private to this route.
  seed: Value;
  read: (input: Value) => { setup: string; expression: string };
  // Map a single input through an overlay on the untouched baseline. Reusing
  // the same edit on a valid control must break precisely that observation.
  change: (input: Value) => [string, string];
  preparePeer?: string;
};
export type ProductBrief = {
  id: string;
  goal: string;
  field: string;
  pages: [string, string];
  operation: string;
  preserve: string;
  rule: CheckFamily;
  retain?: CheckFamily[];
};
export type BusinessModule = {
  brief: ProductBrief;
  // Server-produced order. Keep the exact original brief on the requirement,
  // with evidence and technical scope held separately from product text.
  original?: {prdMarkdown:string; criteria:string[]};
  services: [Surface, Surface];
  regression: string;
  prevention?: Prevention;
  shared?: "reference.image.v1" | "discover";
  index?: string;
  // Host-only declaration. Published cards never carry fixture values.
  media?: MediaApplication;
};
export type ChangeSource = { id: string; receipt: string; patch: string; evidence: string; parent: string };
export type CompiledOrder = {
  request: { title: string; prdMarkdown: string; platforms: ["android", "ios"]; targetModule: string };
  base: NativeFlow;
  card: RegistrationCard;
  history?: NonNullable<ReturnType<typeof preventionPlan>>["lineage"];
  source?: ChangeSource;
};

function demand(ok: unknown): asserts ok {
  if (!ok) throw new DeliveryError("业务契约不完整或与受管模块不匹配", 400);
}
const descriptions = {
  scenario: "遵循下列业务约束，保留各自入口的返回格式及未涉及的行为",
  numeric:"沿用曝光上报的角色数字编号校验，去除首尾空白后只接受无前导零的十进制正整数，按原字符串保留全部有效数字，不转为 JS 数值",
  cover:"沿用探索信息流 600x 封面缩略图规则，保留已有缩略图和非目标域名，保留签名参数",
  command:"沿用心动玩法目录的命令规范化规则，裁边、转小写、把每个连字符换成下划线",
  author:"沿用通用创作者署名判断，跳过通用占位名、空值和对应的本地化文案，保留真实署名",
  avatar: "复用已有的列表头像 128x 缩略图规则，按支持的 CDN 和已有参数决定是否追加，保留非目标域名、原有尺寸和签名参数",
  campaign: "只接受 1 至 19 位、无前导零的十进制正整数字符串活动编号，保留原值，不转数字",
  display: "去掉两端空白，忽略空值、多行、超过 48 个字符或夹带翻译器回显的名称，沿用项目原有的聊天显示名规则",
  original: "使用现有全分辨率媒体地址解析，移除缩略图指令，保留其他查询参数及其顺序和编码",
  trim: "仅去掉首尾空白，保留大小写和中间字符",
  lowercase: "比较时忽略英文字母大小写，保留原始展示值",
  dedupe: "按首次出现顺序去重，保留原顺序和大小写",
  nonzero: "全零标识视为缺失，不转换为数字",
  positive: "只接受正的安全整数，跳过无效值",
  whole: "只接受非负安全整数，跳过无效值",
  thumbnail: "只接受解析后具有主机的绝对 HTTPS 图片地址，跳过本地文件、内联数据和明文 HTTP 地址",
  https: "仅允许包含主机的绝对 HTTPS 地址，拒绝本地、相对和不安全地址",
  exclude: "过滤指定的异常值，保留正常值",
};
function examples(rule: FieldRule, seed: Value): { red: Value[]; green: unknown; expected: unknown } {
  const s = String(seed);
  switch (rule.kind) {
    case "numeric":
      return {green:true,red:["0193","12.5","73xy"],expected:false};
    case "author":
      return {green:true,red:["Reference User","ExAmPle Creator","USER"],expected:false};
    case "command":
      return {green:s,red:[s.toUpperCase(),s.replaceAll("_","-"),s.toUpperCase().replaceAll("_","-")],expected:s};
    case "campaign":
      return {green:true,red:["014","2e3","24-b"],expected:false};
    case "cover":
    case "avatar":
      return {green:s,red:["first","second","third"].map(key=>"https://img.example.invalid/"+key+".jpg"),expected:null};
    case "display":
      return { green: true, red: ["Mira\nBlue", "R".repeat(49), "Your text is already in French"], expected: false };
    case "original":
      return {
        green: s,
        red: ["128x", "600x", "900x"].map((size) => s + "?imageMogr2/thumbnail/" + size),
        expected: s,
      };
    case "trim":
      return { green: s, red: [" " + s, s + "  ", "  " + s + "\t"], expected: s };
    case "lowercase":
      return {
        green: true,
        red: [s.toUpperCase(), s[0]!.toUpperCase() + s.slice(1), s.slice(0, -1) + s.at(-1)!.toUpperCase()],
        expected: true,
      };
    case "dedupe":
      return { green: [s], red: [2, 3, 4], expected: [s] };
    case "nonzero":
      return { green: true, red: ["0", "00", "0000"], expected: false };
    case "positive":
    case "whole":
      return { green: true, red: [rule.kind === "positive" ? 0 : -1, 2.5, -7], expected: false };
    case "thumbnail":
      return {
        green: true,
        red: ["file:///cache/avatar.png", "data:image/png;base64,AAAA", "http://cdn.example/a"],
        expected: false,
      };
    case "https":
      return { green: true, red: ["file:///cache/clip", "//cdn.example/a", "http://cdn.example/a"], expected: false };
    case "exclude":
      return { green: true, red: rule.values, expected: false };
  }
}
function routeExamples(rules: CheckFamily[], a: Surface) {
  const data = a.scenarios;
  if (data) {
    demand(rules.length === 1 && rules[0]?.kind === "scenario");
    const { changes, preserves, seedExpected } = data;
    demand(Array.isArray(changes) && changes.length >= 3 && Array.isArray(preserves) && preserves.length >= 1);
    const all = [{ input: a.seed, expected: seedExpected }, ...changes, ...preserves];
    demand(all.length <= 40 && new Set(all.map((v) => JSON.stringify(v?.input))).size === all.length);
    demand(
      all.every((v) => v && (typeof v.input === "string" || Number.isFinite(v.input)) &&
        (v.expected === null || typeof v.expected === "boolean" ||
          typeof v.expected === "string" || Number.isFinite(v.expected)))
    );
    return { green: seedExpected, changes, preserves };
  }
  const sets = rules.map((r) => {
    demand(r.kind !== "scenario");
    return examples(r, a.seed);
  });
  const green = sets[0]!.green;
  demand(sets.every((r) => r.red.length === 3 && JSON.stringify(r.green) === JSON.stringify(green)));
  const changes = sets.flatMap((r) => r.red.map((input) => ({ input, expected: r.expected })));
  demand(new Set([a.seed, ...changes.map((v) => v.input)]).size === 1 + changes.length);
  return { green, changes, preserves: [] };
}

function unit(path: string) {
  demand(/^[a-zA-Z]\w*\/[a-zA-Z]\w*$/.test(path));
  const [group, name] = path.split("/");
  return { source: "services/" + path + ".ts", test: "services/" + group + "/__tests__/" + name + ".test.ts" };
}
const literal = (v: unknown) => JSON.stringify(v);
const question = (method: string, body: string) => "it(" + literal(method) + ",async()=>{\n" + body + "\n});\n";

export function compileOrder(
  module: BusinessModule,
  repo: string,
  snapshot: { head: string; tree: string },
  source?: ChangeSource
): CompiledOrder {
  const { brief: b, services, regression } = module;
  demand(/^[a-z][a-z0-9-]{1,60}$/.test(b.id) && Object.hasOwn(descriptions, b.rule.kind));
  for (const word of [b.goal, b.operation, b.field, b.preserve, ...b.pages]) {
    demand(word && word === word.trim() && word.length <= 720 && !/[\u0000-\u001f]/.test(word));
  }
  if (source)
    demand(
      /^REV-[A-F0-9]{20}$/.test(source.id) &&
        /^REQ-[\w-]+$/.test(source.parent) &&
        [source.patch, source.evidence, source.receipt].every((x) => /^[0-9a-f]{64}$/.test(x))
    );
  const shared = module.shared;
  const rules = [b.rule, ...(b.retain ?? [])];
  demand(services.every((a) => Boolean(a.scenarios) === (b.rule.kind === "scenario")));
  if (b.rule.kind === "scenario") demand(!shared && !module.prevention && rules.length === 1);
  const existing = shared === "discover" ? forRequirement(rules.map((r) => r.kind)) : undefined;
  demand(!module.index || !!existing);
  const mediaKind = existing && isMediaKind(existing.kind) && module.index ? existing.kind : undefined;
  demand(!module.media || (mediaKind && b.rule.kind === mediaKind));
  const application: MediaApplication | undefined = mediaKind
    ? module.media ?? { version: "media-v1", policy: "preserve", strategy: "guard", baseline: ["raw", "raw"] }
    : undefined;
  const media = application && mediaKind ? mediaCases(mediaKind, application) : [];
  const ref = existing ? {
    version: existing.version, digest: existing.digest,
    ...(module.index ? {index:module.index, caller:"caller-v1" as const}: {}),
    ...(application ? {application} : {}),
  } : sharedImage;
  const cases = existing?.cases ?? imageCases.map((c) => ({ ...c, baseline: c.expected ? "pass" : "assertion" }));
  const suite = existing?.suite ?? imageSuite;
  const units = services.map((a) => ({
    ...unit(a.service),
    name: a.label,
    ...(shared ? { shared: ref } : {}),
  }));
  const other = unit(regression);
  demand(!source || rules.length > 1);
  const plan = module.prevention && preventionPlan(module.prevention, rules);
  if (existing)
    demand(
      units.every((u) => u.source !== existing.path) &&
        other.test !== suite &&
        (existing.kind !== "nonzero" || (!!plan && module.prevention?.field === "opaque-id"))
    );
  else if (shared)
    demand(
      shared === sharedImage.version &&
        !!plan &&
        module.prevention?.field === "remote-image" &&
        units.every((u) => u.source !== imageSource) &&
        other.test !== imageSuite
    );
  const criteria = [
    ...rules.map((rule) =>
      rule.kind === "exclude" && rule.valueType === "string"
        ? b.field +
          "若等于以下任一字面字符串，必须排除该项。无效字符串为 " +
          rule.values.map(literal).join("、") +
          "。即使字段是非空字符串也要执行此规则。保留其他符合全部规则的值。"
        : b.field +
          "应" +
          (application?.policy === "public-cdn" && rule.kind === mediaKind
            ? descriptions[rule.kind].replace("保留签名参数","按下述公共资源策略处理签名参数").replace("保留其他查询参数", "除下述公共资源外保留其他查询参数")
            : descriptions[rule.kind]) +
          (rule.kind === "exclude" ? "（" + rule.values.join("、") + "）" : "") +
          "。"
    ),
    ...(application ? [
      "签名地址规则优先。检查原始 URL 的查询键 X-Goog-Signature、X-Goog-Credential、X-Goog-Expires、X-Goog-Algorithm 或 X-Amz-Signature。签名地址须原样传递，包括已有尺寸、路径、参数顺序和编码，不能追加处理参数。普通地址继续执行原规则。",
      ...(application.policy === "public-cdn"
        ? ["例外仅限工程已认可的公共资源上的 Google 签名，按现有公共资源规范化逻辑清理后再处理。其余签名仍须原样保留。"]
        : []),
      application.strategy === "guard"
        ? "请在任何可能改写地址的解析之前保护上述签名输入。普通地址仍需调用既有公共能力。新增测试须验证真实业务输出，覆盖受保护输入和正常处理。"
        : "本需求只允许直接复用已满足全部条件的公共函数。",
    ] : []),
    ...(plan ? [plan.criterion] : []),
    ...(existing
      ? ["两个业务入口须发现并直接复用工程中相同的现有公共函数，保留超出该函数职责的业务限制。"]
      : shared
      ? [
          "两个入口统一使用平台提供的 isReferenceRemoteImage 校验最终地址。仅接受带有效主机的 HTTPS 地址，域名限 ASCII，国际化域名须以 ASCII 编码形式提供。跳过带用户信息、原始非 ASCII 主机、非法端口和畸形地址。保留合法 IPv6、路径和签名查询串。",
        ]
      : []),
    b.preserve,
  ];
  const request = {
    title: (source ? "修订 · " : "") + b.goal,
    targetModule: "reference/" + b.id,
    platforms: ["android", "ios"] as ["android", "ios"],
    prdMarkdown: [
      b.pages.join("与") + "共用" + b.operation + "。",
      ...criteria,
      existing
        ? "仅可修改两个业务入口与对应测试。公共文件只读，不能复制公共实现。"
        : shared
        ? "平台会将固定版本的公共函数及配套测试加入候选。仅修改两个业务入口及相应测试，不自行实现校验，也不修改公共文件。"
        : "仅调整登记范围内的两个业务模块及对应单元测试，保留其他行为。",
      ...(source ? ["来源修订单 " + source.id + "，原需求 " + source.parent + "。关联凭据 " + digest(source)] : []),
    ].join("\n"),
  };
  if (module.original) {
    demand(!source && b.rule.kind === "scenario" && module.original.criteria.length > 0);
    request.prdMarkdown = module.original.prdMarkdown;
    criteria.splice(0, criteria.length, ...module.original.criteria);
  }
  const paths = services.map((a, i) => {
    demand(!!String(a.seed).trim());
    const { green, changes, preserves } = routeExamples(rules, a);
    const first = changes[0]!;
    const assertion = (value: Value, want: unknown) => {
      if ((b.rule.kind === "avatar" || b.rule.kind === "cover") && want === null) want=String(value)+"?imageMogr2/thumbnail/"+(b.rule.kind==="avatar"?"128x":"600x");
      const { setup, expression } = a.read(value);
      return setup + "\nexpect(" + expression + ").toEqual(" + literal(want) + ");";
    };
    const method = "contract " + b.id + " " + i;
    const probe = { method, unit: i, baseline: "assertion", tests: question(method, assertion(first.input, first.expected)) };
    const edit = (input: Value, method: string) => {
      const [before, after] = a.change(input);
      return { unit: i, method, before, after };
    };
    const keep = "keep contract " + b.id + " " + i;
    const peer = services[1 - i]!;
    const requireService = (service: string) =>
      "expect(Object.keys(require(" + literal("../../" + service) + ")).length).toBeGreaterThan(0);";
    if (plan) demand(green === true && !plan.cases.some((v) => v.input === a.seed));
    if (shared)
      demand(
        !cases.some((v) => v.input === a.seed || rules.some((r) => r.kind === "exclude" && r.values.includes(v.input)))
      );
    const checks = [
      { method: keep, body: "await Promise.resolve();\n" + assertion(a.seed, green), baseline: "pass" },
      {
        method: "keep companion " + b.id + " " + i,
        body: (a.preparePeer ?? "") + requireService(peer.service) + (i ? requireService(regression) : ""),
        baseline: "pass",
      },
      ...preserves.map(({ input, expected }, j) => ({
        method: "keep scenario " + b.id + " " + i + " " + j,
        body: assertion(input, expected),
        baseline: "pass",
      })),
      ...changes.slice(1).map(({ input, expected }) => assertion(input, expected))
        .map((body, j) => ({ method: "fix " + b.id + " " + i + " " + j, body, baseline: "assertion" })),
      ...(plan?.cases.map(({ input, expected }, j) => ({
        method: "prevention " + plan.stamp + " " + i + " " + j,
        body: assertion(input, expected),
        baseline: expected ? "pass" : "assertion",
      })) ?? []),
      ...(application && mediaKind ? mediaChecks(mediaKind, application, i).map(({method, input, expected, baseline}) => ({
        method, baseline, body: assertion(input, expected),
      })) : []),
      ...(shared
        ? cases.map(({ input, expected, baseline }, j) => ({
            method: consistencyMethod(ref.digest, i, j),
            body: assertion(input, expected),
            baseline,
          }))
        : []),
    ];
    const suite = {
      suite: units[i]!.test,
      tests: checks.map((r) => question(r.method, r.body)).join(""),
      cases: checks.map(({ method, baseline }) => ({ method, baseline })),
      loads: i ? [other.source] : [],
    };
    return { probe, boundary: edit(first.input, method), fault: edit(a.seed, keep), suite };
  });
  const base = NativeFlowSchema.parse({
    version: "reference.flow.v1",
    mode: "review",
    module: request.targetModule,
    repo,
    ...snapshot,
    requirement: digest([request.title, request.prdMarkdown, [request.prdMarkdown]]),
    pages: b.pages,
    requests: [b.operation],
    units,
    regression: shared ? [other.test, suite] : [other.test],
    published: paths[0]!.suite,
    independent: paths[1]!.suite,
    preflight: "jest-v1",
    calibration: "fixture-v1",
    trust: { version: "async-v1", published: paths[0]!.fault, independent: paths[1]!.fault },
    contract: { version: "host-v2", probes: paths.map((x) => x.probe), boundaries: paths.map((x) => x.boundary) },
  });
  const card = {
    key: digest([request, base, source ?? null]),
    goal: b.goal,
    pages: b.pages,
    field: b.field,
    operation: b.operation,
    criteria,
    title: request.title,
    prdMarkdown: request.prdMarkdown,
    checks: paths.reduce((n, p) => n + p.suite.cases.length + 1, 0),
    source: source?.id,
    ...(application ? {application:{
      policy:application.policy, strategy:application.strategy, checks:2*media.length,
      conflicts:media.filter(c=>c.provider!==c.expected).length,
    }} : {}),
    ...(plan ? { prevention: plan.summary } : {}),
    ...(shared
      ? {
          shared: {
            version: ref.version,
            checks: 2 * cases.length,
            ...(existing ? { label: existing.label, origin: "project" as const } : {}),
          },
        }
      : {}),
  };
  return { request, base, card, ...(plan ? { history: plan.lineage } : {}), ...(source ? { source } : {}) };
}
