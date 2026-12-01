import { generationSizeDescription, inheritedGenerationSize } from "../../lib/generation-size";
import { isGenericStyle, LIMITS, MODE_LABELS as modes, VARIANT_LABELS as reenactVariants, orderedImageIds, referenceLabel, uploadProblem } from "../../lib/creation-modes.mjs";
import RecoveryAction from "./RecoveryAction";
import { taskRecovery } from "../../lib/recovery";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { normalizeImage } from "../../lib/image";
import { useGeneration } from "../../lib/use-generation";
import { shownGeneration } from "../../lib/generation-session";
import { reverseRunning, shownPartialPrompt } from "../../lib/reverse-action";
import { useInputOperation } from "../../lib/use-input-operation";
import type { Job, Mode, ReenactVariant, Selection } from "../../lib/types";
import { LANGUAGE_NAMES, hasPrompt } from "../../lib/prompt-language.mjs";
import ImagePreview from "./ImagePreview";
import LoadingPlaceholder from "./LoadingPlaceholder";
import PartialPrompt from "./PartialPrompt";
import SelectField from "./SelectField";
import Icon from "./Icon";


export default function QuickWorkspace({ pixelSize = false, revealPrompt, targetGeneration, contextKey, selection, title, mode, subjectImage: subject, referenceIndex, onImageOrder, instruction, job, disabled, modeDisabled, reverseDisabled, continuous, submitting, status, stale, cancelling, copied, lang, versions, onMode, variant = "template", onVariant, onSubject, onAvailability, onInstruction, onReference, onReferenceRotate, onSwap, onReverse, onGenerate, chainDisabled, onCancel, onCopy, onLanguage, onWorkspace, onUpdate, onGenerationViewUpdate, generationDisabled, generationHint , translating, onTranslate }: {
  pixelSize?: boolean;
  revealPrompt?: number; targetGeneration?: string; contextKey: string; selection?: Selection; title?: string; mode: Mode; subjectImage: string; instruction: string; job?: Job;
  referenceIndex: number; onImageOrder(referenceIndex: number, onSaved: () => void): Promise<void>;
  generationHint?: string; generationDisabled: boolean; disabled: boolean; modeDisabled: boolean; reverseDisabled: boolean; continuous: boolean; submitting: boolean; status?: string; stale: boolean; cancelling: boolean; copied: boolean; lang: "zh" | "en"; versions: ReactNode;
  onMode(mode: Mode): void; variant?: ReenactVariant; onVariant(variant: ReenactVariant): void | Promise<void>; onSubject(image: string, onSaved?: () => void): void | Promise<void>; onAvailability(available: boolean): void;
  onInstruction(value: string): void; onReference(file?: File): void; onReferenceRotate(image: string): Promise<void>; onSwap(id?: string): void;
  onReverse(): void; onGenerate(): void; chainDisabled: boolean; onCancel(): void; onCopy(): void; onLanguage(lang: "zh" | "en"): void; onWorkspace(): void; onUpdate(job: Job): void; onGenerationViewUpdate(): void;
  /** 补译 the shown version's missing prompt language; absent while the service is not connected. */
  translating?: boolean; onTranslate?(): void;
}) {
  const reverseActive = reverseRunning(job);
  const partialPrompt = shownPartialPrompt(job);
  // Stable action buttons preserve keyboard focus; aria-disabled requests remain guarded.
  const [selected, select] = useState<"reference" | "subject">("reference");
  const [promptOpen, setPromptOpen] = useState(false);
  const { pending: uploading, error, run: saveInput } = useInputOperation(contextKey, disabled, onAvailability);
  const subjectFile = useRef<HTMLInputElement>(null);
  const referenceFile = useRef<HTMLInputElement>(null);
  const promptToggle = useRef<HTMLButtonElement>(null);
  const subjectTab = useRef<HTMLButtonElement>(null);
  const referenceTab = useRef<HTMLButtonElement>(null);
  const focusAfterOrder = useRef(false);
  const pendingJob = useRef("");
  useEffect(() => {
    if (job?.status === "running") pendingJob.current = job.id;
    else {
      if (job?.result && !job.autoGeneration && pendingJob.current === job.id) setPromptOpen(true);
      pendingJob.current = "";
    }
  }, [job?.id, job?.status]);
  useEffect(() => { select("reference"); }, [selection?.projectId || selection?.id, mode]);
  useEffect(() => {
    if (!focusAfterOrder.current) return;
    focusAfterOrder.current = false;
    (selected === "subject" ? subjectTab : referenceTab).current?.focus({ preventScroll: true });
  }, [referenceIndex, contextKey]);
  useEffect(() => { if (revealPrompt !== undefined) setPromptOpen(true); else if (targetGeneration) setPromptOpen(false); }, [revealPrompt, targetGeneration]);
  const uploadSubject = async (file?: File) => {
    if (!file) return;
    await saveInput(async (current, adopted) => {
      const problem = uploadProblem(file);
      if (problem) throw new Error(problem);
      const image = await normalizeImage(file, LIMITS.subjectBytes);
      if (current()) await onSubject(image, adopted);
    }, { onSaved: () => { select("subject"); subjectTab.current?.focus({ preventScroll: true }); } });
  };
  const removeSubject = () => saveInput((_, adopted) => onSubject("", adopted), { onSaved: () => select("reference") });
  const rotateSubject = async (image: string) => {
    if (!await saveInput((_, adopted) => onSubject(image, adopted), { rethrow: true })) throw new Error("当前输入已切换，请重新调整图片");
  };
  const multi = mode === "multi-reenact" || mode === "session";
  const paired = mode === "style" || mode === "reenact";
  const image = selected === "subject" && paired ? subject : selection?.image;
  const label = selected === "subject" && paired ? "主体图" : referenceLabel(mode);
  const imageIds = orderedImageIds(paired && subject ? ["subject"] : [], referenceIndex);
  const imageIndex = imageIds.indexOf(selected);
  const reorder = () => saveInput(current => onImageOrder(referenceIndex === 0 ? 1 : 0, () => {
    if (current()) focusAfterOrder.current = true;
  }), { availability: "app" });
  const locked = disabled || uploading;
  return <section className="quick-workspace" aria-label="快捷逆向">
    <div className="quick-heading"><h1>{title || "选择参考图"}</h1><SelectField label="" aria-label="逆向模式" value={mode} disabled={modeDisabled || uploading} onChange={e => onMode(e.target.value as Mode)}>{Object.entries(modes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</SelectField></div>
    <div className="quick-canvas">
      {image ? <ImagePreview src={image} alt={label} rotation={{ maxBytes: selected === "subject" ? LIMITS.subjectBytes : LIMITS.referenceBytes, disabled: locked, onApply: selected === "subject" ? rotateSubject : onReferenceRotate }} />
        : selection && !selection.image && !selection.error ? <LoadingPlaceholder>正在读取参考图…</LoadingPlaceholder>
        : <button className="quick-upload" disabled={locked} onClick={() => selected === "subject" ? subjectFile.current?.click() : referenceFile.current?.click()}><Icon name="plus" />{uploading ? "正在读取…" : `上传${label}`}</button>}
    </div>
    {selection && <div className="quick-filmstrip" role="group" aria-label="图片图条">
      {imageIds.map((id, i) => <button key={id} ref={id === "subject" ? subjectTab : referenceTab} aria-label={id === "reference" ? "查看参考图" : "查看主体图"} aria-description={`图 ${i + 1}`} aria-pressed={selected === id} onClick={() => select(id as "reference" | "subject")}>{(id === "reference" ? selection.image : subject) && <img src={id === "reference" ? selection.image : subject} alt="" />}图 {i + 1} · {id === "reference" ? "参考图" : "主体图"}</button>)}
      {paired && !subject && <button ref={subjectTab} aria-label="查看主体图" aria-pressed={selected === "subject"} onClick={() => select("subject")}><Icon name="plus" />主体图{mode === "style" ? " · 可选" : ""}</button>}
    </div>}
    <div className="quick-tools">
      {versions}
      <button className="icon-button" aria-label={`替换${label}`} title={`替换${label}`} disabled={locked} onClick={() => selected === "subject" ? subjectFile.current?.click() : referenceFile.current?.click()}><Icon name="plus" /></button>
      {paired && <><button className="icon-button" aria-label="互换主体与参考" title="互换主体与参考" disabled={locked || !subject || !selection?.image} onClick={() => onSwap()}><Icon name="swap" /></button><button className="icon-button" aria-label="移除主体" title="移除主体" disabled={locked || !subject} onClick={() => void removeSubject()}><Icon name="trash" /></button></>}
      {paired && subject && <><button className="icon-button" aria-label="图片前移" title="图片前移" disabled={locked || imageIndex <= 0} onClick={() => void reorder()}>←</button><button className="icon-button" aria-label="图片后移" title="图片后移" disabled={locked || imageIndex !== 0} onClick={() => void reorder()}>→</button></>}
      {job?.result && <button ref={promptToggle} className="text-button quick-prompt-toggle" aria-expanded={promptOpen} aria-controls="quick-prompt" onClick={() => setPromptOpen(!promptOpen)}><Icon name="edit" />提示词<Icon name="chevronDown" /></button>}
    </div>
    <input ref={referenceFile} hidden type="file" accept="image/png,image/jpeg,image/webp" aria-label="上传参考图" onChange={e => { onReference(e.target.files?.[0]); e.target.value = ""; }} />
    <input ref={subjectFile} hidden type="file" accept="image/png,image/jpeg,image/webp" aria-label="上传主体图" onChange={e => { void uploadSubject(e.target.files?.[0]); e.target.value = ""; }} />
    {(error || selection?.error || job?.error || job?.autoGeneration?.error) && <p data-reminder-task={!error && job?.error && job.status === "failed" ? job.id : undefined} className="error" role="alert">{error || job?.error || job?.autoGeneration?.error || selection?.error} <RecoveryAction error={error || job?.error || job?.autoGeneration?.error || selection?.error} source={!error && job?.error ? taskRecovery(job) : undefined} /></p>}
    {multi ? <div className="quick-handoff"><span>{mode === "session" ? "会话创作在工作台继续" : "多图编排在工作台继续"}</span><button className="primary" disabled={uploading} onClick={onWorkspace}>打开工作台<Icon name="arrow" /></button></div> : selection ? <div className="quick-compose">
      {mode === "reenact" && <div className="quick-compose-head"><SelectField label="生成方式" aria-label="生成方式" className="reenact-variant" title="身材重建：仍让主体进入模板画面，画风与外观改取主体图" value={variant} disabled={locked} onChange={e => void saveInput(() => onVariant(e.target.value as ReenactVariant))}>{(Object.keys(reenactVariants) as ReenactVariant[]).map(key => <option key={key} value={key}>{reenactVariants[key]}</option>)}</SelectField></div>}
      <textarea aria-label="任务指令" rows={2} value={instruction} disabled={locked} onChange={e => onInstruction(e.target.value)} />
      {partialPrompt && <PartialPrompt text={partialPrompt} />}
      <div className="quick-submit"><span role="status">{status || (isGenericStyle(mode, !!subject) ? "添加主体图后可逆向并生图" : stale ? "输入已修改" : job?.status === "cancelled" ? "已取消" : "")}</span><div className="quick-submit-actions">
        <button className="text-button" hidden={reverseActive && continuous} disabled={!reverseActive && !submitting && (reverseDisabled || uploading)} aria-disabled={reverseActive ? cancelling : reverseDisabled || uploading} onClick={reverseActive ? cancelling ? undefined : onCancel : reverseDisabled || uploading ? undefined : onReverse}>{reverseActive ? cancelling ? "正在取消…" : "取消" : job?.result ? "更新提示词" : "仅逆向"}</button>
        <button className="primary" hidden={reverseActive && !continuous} disabled={!reverseActive && !submitting && (chainDisabled || uploading)} aria-disabled={reverseActive ? cancelling : chainDisabled || uploading} onClick={reverseActive ? cancelling ? undefined : onCancel : chainDisabled || uploading ? undefined : onGenerate}>{reverseActive ? cancelling ? "正在取消…" : "取消" : <>逆向并生图<Icon name="arrow" /></>}</button>
      </div></div>
    </div> : <p className="quick-empty-hint">也可从网页图片打开快捷面板</p>}
    {multi && reverseActive && <div className="quick-submit"><span role="status">{status}</span><button className="text-button" disabled={cancelling} onClick={onCancel}>{cancelling ? "正在取消…" : "取消"}</button></div>}
    {job?.result && <section id="quick-prompt" className="quick-prompt" hidden={!promptOpen} aria-label="当前提示词" onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setPromptOpen(false); promptToggle.current?.focus(); } }}>
      <div className="quick-prompt-head"><div className="language-tabs"><button aria-pressed={lang === "zh"} onClick={() => onLanguage("zh")}>中</button><button aria-pressed={lang === "en"} onClick={() => onLanguage("en")}>EN</button></div><button className="text-button" data-copied={copied} disabled={!hasPrompt(job.result, lang)} onClick={onCopy}>{copied ? "已复制" : "复制"}</button></div>
      {hasPrompt(job.result, lang) ? <p className="quick-prompt-text" data-reminder-task={job.id}>{lang === "zh" ? job.result.promptZh : job.result.promptEn}</p>
        : <p className="quick-prompt-text" data-reminder-task={job.id} role="status">此版本还没有{LANGUAGE_NAMES[lang]}提示词。 <TranslateButton translating={translating} onTranslate={onTranslate} /></p>}
      <button className="text-button" onClick={onWorkspace}>完整编辑<Icon name="arrow" /></button>
    </section>}
    {job && <QuickResult pixelSize={pixelSize} key={job.id} targetGeneration={targetGeneration} job={job} lang={lang} subject={subject} disabled={generationDisabled || uploading} hint={generationHint} onSubject={() => subjectFile.current?.click()} onReverse={onReverse} translating={translating} onTranslate={onTranslate} onUpdate={onUpdate} onGenerationViewUpdate={onGenerationViewUpdate} onWorkspace={onWorkspace} />}
  </section>;
}

function TranslateButton({ translating = false, onTranslate }: { translating?: boolean; onTranslate?(): void }) {
  return <button className="text-button" disabled={!onTranslate || translating} onClick={onTranslate}>{translating ? "正在补译…" : "补译"}</button>;
}

function QuickResult({ pixelSize, targetGeneration, job, lang, subject, disabled, hint, translating, onTranslate, onSubject, onReverse, onUpdate, onGenerationViewUpdate, onWorkspace }: { pixelSize: boolean; targetGeneration?: string; hint?: string; translating?: boolean; onTranslate?(): void; onSubject(): void; onReverse(): void; job: Job; lang: "zh" | "en"; subject: string; disabled: boolean; onUpdate(job: Job): void; onGenerationViewUpdate(): void; onWorkspace(): void }) {
  const running = job.generations?.some(item => item.status === "running");
  const generation = shownGeneration(job, targetGeneration);
  const controls = useGeneration({ job, lang, disabled, subjectImage: subject, generation, allowMulti: false,
    pixelSize: pixelSize, ...(pixelSize ? { imageSize: inheritedGenerationSize(true, generation || job.autoGeneration) } : { aspectRatio: inheritedGenerationSize(false, generation || job.autoGeneration) }), onUpdate, onViewUpdate: onGenerationViewUpdate });
  const { generic, incomplete, missing, inputsReady, recovery, asset, busy: cancelling } = controls;
  const error = controls.error || controls.imageError;
  const key = `${job.id}:${generation?.id}`;
  if (!job.result) return null;
  return <section className="quick-result" aria-label="当前生图结果"><div className="quick-result-head"><strong>生成结果</strong><button className="text-button" onClick={onWorkspace}>工作台查看<Icon name="arrow" /></button></div>
    {asset?.key === key && generation?.status === "completed" ? <ImagePreview data-reminder-task={generation.id} src={asset.image} alt="当前生成结果" /> : generation ? <p data-reminder-task={generation.status === "failed" ? generation.id : undefined} role="status">{generation?.status === "running" ? generation?.stage || "正在生成图片…" : generation?.resultSavePending ? "图片等待保存" : generation?.status === "failed" ? "图片生成失败" : generation?.status === "cancelled" ? "图片生成已取消" : "正在读取结果…"}</p> : null}
    {generation && <p className="hint">{generationSizeDescription(generation)}</p>}
    {recovery && <p className="hint" role="status">图片已生成，重试保存不会再次生图；服务重启后未落盘的结果可能无法恢复。</p>}
    {(error || generation?.error) && <p className="error" role="alert">{error || generation?.error} <RecoveryAction error={error || generation?.error} /></p>}
    {!running && job.mode !== "multi-reenact" && (generic || incomplete || missing || !inputsReady || hint) && <p className="quick-generation-hint" role="status">{!inputsReady ? <>先添加主体图 <button className="text-button" onClick={onSubject}>上传主体</button></> : missing && !generic ? <>此版本还没有{LANGUAGE_NAMES[lang]}提示词 <TranslateButton translating={translating} onTranslate={onTranslate} /></> : generic || incomplete ? <>需要专属提示词 <button className="text-button" onClick={onReverse}>重新逆向</button></> : hint}</p>}
    {recovery ? <button className="primary" disabled={cancelling} onClick={() => void controls.save(recovery)}>{cancelling ? "正在保存…" : "重试保存"}</button> : generation?.status === "running" ? <button className="text-button" disabled={cancelling} onClick={() => void controls.act(true)}>{cancelling ? "正在取消…" : "取消生图"}</button> : job.mode !== "multi-reenact" && <button className="primary" disabled={cancelling || !controls.canGenerate} onClick={() => void controls.act(false)}>{cancelling ? "正在提交…" : job.generations?.length ? "再生成图片" : "生成图片"}<Icon name="arrow" /></button>}
  </section>;
}
