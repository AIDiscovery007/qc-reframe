import { LIMITS, MODE_LABELS as modes, VARIANT_LABELS as reenactVariants, moveImage, orderedImageIds, referenceLabel, takesSubject, uploadProblem } from "../../lib/creation-modes.ts";
import { createPortal } from "react-dom";
import RecoveryAction from "../popup/RecoveryAction";
import type { RecoverySource } from "../../lib/recovery";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import type { Mode, MultiSubject, ReenactVariant } from "../../lib/types";
import { normalizeImage } from "../../lib/image";
import { useInputOperation } from "../../lib/use-input-operation";
import Icon from "../popup/Icon";
import SelectField from "../popup/SelectField";
import TaskInstruction from "../popup/TaskInstruction";
import LoadingPlaceholder from "../popup/LoadingPlaceholder";
import ImagePreview from "../popup/ImagePreview";
import PromptSheet from "./PromptSheet";
import useEditorExpansion from "./useEditorExpansion";

export default function CanvasWorkspace({ revealPrompt, onPromptRevealed, contextKey, mode, image, subjectImage, subjects, referenceIndex, onImageOrder, selected, onSelect, instruction, disabled, modeDisabled, reverseDisabled, running, continuous, submitting, cancelling, status, error, errorTaskId, errorSource, stale, hasPrompt, promptEditing, reduced, versions, prompt, actionsTarget, runtimeControl, onMode, variant = "template", onVariant, onInstruction, onSubject, onAvailability, onSubjects, onReference, onReferenceRotate, onSwap, onReverse, onGenerate, chainDisabled, onCancel, onRetryReference, sessionTitle, onSessions }: {
  revealPrompt?: number; onPromptRevealed?(): void; contextKey: string; mode: Mode; image?: string; subjectImage: string; subjects: MultiSubject[]; selected: string; onSelect(id: string): void;
  referenceIndex: number; onImageOrder(referenceIndex: number, subjects: MultiSubject[], onSaved?: () => void): Promise<void>;
  instruction: string; disabled: boolean; modeDisabled: boolean; reverseDisabled: boolean; running: boolean; continuous: boolean; submitting: boolean; cancelling: boolean;
  status?: string; error?: string; errorTaskId?: string; errorSource?: RecoverySource; stale: boolean; hasPrompt: boolean; promptEditing: boolean; reduced: boolean;
  sessionTitle?: string; onSessions?(): void;
  versions: ReactNode; prompt: ReactNode; actionsTarget?: HTMLElement | null;
  /** The reverse Agent, model and effort switcher, shown after the reverse buttons. */
  runtimeControl?: ReactNode;
  onMode(mode: Mode): void; variant?: ReenactVariant; onVariant(variant: ReenactVariant, onSaved?: () => void): void | Promise<void>;
  onInstruction(value: string): void; onSubject(image: string, onSaved?: () => void): void | Promise<void>; onAvailability(available: boolean): void;
  onSubjects(subjects: MultiSubject[], onSaved?: () => void): void | Promise<void>; onReference(image: string, onSaved?: () => void): Promise<void>; onReferenceRotate(image: string, onSaved?: () => void): Promise<void>; onSwap(id?: string): void;
  onReverse(): void; onGenerate(): void; chainDisabled: boolean; onCancel(): void; onRetryReference?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const composer = useRef<HTMLDivElement>(null);
  const composerSlot = useRef<HTMLDivElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const editorExpansion = useEditorExpansion(composer, reduced, contextKey, composerSlot);
  const collapseEditor = useEffectEvent(() => editorExpansion.change(false, true));
  useEffect(() => { if (open) collapseEditor(); }, [open]);
  const [settings, setSettings] = useState(false);
  const { pending: uploading, error: uploadError, setError: setUploadError, run: saveInput } = useInputOperation(contextKey, disabled, onAvailability);
  const upload = useRef<HTMLInputElement>(null);
  const target = useRef("");
  const trigger = useRef<HTMLButtonElement>(null);
  const generate = useRef<HTMLButtonElement>(null);
  const modeControl = useRef<HTMLDivElement>(null);
  const inputArea = useRef<HTMLDivElement>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const settingsPanel = useRef<HTMLDivElement>(null);
  const current = mode === "multi-reenact" ? subjects.find(item => item.id === selected) : undefined;
  const isSubject = takesSubject(mode) && (mode === "multi-reenact" ? !!current : selected === "subject");
  const currentImage = isSubject ? current?.subjectImage ?? subjectImage : image;
  const index = current ? subjects.indexOf(current) : -1;
  const label = isSubject ? current ? `主体 ${index + 1}` : "主体图" : referenceLabel(mode);
  const subjectIds = mode === "multi-reenact" ? subjects.map(item => item.id) : (mode === "style" || mode === "reenact") && subjectImage ? ["subject"] : [];
  const imageIds = orderedImageIds(subjectIds, referenceIndex);
  const selectedId = isSubject ? current?.id || "subject" : "reference";
  const imageIndex = imageIds.indexOf(selectedId);
  const locked = disabled || uploading || open;
  // Another context closes the prompt and settings; losing the prompt closes it too.
  const [shown, setShown] = useState({ contextKey, hasPrompt });
  if (shown.contextKey !== contextKey || shown.hasPrompt !== hasPrompt) {
    setShown({ contextKey, hasPrompt });
    if (shown.contextKey !== contextKey) { setOpen(false); setSettings(false); }
    if (!hasPrompt) setOpen(false);
  }
  // A reveal request opens the prompt once for its context; the parent then clears it.
  const revealKey = revealPrompt && hasPrompt ? `${revealPrompt}:${contextKey}` : "";
  const [revealed, setRevealed] = useState("");
  if (revealed !== revealKey) { setRevealed(revealKey); if (revealKey) setOpen(true); }
  useEffect(() => { if (revealPrompt && hasPrompt) onPromptRevealed?.(); }, [revealPrompt, contextKey, hasPrompt, onPromptRevealed]);
  useEffect(() => {
    if (!settings) return;
    settingsPanel.current?.querySelector('select')?.focus();
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !settingsPanel.current?.contains(event.target) && !settingsTrigger.current?.contains(event.target)) setSettings(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [settings]);
  const select = (id: string) => { onSelect(id); setSettings(false); };
  const choose = (id: string) => { target.current = id; upload.current?.click(); };
  const readFiles = async (files: File[]) => {
    if (!files.length || locked) return;
    const id = target.current, multi = mode === "multi-reenact";
    if (id === "add" && subjects.length + files.length > LIMITS.subjects.max) { setUploadError(`最多添加 ${LIMITS.subjects.max} 张主体图`); return; }
    let selectedId = id;
    await saveInput(async (current, adopted) => {
      const images = await Promise.all((id === "add" ? files : files.slice(0, 1)).map(file => {
        const problem = uploadProblem(file);
        if (problem) throw new Error(problem);
        return normalizeImage(file, LIMITS.imageBytes);
      }));
      if (!current()) return;
      if (id === "reference") await onReference(images[0]!, adopted);
      else if (multi) {
        const added = id === "add" ? images.map(subjectImage => ({ id: crypto.randomUUID(), subjectImage, role: "自动", detail: "" })) : [];
        selectedId = added[0]?.id || id;
        await onSubjects(id === "add" ? [...subjects, ...added] : subjects.map(item => item.id === id ? { ...item, subjectImage: images[0]! } : item), adopted);
      } else { selectedId = "subject"; await onSubject(images[0]!, adopted); }
    }, { onSaved: () => onSelect(selectedId) });
  };
  const remove = async () => {
    await saveInput((_, adopted) => current ? onSubjects(subjects.filter(item => item.id !== current.id), adopted) : onSubject("", adopted), { onSaved: () => {
      onSelect("reference"); setSettings(false);
      inputArea.current?.querySelector<HTMLButtonElement>('[aria-label="查看参考图"]')?.focus({ preventScroll: true });
    } });
  };
  const update = async (patch: Partial<MultiSubject>) => {
    await saveInput((_, adopted) => onSubjects(subjects.map(item => item.id === current?.id ? { ...item, ...patch } : item), adopted));
  };
  const reorder = async (delta: number) => {
    const next = moveImage(subjectIds, referenceIndex, selectedId, delta);
    if (!next) return;
    await saveInput((_, adopted) => onImageOrder(next.referenceIndex, mode === "multi-reenact"
      ? next.subjectIds.map(id => subjects.find(item => item.id === id)!) : subjects, adopted), { onSaved: () => {
      inputArea.current?.querySelector<HTMLButtonElement>(`[data-image-id="${selectedId}"]`)?.focus({ preventScroll: true });
    } });
  };
  const rotateInput = async (next: string) => {
    const saved = await saveInput((_, adopted) => isSubject ? current
      ? onSubjects(subjects.map(item => item.id === current.id ? { ...item, subjectImage: next } : item), adopted)
      : onSubject(next, adopted) : onReferenceRotate(next, adopted), { rethrow: true });
    if (!saved) throw new Error("当前输入已切换，请重新调整图片");
  };
  const returnFocus = () => {
    const destination = hasPrompt ? trigger.current : generate.current;
    return destination?.disabled ? modeControl.current?.querySelector('select') || null : destination;
  };
  const sheetOpen = open && hasPrompt;
  // Keep the initiating button mounted and focusable while its guarded request settles.
  const reverseButton = <>
    <button ref={generate} className="primary canvas-generate" hidden={running && continuous} data-ready={!running} disabled={!running && !submitting && (reverseDisabled || uploading)} aria-disabled={running ? cancelling : reverseDisabled || uploading} aria-busy={running && !continuous} onClick={running ? cancelling ? undefined : onCancel : reverseDisabled || uploading ? undefined : onReverse}><Icon name={running ? "close" : hasPrompt ? "retry" : "edit"} />{running ? cancelling ? "正在取消…" : "取消提示词" : hasPrompt ? "更新提示词" : "仅逆向"}</button>
    <button className="primary canvas-generate" hidden={running && !continuous} disabled={!running && !submitting && (chainDisabled || uploading)} aria-disabled={running ? cancelling : chainDisabled || uploading} aria-busy={running && continuous} onClick={running ? cancelling ? undefined : onCancel : chainDisabled || uploading ? undefined : onGenerate}><Icon name={running ? "close" : "image"} />{running ? cancelling ? "正在取消…" : "取消流程" : "逆向并生图"}</button>
    {runtimeControl}
  </>;
  return <section className="canvas-workspace" data-prompt-open={sheetOpen} aria-label={`${modes[mode]}工作区`}>
    <div className="canvas-input" ref={inputArea}>
      <div className="canvas-stage" inert={sheetOpen}>
        <div className="canvas-label"><strong>{label}</strong>{currentImage && <span>图 {imageIndex + 1}</span>}</div>
        <div className="canvas-large" aria-label="图片展示区" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); target.current = isSubject ? current?.id || "subject" : "reference"; void readFiles([...event.dataTransfer.files]); }}>
          {currentImage ? <ImagePreview src={currentImage} alt={label} disabled={locked} rotation={{ disabled: locked, maxBytes: LIMITS.imageBytes, onApply: rotateInput }} />
            : !isSubject ? <LoadingPlaceholder active={!error}>{error || "正在读取参考图…"}</LoadingPlaceholder>
            : <button className="canvas-upload" disabled={locked} onClick={() => choose(current?.id || "subject")}><Icon name="plus" />上传{label}</button>}
        </div>
        <div className="canvas-filmstrip" role="group" aria-label="图片图条" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); target.current = mode === "multi-reenact" ? "add" : !takesSubject(mode) ? "reference" : "subject"; void readFiles([...event.dataTransfer.files]); }}>
          {imageIds.map((id, i) => {
            const item = subjects.find(item => item.id === id), ref = id === "reference";
            const src = ref ? image : mode === "multi-reenact" ? item?.subjectImage : subjectImage;
            const name = ref ? "参考图" : mode === "multi-reenact" ? `主体 ${subjects.indexOf(item!) + 1}` : "主体图";
            return <button key={id} data-image-id={id} aria-label={`查看${name}`} aria-description={`图 ${i + 1}`} aria-pressed={selectedId === id} onClick={() => select(id)}>{src ? <img src={src} alt="" /> : <Icon name="image" />}图 {i + 1} · {name}</button>;
          })}
          {(mode === "style" || mode === "reenact") && !subjectImage && <button aria-label="查看主体图" aria-pressed={isSubject} onClick={() => select("subject")}><Icon name="plus" />主体图{mode === "style" ? " · 可选" : ""}</button>}
          {mode === "multi-reenact" && <button disabled={locked || subjects.length >= LIMITS.subjects.max} aria-label="添加主体图" onClick={() => choose("add")}><Icon name="plus" /></button>}
          {mode === "session" && <button className="session-entry" aria-label="选择对话会话" aria-haspopup="dialog" disabled={locked} onClick={onSessions} title={sessionTitle || "选择对话会话"}><Icon name={sessionTitle ? "check" : "plus"} /><span>{sessionTitle || "选择对话会话"}</span></button>}
        </div>
      </div>
      <div className="canvas-controls">
      <div className="canvas-floating-tools" role="group" aria-label="画布工具栏" ref={modeControl}>
        <SelectField label="逆向模式" aria-label="逆向模式" value={mode} disabled={modeDisabled || uploading} onChange={event => { setOpen(false); setSettings(false); onMode(event.target.value as Mode); }}>
          {(Object.keys(modes) as Mode[]).map(key => <option key={key} value={key}>{modes[key]}</option>)}
        </SelectField>
        {mode === "reenact" && <SelectField label="生成方式" aria-label="生成方式" className="reenact-variant" title="身材重建：仍让主体进入模板画面，画风与外观改取主体图" value={variant} disabled={locked}
          onChange={event => void saveInput((_, adopted) => onVariant(event.target.value as ReenactVariant, adopted))}>
          {(Object.keys(reenactVariants) as ReenactVariant[]).map(key => <option key={key} value={key}>{reenactVariants[key]}</option>)}
        </SelectField>}
        <span className="canvas-tool-divider" />
        <button className="quiet-button" disabled={locked} aria-label={currentImage ? "替换当前图片" : "上传当前图片"} title={currentImage ? "替换当前图片" : "上传当前图片"} onClick={() => choose(isSubject ? current?.id || "subject" : "reference")}><Icon name="image" /><span>{currentImage ? "替换" : "上传"}</span></button>
        {takesSubject(mode) && <button className="quiet-button canvas-icon-tool" aria-label="互换主体与参考" title="互换主体与参考" disabled={locked || !image || (mode === "multi-reenact" ? !current?.subjectImage : !subjectImage)} onClick={() => onSwap(current?.id)}><Icon name="swap" /></button>}
        {takesSubject(mode) && <button className="quiet-button canvas-icon-tool" aria-label="移除主体" title="移除主体" disabled={locked || !isSubject} onClick={() => void remove()}><Icon name="trash" /></button>}
        {imageIds.length > 1 && <><button className="quiet-button canvas-icon-tool" aria-label="图片前移" title="图片前移" disabled={locked || imageIndex <= 0} onClick={() => void reorder(-1)}>←</button><button className="quiet-button canvas-icon-tool" aria-label="图片后移" title="图片后移" disabled={locked || imageIndex < 0 || imageIndex === imageIds.length - 1} onClick={() => void reorder(1)}>→</button></>}
        {mode === "multi-reenact" && <button ref={settingsTrigger} className="quiet-button canvas-icon-tool" aria-label="主体设置" title="主体设置" aria-expanded={settings} disabled={locked || !current} onClick={() => setSettings(!settings)}><Icon name="settings" /></button>}
        {versions && <><span className="canvas-tool-divider" /><div className="canvas-versions">{versions}</div></>}
        {settings && current && <div ref={settingsPanel} className="canvas-subject-settings" role="group" aria-label="主体设置" onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setSettings(false); settingsTrigger.current?.focus(); } }}>
          <div className="canvas-subject-head"><strong>{label}</strong><button className="quiet-button" aria-label="关闭主体设置" onClick={() => { setSettings(false); settingsTrigger.current?.focus(); }}><Icon name="close" /></button></div>
          <SelectField label="用途" aria-label="主体用途" disabled={locked} value={current.role} onChange={event => void update({ role: event.target.value })}>{LIMITS.roles.map(role => <option key={role}>{role}</option>)}</SelectField>
          <input key={`${contextKey}:${current.id}:${current.detail}`} aria-label="主体保留特征" placeholder="保留特征" maxLength={LIMITS.detail} disabled={locked} defaultValue={current.detail} onBlur={event => { if (event.target.value !== current.detail) void update({ detail: event.target.value }); }} />
        </div>}
      </div>
      <div className="canvas-composer-slot" ref={composerSlot}>
      <div ref={composer} className="canvas-composer" inert={sheetOpen} onKeyDown={event => { if (event.key === "Escape" && editorExpansion.expanded) { event.preventDefault(); editorExpansion.change(false, true); expandButton.current?.focus({ preventScroll: true }); } }}>
        <button ref={expandButton} type="button" className="quiet-button canvas-editor-expand canvas-instruction-expand" aria-label={editorExpansion.expanded ? "收起指令" : "放大指令"} title={editorExpansion.expanded ? "收起指令" : "放大指令"} aria-expanded={editorExpansion.expanded} onClick={event => editorExpansion.toggle(event.detail === 0)}><Icon name={editorExpansion.expanded ? "minimize" : "maximize"} /></button>
        <TaskInstruction value={instruction} disabled={disabled || uploading || promptEditing} onChange={onInstruction} />
        <div className="canvas-composer-bar">
        {hasPrompt && <button ref={trigger} className="quiet-button canvas-prompt-link" aria-label={sheetOpen ? "收起提示词" : "展开提示词"} aria-expanded={sheetOpen} aria-controls="workspace-prompt-sheet" onClick={() => { setSettings(false); setOpen(true); }}><Icon name={sheetOpen ? "chevronDown" : "edit"} /><span>{sheetOpen ? "收起" : "提示词"}</span><i className={stale ? "canvas-stale-dot" : "canvas-ready-dot"} /></button>}
          <span data-reminder-task={!uploadError && error ? errorTaskId : undefined} className={uploadError || error ? "canvas-error" : ""} role={uploadError || error ? "alert" : "status"} title={uploadError || error || status}>{uploadError || error || (uploading ? "正在读取图片…" : status || (stale ? "提示词待更新" : ""))}<RecoveryAction error={uploadError || error} source={uploadError ? undefined : errorSource} />{onRetryReference && <button className="text-button" onClick={onRetryReference}>重试</button>}</span>

        </div>
      </div>
      </div>
    <PromptSheet contextKey={contextKey} open={sheetOpen} onOpenChange={setOpen} returnFocus={returnFocus} reduced={reduced}>
      {stale && <div className="canvas-prompt-notice"><span role="status">{status || "提示词待更新"}</span><button className="text-button" onClick={() => setOpen(false)}>返回输入</button></div>}
      <div className="canvas-prompt-content">{prompt}</div>
    </PromptSheet>
      </div>
    </div>
    {actionsTarget && createPortal(reverseButton, actionsTarget)}
    <input hidden ref={upload} type="file" accept="image/png,image/jpeg,image/webp" multiple={mode === "multi-reenact"} aria-label="上传画布图片" onChange={event => { void readFiles([...event.target.files || []]); event.target.value = ""; }} />
  </section>;
}
