import { isGenericStyle, LIMITS, takesSubject } from "./creation-modes.ts";
import { requestedImageSize, validImageSizeRequest } from "./image-size.ts";
import { validAspectRatio } from "./generation-request.ts";
import { groupMembers } from "./generation-groups.ts";
import { editRequested, validEditProfile, type EditRequest } from "./recreate-edit.ts";
import { isRecord } from "./unknown-value.ts";
import type { AspectRatio, Generation, ImageSize, Job, MultiSubject } from "./types";

export type GenerationInput = {
  job: Job; lang: "zh" | "en"; disabled: boolean; subjectImage?: string; subjects?: MultiSubject[];
  aspectRatio?: AspectRatio; imageSize?: ImageSize; pixelSize?: boolean; allowMulti?: boolean; requestPending?: boolean;
  /** 本次生成的张数，1–8；缺省为 1。 */
  count?: number;
  /** 完整复刻原图编辑的修改项；缺省为文生图。 */
  edit?: EditRequest;
};
export type GenerationCallbacks = {
  // Data and originating drawer settlement survive navigation; view selection does not.
  onUpdate(job: Job, subjectImage?: string, subjects?: MultiSubject[]): void;
  onViewUpdate?(): void;
  onRequestState?(pending: boolean, error?: string): void;
};
type Asset = { key: string; image: string; path?: string; width?: number; height?: number };
type Reference = { key: string; image: string; subjects?: MultiSubject[]; referenceIndex?: number };
type Snapshot = {
  busy: boolean; submitting: boolean; error: string;
  asset?: Asset; imageError: string; original?: Reference; comparisonError: string;
};
type Request = <T>(message: Record<string, unknown>) => Promise<T>;

export function generationReadiness({ job, lang, disabled, subjectImage, subjects, aspectRatio, imageSize, pixelSize = false, allowMulti = true, requestPending }: GenerationInput) {
  const running = job.generations?.find(item => item.status === "running");
  // Cancelling the running image cancels the rest of its group.
  const remaining = running ? groupMembers(job.generations, running).filter(item => item.status === "running").length : 0;
  const recovery = job.generations?.find(item => item.resultSavePending);
  const multi = job.mode === "multi-reenact";
  const inputsReady = !takesSubject(job.mode) || (multi
    ? !!subjects && subjects.length >= LIMITS.subjects.min && subjects.length <= LIMITS.subjects.max && subjects.every(item => !!item.subjectImage)
    : !!subjectImage);
  const generic = isGenericStyle(job.mode, !!job.reenact);
  const incomplete = /\[SUBJECT\]/i.test((lang === "zh" ? job.result?.promptZh : job.result?.promptEn) || "");
  const validRatio = validAspectRatio(aspectRatio);
  const validSize = pixelSize ? aspectRatio === undefined && validImageSizeRequest(imageSize) : imageSize === undefined && validRatio;
  // 原图编辑只用于逆向时扫描出可编辑元素的完整复刻版本。
  const editable = job.mode === "recreate" && validEditProfile(job.result?.editProfile);
  return { running, remaining, recovery, multi, inputsReady, generic, incomplete, validRatio, validSize, editable,
    canGenerate: !!job.result && job.autoGeneration?.status !== "pending" && !disabled && !requestPending && !running && !recovery && inputsReady && !generic && !incomplete && validSize && (allowMulti || !multi) };
}

/** The generation a result view shows: the one the user picked, else the running one, else the latest. */
export const shownGeneration = (job: Pick<Job, "generations">, targetGeneration?: string) =>
  job.generations?.find(item => item.id === targetGeneration) || job.generations?.find(item => item.status === "running") || job.generations?.at(-1);

// One mounted prompt version owns its reads and view state. Submission callbacks
// remain bound to that version after navigation, so its pending drawer can settle.
export function createGenerationSession(jobId: string, request: Request) {
  let state: Snapshot = { busy: false, submitting: false, error: "", imageError: "", comparisonError: "" };
  let active = true, lifecycle = 0, imageRead = 0, referenceRead = 0;
  const listeners = new Set<() => void>();
  const update = (patch: Partial<Snapshot>) => {
    state = { ...state, ...patch };
    if (active) listeners.forEach(listener => listener());
  };
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    activate() {
      active = true;
      return () => { active = false; lifecycle++; imageRead++; referenceRead++; };
    },
    async act(input: GenerationInput, cancel: boolean, callbacks: GenerationCallbacks) {
      const readiness = generationReadiness(input);
      if (!active || input.job.id !== jobId || state.busy || input.requestPending || (cancel ? !readiness.running : !readiness.canGenerate)) return false;
      if (!cancel && input.edit !== undefined && !(readiness.editable && editRequested(input.edit))) return false;
      const epoch = lifecycle;
      const subjectImage = !cancel && takesSubject(input.job.mode) ? input.subjectImage : undefined;
      const subjects = !cancel && readiness.multi ? input.subjects?.map(subject => ({ ...subject })) : undefined;
      const imageSize = input.pixelSize ? requestedImageSize(input.imageSize) : undefined;
      // 空白项表示「保持不变」，不发送。
      const edit = !cancel && input.edit ? {
        changes: input.edit.changes.filter(change => change.value.trim()).map(({ id, value }) => ({ id, value: value.trim() })),
        ...(input.edit.note?.trim() ? { note: input.edit.note.trim() } : {}),
      } : undefined;
      const message = cancel ? { type: "alchemy:generation-cancel", id: jobId, generationId: readiness.running!.id }
        : { type: "alchemy:generate", id: jobId, language: input.lang, ...(input.count && input.count > 1 ? { count: input.count } : {}),
          ...(input.aspectRatio ? { aspectRatio: { ...input.aspectRatio } } : {}),
          ...(imageSize ? { imageSize } : {}),
          ...(readiness.multi ? { subjects } : subjectImage !== undefined ? { subjectImage } : {}),
          ...(edit ? { edit } : {}) };
      update({ busy: true, submitting: !cancel, error: "" });
      let failure = "";
      try {
        if (!cancel) callbacks.onRequestState?.(true);
        const job = await request<Job>(message);
        callbacks.onUpdate(job, subjectImage, subjects);
        if (active && epoch === lifecycle) callbacks.onViewUpdate?.();
        return active && epoch === lifecycle;
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
        if (active && epoch === lifecycle) update({ error: failure });
        return false;
      } finally {
        update({ busy: false, submitting: false });
        if (!cancel) callbacks.onRequestState?.(false, failure);
      }
    },
    async save(generation: Generation, callbacks: GenerationCallbacks) {
      if (!active || state.busy || !generation.resultSavePending) return false;
      const epoch = lifecycle;
      update({ busy: true, error: "" });
      try {
        const job = await request<Job>({ type: "alchemy:save-generation", jobId, generationId: generation.id });
        callbacks.onUpdate(job);
        if (active && epoch === lifecycle) callbacks.onViewUpdate?.();
        return active && epoch === lifecycle;
      } catch (error) {
        if (active && epoch === lifecycle) update({ error: error instanceof Error ? error.message : String(error) });
        return false;
      } finally { update({ busy: false }); }
    },
    loadImage(generation?: Generation) {
      const revision = ++imageRead;
      update({ asset: undefined, imageError: "" });
      if (generation?.status === "completed") void request<Omit<Asset, "key">>({ type: "alchemy:generation-image", id: jobId, generationId: generation.id }).then(
        asset => { if (active && revision === imageRead) update({ asset: { ...asset, key: `${jobId}:${generation.id}` } }); },
        (error: unknown) => { if (active && revision === imageRead) update({ imageError: isRecord(error) && typeof error.message === "string" ? error.message : String(error) }); },
      );
      return () => { if (revision === imageRead) imageRead++; };
    },
    loadReference(generation?: Generation) {
      const revision = ++referenceRead;
      update({ original: undefined, comparisonError: "" });
      if (generation) void request<Omit<Reference, "key">>({ type: "alchemy:generation-reference", id: jobId, generationId: generation.id }).then(
        original => { if (active && revision === referenceRead) update({ original: { ...original, key: `${jobId}:${generation.id}` } }); },
        (error: unknown) => { if (active && revision === referenceRead) update({ comparisonError: isRecord(error) && typeof error.message === "string" ? error.message : String(error) }); },
      );
      return () => { if (revision === referenceRead) referenceRead++; };
    },
  };
}
