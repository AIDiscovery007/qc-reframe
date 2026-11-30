import { LIMITS } from "./creation-modes.mjs";
import { viewScope, type CreationAction, type resolveCreation } from "./creation-context.ts";
import { requestedImageSize } from "./image-size.mjs";
import type { AspectRatio, Job, Mode, Project, Selection, SubjectInput } from "./types";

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
  const genericPrompt = !!job?.result && mode === "style" && !job.reenact;
  const needsPrompt = !job?.result || instructionStale || (mode === "multi-reenact" && context.multiStale) || genericPrompt;
  const genericHint = mode === "style" && !subjectImage ? "添加主体图后可逆向并生图；也可仅逆向通用风格" : "";
  const reverseHint = !hasSelection ? "先选择一张参考图。" : referenceError ? "历史参考图不可用，请重新上传参考图。" : !image ? "等待参考图读取完成。"
    : subjectError ? subjectError
    : subjectUnavailable ? "主体图尚未就绪，请完成上传。"
    : mode === "reenact" && !subjectImage ? "先上传主体图。"
    : mode === "multi-reenact" && (subjects.length < LIMITS.subjects.min || subjects.some(item => !item.subjectImage)) ? `请添加至少 ${LIMITS.subjects.min} 张可用的主体图。`
    : mode === "session" && !context.sessions.length ? "先选择对话会话。"
    : !instruction.trim() ? "填写任务指令后可生成提示词。"
    : "";
  const reverseDisabled = blocked || !!reverseHint || promptEditing;
  const chainDisabled = reverseDisabled || generationBlocked || (mode === "style" && !subjectImage) || !sizeValid;
  let reenact: SubjectInput | undefined;
  if (mode === "multi-reenact") reenact = { subjects, basePrompt: instruction };
  else if ((mode === "style" || mode === "reenact") && subjectImage)
    reenact = { subjectImage, basePrompt: instruction, ...(mode === "reenact" && context.variant === "figure" ? { variant: "figure" as const } : {}) };
  return { instructionStale, genericPrompt, needsPrompt, subjectError, genericHint, reverseHint, reverseDisabled, chainDisabled, reenact };
}

/** The reverse request an accepted click submits, or nothing when the chosen action is disabled. */
export function reverseSubmission(action: ReturnType<typeof deriveReverseAction>, generate: boolean) {
  if (generate ? action.chainDisabled : action.reverseDisabled) return;
  return { reenact: action.reenact, generate };
}

type Ref<T> = { current: T };
export type ReverseEnv = {
  request<T>(message: Record<string, unknown>): Promise<T>;
  referenceContext: { readonly current: object };
  selectionRevision: Ref<number>;
  /** Held from click to response, so a repeated click never sends a second request. */
  starting: Ref<boolean>;
  setBusy(value: boolean): void;
  setError(value: string): void;
  setReferences(update: (items: Record<string, Selection>) => Record<string, Selection>): void;
  onJob(job: Job): void;
  setSelection(update: (current: Selection | undefined) => Selection | undefined): void;
  dispatchCreation(action: CreationAction): void;
  setContinuousJobId(id: string): void;
  setCopied(value: boolean): void;
};
export type ReverseView = {
  selection?: Selection;
  project?: Project;
  mode: Mode;
  blocked: boolean;
  action: ReturnType<typeof deriveReverseAction>;
  context: Pick<ReturnType<typeof resolveCreation>, "image" | "instruction" | "referenceIndex" | "sessions" | "job">;
  /** Magpie takes the requested pixel size; other channels take the ratio. */
  generation: { language: string; pixelSize: boolean; size?: AspectRatio };
};

/**
 * Submits the shown input for reverse (and generation when asked). The job is always recorded in its project;
 * the view opens it, or shows a failure, only while the user still sees the input it was started from.
 */
export async function submitReverse(env: ReverseEnv, view: ReverseView, generate = false) {
  const submission = reverseSubmission(view.action, generate);
  const { selection, project, mode, context } = view;
  if (!submission || !selection || !context.image || !project || view.blocked || env.starting.current) return;
  env.starting.current = true;
  const shown = viewScope(env.referenceContext, env.selectionRevision);
  const { language, pixelSize } = view.generation;
  const size = pixelSize ? requestedImageSize(view.generation.size) : view.generation.size;
  env.setBusy(true); env.setError("");
  try {
    const value = await env.request<{ selection: Selection; currentSelection: Selection; job: Job }>({
      type: "alchemy:start", referenceIndex: context.referenceIndex, id: selection.id, projectId: project.id, mode,
      reenact: submission.reenact, instruction: context.instruction,
      ...(mode === "session" ? { sessionIds: context.sessions.map(item => item.id) } : {}),
      inputRevision: selection.inputRevision || 0, referenceJobId: context.job?.id,
      ...(generate ? { generation: { language, ...(size ? pixelSize ? { imageSize: { ...size } } : { aspectRatio: { ...size } } : {}) } } : {}),
    });
    env.setReferences(items => ({ ...items, [value.job.id]: value.selection }));
    env.onJob(value.job);
    if (!shown()) return;
    if (generate) env.setContinuousJobId(value.job.id);
    env.selectionRevision.current++;
    env.setSelection(current => current?.id === selection.id ? value.currentSelection : current);
    env.dispatchCreation({ type: "revision", projectId: project.id, revision: value.currentSelection.inputRevision || 0 });
    env.dispatchCreation({ type: "select", key: `${project.id}:${mode}`, version: value.job.id });
    env.setCopied(false);
    if (generate && !value.job.autoGeneration) env.setError("本机服务尚未支持连续生图，本次已提交仅逆向。请在任务结束后重启服务；提示词完成后可单独生图。");
  } catch (error) { if (shown()) env.setError((error as Error).message); }
  finally { env.starting.current = false; env.setBusy(false); }
}

export const reverseRunning = (job?: Job) => job?.status === "running" || job?.autoGeneration?.status === "pending";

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
