import RecoveryAction from "./RecoveryAction";
import { showMotionDialog } from "../../lib/motion-dialog";
import ImageFileActions from "./ImageFileActions";
import ImageCompare from "./ImageCompare";
import { ImagePreviewButton } from "./ImagePreview";
import LoadingPlaceholder from "./LoadingPlaceholder";
import { createPortal } from "react-dom";
import { createContext, Fragment, useContext, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

const UNDO_MS = 8000;
import { useGeneration } from "../../lib/use-generation";
import type { AspectRatio, Generation, Job, MultiSubject } from "../../lib/types";
import Icon from "./Icon";
import GenerationSizeFields from "./GenerationSizeFields";
import { generationSizeDescription, inheritedGenerationSize, sizeLabel } from "../../lib/generation-size";
import type { EditRequest } from "../../lib/recreate-edit.ts";
import SelectField from "./SelectField";
import GenerationGrid from "./GenerationGrid";
import { generationGroupId, groupMembers, groupProgress, isDeleted, isQueued, removalProblem, shownGroups, type GenerationGroup } from "../../lib/generation-groups.ts";
import { request } from "../../lib/client";
import { BoardNode, ObjectBar, useBoard, type BoardSlots } from "../workspace/EditorBoard";
import { MAX_GENERATION_COUNT } from "../../lib/generation-request.ts";
import RecreateEditDialog, { editDraftFrom, emptyEditDraft, type EditDraft } from "./RecreateEditDialog";
import { Button } from "./ui/button";

/** Renders the workspace's generation effect; shared UI never imports its engine. */
export const GenerationEffectContext = createContext<((props: { running: boolean; image: string; failed: boolean }) => ReactNode) | null>(null);

export default function GenerationPanel({ modelControl, generationModel, pixelSize = false, onAspectRatioChange, onImageSizeChange, targetGeneration, onTargetSelected, job, lang, modeLabel, disabled, disabledReason = "", subjectImage, subjects, reference, referenceError, onUpdate, slots, actionShown, onRequestState, requestError = "", requestPending = false }: {
  modelControl?: ReactNode; generationModel?: string; pixelSize?: boolean;
  onAspectRatioChange?(ratio?: AspectRatio): void;
  onImageSizeChange?(size?: AspectRatio): void;
  targetGeneration?: string; onTargetSelected?(): void; requestPending?: boolean; requestError?: string; onRequestState?(pending: boolean, error?: string): void;
  /** Where the groups, settings, summary, main button and notices go on the editor board. */
  slots: BoardSlots; actionShown: boolean; modeLabel: string;
  /** The shown version's frozen reference image (or why it could not be read), which 对照原图 compares the result with. */
  reference?: string; referenceError?: string;
  job: Job; lang: "zh" | "en"; disabled: boolean; disabledReason?: string; subjectImage?: string; subjects?: MultiSubject[]; onUpdate(job: Job, subjectImage?: string, subjects?: MultiSubject[]): void;
}) {
  const board = useBoard();
  const renderGenerationEffect = useContext(GenerationEffectContext);
  const [compare, setCompare] = useState(false);
  const [modal, setModal] = useState<Generation>();
  const infoDialog = useRef<HTMLDialogElement>(null);
  // Deleted results stay in the record (for undo) but are never shown or targeted.
  const live = (job.generations || []).filter(item => !isDeleted(item));
  // A target names one image (shown alone, even inside a group) or a whole group.
  const findTarget = (id?: string) => id ? live.find(item => item.id === id || item.group?.id === id) : undefined;
  const targetCell = (id?: string) => { const target = findTarget(id); return target?.group && target.id === id ? id : ""; };
  const [selected, setSelected] = useState(targetGeneration || "");
  const [cell, setCell] = useState(() => targetCell(targetGeneration));
  const previous = findTarget(targetGeneration) || live.at(-1) || job.autoGeneration;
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
  // Each shown group keeps its place among all generations, so 「第 n 次」 stays put when another is deleted.
  const groups = shownGroups(generations);
  const anchor = live.find(item => item.id === selected || item.group?.id === selected) || live.at(-1);
  const shownGroup = anchor && groups.find(({ group }) => group.id === generationGroupId(anchor))?.group;
  const grouped = !!shownGroup && shownGroup.size > 1;
  const cellItem = grouped ? shownGroup.items.find(item => item.id === cell) : undefined;
  const generation = grouped && !cellItem ? undefined : cellItem || shownGroup?.items[0];
  // A targeted generation is brought into view on the board and selected there.
  const shownNode = shownGroup && `output:${shownGroup.id}`;
  const { reveal, select } = board;
  useEffect(() => {
    if (!targetGeneration || !shownNode) return;
    select(shownNode);
    reveal(slots.outputs?.querySelector(`[data-board-node="${CSS.escape(shownNode)}"]`) || null);
    onTargetSelected?.();
  }, [targetGeneration, shownNode, slots.outputs, reveal, select, onTargetSelected]);
  const controls = useGeneration({ job, lang, disabled, subjectImage, subjects, generation, requestPending, count,
    pixelSize, ...(pixelSize ? { imageSize: size } : { aspectRatio: size }), onUpdate, onRequestState });
  const { asset, imageError, running, remaining, recovery, multi, inputsReady, generic, incomplete, editable } = controls;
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
    if (await controls.act(cancel) && !(cancel && running?.group)) { setSelected(cancel ? [...live].reverse().find(item => item.status === "completed")?.id || "" : ""); setCell(""); }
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
  // Deleting a group hides it at once and offers 撤销 for a while; the rule is the bridge's (lib/generation-groups.ts).
  const [removing, setRemoving] = useState(false);
  const [removed, setRemoved] = useState<{ jobId: string; generationId: string }>();
  const [removeError, setRemoveError] = useState<{ jobId: string; message: string }>();
  const undoButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(() => setRemoved(current => current === removed ? undefined : current), UNDO_MS);
    return () => clearTimeout(timer);
  }, [removed]);
  const remove = async (group: GenerationGroup<Generation>) => {
    if (removing || removalProblem(group.items)) return;
    const focused = !!slots.outputs?.querySelector(`[data-board-node="output:${CSS.escape(group.id)}"]`)?.contains(document.activeElement);
    setRemoving(true); setRemoveError(undefined);
    try {
      const updated = await request<Job>({ type: "alchemy:generation-delete", id: job.id, generationId: group.items[0]!.id });
      if (shownGroup?.id === group.id) { setSelected(""); setCell(""); setCompare(false); select(null); }
      setRemoved({ jobId: job.id, generationId: group.items[0]!.id });
      onUpdate(updated);
      if (focused) requestAnimationFrame(() => undoButton.current?.focus());
    } catch (failure) {
      setRemoveError({ jobId: job.id, message: failure instanceof Error ? failure.message : String(failure) });
    } finally { setRemoving(false); }
  };
  const undo = async () => {
    if (!removed || removing) return;
    setRemoving(true); setRemoveError(undefined);
    try {
      const updated = await request<Job>({ type: "alchemy:generation-restore", id: removed.jobId, generationId: removed.generationId });
      setRemoved(undefined);
      onUpdate(updated);
    } catch (failure) {
      setRemoveError({ jobId: removed.jobId, message: failure instanceof Error ? failure.message : String(failure) });
    } finally { setRemoving(false); }
  };
  const open = (group: GenerationGroup<Generation>, id: string) => {
    setSelected(group.size > 1 ? group.id : id); setCell(group.size > 1 ? id : ""); setCompare(false);
    const cover = group.items.find(item => item.id === id) || group.items[0]!;
    setSize(inheritedGenerationSize(pixelSize, cover)); setCount(group.size); setEditMode(editChoice && !!cover.edit);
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
      if (revision === copyRevision.current) setCopyError({ scope, message: "复制失败，请手动复制下方路径。" });
    }
  };

  const modeControl = editChoice ? <SelectField label="生图方式" aria-label="生图方式" title="文生图只发提示词；原图编辑附原图" value={editMode ? "edit" : "text"}
    disabled={disabled || busy || !!running || !!recovery} onChange={event => setEditMode(event.target.value === "edit")}>
    <option value="text">文生图</option><option value="edit">原图编辑</option>
  </SelectField> : undefined;
  const countControl = <div className="generation-count-field"><SelectField label="生图数量" aria-label="生图数量" title="每张一次生图调用" value={count}
    disabled={disabled || busy || !!running || !!recovery} onChange={event => setCount(Number(event.target.value))}>
    {Array.from({ length: MAX_GENERATION_COUNT }, (_, index) => <option key={index} value={index + 1}>{index + 1} 张</option>)}
  </SelectField></div>;
  const ratioControls = <GenerationSizeFields countControl={countControl} modeControl={modeControl} modelControl={modelControl} generationModel={generationModel} key={`${pixelSize}:${selected}`} pixelSize={pixelSize} value={size} onChange={setSize} label="目标尺寸" disabled={disabled || busy || !!running || !!recovery} />;
  const generateDisabled = busy || (recovery ? !!running : !controls.canGenerate || (editing && !editProfile));
  const progress = running && groupProgress(groupMembers(generations, running));
  // While images run, the main button shows their progress and cancels what is left.
  const generateButton = running && !recovery ? <Button className="generate-button" aria-busy disabled={busy} aria-label={running.group ? `取消剩余 ${remaining} 张` : "取消生图"} title={running.group ? `取消剩余 ${remaining} 张` : "取消生图"} onClick={() => void act(true)}>
    <Icon name="stop" />{isQueued(running) ? "排队等待生图…" : progress && progress.size > 1 ? `生成中 ${progress.completed}/${progress.size}` : "图片生成中…"}
  </Button> : <Button className="generate-button" disabled={generateDisabled} aria-busy={busy}
    title={editing ? "附原图，按修改项生成" : `用${job.mode === "recreate" ? "" : job.mode === "session" ? "参考风格与" : "当前主体图、参考模板与"}${lang === "zh" ? "中文" : "英文"}提示词生成，含排除项`} onClick={generate}>
    {!busy && <Icon name="image" />}{recovery ? busy ? "正在保存…" : "重试保存" : busy ? "正在提交…" : editing ? "填写修改并生成" : live.length ? "再生成图片" : "生成图片"}
  </Button>;
  const warning = recovery ? "已生成但未保存；重试保存不会再次生图，服务重启可能丢失结果。" : disabledReason || (editing && !editProfile ? "此版本没有可编辑元素，请重新逆向。" : "") || ((generic || incomplete) ? "请先上传主体图，生成专属提示词。" : !inputsReady ? multi ? "请添加至少 2 张可用的主体图。" : "请先上传可用的主体图。" : "");
  const failure = imageError || (generation?.status === "failed" ? generation.error || (generation.resultSavePending ? "请重试保存现有图片。" : "") : "");
  const removeFailure = removeError?.jobId === job.id ? removeError.message : "";
  const notices = <>{removed?.jobId === job.id && <p className="hint editor-undo" role="status">已删除 · <Button ref={undoButton} variant="ghost" size="xs" disabled={removing} onClick={() => void undo()}>撤销</Button></p>}
    {removeFailure && <p className="error" role="alert">{removeFailure}</p>}
    {warning && <p className="hint" role="status">{warning}</p>}{error && <p className="error" role="alert">{error} <RecoveryAction error={error} /></p>}
    {failure && !error && <p className="error" role="alert">{failure} <RecoveryAction error={failure} /></p>}
    {copyFailure && <div className="error" role="alert">{copyFailure}{imagePath && <p className="file-path">{imagePath}</p>}</div>}</>;
  const sizeText = sizeLabel(size, pixelSize);
  const dimensions = image && asset?.width && asset?.height ? `${asset.width} × ${asset.height} px · ${imageRatio(asset.width, asset.height)}` : "";
  const shown = !!shownNode && board.selected === shownNode;
  const selection = generation && <>
    <ObjectBar label="图片操作" shown={shown}>
      <ImagePreviewButton src={image} alt={`${job.result!.title} · 生成结果`} disabled={!image} />
      <Button variant="ghost" size="icon-sm" disabled={!image || submitting} aria-label={compare ? "退出对照" : "对照原图"} title={compare ? "退出对照" : "对照原图"} aria-pressed={compare} onClick={() => setCompare(!compare)}><Icon name="compare" /></Button>
      <ImageFileActions key={assetKey} jobId={job.id} generationId={generation.id} disabled={!image} />
      <Button variant="ghost" size="icon-sm" data-copied={pathCopied} disabled={!image} onClick={() => void copyPath()} title={pathCopied ? "已复制路径" : "复制图片路径"} aria-label={pathCopied ? "已复制路径" : "复制图片路径"}><Icon key={String(pathCopied)} name={pathCopied ? "check" : "copy"} /></Button>
      <Button variant="ghost" size="icon-sm" title="生成信息" aria-label="生成信息" onClick={() => setModal(generation)}><Icon name="info" /></Button>
      {shownGroup && <Button variant="ghost" size="icon-sm" aria-label="删除结果" title={removalProblem(shownGroup.items) || (grouped ? `删除这 ${shownGroup.size} 张` : "删除这张")}
        aria-disabled={!!removalProblem(shownGroup.items) || removing} onClick={() => void remove(shownGroup)}><Icon name="trash" /></Button>}
      <span className="result-action-status" role="status">{pathCopied ? "已复制路径" : ""}</span>
    </ObjectBar>
    {dimensions && <span className="editor-caption">实际图片：{dimensions}</span>}
    {compare && image && (reference ? <ImageCompare reference={reference} result={image} />
      : <p className="image-compare-note" role="status">{referenceError || "正在读取参考图…"}</p>)}
  </>;
  // A lone image keeps its running and finishing effect; a group's images show a static placeholder.
  const effect = renderGenerationEffect && generation && shownGroup?.size === 1 && !compare
    ? <Fragment key={assetKey}>{renderGenerationEffect({ running: generation.status === "running", image, failed: generation.status === "failed" || generation.status === "cancelled" || !!imageError })}</Fragment> : null;

  return <>
    {slots.outputs && createPortal(<section className="generated-pane" aria-label="图片生成" data-pending={submitting || generations.some(item => item.status === "running")}>
      {submitting && <BoardNode id="output:submitting" className="editor-submitting"><LoadingPlaceholder className="generation-submitting">正在提交生成请求…</LoadingPlaceholder></BoardNode>}
      {[...groups].reverse().map(({ group, index }) => <GenerationGrid key={`${job.id}:${group.id}`} jobId={job.id} group={group} index={index}
        size={sizeLabel(group.items[0]?.imageSize || group.items[0]?.aspectRatio, !!group.items[0]?.imageSize)} selectedId={shownGroup?.id === group.id ? generation?.id : undefined}
        selection={selection} effect={effect} onSelect={id => open(group, id)} onDelete={() => void remove(group)} />)}
      {modal && <dialog className="result-dialog modal" ref={infoDialog} aria-label="本次生成信息"
        onCancel={event => { event.preventDefault(); setModal(undefined); }} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); setModal(undefined); } }}>
        <div className="modal-head"><h2>本次生成信息</h2><Button variant="ghost" size="icon-sm" aria-label="关闭窗口" onClick={() => setModal(undefined)}><Icon name="close" /></Button></div>
        <div className="generation-details">
          <p className="hint">{generationSizeDescription(modal)}{modal.gatewayReportedModel ? ` · 网关返回模型：${modal.gatewayReportedModel}` : ""}</p>
          <p className="hint">模型：{modal.model || job.model || "未记录"} · 语言：{modal.language === "zh" ? "中文" : "英文"}</p>
          <p className="hint">输入：{job.mode === "recreate" ? modal.edit ? `原图 + ${modal.edit.changes.length + (modal.edit.note ? 1 : 0)} 项修改` : "纯文字，不附参考图" : job.mode === "session" ? "风格参考图 + 会话专属提示词" : multi ? `${modal.subjects?.length || 0} 张主体图 + 参考模板` : "生成时的主体图 + 参考图"}</p>
          <div className="prompt-box"><div className="prompt-text">{modal.prompt || "未保存提示词快照。"}</div><div className="negative"><p>排除项：{modal.negativePrompt || "无"}</p></div></div>
        </div>
      </dialog>}
      {editOpen && editProfile && <RecreateEditDialog profile={editProfile} lang={lang} draft={editDraft || emptyEditDraft()} busy={busy} error={editAttempted ? error : ""}
        onDraft={setEditDraft} onCancel={() => setEditOpen(false)} onSubmit={edit => void submitEdit(edit)} />}
    </section>, slots.outputs)}
    {slots.generationSettings && createPortal(ratioControls, slots.generationSettings)}
    {slots.summary && createPortal(`${modeLabel} · ${sizeText} · ${count} 张`, slots.summary)}
    {actionShown && slots.main && createPortal(generateButton, slots.main)}
    {slots.notices && createPortal(notices, slots.notices)}
  </>;
}

function imageRatio(width: number, height: number) {
  let a = width, b = height;
  while (b) [a, b] = [b, a % b];
  if (Math.max(width / a, height / a) <= 20) return `${width / a}:${height / a}`;
  return width >= height ? `≈${Number((width / height).toFixed(2))}:1` : `≈1:${Number((height / width).toFixed(2))}`;
}
