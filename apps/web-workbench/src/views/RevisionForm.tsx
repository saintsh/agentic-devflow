import { useFormDraft } from "../lib/inboxDrafts";
import type { RequirementView } from "../types";

const fields = { prdMarkdown: "PRD", figmaUrl: "Figma 链接", figmaFrameName: "设计稿名称或版本" };
type Draft = Record<keyof typeof fields, string>;

export function RevisionForm({
  req,
  suggestion,
  busy,
  save,
}: {
  req: RequirementView;
  suggestion?: string;
  busy: boolean;
  save: (draft: Draft) => void;
}) {
  const [draft, setDraft, saved] = useFormDraft<Draft>(req, "revision", {
    prdMarkdown: suggestion ?? req.prdMarkdown,
    figmaUrl: req.figmaUrl,
    figmaFrameName: req.figmaFrameName,
  });
  const changed = (Object.keys(fields) as (keyof Draft)[]).filter((key) => draft[key].trim() !== req[key]);
  const enabled = !!draft.prdMarkdown.trim() && !!changed.length && !busy;
  return (
    <form
      className="cockpit-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (enabled) save(draft);
      }}
    >
      <label className="cockpit-wide">
        新版 PRD
        <textarea
          className="textarea"
          name="prdMarkdown"
          rows={5}
          required
          autoFocus={!!suggestion}
          value={draft.prdMarkdown}
          onChange={(e) => setDraft({ ...draft, prdMarkdown: e.target.value })}
        />
      </label>
      {(["figmaUrl", "figmaFrameName"] as const).map((key) => (
        <label key={key}>
          {fields[key]}
          <input
            className="input"
            name={key}
            value={draft[key]}
            onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
          />
        </label>
      ))}
      <div className="cockpit-wide dl-revision">
        <strong>
          修订 {req.revision} → {req.revision + 1}
        </strong>
        {!changed.length ? (
          <span>尚未修改内容</span>
        ) : (
          <details>
            <summary>对比变更 · {changed.map((key) => fields[key]).join("、")}</summary>
            {changed.map((key) => (
              <div className="dl-compare" key={key}>
                <div>
                  <b>原版 · {fields[key]}</b>
                  <p>{req[key] || "未填写"}</p>
                </div>
                <div>
                  <b>修订稿 · {fields[key]}</b>
                  <p>{draft[key].trim() || "已移除"}</p>
                </div>
              </div>
            ))}
          </details>
        )}
        {!draft.prdMarkdown.trim() && <p role="alert">请填写新版 PRD。</p>}
        <p>创建新版后，旧任务将停止晋级，原候选和签收仅保留在历史记录中。新版需重新澄清和验收。</p>
      </div>
      {saved && <button type="button" className="wb-link" onClick={() => setDraft(undefined)} disabled={busy}>撤销草稿</button>}
      <button className="btn btn-sm" disabled={!enabled}>
        创建 v{req.revision + 1}
      </button>
    </form>
  );
}
