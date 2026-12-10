import { LIMITS, MODE_LABELS as modes, VARIANT_LABELS as reenactVariants, moveImage, orderedImageIds, referenceLabel, takesSubject, uploadProblem } from "../../lib/creation-modes.ts";
import { createPortal } from "react-dom";
import RecoveryAction from "../popup/RecoveryAction";
import type { RecoverySource } from "../../lib/recovery";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Mode, MultiSubject, ReenactVariant } from "../../lib/types";
import { normalizeImage } from "../../lib/image";
import { clampNodeSize, primaryPlacement } from "../../lib/editor-board";
import { useInputOperation } from "../../lib/use-input-operation";
import Icon from "../popup/Icon";
import SelectField from "../popup/SelectField";
import TaskInstruction from "../popup/TaskInstruction";
import LoadingPlaceholder from "../popup/LoadingPlaceholder";
import LoadingEffect from "./LoadingEffect";
import ImagePreview from "../popup/ImagePreview";
import { Button } from "../popup/ui/button";
import { BoardNode, ObjectBar, useBoard, useNodeResize, type BoardSlots } from "./EditorBoard";
import { SpriteSettingsNode } from "./SpriteNodes";
import type { SpriteDraft } from "../../lib/sprite.ts";
import type { SpriteSettings } from "../../lib/creation-modes.ts";

/** The input and prompt nodes of the editor board, and the reverse actions they put on its toolbar. */
export default function CanvasWorkspace({ revealPrompt, onPromptRevealed, contextKey, mode, image, subjectImage, subjects, referenceIndex, onImageOrder, selected, onSelect, instruction, disabled, modeDisabled, reverseDisabled, running, continuous, submitting, cancelling, status, error, errorTaskId, errorSource, stale, hasPrompt, promptEditing, versions, prompt, slots, onMode, variant = "template", onVariant, onInstruction, onSubject, onAvailability, onSubjects, onReference, onReferenceRotate, onSwap, onReverse, onGenerate, chainDisabled, onCancel, onRetryReference, sessionTitle, onSessions, sprite, onSprite }: {
  revealPrompt?: number; onPromptRevealed?(): void; contextKey: string; mode: Mode; image?: string; subjectImage: string; subjects: MultiSubject[]; selected: string; onSelect(id: string): void;
  referenceIndex: number; onImageOrder(referenceIndex: number, subjects: MultiSubject[], onSaved?: () => void): Promise<void>;
  instruction: string; disabled: boolean; modeDisabled: boolean; reverseDisabled: boolean; running: boolean; continuous: boolean; submitting: boolean; cancelling: boolean;
  status?: string; error?: string; errorTaskId?: string; errorSource?: RecoverySource; stale: boolean; hasPrompt: boolean; promptEditing: boolean;
  sessionTitle?: string; onSessions?(): void;
  /** 互动精灵's settings as shown, and their edits; the settings node replaces the instruction and prompt nodes. */
  sprite?: SpriteDraft; onSprite?(patch: Partial<SpriteSettings>): void;
  versions: ReactNode; prompt: ReactNode; slots: BoardSlots;
  onMode(mode: Mode): void; variant?: ReenactVariant; onVariant(variant: ReenactVariant, onSaved?: () => void): void | Promise<void>;
  onInstruction(value: string): void; onSubject(image: string, onSaved?: () => void): void | Promise<void>; onAvailability(available: boolean): void;
  onSubjects(subjects: MultiSubject[], onSaved?: () => void): void | Promise<void>; onReference(image: string, onSaved?: () => void): Promise<void>; onReferenceRotate(image: string, onSaved?: () => void): Promise<void>; onSwap(id?: string): void;
  onReverse(): void; onGenerate(): void; chainDisabled: boolean; onCancel(): void; onRetryReference?: () => void;
}) {
  const board = useBoard();
  const [settings, setSettings] = useState(false);
  const { pending: uploading, error: uploadError, setError: setUploadError, run: saveInput } = useInputOperation(contextKey, disabled, onAvailability);
  const upload = useRef<HTMLInputElement>(null);
  const target = useRef("");
  const inputArea = useRef<HTMLDivElement>(null);
  const promptNode = useRef<HTMLDivElement>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const settingsPanel = useRef<HTMLDivElement>(null);
  const current = mode === "multi-reenact" ? subjects.find(item => item.id === selected) : undefined;
  const isSubject = takesSubject(mode) && (mode === "multi-reenact" ? !!current : selected === "subject");
  const currentImage = isSubject ? current?.subjectImage ?? subjectImage : image;
  const subjectIds = mode === "multi-reenact" ? subjects.map(item => item.id) : (mode === "style" || mode === "reenact") && subjectImage ? ["subject"] : [];
  const imageIds = orderedImageIds(subjectIds, referenceIndex);
  const selectedId = isSubject ? current?.id || "subject" : "reference";
  const imageIndex = imageIds.indexOf(selectedId);
  const locked = disabled || uploading;
  const label = isSubject ? current ? `主体 ${subjects.indexOf(current) + 1}` : "主体图" : referenceLabel(mode);
  // Another context closes the subject settings.
  const [shown, setShown] = useState(contextKey);
  if (shown !== contextKey) { setShown(contextKey); setSettings(false); }
  // A reveal request brings the prompt into view once for its context; the parent then clears it.
  const revealKey = revealPrompt && hasPrompt ? `${revealPrompt}:${contextKey}` : "";
  // Selected after commit, never from another component's render.
  const selectPrompt = useEffectEvent(() => board.select("prompt"));
  useLayoutEffect(() => { if (revealKey) selectPrompt(); }, [revealKey]);
  const reveal = board.reveal;
  useEffect(() => { if (revealKey) reveal(promptNode.current); }, [revealKey, reveal]);
  useEffect(() => { if (revealPrompt && hasPrompt) onPromptRevealed?.(); }, [revealPrompt, contextKey, hasPrompt, onPromptRevealed]);
  useEffect(() => {
    if (!settings) return;
    settingsPanel.current?.querySelector("select")?.focus();
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !settingsPanel.current?.contains(event.target) && !settingsTrigger.current?.contains(event.target)) setSettings(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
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
      inputArea.current?.querySelector<HTMLButtonElement>('[aria-label="查看参考图"], [aria-label="查看参考模板"]')?.focus({ preventScroll: true });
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
  const drop = (id: string, event: React.DragEvent) => { event.preventDefault(); event.stopPropagation(); target.current = id; void readFiles([...event.dataTransfer.files]); };

  // The toolbar's main button and caret: one action at a time, the rest behind the caret.
  // 互动精灵 has no prompt to generate from: its chain stays the main action, and a new run plans afresh.
  const promptShown = hasPrompt && mode !== "sprite";
  const place = primaryPlacement({ hasPrompt: promptShown, running, continuous });
  // On the toolbar an action is a solid button; behind the caret it is a menu row.
  // An action that changes slot is a new button; if it held focus, its new button (or, behind the closed caret, the main
  // action) takes focus over, so starting or cancelling from the keyboard never leaves focus on the page body.
  const focused = useRef<{ name: string; node: HTMLElement } | null>(null);
  useLayoutEffect(() => {
    const held = focused.current;
    if (!held || held.node.isConnected) return;
    focused.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const next = slots.main?.querySelector<HTMLElement>(`[data-action="${held.name}"]`) || slots.main?.querySelector<HTMLElement>("button");
    next?.focus({ preventScroll: true });
  });
  useEffect(() => {
    const hosts = [slots.main, slots.more].filter(host => !!host);
    const focusIn = (event: FocusEvent) => {
      const node = (event.target as Element).closest<HTMLElement>("[data-action]");
      focused.current = node?.dataset.action ? { name: node.dataset.action, node } : null;
    };
    const focusOut = (event: FocusEvent) => { if (event.relatedTarget) focused.current = null; };
    for (const host of hosts) { host.addEventListener("focusin", focusIn); host.addEventListener("focusout", focusOut); }
    return () => { for (const host of hosts) { host.removeEventListener("focusin", focusIn); host.removeEventListener("focusout", focusOut); } };
  }, [slots.main, slots.more]);
  const action = (where: "main" | "more" | "none", name: string, button: (variant: "default" | "ghost", name: string) => ReactNode) =>
    where !== "none" && slots[where] ? createPortal(button(where === "main" ? "default" : "ghost", name), slots[where]) : null;
  const reverseButton = (variant: "default" | "ghost", name: string) => <Button data-action={name} variant={variant} className={variant === "ghost" ? "canvas-generate justify-start" : "canvas-generate"} data-ready={!running} disabled={!running && !submitting && (reverseDisabled || uploading)} aria-disabled={running ? cancelling : reverseDisabled || uploading} aria-busy={running && !continuous}
    onClick={running ? cancelling ? undefined : onCancel : reverseDisabled || uploading ? undefined : onReverse}><Icon name={running ? "stop" : promptShown ? "retry" : "edit"} />{running ? cancelling ? "正在取消…" : "取消提示词" : promptShown ? "更新提示词" : "仅逆向"}</Button>;
  const chainButton = (variant: "default" | "ghost", name: string) => <Button data-action={name} variant={variant} className={variant === "ghost" ? "canvas-generate justify-start" : "canvas-generate"} disabled={!running && !submitting && (chainDisabled || uploading)} aria-disabled={running ? cancelling : chainDisabled || uploading} aria-busy={running && continuous}
    onClick={running ? cancelling ? undefined : onCancel : chainDisabled || uploading ? undefined : onGenerate}><Icon name={running ? "stop" : "image"} />{running ? cancelling ? "正在取消…" : "取消流程" : "逆向并生图"}</Button>;

  const count = imageIds.length + (mode === "multi-reenact" ? 1 : 0) + ((mode === "style" || mode === "reenact") && !subjectImage ? 1 : 0) + (mode === "session" ? 1 : 0);
  const framed = count > 1;
  const inputLabel = `${framed ? `输入 · ${imageIds.length} 张` : referenceLabel(mode)} · ${modes[mode]}`;
  const message = uploadError || error || (uploading ? "正在读取图片…" : status || (stale ? "提示词待更新" : ""));
  const messageBar = message && <div className="canvas-composer-bar"><span data-reminder-task={!uploadError && error ? errorTaskId : undefined} className={uploadError || error ? "canvas-error" : ""} role={uploadError || error ? "alert" : "status"} title={message}>{message}<RecoveryAction error={uploadError || error} source={uploadError ? undefined : errorSource} />{onRetryReference && <Button variant="ghost" size="xs" onClick={onRetryReference}>重试</Button>}</span></div>;

  return <section className="canvas-workspace" aria-label={`${modes[mode]}工作区`}>
    <div className="editor-lead">
      <div className="editor-column editor-inputs" ref={inputArea}>
        <BoardNode id="input" label={inputLabel} className={`editor-input${framed ? " editor-group" : ""}`} data-cols={framed ? 2 : 1}
          onDragOver={event => event.preventDefault()} onDrop={event => drop(mode === "multi-reenact" ? "add" : !takesSubject(mode) ? "reference" : "subject", event)}>
          {imageIds.map((id, i) => {
            const item = subjects.find(item => item.id === id), ref = id === "reference";
            const src = ref ? image : mode === "multi-reenact" ? item?.subjectImage : subjectImage;
            const name = ref ? referenceLabel(mode) : mode === "multi-reenact" ? `主体 ${subjects.indexOf(item!) + 1}` : "主体图";
            const active = selectedId === id;
            return <div key={id} className="editor-tile" data-selected={active && board.selected === "input"} onDragOver={event => event.preventDefault()} onDrop={event => drop(id, event)}>
              {src ? <ImagePreview src={src} alt={name} disabled={locked} rotation={active ? { disabled: locked, maxBytes: LIMITS.imageBytes, onApply: rotateInput } : undefined}
                imageButton={{ "aria-label": `查看${name}`, "aria-description": `图 ${i + 1}`, "aria-pressed": active, "data-image-id": id, onClick: () => select(id) } as React.ButtonHTMLAttributes<HTMLButtonElement>} />
                : ref ? <LoadingPlaceholder active={!error}>{error || "正在读取参考图…"}</LoadingPlaceholder>
                : <button type="button" className="editor-add" data-image-id={id} aria-label={`查看${name}`} aria-pressed={active} disabled={locked} onClick={() => { select(id); choose(id); }}><Icon name="plus" />上传{name}</button>}
              {framed && <span className="editor-tag">图 {i + 1} · {name}</span>}
              {active && <ObjectBar label="图片操作" shown={board.selected === "input"}>
                <Button variant="ghost" size="icon-sm" disabled={locked} aria-label={currentImage ? "替换当前图片" : "上传当前图片"} title={currentImage ? "替换当前图片" : "上传当前图片"} onClick={() => choose(isSubject ? current?.id || "subject" : "reference")}><Icon name="upload" /></Button>
                {takesSubject(mode) && <Button variant="ghost" size="icon-sm" aria-label="互换主体与参考" title="互换主体与参考" disabled={locked || !image || (mode === "multi-reenact" ? !current?.subjectImage : !subjectImage)} onClick={() => onSwap(current?.id)}><Icon name="swap" /></Button>}
                {imageIds.length > 1 && <><Button variant="ghost" size="icon-sm" aria-label="图片前移" title="图片前移" disabled={locked || imageIndex <= 0} onClick={() => void reorder(-1)}><Icon name="back" /></Button><Button variant="ghost" size="icon-sm" aria-label="图片后移" title="图片后移" disabled={locked || imageIndex < 0 || imageIndex === imageIds.length - 1} onClick={() => void reorder(1)}><Icon name="arrow" /></Button></>}
                {mode === "multi-reenact" && <Button variant="ghost" size="icon-sm" ref={settingsTrigger} aria-label="主体设置" title="主体设置" aria-expanded={settings} disabled={locked || !current} onClick={() => setSettings(!settings)}><Icon name="settings" /></Button>}
                {takesSubject(mode) && <Button variant="ghost" size="icon-sm" aria-label="移除主体" title="移除主体" disabled={locked || !isSubject} onClick={() => void remove()}><Icon name="trash" /></Button>}
                {settings && current && <div ref={settingsPanel} className="canvas-subject-settings" role="group" aria-label="主体设置" onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setSettings(false); settingsTrigger.current?.focus(); } }}>
                  <div className="canvas-subject-head"><strong>{label}</strong><Button variant="ghost" size="icon-sm" aria-label="关闭主体设置" onClick={() => { setSettings(false); settingsTrigger.current?.focus(); }}><Icon name="close" /></Button></div>
                  <SelectField label="用途" aria-label="主体用途" disabled={locked} value={current.role} onChange={event => void update({ role: event.target.value })}>{LIMITS.roles.map(role => <option key={role}>{role}</option>)}</SelectField>
                  <input key={`${contextKey}:${current.id}:${current.detail}`} aria-label="主体保留特征" placeholder="保留特征" maxLength={LIMITS.detail} disabled={locked} defaultValue={current.detail} onBlur={event => { if (event.target.value !== current.detail) void update({ detail: event.target.value }); }} />
                </div>}
              </ObjectBar>}
            </div>;
          })}
          {(mode === "style" || mode === "reenact") && !subjectImage && <div className="editor-tile" data-selected={isSubject && board.selected === "input"}>
            <button type="button" className="editor-add" data-image-id="subject" aria-label="查看主体图" aria-pressed={isSubject} disabled={locked} onClick={() => { select("subject"); choose("subject"); }}><Icon name="plus" />主体图{mode === "style" ? " · 可选" : ""}</button>
          </div>}
          {mode === "multi-reenact" && <div className="editor-tile"><button type="button" className="editor-add" disabled={locked || subjects.length >= LIMITS.subjects.max} aria-label="添加主体图" onClick={() => choose("add")}><Icon name="plus" />添加主体</button></div>}
          {mode === "session" && <div className="editor-tile"><button type="button" className="editor-add session-entry" aria-label="选择对话会话" aria-haspopup="dialog" disabled={locked} onClick={onSessions} title={sessionTitle || "选择对话会话"}><Icon name={sessionTitle ? "check" : "plus"} /><span>{sessionTitle || "选择对话会话"}</span></button></div>}
        </BoardNode>
        {mode !== "sprite" && <NoteNode>
          <TaskInstruction value={instruction} disabled={disabled || uploading || promptEditing} onChange={onInstruction} />
          {messageBar}
        </NoteNode>}
      </div>
      <div className="editor-column editor-prompt-column">
        {mode === "sprite" && sprite && onSprite
          ? <SpriteSettingsNode value={sprite} disabled={disabled || uploading || running} versions={versions} message={messageBar} onChange={onSprite} />
          : <PromptNode ref={promptNode} stale={stale} running={running && !continuous} status={status} versions={versions} editing={promptEditing}>{hasPrompt ? prompt : null}</PromptNode>}
      </div>
    </div>
    {slots.inputSettings && createPortal(<>
      <SelectField label="逆向模式" aria-label="逆向模式" value={mode} disabled={modeDisabled || uploading} onChange={event => { setSettings(false); onMode(event.target.value as Mode); }}>
        {(Object.keys(modes) as Mode[]).map(key => <option key={key} value={key}>{modes[key]}</option>)}
      </SelectField>
      {mode === "reenact" && <SelectField label="生成方式" aria-label="生成方式" className="reenact-variant" title="主体入画，画风取自主体图" value={variant} disabled={locked}
        onChange={event => void saveInput((_, adopted) => onVariant(event.target.value as ReenactVariant, adopted))}>
        {(Object.keys(reenactVariants) as ReenactVariant[]).map(key => <option key={key} value={key}>{reenactVariants[key]}</option>)}
      </SelectField>}
    </>, slots.inputSettings)}
    {slots.tools && createPortal(<button type="button" className="editor-tool" disabled={locked} aria-label={mode === "multi-reenact" ? "添加图片" : "替换参考图"} title={mode === "multi-reenact" ? "添加图片" : "替换参考图"}
      onClick={() => choose(mode === "multi-reenact" ? "add" : "reference")}><Icon name="upload" /></button>, slots.tools)}
    {action(place.chain, "chain", chainButton)}
    {action(place.reverse, "reverse", reverseButton)}
    <input hidden ref={upload} type="file" accept="image/png,image/jpeg,image/webp" multiple={mode === "multi-reenact"} aria-label="上传画布图片" onChange={event => { void readFiles([...event.target.files || []]); event.target.value = ""; }} />
  </section>;
}

/** The task instruction as a note: it keeps its natural size until the user drags its corner to give the text more room. */
function NoteNode({ children }: { children: ReactNode }) {
  const { size, resizing, grip } = useNodeResize("note");
  return <BoardNode id="note" label="任务指令" className="canvas-composer" data-resizing={resizing} data-sized={!!size} style={size && { width: size.width, height: size.height }}>
    {children}
    {grip}
  </BoardNode>;
}

/** The prompt node: bounded, resizable from its corner, scrolling its own text; editing grows it. */
function PromptNode({ ref, stale, running, status, versions, editing, children }: {
  ref: React.Ref<HTMLDivElement>; stale: boolean; running: boolean; status?: string; versions: ReactNode; editing: boolean; children: ReactNode;
}) {
  const { size = { width: 320, height: 220 }, setSize, resizing, grip } = useNodeResize("prompt", { width: 320, height: 220 });
  // Editing needs room: the node grows to at least 440 × 400 and keeps whatever the user makes larger.
  const [grown, setGrown] = useState(editing);
  if (grown !== editing) { setGrown(editing); if (editing) setSize(current => clampNodeSize("prompt", { width: Math.max(current?.width ?? 0, 440), height: Math.max(current?.height ?? 0, 400) })); }
  return <BoardNode id="prompt" ref={ref} className="editor-prompt" data-editing={editing} data-resizing={resizing} style={{ width: size.width, height: size.height }}
    label={<>提示词{stale && <i className="canvas-stale-dot" role="img" aria-label="提示词待更新" />}{versions && <span className="canvas-versions" data-no-drag>{versions}</span>}</>}>
    {/* A prompt longer than its node scrolls in place: the wheel reads it instead of panning the board. */}
    <div className="editor-prompt-card" data-board-scroll>
      {children || <p className="editor-prompt-empty" role="status">{running ? <><span className="editor-shimmer" aria-hidden="true"><LoadingEffect /></span>{status || "正在逆向提示词…"}</> : "逆向后，提示词会出现在这里"}</p>}
    </div>
    {grip}
  </BoardNode>;
}
