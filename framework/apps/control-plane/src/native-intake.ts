import { DeliveryError, nativeCases, sensitiveChange } from "@client-agent-os/durable-engine";
import { digest } from "@client-agent-os/verifier-engine";
import { sourceConstraint } from "@client-agent-os/verifier-engine/native";
import { CharacterSpaces, GroupLabels, groupTitle, collapseTitle, excluded } from "./native-label-rules.js";
import { compileProbes, type Behavior } from "./native-recipes.js";

export type IntakeText = {
  title: string;
  prdMarkdown: string;
  targetModule?: string;
  figmaUrl?: string;
  figmaFrameName?: string;
};
type Owner = "产品" | "研发" | "设计";
type Question = { owner: Owner; detail: string; ref?: string; suggestion?: string };
type Module = Behavior["module"];
type Rule = {
  id: string;
  source: string;
  text: string;
  condition?: string;
  expected?: string;
  examples?: string[];
  covered: boolean;
};
const tags = "reference/character-tags",
  group = "reference/group-tag-labels",
  bio = "reference/detail-bio",
  template = "reference/template-literal";
const pending = /待确认|待定|待补充|尚未明确|另行确定|[?？]|\b(?:TODO|TBD|FIXME)\b/i;
const headings =
  /^(?:背景|现状|需求|验收标准|验收条件|业务规则|核心要求|约束|限制|验收要求|目标|Acceptance Criteria)[：:]$/i;
// A title may also contain obligations. Only treat purely descriptive titles
// as context. All other instructions must be covered by a rule in the body.
const subjects: Record<Module, RegExp> = {
  [group]: groupTitle,
  [tags]:
    /^(?:优化|调整|新增|修复)?(?:Reference)?(?:角色热搜榜|角色)?标签(?:展示|显示|列表)?(?:过滤|隐藏|筛选|去重)?(?:规则|逻辑|优化|调整|修复|需求)?$/i,
  [bio]:
    /^(?:优化|调整|新增|修复)?(?:Reference)?角色(?:详情页?)?简介(?:清理|展示|空白|空值|仅含不可见空白时|只有不可见空白时)?(?:与|及|和)?(?:回退|兜底|清理|容错)?(?:到备用简介)?(?:规则|逻辑|优化|调整|修复|需求)?$/i,
  [template]:
    /^(?:优化|调整|新增|修复)?(?:Reference)?(?:用户和)?(?:角色)?昵称模板(?:变量)?(?:按字面值)?(?:解析|替换|插入|展开)?(?:规则|逻辑|优化|调整|修复|需求)?$/i,
};
// A statement about affected screens describes the existing symptom. It cannot
// supply a fix or excuse unrelated instructions elsewhere in the same PRD.
function templateSymptom(line: string) {
  const match =
    /^(?:(?:角色详情简介|问候语|角色简介)(?:[、和及](?:角色详情简介|问候语|角色简介))*(?:等)?共享的)?(?:角色)?模板替换(?:中|时)[，,]昵称(?:含有?|包含)(.+?)时(?:会)?被当作替换语法$/.exec(
      line
    );
  return (
    !!match &&
    match[1]!.split(/[、，,]/).every((symbol) => ["$&", "$$", "$'", "$\x60", "美元符加反引号或单引号"].includes(symbol))
  );
}

const literalNickname =
  /^(?:用户(?:和|与|、)角色|角色(?:和|与|、)用户)(?:的)?昵称(?:按字面值|按原样|原样|按去(?:掉|除)?(?:两端|首尾)空白后的原样)(?:插入|填入|替换)(?:模板)?(?:[，,]保留特殊符号)?$/;
const templateControls =
  /^(?:变量名大小写不敏感|忽略变量名大小写|空值(?:与|和|及)未知变量原样保留|保留未知变量|多次出现均替换)$/;
const modules: [Module, RegExp][] = [
  [group, /群聊(?:开场|详情|通知|与详情)?.{0,10}标签|groupTagLabels/i],
  [tags, /角色标签|角色热搜榜.{0,8}标签|uniqueCharacterTags/i],
  [bio, /角色简介|角色详情.{0,5}简介|description.{0,16}bio/i],
  [template, /昵称.{0,6}模板|模板.{0,6}昵称|substituteCharacterTemplateVars/i],
];

function clauses(text: string, revision: number) {
  const rules: Rule[] = [];
  for (const { caseId, title } of nativeCases(text, revision)) {
    const parts = title
      .split(/[。；;\n]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    for (const part of parts.length ? parts : [title]) {
      if (headings.test(part)) continue;
      const pair =
        /^(?:当|如果|若|在)(.{1,150}?)(?:时|后)?[，,]\s*(.+)$/.exec(part) ??
        /^(.{1,150}?)(?:时[，,]?|→|=>)\s*(.+)$/.exec(part);
      rules.push({
        id: "R" + (rules.length + 1),
        source: caseId,
        text: part,
        covered: false,
        ...(pair ? { condition: pair[1], expected: pair[2] } : {}),
      });
    }
  }
  return rules;
}

// Recognize a complete statement, never just a keyword in an arbitrary instruction.
function tagList(text: string) {
  const raw =
    /^(?:(?:仅)?(?:在)?(?:(?:角色)?标签展示(?:时|层)?|展示(?:角色)?标签时)[，,]?)?(?:(?:角色)?标签(?:中|展示时)?)?(?:新增)?(隐藏|过滤|不展示|保留)(?:以下)?(?:角色)?(?:标签)?[：:]?\s*(.+)$/.exec(
      text
    );
  if (!raw) return;
  const values = raw[2]!.split(/(?<=[」”"])\s*(?:、|，|,|和|及)\s*(?=[「“"])/);
  const terms = values.map((s) =>
    /^(?:「([\p{L}\p{N}_ -]{1,32})」|“([\p{L}\p{N}_ -]{1,32})”|"([\p{L}\p{N}_ -]{1,32})")$/u
      .exec(s)
      ?.slice(1)
      .find(Boolean)
      ?.trim()
  );
  if (!terms.length || terms.some((t) => !t)) return;
  return { keep: raw[1] === "保留", terms: terms as string[] };
}

export function analyzeIntake(input: IntakeText, revision = 1, identity = "") {
  const title = input.title.trim(),
    prd = input.prdMarkdown.trim();
  if (!title || !prd || title.length > 300 || prd.length > 24000)
    throw new DeliveryError("请填写标题和 PRD，标题最多 300 字，PRD 最多 24000 字", 400);
  const rules = clauses(prd, revision);
  if (rules.length > 200) throw new DeliveryError("规则超过 200 条，请按模块拆分后再分析", 400);
  const questions: Question[] = [];
  const ask = (owner: Owner, detail: string, ref?: string, suggestion?: string) =>
    questions.push({ owner, detail, ...(ref ? { ref } : {}), ...(suggestion ? { suggestion } : {}) });
  const body = title + "\n" + prd;
  const compactTitle = title.replace(/\s+/g, "");
  const describes = (name: Module) =>
    subjects[name].test(compactTitle) ||
    (name === tags && collapseTitle.test(compactTitle)) ||
    (name === template && literalNickname.test(compactTitle));
  // Mentions inside a list of exclusions are not evidence for selecting the module.
  // The original clause still participates in coverage and risk checks below.
  const scope = [
    title,
    ...rules
      .map((r) => r.text.replace(/\s+/g, ""))
      .filter((line) => !templateSymptom(line))
      .map((line) => line.replace(/(?:^|[，,])(?:不改|不修改|不调整|不得改|禁止改).+$/, "")),
  ].join("\n");
  const candidates = modules.filter(([name, re]) => re.test(scope) || describes(name)).map(([name]) => name);
  const module = candidates.length === 1 ? candidates[0] : undefined;
  const requested = input.targetModule?.trim();
  if (!module)
    ask("研发", candidates.length ? "涉及多个模块，请拆分或登记跨页面验收。" : "需要确认目标模块和可执行的独立测试。");
  else if (requested && module !== requested) ask("研发", "原文与所选模块不一致，请核对范围。");
  if (input.figmaUrl || input.figmaFrameName) ask("设计", "设计稿需要独立的视觉验收。");
  if (sensitiveChange(body + "\n" + (requested ?? ""))) ask("研发", "涉及敏感业务，请先评审权限和变更范围。");
  if (pending.test(title)) ask("产品", "标题中有未决问题，请给出最终预期。");
  else if (module && !describes(module) && !rules.some((r) => r.text === title))
    ask("产品", "标题可能含额外约束，请将具体行为写入正文并简化标题。");
  if (!rules.length) ask("产品", "缺少可验收的行为规则。");
  const hidden = new Map<string, string>(),
    kept = new Map<string, string>(),
    codes = new Set<string>();
  const symptomCodes = new Set<string>();
  const spaces = new CharacterSpaces(),
    groupLabels = new GroupLabels();
  let restricted = false;
  let priority = false,
    literal = false,
    once = false,
    matchPolicy = false;
  const bounds = new Map<string, { count: number; id: string }>();
  for (const rule of rules) {
    const raw = rule.text.replace(/^(?:规则|验收标准|验收条件)[：:]\s*/, "");
    const line = raw.replace(/\s+/g, "");
    const cover = (condition: string, expected: string) => Object.assign(rule, { condition, expected, covered: true });
    if (pending.test(raw)) {
      ask("产品", "请补齐该条的明确预期。", rule.id);
      continue;
    }
    // Only compare numeric limits on the same subject and unit.
    const bound = /^(.{0,48}?)(?:最多|上限(?:为|是)?|不超过)(?:展示|显示|保留)?(\d{1,6})(个|条|次|秒|项|字)$/.exec(
      line
    );
    if (bound) {
      const unit = bound[3]!,
        limit = Number(bound[2]);
      const key = bound[1]! + unit,
        prior = bounds.get(key);
      rule.examples = [...new Set([0, Math.max(0, limit - 1), limit, limit + 1])].map((n) => n + unit);
      rule.condition = bound[1] || "执行本条规则";
      rule.expected = "上限为 " + limit + unit;
      if (prior && prior.count !== Number(bound[2]))
        ask("产品", "与 " + prior.id + " 的上限不同，请确认采用哪个数值。", rule.id);
      bounds.set(key, { count: Number(bound[2]), id: rule.id });
    }
    if (module === group) {
      groupLabels.match(line, cover);
    } else if (module === tags) {
      const list = tagList(raw);
      if (list) {
        for (const term of list.terms) (list.keep ? kept : hidden).set(term.toLowerCase(), term);
        cover("展示标签时匹配完整名称", (list.keep ? "保留 " : "隐藏 ") + list.terms.join("、"));
      } else if (
        /^(?:标签)?(?:匹配时?)?[，,]?(?:忽略大小写(?:和|及|、)(?:两端|首尾)空白|(?:忽略大小写|不区分大小写)[，,、并和]*(?:去掉|去除|忽略)(?:两端|首尾)空白|(?:去掉|去除|忽略)(?:两端|首尾)空白[，,、并和]*(?:忽略大小写|不区分大小写))$/.test(
          line
        )
      ) {
        matchPolicy = true;
        cover("标签首尾带空白或大小写不同", "使用相同的匹配规则");
      } else if (
        /^(?:保持|保留|沿用)(?:原有)?(?:排序|顺序|服务端顺序)[，,、]去重(?:和|及|、)(?:数量|展示)?上限(?:不变)?$/.test(
          line
        ) ||
        /^(?:不修改|不改变|保留)原(?:始)?数组$/.test(line)
      ) {
        cover("过滤后仍有重复标签", "保持原顺序、去重和上限，原数组不变");
      } else spaces.match(line, cover);
    } else if (module === bio) {
      const trim =
        /^(?:从)?(?:description(?:和|、|与)bio|两个字段)(?:的)?(?:首尾|两端)(?:去除|移除|过滤|去掉)(?:混合)?空白(?:和|及|、)((?:U\+(?:200B|2060))(?:[、,，和及]U\+(?:200B|2060))*)$/i.exec(
          line
        );
      const combined =
        /^(?:选择简介时)?(?:去掉|去除|移除)(?:两个字段|description和bio)(?:首尾|两端)(?:混合的)?空白(?:和|及)((?:U\+(?:200B|2060))(?:[、,，和及]U\+(?:200B|2060))*)[，,]先取有效description[，,]再用有效bio[，,](?:均|都)为空时返回空(?:串|字符串)$/i.exec(
          line
        );
      const symptom =
        /^(?:角色详情中[，,])?description(?:仅含|只有)(?:零宽空格)?U\+(200B|2060)(?:和空白)?时会遮住(?:可见的)?bio$/i.exec(
          line
        );
      if (symptom) {
        symptomCodes.add(symptom[1]!.toUpperCase());
        cover("现状 · 不可见主简介遮挡备用内容", "用原版断言复现");
      } else if (combined) {
        for (const code of combined[1]!.toUpperCase().matchAll(/U\+(\w{4})/g)) codes.add(code[1]!);
        priority = true;
        cover("主简介和备用内容包含不可见字符", "清理后按 description、bio、空串的顺序取值");
      } else if (/^(?:只|仅)(?:修改|调整)角色详情客户端的(?:网络|接口)(?:与|和)预加载数据映射$/.test(line)) {
        restricted = true;
        cover("接口响应和预加载内容相同", "核对两种映射产生的简介");
      } else if (excluded(line, /^(?:通用DTO工具|名称|角色名称|其他字段|其它字段|缓存策略|缓存逻辑|页面逻辑|页面)$/i)) {
        restricted = true;
        cover("检查源码差异", "仅放行两个简介字段的取值表达式和纯文本辅助函数，其他逻辑保持原样");
      } else if (trim) {
        for (const code of trim[1]!.toUpperCase().matchAll(/U\+(\w{4})/g)) codes.add(code[1]!);
        cover("简介首尾含指定不可见字符", "清理两端并保留内部字符");
      } else if (
        /^description(?:为)?空时(?:回退到|使用|取|采用)bio[，,](?:两者|都|均|二者)(?:都|均)?为空时返回空(?:串|字符串)$/i.test(
          line
        )
      ) {
        priority = true;
        cover("主简介清理后为空", "优先使用 bio，两者均为空时返回空串");
      } else if (
        line.startsWith("保留内部") &&
        line
          .slice(4)
          .split(/[和、及]/)
          .every((s) => /^(?:字符|空白|零宽空格|换行|模板|emoji(?:序列)?|表情)$/i.test(s))
      ) {
        cover("简介正文含不可见字符和表情", "原样保留正文");
      }
    } else if (module === template) {
      if (templateSymptom(line)) {
        cover("现状 · 昵称内的符号被解释为替换语法", "用原版断言复现");
      } else if (/^(?:(?:仅|只)(?:在|修改)(?:角色)?模板变量(?:公共)?工具(?:中修复)?|不(?:改|修改)调用方)$/.test(line)) {
        cover("检查源码差异和调用方", "限定模板工具单文件，调用方只运行测试");
      } else if (literalNickname.test(line)) {
        literal = true;
        cover("昵称含替换语法字符", "昵称按字面值显示");
      } else if (
        /^(?:只|仅)展开原(?:始)?(?:模板|文本)(?:的变量)?一次(?:[，,]不(?:再次?|递归)(?:展开|替换)昵称中的变量)?$/.test(
          line
        )
      ) {
        once = true;
        cover("昵称自身含模板占位符", "只解析原文一次");
      } else if (
        line
          .replace(/^保持/, "")
          .split(/[、，,]/)
          .every((term) => templateControls.test(term))
      ) {
        cover("变量重复、为空、未知或使用大写", "逐次替换已知变量，忽略大小写，空值和未知变量保留");
      }
    }
    if (!rule.covered && !rule.expected && /^(?:保持|保留|不得|不改|禁止|避免)/.test(line)) {
      rule.condition = "执行本次变更后";
      rule.expected = raw;
    }
  }
  const gaps = rules.filter((r) => !r.covered && !headings.test(r.text) && !pending.test(r.text));
  if (gaps.length) ask("研发", gaps.length + " 条规则缺少可执行验证，请逐条核对。", gaps[0]!.id);
  let behavior: Behavior | undefined;
  if (module === group) {
    groupLabels.missing(ask);
    behavior = { module };
  }
  if (module === tags) {
    const normalize = spaces.collapse || spaces.deduplicate || collapseTitle.test(compactTitle);
    if (normalize) {
      if (hidden.size || kept.size) ask("研发", "新增过滤项和空白合并需要组合验证，请单独登记。");
      if (!spaces.collapse)
        ask("产品", "请说明首尾与内部空白的处理方式。", undefined, "去掉首尾空白，把内部连续空白合并为一个空格。");
      if (!spaces.deduplicate)
        ask("产品", "请确认去重与首个拼写的规则。", undefined, "忽略大小写去重，保留首次出现的大小写和服务端顺序。");
      if (spaces.collapse && spaces.deduplicate) behavior = { module, labels: [], keep: [], collapse: true };
    } else {
      if (hidden.size && !matchPolicy)
        ask("产品", "请明确标签匹配是否忽略大小写和首尾空白。", undefined, "匹配忽略大小写，去掉首尾空白。");
      if (!hidden.size && !gaps.length) ask("产品", "请用引号列出需要隐藏的完整标签名。");
    }
    for (const [key, term] of hidden) {
      if (term.toUpperCase().toLowerCase() !== key) ask("研发", "「" + term + "」大小写转换有歧义，请明确匹配规则。");
      if (kept.has(key)) ask("产品", "「" + term + "」同时要求隐藏和保留，请确认。");
      if (/^(?:n?sfw)$/i.test(term)) ask("研发", "「" + term + "」属于既有默认过滤项，请单独确认变更。");
    }
    if ([...kept.keys()].some((key) => /^(?:n?sfw)$/.test(key))) ask("研发", "不能将既有默认过滤项直接改为可见。");
    if (hidden.size + kept.size > 8) ask("研发", "单次最多支持 8 个标签，请拆分。");
    if (hidden.size)
      behavior = { module, labels: [...hidden.values()], keep: [...kept.values()], restricted: spaces.restricted };
  }
  if (module === bio) {
    if ([...symptomCodes].some((code) => !codes.has(code)))
      ask("产品", "现状中提到的不可见字符未列入清理规则，请确认。");
    if (!codes.size) ask("产品", "请明确简介两端要移除的字符，例如 U+200B。");
    if (!priority)
      ask(
        "产品",
        "请明确主简介和备用简介都为空时的结果。",
        undefined,
        "description 为空时使用 bio，均为空时返回空串。"
      );
    if (priority && codes.size) behavior = { module, codepoints: [...codes], restricted };
  }
  if (module === template) {
    if (!literal) ask("产品", "请确认昵称中的特殊字符是否按字面值插入。", undefined, "用户和角色昵称按字面值插入。");
    if (!once)
      ask("产品", "请明确昵称中包含模板变量时是否二次展开。", undefined, "只展开原模板一次，不递归替换昵称中的变量。");
    if (literal && once) behavior = { module };
  }
  // Offer a revision only when every pending decision has a supported, visible answer.
  if (!rules.some((r) => r.covered) || questions.some((q) => !q.suggestion))
    for (const q of questions) delete q.suggestion;
  const checks = behavior && !questions.length ? compileProbes(behavior) : undefined;
  const requirement = digest([input.title, input.prdMarkdown, [prd]]);
  const summary = checks
    ? {
        source: checks.source,
        constraint: sourceConstraint({ ...checks, module }),
        callerSuites: checks.callers.length,
        reference: checks.reference,
        published: checks.expectedBaseline.filter((m) => m.method.startsWith("intake public ")).length,
        independent: checks.expectedBaseline.filter((m) => m.method.startsWith("intake independent ")).length,
        callers: checks.callers.reduce((n, c) => n + c.methods.length, 0),
      }
    : undefined;
  const hash = digest([
    "reference-intake.v1",
    identity,
    revision,
    module,
    requirement,
    requested ?? "",
    input.figmaUrl ?? "",
    input.figmaFrameName ?? "",
    rules,
    questions,
    checks ?? null,
  ]);
  return { view: { revision, hash, module, rules, questions, summary }, requirement, checks };
}
