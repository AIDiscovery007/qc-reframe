import { acceptsVariant, admitSpriteSettings, isGenericStyle, LIMITS, subjectShape } from "./creation-modes.ts";
import { spriteSettingsProblem } from "./sprite.ts";
import { creationKey, type resolveCreation } from "./creation-context.ts";
import { requestedImageSize } from "./image-size.ts";
import type { SurfaceStore } from "./surface-store";
import type { Job, Mode, Selection, SubjectInput } from "./types";

export function deriveReverseAction({ mode, context, hasSelection, referenceError, subjectUnavailable,
  blocked, generationBlocked, promptEditing, sizeValid }: {
  mode: Mode;
  context: ReturnType<typeof resolveCreation>;
  hasSelection: boolean;
  referenceError?: string;
  subjectUnavailable: boolean;
  blocked: boolean;
  generationBlocked: boolean;
  promptEditing: boolean;
  sizeValid: boolean;
}) {
  const { job, image, subjectImage, subjects, instruction, subjectError } = context;
  const instructionStale = context.instructionStale || context.orderStale || context.variantStale;
  const genericPrompt = !!job?.result && isGenericStyle(mode, !!job.reenact);
  const needsPrompt = !job?.result || instructionStale || (mode === "multi-reenact" && context.multiStale) || genericPrompt;
  const genericHint = isGenericStyle(mode, !!subjectImage) ? "添加主体图后可逆向并生图；也可仅逆向通用风格" : "";
  const reverseHint = !hasSelection ? "先选择一张参考图。" : referenceError ? "历史参考图不可用，请重新上传参考图。" : !image ? "等待参考图读取完成。"
    : subjectError ? subjectError
    : subjectUnavailable ? "主体图尚未就绪，请完成上传。"
    : mode === "reenact" && !subjectImage ? "先上传主体图。"
    : mode === "multi-reenact" && (subjects.length < LIMITS.subjects.min || subjects.some(item => !item.subjectImage)) ? `请添加至少 ${LIMITS.subjects.min} 张可用的主体图。`
    : mode === "session" && !context.sessions.length ? "先选择对话会话。"
    // 互动精灵 plans from its settings; its instruction is not shown and never blocks.
    : mode === "sprite" ? spriteSettingsProblem(context.sprite) || ""
    : !instruction.trim() ? "填写任务指令后可生成提示词。"
    : "";
  const reverseDisabled = blocked || !!reverseHint || promptEditing;
  // 互动精灵 makes only its 定稿帧 after the reverse, at its own size, so the size fields do not apply.
  const chainDisabled = reverseDisabled || generationBlocked || isGenericStyle(mode, !!subjectImage) || (mode !== "sprite" && !sizeValid);
  let reenact: SubjectInput | undefined;
  const shape = subjectShape(mode, !!subjectImage);
  if (shape === "many") reenact = { subjects, basePrompt: instruction };
  else if (shape === "one" && subjectImage)
    reenact = { subjectImage, basePrompt: instruction, ...(context.variant === "figure" && acceptsVariant(mode, "figure") ? { variant: "figure" as const } : {}) };
  return { instructionStale, genericPrompt, needsPrompt, subjectError, genericHint, reverseHint, reverseDisabled, chainDisabled, reenact };
}

/** The reverse request an accepted click submits, or nothing when the chosen action is disabled. */
export function reverseSubmission(action: ReturnType<typeof deriveReverseAction>, generate: boolean) {
  if (generate ? action.chainDisabled : action.reverseDisabled) return;
  return { reenact: action.reenact, generate };
}

type ReverseIo = {
  request<T>(message: Record<string, unknown>): Promise<T>;
  /** Waits for the open project's input save in flight, if any; false when it did not commit. */
  settled(): Promise<boolean>;
};

/**
 * Submits the shown input for reverse (and generation when asked). The job is always recorded in its project;
 * the surface opens it, or shows a failure, only while the user still sees the input it was started from.
 * Visibility is judged before the job is recorded, because recording a newer job changes the shown version.
 *
 * A quiet input save (互动精灵 settings) may still be in flight: the service commits it before answering, so a start sent
 * meanwhile would carry the old input revision and be refused. The start waits for that save and is made from the input
 * it produced; a save that fails starts nothing and its own error stays shown. One click submits once.
 */
export async function submitReverse(store: SurfaceStore, io: ReverseIo, generate = false) {
  if (store.starting.current || !reverseSubmission(store.derived().reverseAction, generate)) return;
  store.starting.current = true;
  try {
    const clicked = store.derived(), project = clicked.selection?.projectId, mode = clicked.mode;
    if (!await io.settled()) return;
    const now = store.derived();
    // The user left the project or path while the save finished: the click no longer applies.
    if (now.selection?.projectId !== project || now.mode !== mode) return;
    await startReverse(store, io, generate);
  } finally { store.starting.current = false; }
}

async function startReverse(store: SurfaceStore, io: ReverseIo, generate: boolean) {
  const { selection, activeProject: project, mode, context, blocked, reverseAction, targetSize } = store.derived();
  const submission = reverseSubmission(reverseAction, generate);
  if (!submission || !selection || !context.image || !project || blocked) return;
  const shown = store.scope();
  const { lang: language, channel: { magpie: pixelSize } } = store.getState();
  const size = pixelSize ? requestedImageSize(targetSize) : targetSize;
  store.update({ busy: true, error: "" });
  try {
    const value = await io.request<{ selection: Selection; currentSelection: Selection; job: Job }>({
      type: "alchemy:start", referenceIndex: context.referenceIndex, id: selection.id, projectId: project.id, mode,
      reenact: submission.reenact, instruction: context.instruction,
      ...(mode === "session" ? { sessionIds: context.sessions.map(item => item.id) } : {}),
      ...(mode === "sprite" ? { sprite: admitSpriteSettings(context.sprite) } : {}),
      inputRevision: selection.inputRevision || 0, referenceJobId: context.job?.id,
      ...(generate ? { generation: { language, ...(size && mode !== "sprite" ? pixelSize ? { imageSize: { ...size } } : { aspectRatio: { ...size } } : {}) } } : {}),
    });
    const visible = shown();
    store.update(({ references }) => ({ references: { ...references, [value.job.id]: value.selection } }));
    store.recordJob(value.job);
    if (!visible) return;
    store.selectionRevision.current++;
    store.update(current => ({ ...(generate ? { continuousJobId: value.job.id } : {}),
      selection: current.selection?.id === selection.id ? value.currentSelection : current.selection }));
    store.dispatch({ type: "revision", projectId: project.id, revision: value.currentSelection.inputRevision || 0 });
    store.dispatch({ type: "select", key: creationKey(project.id, mode), version: value.job.id });
  } catch (error) { if (shown()) store.update({ error: (error as Error).message }); }
  finally { store.update({ busy: false }); }
}

export const reverseRunning = (job?: Job) => job?.status === "running" || job?.autoGeneration?.status === "pending";
/** The job still holds the service: its reverse step or any of its generations is running. */
export const jobActive = (job?: Job) => reverseRunning(job) || !!job?.generations?.some(item => item.status === "running");

/**
 * Cancels the reverse step of the job captured at click time. The per-task lock is synchronous, so a
 * repeated click before the response cannot send a second request, and other tasks stay cancellable.
 */
export function createReverseCancellation(io: {
  request<T>(message: Record<string, unknown>): Promise<T>;
  onUpdate(job: Job): void;
  onError(message: string): void;
  onPending(ids: string[]): void;
}) {
  const pending = new Set<string>();
  return async (job?: Job) => {
    if (!job || !reverseRunning(job) || pending.has(job.id)) return;
    pending.add(job.id);
    io.onPending([...pending]);
    io.onError("");
    try { io.onUpdate(await io.request<Job>({ type: "alchemy:cancel", id: job.id })); }
    catch (e) { io.onError((e as Error).message); }
    finally {
      pending.delete(job.id);
      io.onPending([...pending]);
    }
  };
}
