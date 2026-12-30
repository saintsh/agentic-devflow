import { QueueAction } from "../components/QueueAction";
import { useFormDraft, useReviewNote } from "../lib/inboxDrafts";
import { canAcceptVisual, matchesCanvas, platformName, evidenceLabel } from "../lib/workbench";
import { NativeReviewPage } from "./NativeFeedback";
import { DeliveryStatus, post, useOperation } from "./DeliveryStatus";
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { useConfirm, useToast } from "../components/Feedback";
import type {
  PlatformCheckView,
  RequirementUiIssueView,
  RequirementView,
} from "../types";

interface SlotPixelDiff {
  matched: boolean;
  diffPixels: number;
  totalPixels: number;
  diffRatioPct: number;
  similarityScore: number;
  hasDiffPng?: boolean;
}

interface Props {
  requirements: RequirementView[];
  allUiIssues: RequirementUiIssueView[];
  focusedReqId: string | null;
  onSelect: (reqId: string, issueId?: string) => void;
  focusedIssueId: string | null;
  driverMode: string;
  runLiveGradle: boolean;
  onRefresh: () => Promise<void>;
  advance?: () => void;
}

function Screenshot({ src, label, onResult }: { src: string; label: string; onResult?: (aspectRatio: number) => void }) {
  const [missing, setMissing] = useState(false);
  if (missing) return <div className="shot-placeholder">尚未收到{label}</div>;
  return <img className="review-image" draggable={false} src={src} alt={label}
    onLoad={({ currentTarget }) => onResult?.(currentTarget.naturalWidth / currentTarget.naturalHeight)}
    onError={() => { setMissing(true); onResult?.(0); }} />;
}

type VisualSlot = NonNullable<PlatformCheckView["visuals"]>[number];

function SignedPreviewControls({slots, slot, select}: {
  slots: VisualSlot[]; slot: VisualSlot; select: (id: string) => void;
}) {
  const device = slots.filter(s => s.deviceProfile === slot.deviceProfile);
  const themed = device.filter(s => s.theme === slot.theme);
  const variants = themed.filter(s => s.fontScale === slot.fontScale);
  // Only use slots from this attempt. Prefer the same screen and state when changing device or theme.
  const pick = (choices: VisualSlot[]) => {
    const same = choices.filter(s => s.screen === slot.screen && s.locale === slot.locale && s.stateVariant === slot.stateVariant);
    const best = same.find(s => s.theme === slot.theme && s.fontScale === slot.fontScale) ??
      same.find(s => s.fontScale === slot.fontScale) ?? same[0] ?? choices[0];
    if (best) select(best.slotId);
  };
  return <>
    <label>设备<select className="select" aria-label="走查设备" value={slot.deviceProfile}
      onChange={e => pick(slots.filter(s => s.deviceProfile === e.target.value))}>
      {[...new Set(slots.map(v => v.deviceProfile))].map(name => <option key={name}>{name}</option>)}
    </select></label>
    <label>主题<select className="select" aria-label="画布主题" value={slot.theme}
      onChange={e => pick(device.filter(s => s.theme === e.target.value))}>
      {[...new Set(device.map(v => v.theme))].map(name => <option key={name} value={name}>
        {name === "dark" ? "深色模式" : name === "light" ? "浅色模式" : name}
      </option>)}
    </select></label>
    <label>字体<select className="select" aria-label="字体缩放" value={slot.fontScale}
      onChange={e => pick(themed.filter(s => s.fontScale === Number(e.target.value)))}>
      {[...new Set(themed.map(v => v.fontScale))].map(scale => <option key={scale} value={scale}>{scale}×</option>)}
    </select></label>
    <label className="flow-slot">画板与状态
      <select className="select" aria-label="画板与业务状态" value={slot.slotId} onChange={e => select(e.target.value)}>
        {variants.map(v => <option key={v.slotId} value={v.slotId}>
          {[...new Set([v.slotId,v.screen,v.stateVariant,v.locale])].join(" · ")}
        </option>)}
      </select>
    </label>
  </>;
}

export function VisualWalkthroughView(props: Props) {
  const toast = useToast();
  const [compareMode, setCompareMode] = useState<"swipe" | "side" | "diff" | "matrix" | "triple">("swipe");
  const [zoom,setZoom] = useState(1);
  const [hidePins,setHidePins] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const evidence = useRef<HTMLDetailsElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const drag = useRef<{x:number;y:number;left:number;top:number;moved:boolean} | null>(null);
  const [swipePct, setSwipePct] = useState(50);
  const [activeReqId] = useState(props.focusedReqId ?? props.allUiIssues[0]?.reqId ?? props.requirements[0]?.reqId ?? "");
  const active = props.requirements.find(r => r.reqId === activeReqId);
  const availablePlatforms = (active?.platforms?.length ? active.platforms : ["android", "ios"]) as Array<"android" | "ios" | "harmonyos">;
  const scopedIssues = active?.uiIssues ?? [];
  const selectedIssue = props.focusedIssueId
    ? scopedIssues.find(i => i.issueId === props.focusedIssueId) : scopedIssues.find(i => i.status !== "accepted") ?? scopedIssues[0];
  const canDesign = !active?.member || active.member.role === "designer";
  const canResolve = !active?.member || active.member.role === "rd";
  const [platform, setPlatform] = useState(selectedIssue?.platform ?? availablePlatforms[0] ?? "android");
  const [theme, setTheme] = useState(selectedIssue?.theme ?? "light");
  const [fontScale, setFontScale] = useState(selectedIssue?.fontScale ?? 1.3);
  const [pixelMetrics, setPixelMetrics] = useState<Record<string, SlotPixelDiff>>({});

  useEffect(() => {
    if (!availablePlatforms.includes(platform)) {
      setPlatform(availablePlatforms[0] ?? "android");
    }
  }, [activeReqId, availablePlatforms.join(","), platform]);

  const [rejectFeedback, setRejectFeedback] = useReviewNote(active, selectedIssue?.issueId,
    selectedIssue?.status === "escalated_l2" ? "rd" : "designer");
  const [showRejectBox, setShowRejectBox] = useState(false);
  const { busy, notice, run } = useOperation();

  const candidate = active?.candidate;
  const [selection, setSelection] = useState(selectedIssue?.slotId ?? "");
  const signed = candidate?.origin === "signed-ci";
  const slots = signed ? candidate.checks.find(c => c.platform === platform)?.visuals ?? [] : [];
  const slot = slots.find(v => v.slotId === selection) ?? slots[0];
  const previous = signed && slot ? candidate.comparison?.visuals.find(v => v.slotId === slot.slotId && v.platform === platform)?.previous : undefined;
  const inProgress = active?.cockpit?.tasks.some(t => t.revision === active.revision && ["queued","running","cancelling"].includes(t.status));
  useEffect(() => {
    if (!previous && compareMode === "triple") setCompareMode("side");
  }, [previous, compareMode]);
  useEffect(() => {
    if (!selectedIssue) return;
    setPlatform(selectedIssue.platform);
    setTheme(selectedIssue.theme);
    setFontScale(selectedIssue.fontScale);
    setSelection(selectedIssue.slotId ?? "");
    setShowRejectBox(false);
    setZoom(1);
    setPinHidden(false);
  }, [selectedIssue?.issueId]);
  const canvas = { platform, theme: slot?.theme === "dark" ? "dark" as const : slot ? "light" as const : theme, fontScale: slot?.fontScale ?? fontScale, slotId: slot?.slotId };
  const resetPreview = () => {
    setZoom(1);
    setSwipePct(50);
    viewport.current?.scrollTo(0,0);
  };
  const moveDivider = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.parentElement!.getBoundingClientRect();
    setSwipePct(Math.max(0, Math.min(100, Math.round(100 * (e.clientX - rect.left) / rect.width))));
  };
  const [pin, setPin, savedPin] = useFormDraft(active, "pin", { x: 0, y: 0, note: "", title:"", severity:"P1", canvas });
  const [pinHidden, setPinHidden] = useState(false);
  const draftPin = !pinHidden && savedPin && JSON.stringify(pin.canvas) === JSON.stringify(canvas) ? pin : null;
  const newNote = draftPin?.note ?? "";
  const hasNote = !!(newNote.trim() || draftPin?.title.trim());
  const visiblePins = scopedIssues.filter(i => matchesCanvas(i, canvas, signed));
  const matched = !!selectedIssue && visiblePins.includes(selectedIssue) && compareMode !== "matrix";
  // Pin coordinates are percentages of the actual PNG, including portrait devices.
  const [images, setImages] = useState<Record<string, number>>({});
  const loaded = (hash?: string) => !!hash && !!images[candidate?.attemptId + "/" + hash];
  const ratio = signed && slot?.actualSha256 && images[candidate.attemptId + "/" + slot.actualSha256];
  const frame = ratio ? { aspectRatio: ratio, height: "auto" } : undefined;
  const proofReady = !signed || (loaded(slot?.actualSha256) && loaded(slot?.referenceSha256));
  const canAccept = !inProgress && !!active && matched && proofReady && canAcceptVisual(active, selectedIssue);
  const confirm = useConfirm(JSON.stringify([activeReqId, active?.revision, candidate?.id, candidate?.attemptId,
    selectedIssue?.issueId, selectedIssue?.status, selectedIssue?.iterations, canvas, canAccept, inProgress]));
  const canRestore = selectedIssue && availablePlatforms.includes(selectedIssue.platform) && (!signed ||
    candidate.checks.find(check => check.platform === selectedIssue.platform)?.visuals?.some(v =>
      matchesCanvas(selectedIssue, { ...v, platform: selectedIssue.platform }, true)));

  const choose = (issue: RequirementUiIssueView) => {
    resetPreview();
    setPinHidden(true);
    setHidePins(false);
    setShowRejectBox(false);
    setPlatform(issue.platform);
    setSelection(issue.slotId ?? "");
    setTheme(issue.theme);
    setFontScale(issue.fontScale);
    if (compareMode === "matrix") setCompareMode("swipe");
    if (issue.issueId !== props.focusedIssueId) props.onSelect(activeReqId, issue.issueId);
  };

  const changeCanvas = (target: typeof platform, deviceSlot?: string, targetTheme = theme, scale = fontScale) => {
    const options = signed ? candidate.checks.find(c => c.platform === target)?.visuals ?? [] : [];
    const next = options.find(v => v.slotId === deviceSlot) ?? options[0];
    const nextCanvas = { platform:target, theme:next?.theme ?? targetTheme, fontScale:next?.fontScale ?? scale, slotId:next?.slotId };
    const matches = scopedIssues.filter(i => matchesCanvas(i, nextCanvas, signed));
    const match = matches.find(i => i.status !== "accepted") ?? matches[0];
    if (match && match !== selectedIssue) return choose(match);
    resetPreview();
    setPlatform(target);
    setSelection(next?.slotId ?? "");
    setTheme(targetTheme);
    setFontScale(scale);
  };

  const activeSlotKey = `${platform}-${theme}-${fontScale}`;
  const activeSlotDiff = signed ? undefined : pixelMetrics[activeSlotKey];

  useEffect(() => {
    if (!candidate || candidate.native || signed || candidate.simulated || !activeReqId) {
      setPixelMetrics({});
      return;
    }
    let cancelled = false;
    fetch(`/api/requirements/${activeReqId}/visual/${candidate.id}/metrics`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { slots?: Record<string, SlotPixelDiff> } | null) => {
        if (!cancelled && data?.slots) {
          setPixelMetrics(data.slots);
        }
      })
      .catch(() => {
        if (!cancelled) setPixelMetrics({});
      });
    return () => {
      cancelled = true;
    };
  }, [activeReqId, candidate?.id, candidate?.attemptId, candidate?.simulated]);

  if (!active) return <p className="card">暂无可走查的需求，请到迭代需求中选择当前版本。</p>;
  if (props.focusedIssueId && !selectedIssue) return <div className="card" role="alert">
    标注 {props.focusedIssueId} 已失效或不属于当前需求。
    <button className="wb-link" onClick={() => props.onSelect(activeReqId)}>查看当前标注</button>
  </div>;
  if (active?.native) return <NativeReviewPage focus={props.focusedIssueId} kind="design" req={active} requirements={props.requirements} select={props.onSelect} onRefresh={props.onRefresh}/>;
  const picture = (type: "reference" | "actual" | "diff", target = platform as string) => {
    const label = type === "actual" ? "JVM 诊断图" : type === "diff" ? "像素差异热力图" : "设计基准图";
    if (!candidate) return <div className="shot-placeholder">请先生成候选版本</div>;
    if (candidate.simulated) {
      if (type === "diff") {
        return (
          <div className="shot-placeholder">
            演示模式无真实 PNG；接入独立 CI 验证后自动展示像素级差异热力图
          </div>
        );
      }
      return (
        <div className={"demo-shot " + theme} style={{ fontSize: 14 * fontScale }}>
          <span>演示画布 · {type === "actual" ? target : "设计基准"}</span>
          <strong>{active?.title}</strong>
          <div className={"demo-shot-action " + type}>示例操作</div>
        </div>
      );
    }
    if (signed) {
      const v = candidate.checks.find(c => c.platform === target)?.visuals?.find(v => v.slotId === slot?.slotId);
      if (!candidate.checks.some(c => c.platform === target && c.qaReady))
        return <div className="shot-placeholder">本端构建或冒烟尚未核验</div>;
      if (!v?.actualSha256 || !v.referenceSha256)
        return <div className="shot-placeholder">{v?.reason ?? "该平台无对应状态"}</div>;
      const base = "/api/requirements/" + activeReqId;
      const src = type === "diff" ? base + "/diff/" + candidate.attemptId + "/" + v.referenceSha256 + "/" + v.actualSha256 + ".png"
        : base + "/proof/" + candidate.attemptId + "/" + (type === "actual" ? v.actualSha256 : v.referenceSha256) + ".png";
      const proofKey = candidate.attemptId + "/" + (type === "actual" ? v.actualSha256 : v.referenceSha256);
      return <Screenshot key={src} src={src} label={type === "actual" ? "端侧截图" : label}
        onResult={type === "diff" ? undefined : aspect => setImages(prev => ({ ...prev, [proofKey]: aspect }))} />;
    }
    const src = `/api/requirements/${activeReqId}/visual/${candidate.id}/${target}-${theme}-${fontScale}-${type}.png?run=${candidate.attemptId ?? "legacy"}`;
    return <Screenshot key={src} src={src} label={label}/>;
  };

  const pins = <>
    {!hidePins && visiblePins.map(iss => (
      <button key={iss.issueId} type="button" aria-label={iss.issueId} title={iss.note}
        className={["pin-dot", iss.status === "accepted" && "resolved", selectedIssue === iss && "selected"].filter(Boolean).join(" ")}
        style={{ left: iss.pinX + "%", top: iss.pinY + "%" }}
        onClick={event => { event.stopPropagation(); choose(iss); }}>
        {scopedIssues.indexOf(iss) + 1}
      </button>
    ))}
    {draftPin && <div className="pin-dot selected"
      style={{ left: draftPin.x + "%", top: draftPin.y + "%", background: "var(--primary)" }}>+</div>}
  </>;

  const handleCanvasClick = (e: MouseEvent<HTMLDivElement>) => {
    if (drag.current?.moved || inProgress || !canDesign || !candidate || candidate.legacy || busy) return;
    if (signed && (!loaded(slot?.actualSha256) || !candidate.checks.some(c => c.platform === platform && c.qaReady))) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (compareMode === "swipe" && e.clientX < rect.left + rect.width * swipePct / 100) {
      toast.push({ title:"左侧为设计基准，请在分界线右侧的候选图上标注。" });
      return;
    }
    const x = Math.min(100,Math.max(0,Math.round((e.clientX - rect.left) * 100 / rect.width)));
    const y = Math.min(100,Math.max(0,Math.round((e.clientY - rect.top) * 100 / rect.height)));
    if (savedPin && !draftPin) {
      toast.push({title:"请先处理已有的标注草稿。"});
      return;
    }
    setPin({ ...pin, x, y, canvas, note: newNote });
    if (window.matchMedia("(max-width: 960px)").matches) thread.current?.scrollIntoView({block:"start"});
    setPinHidden(false);
  };

  const settings = { driverMode: props.driverMode, runLiveTier0Gradle: props.runLiveGradle,
    candidateId: candidate?.id, attemptId: candidate?.attemptId, revision: active?.revision };
  const submitNewPin = () => run("submit-pin", async () => {
    if (!draftPin || !newNote.trim() || inProgress || !canDesign || !candidate || candidate.legacy || (signed && !ratio)) return;
    // The workbench UI issue API stores the reviewer's message as a single note.
    const note = "[" + pin.severity + "] " + (pin.title.trim() ? pin.title.trim() + " · " : "") + newNote.trim();
    const data = await post("/" + activeReqId + "/ui-issues", {
      ...settings, platform, slotId: slot?.slotId, theme: canvas.theme, fontScale: canvas.fontScale, pinX: draftPin.x, pinY: draftPin.y, note,
    });
    setPin(undefined);
    await props.onRefresh();
    if (data.issue) {
      props.onSelect(activeReqId, data.issue.issueId);
      toast.push({ title:"已提交标注 " + data.issue.issueId, detail:"可在任务与活动中查看修复进度。", tone:"success" });
    }
    else toast.push({title:"任务已返回，请在任务中心核对处理结果。"});
  });

  const update = (issue: RequirementUiIssueView, action: string, advance = false) => run(action, async () => {
    if (inProgress || !matched || (action === "accept" && !canAccept)) throw Error("请先核对当前标注和验收证据。");
    await post(`/${activeReqId}/ui-issues/${issue.issueId}/${action}`, {
      ...settings, feedback: action === "reject" ? rejectFeedback : "", rdSummary: action === "rd-resolve" ? rejectFeedback : "",
    });
    setRejectFeedback("");
    setShowRejectBox(false);
    await props.onRefresh();
    toast.push({tone:"success", title:issue.issueId + (action === "accept" ? " 已验收" : " 已提交修复"),
      detail:action === "accept" ? active.title : "请核对候选轮次和最新证据。"});
    if (advance) props.advance?.();
  });
  const approve = (issue: RequirementUiIssueView, advance: boolean) => {
    const accept = () => update(issue, "accept", advance);
    if (candidate?.simulated) return void accept();
    confirm.ask({
      title: "确认验收 " + issue.issueId + "？",
      body: <>{platformName(issue.platform)} · {slot?.deviceProfile} · {slot?.slotId}
        <p>{candidate?.id} · {candidate?.attemptId}</p>
        <p>签收仅适用于当前候选和验收轮次。新轮次需要重新核验。</p></>,
      confirmLabel: advance ? "验收并处理下一项" : "确认签收",
      onConfirm: accept,
    });
  };

  return (
    <div className="flow-walk">
      {confirm.element}
      {notice}
      {(busy || inProgress) && <p className="wb-callout" role="status">正在处理当前需求，待结果返回后再核对验收。</p>}
      <div className={props.focusedReqId ? "flow-canvas-heading" : "page-head"}>
        <div>
          <h2>视觉走查</h2>
          <p>
            {active && evidenceLabel(active)} · {signed ? "请核对本轮端侧截图和验收明细。" : candidate?.simulated ? "演示画布不用于正式签收。" : "诊断画布仅供排查。"}
          </p>
        </div>

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          {!props.focusedReqId && <select
            className="select" aria-label="当前走查需求"
            value={activeReqId}
            onChange={e => props.onSelect(e.target.value)}
          >
            {props.requirements.map((r) => (
              <option key={r.reqId} value={r.reqId}>
                {r.reqId} · {r.title}
              </option>
            ))}
          </select>}

        </div>
      </div>

      {selectedIssue && !matched && <div className="wb-callout warning wb-line" role="status">
        {selectedIssue.issueId} 已暂停验收。
        {signed && !selectedIssue.slotId ? "原标注未绑定画板。请核对本轮端侧截图，不能凭相同主题和字号签收。" :
          canRestore ? <button className="btn btn-secondary btn-sm" onClick={() => choose(selectedIssue)}>
            返回 {platformName(selectedIssue.platform)} 标注</button> : "本轮缺少对应平台或画板，请重新核对验收明细。"}
      </div>}
      <div className="review-layout">
        {/* Left: Interactive Visual Diff Canvas */}
        <div className="card flow-studio">
          <div className={"flow-canvas-controls" + (signed ? " signed" : "")}>
            <label>平台
              <select className="select" aria-label="走查平台" value={platform}
                onChange={e => changeCanvas(e.target.value as typeof platform, slot?.slotId)}>
                {availablePlatforms.map(p => <option key={p} value={p}>{platformName(p)}</option>)}
              </select>
            </label>
            {signed ? (slot ? <SignedPreviewControls slots={slots} slot={slot} select={id => changeCanvas(platform,id)}/>
              : <span className="card-desc">本端暂无可用画板</span>) : <><label>主题<select
                className="select"
                aria-label="画布主题" value={theme}
                onChange={e => changeCanvas(platform,undefined,e.target.value as typeof theme)}
              >
                <option value="light">浅色模式</option>
                <option value="dark">深色模式</option>
              </select></label>
              <label>字体<select
                className="select"
                aria-label="字体缩放" value={String(fontScale)}
                onChange={e => changeCanvas(platform,undefined,theme,Number(e.target.value))}
              >
                {fontScale !== 1 && fontScale !== 1.3 && <option value={fontScale}>{fontScale}× 标注字号</option>}
                <option value="1">1.0x 标准字号</option>
                <option value="1.3">1.3x 系统大字体</option>
              </select></label></>}
          </div>
          <div className="flow-zoom">
            <div className="seg-tabs" role="group" aria-label="对比模式">
              {([["diff","热力图"],["swipe","卷帘"],["side","左右对比"],["triple","三方对比"],["matrix",availablePlatforms.length > 1 ? "多端矩阵" : "平台概览"]] as const)
                .filter(([mode]) => mode !== "triple" || previous)
                .map(([mode,label]) => <button className={"seg-btn" + (compareMode === mode ? " active" : "")} key={mode}
                  aria-pressed={compareMode === mode} onClick={() => {setCompareMode(mode); resetPreview();}}>{label}</button>)}
            </div>
            <div className="wb-line">
              <button className="btn btn-sm btn-secondary" aria-label="缩小" disabled={zoom <= 1} onClick={() => setZoom(zoom-.5)}>−</button>
              <button className="wb-link" aria-label="重置画面" onClick={resetPreview}>{zoom*100}%</button>
              <button className="btn btn-sm btn-secondary" aria-label="放大" disabled={zoom >= 2.5} onClick={() => setZoom(zoom+.5)}>＋</button>
            </div>
          </div>
          <div className="flow-canvas-info">
              {slot && <span className="card-desc" role="status">{slot.deviceProfile} · {slot.slotId} · {slot.reason}
                {slot.diffRatioPct != null && " · " + slot.diffRatioPct.toFixed(2) + "%"}</span>}
              {activeSlotDiff && (
                <span className={`badge ${activeSlotDiff.matched ? "badge-green" : "badge-red"}`}>
                  像素差异 {activeSlotDiff.diffRatioPct.toFixed(2)}% · 相似度 {(activeSlotDiff.similarityScore * 100).toFixed(1)}%
                </span>
              )}
            {compareMode !== "matrix" && <button className="wb-link" aria-pressed={!hidePins} onClick={() => setHidePins(v => !v)}>{hidePins ? "显示标注" : "隐藏标注"}</button>}
            <button className="wb-link flow-jump" onClick={() => thread.current?.scrollIntoView({block:"start"})}>查看问题</button>
          </div>
          <div className="flow-viewport" ref={viewport} data-zoom={zoom > 1}
            onPointerDown={e => {
              drag.current = null;
              if (zoom === 1 || e.button !== 0 || (e.target as HTMLElement).closest("input,button")) return;
              drag.current = {x:e.clientX,y:e.clientY,left:e.currentTarget.scrollLeft,top:e.currentTarget.scrollTop,moved:false};
            }}
            onPointerMove={e => {
              const d = drag.current;
              if (!d || !e.buttons || Math.hypot(e.clientX-d.x,e.clientY-d.y) < 5) return;
              d.moved = true;
              e.currentTarget.setPointerCapture(e.pointerId);
              e.currentTarget.scrollTo(d.left + d.x-e.clientX,d.top + d.y-e.clientY);
            }} onPointerCancel={() => { drag.current = null; }}>
          <div className="studio-stage" style={{zoom}}>
            {compareMode === "triple" && previous && <div className="flow-triple">
              <section>设计基准<div className="swipe-frame" style={frame}>{picture("reference")}</div></section>
              <section title={previous.candidateId}>上一轮<div className="swipe-frame" style={frame}>
                <Screenshot key={previous.hash} label="上一轮端侧截图" src={`/api/requirements/${activeReqId}/compare/${previous.candidateId}/${previous.attemptId}/${previous.hash}.png`}/>
              </div></section>
              <section title={candidate?.id}>当前候选<div className="swipe-frame" style={frame} onClick={handleCanvasClick}>{picture("actual")}{pins}</div></section>
            </div>}
            {compareMode === "swipe" && (
              <>
                <div className="swipe-frame" style={frame} onClick={handleCanvasClick}>
                  {/* Bottom Layer: Rendered App */}
                  <div className="swipe-layer">{picture("actual")}</div>
                  {/* Top Clipped Layer: Figma Spec */}
                  <div
                    className="swipe-layer"
                    style={{ clipPath: `inset(0 ${100 - swipePct}% 0 0)` }}
                  >{picture("reference")}</div>
                  {/* Curtain Divider */}
                  <div className="swipe-divider" style={{ left: swipePct+"%" }} aria-hidden="true"
                    onPointerDown={e => {
                      e.stopPropagation();
                      if (e.button !== 0) return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      moveDivider(e);
                    }}
                    onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) moveDivider(e); }}
                    onClick={e => e.stopPropagation()}>
                    <div className="swipe-handle" style={{ top: !hidePins && visiblePins.some(pin =>
                      Math.abs(pin.pinY - 50) <= 14 && Math.abs(pin.pinX - swipePct) <= 10) ? "72%" : "50%" }}>⇄</div>
                  </div>
                  {/* Existing Pins */}
                  {pins}
                </div>

                <div style={{ width: 390, marginTop: 14, display: "flex", alignItems: "center", gap: 10 }}>
                  <span className="badge badge-indigo">设计基准</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={swipePct}
                    onChange={(e) => setSwipePct(Number(e.target.value))}
                    style={{ flex: 1 }}
                    aria-label="卷帘对比滑块" aria-valuetext={"设计基准 " + swipePct + "%，候选 " + (100-swipePct) + "%"}
                  />
                  <span className="badge badge-green">候选 · {platformName(platform)}</span>
                </div>
              </>
            )}

            {compareMode === "side" && (
              <div className="flow-side">
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6, color: "var(--primary)" }}>
                    设计基准
                  </div>
                  <div
                    className="swipe-frame" style={frame}
                  >{picture("reference")}</div>
                </div>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6, color: "var(--green)" }}>
                    {platformName(platform)} 当前候选
                  </div>
                  <div className="swipe-frame" style={frame} onClick={handleCanvasClick}>
                    <div className="swipe-layer">{picture("actual")}</div>
                    {pins}
                  </div>
                </div>
              </div>
            )}

            {compareMode === "diff" && (
              <div className="heatmap-grid">
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6, color: "var(--primary)" }}>
                    设计基准图（Figma Reference）
                  </div>
                  <div className="heatmap-frame" style={frame}>{picture("reference")}</div>
                </div>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6, color: "var(--green)" }}>
                    {platformName(platform)} {signed ? "端侧截图" : "渲染预览"}
                  </div>
                  <div className="heatmap-frame" style={frame} onClick={handleCanvasClick}>
                    <div className="swipe-layer">{picture("actual")}</div>
                    {pins}
                  </div>
                </div>
                <div className="heatmap-card-wide">
                  <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6, color: "var(--red)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>像素差异热力图（洋红高亮 = 偏移区域）</span>
                    {activeSlotDiff && (
                      <span className={`badge ${activeSlotDiff.matched ? "badge-green" : "badge-red"}`}>
                        {activeSlotDiff.diffPixels.toLocaleString()} / {activeSlotDiff.totalPixels.toLocaleString()} px
                      </span>
                    )}
                  </div>
                  <div className="heatmap-frame" style={frame}>{picture("diff")}</div>
                </div>
              </div>
            )}

            {compareMode === "matrix" && (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,148px),1fr))",
                  gap: 10,
                  width: "100%",
                }}
              >
                {(active?.platforms ?? []).map((p) => (
                  <div
                    key={p}
                    style={{
                      background: "var(--surface)",
                      border: "1px solid var(--border)",
                      borderRadius: 12,
                      padding: 10,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                      <strong style={{ fontSize: 12 }}>{p.toUpperCase()}</strong>
                      <span className="badge badge-neutral">{candidate?.checks.find(c => c.platform === p)?.visualPassed ? "通过" : "未通过"}</span>
                    </div>
                    <div style={{ height: 200 }}>{picture("actual", p)}</div>
                    <button className="wb-link" onClick={() => {
                      changeCanvas(p as typeof platform,slot?.slotId);
                      setCompareMode("swipe");
                    }}>查看 {platformName(p)}</button>
                  </div>
                ))}
              </div>
            )}
          </div></div>
          <p className="flow-canvas-guide">{compareMode === "swipe" && "拖动分界线对照设计与候选。"}
            {canDesign && candidate && !candidate.legacy && compareMode !== "matrix"
              ? "点击候选图新增标注，放大后可拖动。" : "画布只读"}</p>
          {active && <details ref={evidence} className="wb-proof">
            <summary>候选与验收证据 · {candidate?.id ?? "待生成"} {candidate?.attemptId}</summary>
            <DeliveryStatus key={candidate?.id ?? active.reqId} req={active} onRefresh={props.onRefresh} />
          </details>}
        </div>

        {/* Right: Figma-Style Comment Thread & Accept/Reject Loop */}
        <div ref={thread} data-focused-item={selectedIssue?.issueId} className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="flow-between">
            <h3 className="card-title">走查问题</h3>
            <span>本端 {scopedIssues.filter(i => i.platform === platform && i.status !== "accepted").length} · 全部 {scopedIssues.filter(i => i.status !== "accepted").length} 待验收</span>
          </div>
          <button className="wb-link flow-jump" onClick={() => viewport.current?.scrollIntoView({block:"center"})}>查看画面</button>
          {!!savedPin && !draftPin && <div className="wb-draft-hint">
            有未提交的标注
            <button type="button" className="wb-link" onClick={() => {
              setPlatform(pin.canvas.platform); setTheme(pin.canvas.theme); setFontScale(pin.canvas.fontScale);
              setSelection(pin.canvas.slotId ?? ""); setCompareMode("swipe"); setPinHidden(false);
            }}>返回草稿</button>
            <button type="button" className="wb-link" onClick={() => setPin(undefined)}>清除草稿</button>
          </div>}
          {rejectFeedback && <div className="wb-draft-hint">意见草稿已保留在当前页签</div>}
          {draftPin ? (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h3 className="card-title" style={{ margin: 0 }}>
                  新增走查标注（位置 {draftPin.x}%, {draftPin.y}%）
                </h3>
                <button className="btn btn-secondary btn-sm" disabled={!!busy} onClick={() => hasNote ? setPinHidden(true) : setPin(undefined)}>
                  {hasNote ? "收起草稿" : "取消"}
                </button>
              </div>
              <label>标注标题<input className="input" value={pin.title} maxLength={100} onChange={e => setPin({...draftPin,title:e.target.value})}/></label>
              <label>严重程度<select className="select" value={pin.severity} onChange={e => setPin({...draftPin,severity:e.target.value})}>
                {["P0","P1","P2"].map(p => <option key={p}>{p}</option>)}</select></label>
              <p className="card-desc">请描述期望与实际表现。标题和严重程度将写入标注说明。</p>
              <textarea
                className="textarea"
                aria-label="走查标注说明" readOnly={!!busy}
                value={newNote}
                onChange={(e) => setPin({ ...draftPin, note: e.target.value })}
              />
              <button className="btn" disabled={!!busy || !canDesign || inProgress || !newNote.trim() || (signed && !ratio)} onClick={() => void submitNewPin()}>
                {busy === "submit-pin" ? "AI 正在自动修改并校验视觉..." : "提交标注并尝试修复"}
              </button>
            </>
          ) : selectedIssue ? (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <div>
                  <span className="badge badge-neutral" style={{ marginRight: 6 }}>
                    {selectedIssue.issueId}
                  </span>
                  <span className="badge badge-purple">
                    {platformName(selectedIssue.platform)} · {selectedIssue.theme === "dark" ? "深色" : "浅色"} · {selectedIssue.fontScale}× {selectedIssue.slotId}
                  </span>
                </div>
                <span
                  className={
                    selectedIssue.status === "accepted"
                      ? "badge badge-green"
                      : selectedIssue.status === "escalated_l2"
                        ? "badge badge-red"
                        : "badge badge-indigo"
                  }
                >
                  {selectedIssue.status === "accepted"
                    ? "已验收通过 ✓"
                    : selectedIssue.status === "ready_for_designer"
                      ? `待复核（第 ${selectedIssue.iterations} 轮）`
                      : selectedIssue.status === "open" ? "等待验证" : "已升级研发 L2"}
                </span>
              </div>
              <p className="flow-issue-note">{selectedIssue.note}</p>
              {/* Conversation Thread */}
              {!!selectedIssue.comments.length && <details className="flow-thread">
                <summary>沟通记录 · {selectedIssue.comments.length}</summary>
                <div className="thread-box">
                {selectedIssue.comments.map((cm) => (
                  <div
                    key={cm.id}
                    className={`comment-bubble ${cm.authorRole === "ai" ? "ai" : ""}`}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4, fontSize: 12 }}>
                      <strong>{cm.authorName}</strong>
                      {cm.metaBadge && <span className="badge badge-indigo">{cm.metaBadge}</span>}
                    </div>
                    <div>{cm.content}</div>
                  </div>
                ))}
                </div>
              </details>}

              {canResolve && selectedIssue.status === "escalated_l2" && (
                <>
                  {selectedIssue.linkedRunId && <code>aos claim {selectedIssue.linkedRunId}</code>}
                  <textarea className="textarea" placeholder="研发排查结论或修复建议" readOnly={!!busy} value={rejectFeedback}
                    onChange={e => setRejectFeedback(e.target.value)} />
                  <button className="btn btn-secondary" disabled={!!busy || !matched || !rejectFeedback.trim()}
                    onClick={() => void update(selectedIssue, "rd-resolve")}>提交研发意见并重试</button>
                </>
              )}
              {canDesign && selectedIssue.status === "ready_for_designer" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button
                      className="btn btn-success"
                      disabled={busy !== null || !!rejectFeedback || !canAccept}
                      onClick={() => approve(selectedIssue, false)}
                    >
                      {busy === "accept" ? "处理中..." : candidate?.simulated ? "确认本项 · 演示" : "确认视觉验收"}
                    </button>
                    {props.advance && canAccept && <QueueAction><button className="btn btn-sm" disabled={!!busy || !!rejectFeedback}
                      onClick={() => approve(selectedIssue, true)}>验收并处理下一项</button></QueueAction>}
                    <button
                      className="btn btn-danger-soft"
                      disabled={busy !== null || !matched}
                      onClick={() => rejectFeedback ? confirm.ask({title:"清除退回意见？", body:"此标注的未提交意见将丢失。", confirmLabel:"清除草稿",tone:"danger",
                        onConfirm:() => { setRejectFeedback(""); setShowRejectBox(false); } }) : setShowRejectBox(v => !v)}
                    >
                      {rejectFeedback ? "清除退回草稿" : showRejectBox ? "取消退回" : "退回并自动修复"}
                    </button>
                  </div>

                  {matched && !canAccept && <span className="card-desc">
                    {proofReady ? "等待本轮签名验证及对应画板通过。" : "等待设计基准与本轮端侧截图加载。"}
                  </span>}
                  {(showRejectBox || !!rejectFeedback) && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
                      <textarea
                        className="textarea"
                        placeholder="输入补充微调要求，例如：圆角已经对了，但卡片内边距再加 4dp..."
                        readOnly={!!busy} value={rejectFeedback}
                        onChange={(e) => setRejectFeedback(e.target.value)}
                      />
                      <button
                        className="btn btn-sm"
                        disabled={busy !== null || !matched || !rejectFeedback.trim()}
                        onClick={() => void update(selectedIssue, "reject")}
                      >
                        {busy === "reject" ? "正在修复并校验…" : "退回并自动修复"}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {selectedIssue.unifiedDiff && (
                <details className="evidence-details">
                  <summary>展开工程证据（研发关注：Token 代码改动 Diff）</summary>
                  <pre className="code-block">
                    {selectedIssue.unifiedDiff.split("\n").map((line, i) => (
                      <span key={i} className={line.startsWith("+") ? "diff-add" : "diff-meta"}>
                        {line}
                      </span>
                    ))}
                  </pre>
                </details>
              )}
            </>
          ) : (
            <div>
              <strong>{candidate ? "本轮暂无走查标注" : "等待候选版本"}</strong>
              <p className="card-desc">
                {candidate && canDesign && !candidate.legacy && compareMode !== "matrix" ?
                  "可在候选图上点击标注。验收状态以当前候选的验证证据为准。" :
                  "请先核对候选和当前平台的验收证据。"}
              </p>
              <button className="wb-link" onClick={() => {
                if (!evidence.current) return;
                evidence.current.open = true;
                evidence.current.scrollIntoView({ block:"start" });
              }}>查看候选与验收证据</button>
            </div>
          )}

          {(scopedIssues.length > 1 || !matched) && !!scopedIssues.length && <div className="flow-issue-picker">
              {scopedIssues.map((iss, idx) => (
                <button
                  key={iss.issueId}
                  className={`nav-item ${selectedIssue?.issueId === iss.issueId ? "active" : ""}`}
                  aria-pressed={matched && selectedIssue === iss}
                  onClick={() => {
                    choose(iss);
                  }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    #{idx + 1} {platformName(iss.platform)} · {iss.issueId} · {selectedIssue !== iss || !matched ? "定位问题" : "当前标注"}
                  </span>
                  <span className={iss.status === "accepted" ? "badge badge-green" : "badge badge-amber"}>
                    {iss.status === "accepted" ? "已通过" : iss.status === "escalated_l2" ? "研发接管" : "待复核"}
                  </span>
                </button>
              ))}
          </div>}
        </div>
      </div>
    </div>
  );
}
