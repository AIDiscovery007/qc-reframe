import { orderedImageIds } from "../../lib/creation-modes.ts";
import RecoveryAction from "./RecoveryAction";
import { showMotionDialog } from "../../lib/motion-dialog";
import ImageFileActions from "./ImageFileActions";
import ImagePreview from "./ImagePreview";
import LoadingPlaceholder from "./LoadingPlaceholder";
import { createPortal } from "react-dom";
import { createContext, Fragment, useContext, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { request } from "../../lib/client";
import { useGeneration } from "../../lib/use-generation";
import type { AspectRatio, Generation, Job, MultiSubject } from "../../lib/types";
import Icon from "./Icon";
import { logo } from "../../lib/brand";
import GenerationSizeFields from "./GenerationSizeFields";
import { generationSizeDescription, inheritedGenerationSize } from "../../lib/generation-size";
import type { EditRequest } from "../../lib/recreate-edit.ts";
import SelectField from "./SelectField";
import GenerationGrid from "./GenerationGrid";
import { generationGroupId, generationGroups, groupProgress, isQueued } from "../../lib/generation-groups.ts";
import { MAX_GENERATION_COUNT } from "../../lib/generation-request.ts";
import RecreateEditDialog, { editDraftFrom, emptyEditDraft, type EditDraft } from "./RecreateEditDialog";

/** Renders the workspace's generation effect; shared UI never imports its engine. */
export const GenerationEffectContext = createContext<((props: { running: boolean; image: string; failed: boolean }) => ReactNode) | null>(null);

export default function GenerationPanel({ modelControl, channelControl, generationModel, pixelSize = false, onAspectRatioChange, onImageSizeChange, targetGeneration, onTargetSelected, job, lang, disabled, disabledReason = "", subjectImage, subjects, onUpdate, actionsTarget, hideActions = false, versionNumber = 1, drawerOpen = true, onRequestState, requestError = "", requestPending = false }: {
  modelControl?: ReactNode; generationModel?: string; pixelSize?: boolean;
  /** The image channel switcher, shown just before the generate button. */
  channelControl?: ReactNode;
  onAspectRatioChange?(ratio?: AspectRatio): void;
  onImageSizeChange?(size?: AspectRatio): void;
  targetGeneration?: string; onTargetSelected?(): void; requestPending?: boolean; requestError?: string; drawerOpen?: boolean; onRequestState?(pending: boolean, error?: string): void;
  hideActions?: boolean; actionsTarget?: HTMLElement | null; versionNumber?: number;
  job: Job; lang: "zh" | "en"; disabled: boolean; disabledReason?: string; subjectImage?: string; subjects?: MultiSubject[]; onUpdate(job: Job, subjectImage?: string, subjects?: MultiSubject[]): void;
}) {
  const renderGenerationEffect = useContext(GenerationEffectContext);
  const [compare, setCompare] = useState(false);
  const [modal, setModal] = useState<Generation>();
  const infoDialog = useRef<HTMLDialogElement>(null);
  // A target names one image (shown alone, even inside a group) or a whole group (shown as its grid).
  const findTarget = (id?: string) => id ? job.generations?.find(item => item.id === id || item.group?.id === id) : undefined;
  const targetCell = (id?: string) => { const target = findTarget(id); return target?.group && target.id === id ? id : ""; };
  const [selected, setSelected] = useState(targetGeneration || "");
  const [cell, setCell] = useState(() => targetCell(targetGeneration));
  const [gridFocus, setGridFocus] = useState("");
  const backButton = useRef<HTMLButtonElement>(null);
  const focusBack = useRef(false);
  const previous = findTarget(targetGeneration) || job.generations?.at(-1) || job.autoGeneration;
  const [size, setSize] = useState(() => inheritedGenerationSize(pixelSize, previous));
  // The count follows the group being viewed, and is 1 when there is none.
  const [count, setCount] = useState(() => previous && "group" in previous && previous.group?.size || 1);
  // 完整复刻可选「文生图」或「原图编辑」；查看某条记录时沿用它的方式，与尺寸一致。
  const editChoice = job.mode === "recreate";
  const [editMode, setEditMode] = useState(() => editChoice && !!previous && "edit" in previous && !!previous.edit);
  const [editDraft, setEditDraft] = useState<EditDraft>();
  const [editOpen, setEditOpen] = useState(false);
  const [editAttempted, setEditAttempted] = useState(false);
  // A newly targeted generation is shown with its own size, count and mode; the initial state already reflects the first one.
  const [appliedTarget, setAppliedTarget] = useState(targetGeneration);
  if (targetGeneration !== appliedTarget) {
    setAppliedTarget(targetGeneration);
    if (targetGeneration) { const target = findTarget(targetGeneration); setSelected(targetGeneration); setCell(targetCell(targetGeneration)); setSize(inheritedGenerationSize(pixelSize, target)); setCount(target?.group?.size || 1); setEditMode(editChoice && !!target?.edit); }
  }
  useEffect(() => { if (targetGeneration) onTargetSelected?.(); }, [targetGeneration, onTargetSelected]);
  const reportSize = useEffectEvent((pixels: boolean, value: AspectRatio | undefined) => {
    if (pixels) onImageSizeChange?.(value);
    else onAspectRatioChange?.(value);
  });
  useEffect(() => { reportSize(pixelSize, size); }, [pixelSize, size]);
  // Copy feedback belongs to the image and status it was given for.
  const [copied, setCopied] = useState("");
  const [copyError, setCopyError] = useState<{ scope: string; message: string }>();
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const copyRevision = useRef(0);
  const generations = job.generations || [];
  const groups = generationGroups(generations);
  const anchor = generations.find(item => item.id === selected || item.group?.id === selected) || generations.at(-1);
  const shownGroup = anchor && groups.find(group => group.id === generationGroupId(anchor));
  const groupNumber = shownGroup ? groups.indexOf(shownGroup) + 1 : 0;
  const grouped = !!shownGroup && shownGroup.size > 1;
  const cellItem = grouped ? shownGroup.items.find(item => item.id === cell) : undefined;
  const grid = grouped && !cellItem;
  const progress = shownGroup && groupProgress(shownGroup.items);
  const generation = grid ? undefined : cellItem || shownGroup?.items[0];
  // Opening an image from the grid moves focus to the way back; a target opened from elsewhere leaves focus alone.
  const cellItemId = cellItem?.id;
  useEffect(() => { if (cellItemId && focusBack.current) { focusBack.current = false; backButton.current?.focus(); } }, [cellItemId]);
  const openCell = (id: string) => { focusBack.current = true; setCell(id); setGridFocus(""); setCompare(false); };
  const backToGrid = () => { setGridFocus(cell); setCell(""); setCompare(false); };
  const controls = useGeneration({ job, lang, disabled, subjectImage, subjects, generation, compare, requestPending, count,
    pixelSize, ...(pixelSize ? { imageSize: size } : { aspectRatio: size }), onUpdate, onRequestState });
  const { asset, original, comparisonError, imageError, running, remaining, recovery, multi, inputsReady, generic, incomplete, editable } = controls;
  const editing = editChoice && editMode;
  const editProfile = editable ? job.result?.editProfile : undefined;
  const busy = controls.busy || requestPending;
  const submitting = controls.submitting || requestPending;
  const error = controls.error || requestError;
  const assetKey = `${job.id}:${generation?.id}`;
  const image = generation?.status === "completed" && asset?.key === assetKey ? asset.image : "";
  const imagePath = asset?.key === assetKey ? asset.path : undefined;
  const copyScope = `${assetKey}:${generation?.status}`;
  const pathCopied = copied === copyScope;
  const copyFailure = copyError?.scope === copyScope ? copyError.message : "";
  useEffect(() => {
    const revision = copyRevision, timer = copyTimer;
    return () => { revision.current++; clearTimeout(timer.current); };
  }, [copyScope]);
  useEffect(() => {
    if (!modal) return;
    const element = infoDialog.current!;
    return showMotionDialog(element);
  }, [modal]);
  const act = async (cancel = false) => {
    if (busy) return;
    if (!cancel && recovery) { setSelected(recovery.id); setCell(recovery.group ? recovery.id : ""); await controls.save(recovery); return; }
    if (cancel ? !running : !controls.canGenerate) return;
    if (!cancel) { setCompare(false); setSelected(""); setCell(""); }
    // Cancelling a group keeps it in view, with what it already made.
    if (await controls.act(cancel) && !(cancel && running?.group)) { setSelected(cancel ? [...generations].reverse().find(item => item.status === "completed")?.id || "" : ""); setCell(""); }
  };
  const generate = () => {
    if (recovery || !editing) { void act(); return; }
    if (busy || !controls.canGenerate || !editProfile) return;
    setEditDraft(draft => draft || editDraftFrom(generation?.edit) || emptyEditDraft());
    setEditAttempted(false); setEditOpen(true);
  };
  const submitEdit = async (edit: EditRequest) => {
    if (busy || !controls.canGenerate || !editProfile) return;
    setEditAttempted(true); setCompare(false); setSelected(""); setCell("");
    if (await controls.act(false, edit)) { setSelected(""); setEditOpen(false); setEditDraft(undefined); }
  };

  const copyPath = async () => {
    setCopyError(undefined);
    if (!imagePath) return;
    const revision = copyRevision.current, scope = copyScope;
    try {
      await navigator.clipboard.writeText(imagePath);
      if (revision !== copyRevision.current) return;
      setCopied(scope);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(""), 1800);
    } catch {
      if (revision === copyRevision.current) setCopyError({ scope, message: "复制失败，可手动复制下方路径。" });
    }
  };

  const modeControl = editChoice ? <SelectField label="生图方式" aria-label="生图方式" title="文生图只发送提示词；原图编辑附原图，只修改你填写的元素" value={editMode ? "edit" : "text"}
    disabled={disabled || busy || !!running || !!recovery} onChange={event => setEditMode(event.target.value === "edit")}>
    <option value="text">文生图</option><option value="edit">原图编辑</option>
  </SelectField> : undefined;
  const countControl = <div className="generation-count-field"><SelectField label="生图数量" aria-label="生图数量" title="每张是一次独立的生图调用，生成一张就显示一张" value={count}
    disabled={disabled || busy || !!running || !!recovery} onChange={event => setCount(Number(event.target.value))}>
    {Array.from({ length: MAX_GENERATION_COUNT }, (_, index) => <option key={index} value={index + 1}>{index + 1} 张</option>)}
  </SelectField></div>;
  const ratioControls = <GenerationSizeFields countControl={countControl} modeControl={modeControl} modelControl={modelControl} generationModel={generationModel} key={`${pixelSize}:${selected}`} pixelSize={pixelSize} value={size} onChange={setSize} label="目标尺寸" disabled={disabled || busy || !!running || !!recovery} />;
  const generateDisabled = busy || (recovery ? !!running : !controls.canGenerate || (editing && !editProfile));
  const generateButton = <button className="primary generate-button" disabled={generateDisabled} aria-busy={busy || !!running}
    title={editing ? "附原图，只按你填写的修改项编辑生成。使用设置中选择的生图渠道。" : `使用${job.mode === "recreate" ? "" : job.mode === "session" ? "参考风格与" : "当前主体图、参考模板与"}${lang === "zh" ? "中文" : "英文"}提示词生成，包含排除项。使用设置中选择的生图渠道。`} onClick={generate}>
    {!running && !busy && <Icon name="image" />}{recovery ? busy ? "正在保存…" : "重试保存" : running ? isQueued(running) ? "排队等待生图…" : "图片生成中…" : busy ? "正在提交…" : editing ? "填写修改并生成" : generations.length ? "再生成图片" : "生成图片"}
  </button>;
  const warning = recovery ? "图片已生成，保存尚未完成。重试保存不会再次生图；服务重启后未落盘的结果可能无法恢复。" : disabledReason || (editing && !editProfile ? "此版本没有可编辑元素，请重新逆向后再使用原图编辑。" : "") || ((generic || incomplete) ? "请先上传主体图，生成专属提示词。" : !inputsReady ? multi ? "请添加至少 2 张可用的主体图。" : "请先上传可用的主体图。" : "");
  const generationControls = <>{ratioControls}{channelControl}{generateButton}{warning && <p className="hint">{warning}</p>}{error && <p className="error" role="alert">{error} <RecoveryAction error={error} /></p>}</>;
  const action = hideActions ? null : actionsTarget ? createPortal(generationControls, actionsTarget) : generationControls;
  const dimensions = image && asset?.width && asset?.height ? <p className="generation-dimensions">实际图片：{asset.width} × {asset.height} px · {imageRatio(asset.width, asset.height)}</p> : null;
  const recordLabel = !shownGroup ? "图片待生成" : grouped
    ? `版本 ${versionNumber} · 记录 ${groupNumber} · ${cellItem ? `第 ${shownGroup.items.indexOf(cellItem) + 1}/${shownGroup.size} 张` : `${shownGroup.size} 张`}`
    : `版本 ${versionNumber} · ${generation?.status === "completed" ? "图片" : "记录"} ${groupNumber}`;
  const caption = <div className="result-caption"><strong>{recordLabel}</strong>{dimensions}</div>;
  const comparisonInputs = original?.key === assetKey ? multi ? <div className="multi-comparison-inputs">
    {orderedImageIds((original.subjects || []).map(item => item.id), original.referenceIndex ?? original.subjects?.length ?? 0).map((id, index) => {
      const subject = original.subjects?.find(item => item.id === id);
      return <figure key={id}><ImagePreview src={subject?.subjectImage || original.image} alt={subject ? `本次主体 ${index + 1}` : "本次参考模板"} loading="lazy" /><figcaption>图 {index + 1} · {subject ? subject.role : "参考模板"}{subject?.detail && <small>{subject.detail}</small>}</figcaption></figure>;
    })}
  </div> : <figure><ImagePreview src={original.image} alt="本次生成的原始输入" /><figcaption>{job.mode === "recreate" ? generation?.edit ? "原图（已发送生图）" : "逆向参考图（未发送生图）" : job.mode === "session" ? "本次风格参考图" : "本次主体图"}</figcaption></figure>
    : <p role="status">{comparisonError || "正在读取原图…"}</p>;
  const copyNotice = copyFailure && <div className="error" role="alert">{copyFailure}{imagePath && <p className="file-path">{imagePath}</p>}</div>;

  return <section className="generated-pane" aria-label="图片生成" data-pending={submitting || (grid ? !!progress?.running : generation?.status === "running")}>
    <div className="result-toolbar"><strong>生成结果</strong>{cellItem && <button ref={backButton} type="button" className="text-button result-back" onClick={backToGrid}>返回宫格</button>}<span>{recordLabel}</span></div>
    {action}
    <div className="preview-canvas">{error && (image || running || grid) && <p className="error result-request-error" role="alert">{error} <RecoveryAction error={error} /></p>}{submitting ? drawerOpen ? <LoadingPlaceholder className="generation-submitting">正在提交生成请求…</LoadingPlaceholder> : null : grid ? <GenerationGrid jobId={job.id} items={shownGroup.items} focusId={gridFocus}
      reminderTask={drawerOpen && progress?.status !== "running" ? shownGroup.id : undefined} onOpen={openCell} /> : image ? compare ? <div className="compare-images">
      {comparisonInputs}
      <figure><ImagePreview data-reminder-task={drawerOpen ? generation?.id : undefined} src={image} alt="生成结果" /><figcaption>生成结果</figcaption></figure>
    </div> : <ImagePreview data-reminder-task={drawerOpen ? generation?.id : undefined} className="generation-result-preview" imageClassName="generation-result-image" src={image} alt={`${job.result!.title} · 生成结果`} /> : (generation?.status === "failed" || generation?.status === "cancelled" || imageError || error) ? <div className="empty-canvas">
      <Icon name="image" />
      <h3>{generation?.resultSavePending ? "图片等待保存" : generation?.status === "failed" ? "图片生成失败" : generation?.status === "cancelled" ? "图片生成已取消" : "图片暂不可用"}</h3>
      <p data-reminder-task={drawerOpen && generation?.status === "failed" && !imageError && !error ? generation.id : undefined} role={generation?.status === "failed" || imageError ? "alert" : "status"}>{imageError || error || (generation?.status === "failed" ? generation.error || (generation.resultSavePending ? "请重试保存现有图片。" : "请重新生成图片。") : "可以重新生成，或查看其他生成记录。")}</p>
      <RecoveryAction error={imageError || error || generation?.error} />
      {/* An image of a group is not retried alone; the group's own grid is one step back. */}
      {cellItem && !recovery ? <button className="outline-button" onClick={backToGrid}>返回宫格</button> : <button className="outline-button" disabled={generateDisabled} onClick={generate}>{recovery ? "重试保存" : "重新生成"}</button>}
    </div> : !renderGenerationEffect && generation?.status === "completed" ? <p role="status">正在读取生成图片…</p> : null}{renderGenerationEffect && drawerOpen && generation && !compare && !submitting && <Fragment key={assetKey}>{renderGenerationEffect({ running: generation.status === "running", image,
      failed: generation.status === "failed" || generation.status === "cancelled" || !!imageError })}</Fragment>}</div>
    <div className="result-footer">
    <div className="result-history" aria-label="生成记录">{groups.map((group, index) => {
      // One item per group: its cover is the first finished image.
      const cover = group.items.find(item => item.status === "completed") || group.items[0]!;
      return <GenerationThumbnail key={`${job.id}:${group.id}`} jobId={job.id} generation={cover} size={group.size} status={groupProgress(group.items).status} index={index}
        active={shownGroup?.id === group.id} image={generation?.id === cover.id ? image : ""} onSelect={() => { setSelected(group.id); setCell(""); setGridFocus(""); setSize(inheritedGenerationSize(pixelSize, cover)); setCount(group.size); setEditMode(editChoice && !!cover.edit); setCompare(false); }} />;
    })}</div>
    <div className="result-controls">
    {caption}
    {copyNotice}
    <div className="result-bottom" role="group" aria-label="图片操作">
      <button className="quiet-button result-icon-action" disabled={!image || submitting} aria-label={compare ? "退出对照" : "对照原图"} title={compare ? "退出对照" : "对照原图"} aria-pressed={compare} onClick={() => setCompare(!compare)}><ResultIcon name="compare" /></button>
      {running && <button className="quiet-button result-icon-action" disabled={busy} onClick={() => void act(true)} aria-label={running.group ? `取消剩余 ${remaining} 张` : "取消生图"} title={running.group ? `取消剩余 ${remaining} 张` : "取消生图"}><Icon name="close" /></button>}
      <ImageFileActions key={assetKey} jobId={job.id} generationId={generation?.id} disabled={!image} compact iconOnly /><button className="outline-button copy-path-button result-icon-action" data-copied={pathCopied} disabled={!image} onClick={() => void copyPath()} title={pathCopied ? "已复制路径" : "复制图片路径"} aria-label={pathCopied ? "已复制路径" : "复制图片路径"}><Icon key={String(pathCopied)} name={pathCopied ? "check" : "copy"} /></button>
      <button className="outline-button result-icon-action" disabled={!generation} title="生成信息" aria-label="生成信息" onClick={() => generation && setModal(generation)}><ResultIcon name="info" /></button><span className="result-action-status" role="status">{pathCopied ? "已复制路径" : ""}</span></div>
    </div>
    </div>
    {modal && <dialog className="result-dialog modal" ref={infoDialog} aria-label="本次生成信息"
      onCancel={event => { event.preventDefault(); setModal(undefined); }} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); setModal(undefined); } }}>
      <div className="modal-head"><img src={logo} alt="" /><h2>本次生成信息</h2><button className="close-btn" aria-label="关闭窗口" onClick={() => setModal(undefined)}>×</button></div>
      <div className="generation-details">
        <p className="hint">{generationSizeDescription(modal)}{modal.gatewayReportedModel ? ` · 网关返回模型：${modal.gatewayReportedModel}` : ""}</p>
        <p className="hint">模型：{modal.model || job.model || "未记录"} · 语言：{modal.language === "zh" ? "中文" : "英文"}</p>
        <p className="hint">输入：{job.mode === "recreate" ? modal.edit ? `原图 + ${modal.edit.changes.length + (modal.edit.note ? 1 : 0)} 项修改` : "纯文字，不附参考图" : job.mode === "session" ? "风格参考图 + 会话专属提示词" : multi ? `${modal.subjects?.length || 0} 张主体图 + 参考模板` : "生成时的主体图 + 参考图"}</p>
        <div className="prompt-box"><div className="prompt-text">{modal.prompt || "此记录未保存提示词快照。"}</div><div className="negative"><p>排除项：{modal.negativePrompt || "无"}</p></div></div>
      </div>
    </dialog>}
    {editOpen && editProfile && <RecreateEditDialog profile={editProfile} lang={lang} draft={editDraft || emptyEditDraft()} busy={busy} error={editAttempted ? error : ""}
      onDraft={setEditDraft} onCancel={() => setEditOpen(false)} onSubmit={edit => void submitEdit(edit)} />}
  </section>;

}

function imageRatio(width: number, height: number) {
  let a = width, b = height;
  while (b) [a, b] = [b, a % b];
  if (Math.max(width / a, height / a) <= 20) return `${width / a}:${height / a}`;
  return width >= height ? `≈${Number((width / height).toFixed(2))}:1` : `≈1:${Number((height / width).toFixed(2))}`;
}

function ResultIcon({ name }: { name: "compare" | "info" }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={name === "compare" ? "M12 3v18M4 5h4v14H4zM16 5h4v14h-4z" : "M12 11v6M12 7v.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0"} /></svg>;
}

function GenerationThumbnail({ jobId, generation, size, status: groupStatus, index, active, image, onSelect }: {
  jobId: string; generation: Generation; size: number; status: Generation["status"]; index: number; active: boolean; image: string; onSelect(): void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const [thumbnail, setThumbnail] = useState("");
  const [failed, setFailed] = useState(false);
  // The shown image doubles as this thumbnail, and keeps standing in once another image is shown.
  if (image && (thumbnail !== image || failed)) { setThumbnail(image); setFailed(false); }
  useEffect(() => {
    if (image) return;
    // The shown single image is passed in; a grid's cover loads its own thumbnail.
    if (generation.status !== "completed" || thumbnail || active && size === 1) return;
    let cancelled = false;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void request<{ image: string }>({ type: "alchemy:generation-thumbnail", id: jobId, generationId: generation.id }).then(
        value => { if (!cancelled) setThumbnail(value.image); },
        () => { if (!cancelled) setFailed(true); },
      );
    });
    if (element.current) observer.observe(element.current);
    return () => { cancelled = true; observer.disconnect(); };
  }, [jobId, generation.id, generation.status, thumbnail, active, image, size]);
  const status = { running: "生成中", completed: !image && !thumbnail && failed ? "图片不可用" : "已完成", failed: "失败", cancelled: "已取消" }[groupStatus];
  const className = `result-thumb${active ? " active" : ""}`;
  return <div ref={element} className="result-thumb-wrap">
    <button className={className} onClick={onSelect} aria-pressed={active} aria-label={`查看第 ${index + 1} 条生成记录，${size > 1 ? `共 ${size} 张，` : ""}${status}`} title={size > 1 ? `${size} 张 · ${status}` : generation.error || generation.stage}>
      {generation.status === "completed" && (image || thumbnail) ? <img src={image || thumbnail} alt="" /> : groupStatus === "running" ? <span className="static-effect thumbnail-loading" aria-hidden="true" /> : <small>{generation.status === "completed" && !failed ? "读取中" : status}</small>}<span>{index + 1}</span>{size > 1 && <b className="result-thumb-count" aria-hidden="true">×{size}</b>}
    </button>
  </div>;
}
