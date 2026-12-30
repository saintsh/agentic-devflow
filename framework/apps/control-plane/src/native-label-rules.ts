// These rules describe two distinct pipelines. Group chat compares translated
// text exactly. Character tags compare normalized raw text ignoring case.
export const groupTitle =
  /^(?:优化|调整|修复)?(?:群聊|群组)(?:(?:开场|通知)(?:与|和)详情)?(?:标签(?:展示|文案)?(?:去重|过滤|清理|合并)?|去掉空白和重复标签)(?:规则|逻辑|优化|需求)?$/;
export const collapseTitle =
  /^(?:优化|调整|修复)?(?:角色)?标签(?:展示时?)?(?:合并|折叠|规范化)(?:连续|内部)?空白(?:并去重)?$/;
type Cover = (condition: string, expected: string) => void;
type Ask = (owner: "产品" | "研发", detail: string, ref?: string, suggestion?: string) => void;
const trim =
  /^(?:先)?(?:去|去除|去掉|清理|移除)(?:标签)?(?:两端|首尾)空白(?:，|,|并|并且|后)?(?:过滤|丢弃|忽略|去掉|移除)空标签$/;
const translate = /^(?:再)?(?:沿用|保留|使用)(?:原有|既有)?别名映射(?:和|及|与|、)(?:当前语言)?翻译$/;
const dedup = /^(?:按|根据)翻译后(?:的)?(?:标签的?)?(?:完整文本|完整名称|文本)(?:精确|严格)去重$/;
const order = /^(?:保持|保留|沿用)(?:原有|原始|先后|首次出现的?|服务端)?顺序$/;
const groupRestrictions = /^(?:原数组|原始数组|角色标签|分类|语言资源|翻译资源|筛选|页面|布局)$/;

export function excluded(line: string, allowed: RegExp) {
  return line.split(/[，,]/).every((clause) => {
    const match =
      /^(?:不改变|不改动?|不修改|不调整|不得改动?|不得修改|禁止修改|保持)(.+?)(?:不变)?$/.exec(clause) ??
      /^(.+?)不变$/.exec(clause);
    return (
      !!match &&
      (!clause.startsWith("保持") || clause.endsWith("不变")) &&
      match[1]!.split(/[、或及和与]/).every((word) => allowed.test(word))
    );
  });
}

export class GroupLabels {
  private trimmed = false;
  private translated = false;
  private exact = false;
  private ordered = false;
  match(line: string, cover: Cover) {
    if (
      /^(?:群聊开场|群聊详情|通知详情)(?:[、与和及](?:群聊开场|群聊详情|通知详情))*(?:共用|共享)的标签展示工具会把重复的标签传给界面$/.test(
        line
      )
    ) {
      cover("群聊入口收到重复标签", "分别检查开场、群聊详情和通知详情");
    } else if (
      /^(?:仅|只)(?:调整|修改)群聊标签(?:文案转换|展示工具|展示逻辑)$/.test(line) ||
      excluded(line, groupRestrictions)
    ) {
      cover("检查源码范围和输入", "只改群聊标签转换函数体，输入和其他模块保持原样");
    } else if (
      /^(?:大小写不同的)?(?:自定义标签|未知标签|内部空格)(?:[、和及与](?:自定义标签|内部空格|未知标签))*(?:都|均)?保留$/.test(
        line
      ) ||
      /^(?:区分大小写|保留内部空格|保留未知标签|保留自定义标签)$/.test(line)
    ) {
      cover("标签只有大小写或内部空格不同", "精确比较，保留不同文本和未知标签");
    } else {
      // Require coverage of every subclause before recording any of its effects.
      const parts = line.replace(/(空白)[，,](?=丢弃|忽略|过滤|去掉|移除)/, "$1并").split(/[，,]/);
      if (!parts.every((part) => [trim, translate, dedup, order].some((re) => re.test(part)))) return;
      this.trimmed ||= parts.some((s) => trim.test(s));
      this.translated ||= parts.some((s) => translate.test(s));
      this.exact ||= parts.some((s) => dedup.test(s));
      this.ordered ||= parts.some((s) => order.test(s));
      const expectations = [
        parts.some((s) => trim.test(s)) && "移除首尾空白和空标签",
        parts.some((s) => translate.test(s)) && "沿用别名与当前语言",
        parts.some((s) => dedup.test(s)) && "按翻译后的完整文本精确去重",
        parts.some((s) => order.test(s)) && "保留首次出现顺序",
      ];
      cover("展示群聊标签时", expectations.filter(Boolean).join("，"));
    }
  }
  missing(ask: Ask) {
    if (!this.trimmed) ask("产品", "请明确空白和空标签的处理方式。", undefined, "去掉首尾空白并丢弃空标签。");
    if (!this.translated)
      ask("产品", "请确认是否沿用别名映射和当前语言翻译。", undefined, "沿用原有别名映射和当前语言翻译。");
    if (!this.exact)
      ask("产品", "请明确按原始标签还是翻译后的文本去重。", undefined, "按翻译后标签的完整文本精确去重。");
    if (!this.ordered) ask("产品", "请说明去重后的排序要求。", undefined, "保持先后顺序。");
  }
}

export class CharacterSpaces {
  collapse = false;
  deduplicate = false;
  restricted = false;
  match(line: string, cover: Cover) {
    if (
      /^(?:角色热搜榜|角色详情|聊天室入口)(?:[、和与及](?:角色热搜榜|角色详情|聊天室入口))*展示标签时[，,]名称相同但(?:空格|换行|大小写)(?:[、或和](?:空格|换行|大小写))*不同的标签会重复占位$/.test(
        line
      )
    ) {
      cover("重复标签挤占展示数量", "核对榜单和详情、聊天室共用的展示规则");
    } else if (
      /^(?:每个标签)?(?:先)?(?:去掉|去除|移除)(?:首尾|两端)空白[，,并](?:再)?(?:把|将)?(?:标签)?内部(?:连续)?空白(?:折叠|合并)(?:成|为)一个(?:普通)?空格(?:[，,]包括(?:空格|制表符|换行|不换行空格|全角空格)(?:[、和及](?:空格|制表符|换行|不换行空格|全角空格))*)?$/.test(
        line
      )
    ) {
      this.collapse = true;
      cover("首尾空白、换行、制表符和 Unicode 空格混用", "移除两端空白，把内部连续空白转成一个普通空格");
    } else if (
      /^(?:按(?:整理|清理|合并|折叠)后的?(?:文本|标签))?(?:忽略大小写|不区分大小写)去重[，,]保留首次出现的(?:大小写|拼写)(?:和|及|、)(?:服务端|原有|原始)?顺序$/.test(
        line
      )
    ) {
      this.deduplicate = true;
      cover("清理后标签相同", "忽略大小写去重，保留首次拼写和顺序");
    } else if (/^不同词之间的空格要保留[，,]标点和没有空格的名称不能被误合并$/.test(line)) {
      cover("标点、分词和连写有区别", "保留不同的名称");
    } else if (
      /^(?:继续)?过滤空标签、SFW和NSFW[，,]去重后再按原有上限展示(?:[，,]榜单(?:四|4)个、详情和聊天室默认(?:八|8)个)?$/i.test(
        line
      )
    ) {
      cover("过滤后填满展示位置", "榜单四个，详情和聊天室共用的默认上限为八个");
    } else if (
      /^(?:(?:仅|只)(?:修改|调整)展示阶段的公共规则|保留原始标签、推荐筛选、分类翻译和卡片点击行为[，,]不调整布局)$/.test(
        line
      )
    ) {
      this.restricted = true;
      cover("检查改动范围、翻译和点击", "只改展示去重函数，原始标签和调用方不变");
    }
  }
}
