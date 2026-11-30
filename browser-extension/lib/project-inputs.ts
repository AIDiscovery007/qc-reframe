import { LIMITS, subjectShape } from "./creation-modes.mjs";
import { viewScope, type CreationAction, type createInputWriter, type resolveCreation } from "./creation-context.ts";
import type { SurfaceView } from "./surface-sync.ts";
import { adaptDefaultInstruction } from "./task-instruction.ts";
import type { Job, Mode, MultiSubject, Project, ReenactVariant, Selection } from "./types";

type Ref<T> = { current: T };

/** What a surface knows about the open project's durable inputs during one render. */
export type InputView = {
  project?: Project;
  selection?: Selection;
  viewsReady: boolean;
  inputRevisions: Record<string, number>;
  /** Bumped by every explicit open, so reopening the same revision still rehydrates. */
  reload: number;
};
export type ProjectInputsEnv = {
  request<T>(message: Record<string, unknown>): Promise<T>;
  selectionRevision: Ref<number>;
  dispatchCreation(action: CreationAction): void;
  setSelection(value: Selection | undefined): void;
  setError(value: string): void;
};

/** A loaded working input is never replaced silently when another window committed a newer revision. */
export const inputConflict = (selection: Selection | undefined, project: Project | undefined) =>
  !!selection?.inputs && (project?.inputRevision || 0) > (selection.inputRevision || 0);

export const hydrationDependencies = ({ project, selection, viewsReady, reload }: InputView) =>
  [project?.id, project?.inputRevision, viewsReady, selection?.id, reload];

/** Loads durable inputs for the open project once per revision; returns the effect cleanup. */
export function hydrateProjectInput(env: ProjectInputsEnv, view: InputView) {
  const { project, selection, viewsReady, inputRevisions } = view;
  if (!project || !viewsReady) return;
  const id = project.id, revision = project.inputRevision || 0;
  if (revision <= (inputRevisions[id] ?? 0) && selection?.inputs !== undefined) return;
  if (inputConflict(selection, project)) { env.setError("项目输入已在其他窗口更新，请重新打开项目后继续。"); return; }
  let cancelled = false;
  const snapshot = env.selectionRevision.current;
  void env.request<Selection>({ type: "alchemy:project-reference", id }).then(next => {
    if (cancelled || snapshot !== env.selectionRevision.current) return;
    env.dispatchCreation({ type: "adopt", selection: next });
    env.setSelection({ ...next, inputs: next.inputs || {} });
  }).catch(error => { if (!cancelled) env.setError(error.message); });
  return () => { cancelled = true; };
}

/** Loads a historical job's frozen reference once; a navigation cleanup discards the late snapshot. */
export function restoreJobReference(env: {
  request<T>(message: Record<string, unknown>): Promise<T>;
  setReferences(update: (items: Record<string, Selection>) => Record<string, Selection>): void;
  setReferenceErrors(update: (items: Record<string, string>) => Record<string, string>): void;
}, job: Job | undefined, known: boolean) {
  if (!job || known) return;
  let cancelled = false;
  void env.request<Selection>({ type: "alchemy:reference", id: job.id }).then(
    value => { if (!cancelled) env.setReferences(items => ({ ...items, [job.id]: value })); },
    (error: Error) => { if (!cancelled) env.setReferenceErrors(items => ({ ...items, [job.id]: error.message })); },
  );
  return () => { cancelled = true; };
}

type CreationView = Pick<ReturnType<typeof resolveCreation>,
  "image" | "instruction" | "subjectImage" | "subjects" | "referenceIndex" | "variant" | "sessions" | "job">;
/** Fields a save changes; everything left out keeps the mode's current input. An explicit `image: undefined` keeps the stored reference. */
export type InputChange = {
  image?: string; instruction?: string; subjectImage?: string; subjects?: MultiSubject[];
  sessionIds?: string[]; referenceIndex?: number; variant?: ReenactVariant; onSaved?: () => void;
};
export type InputActionsEnv = ProjectInputsEnv & {
  workspace: boolean;
  referenceContext: { readonly current: object };
  inputWriter: ReturnType<typeof createInputWriter>;
  normalizeImage(image: Blob, maxBytes: number): Promise<string>;
  readImage(url: string): Promise<Blob>;
  setBusy(value: boolean): void;
  setView(value: SurfaceView): void;
  setNewProjectOpen(value: boolean): void;
  setProjectMode(projectId: string | undefined, mode: Mode): void;
  reloadProject(): void;
};
export type InputActionsView = {
  selection?: Selection;
  mode: Mode;
  busy: boolean;
  blocked: boolean;
  context(mode: Mode): CreationView;
};

const UPLOAD_TYPES = ["image/png", "image/jpeg", "image/webp"];
const REFUSED = "当前无法修改图片，请稍后重试";

/**
 * Every change to the open project's durable input. A save reports its failure only while the user still sees
 * the input it was made for, so a superseded change never shows its error on another image.
 */
export function projectInputActions(env: InputActionsEnv, view: InputActionsView) {
  const captureView = () => viewScope(env.referenceContext, env.selectionRevision);
  const readUpload = (file: Blob) => {
    if (!UPLOAD_TYPES.includes(file.type) || file.size > 20 * 1024 * 1024) throw new Error("请上传不超过 20 MB 的 PNG、JPEG 或 WebP 图片");
    return env.normalizeImage(file, LIMITS.referenceBytes);
  };

  const refused = () => view.blocked || env.inputWriter.pending || !view.selection?.projectId;

  const save = async (mode: Mode, change: InputChange = {}) => {
    const { selection } = view;
    if (refused() || !selection?.projectId) throw new Error(REFUSED);
    const context = view.context(mode), shown = captureView();
    const image = "image" in change ? change.image : context.image;
    const subjectImage = change.subjectImage ?? context.subjectImage, subjects = change.subjects ?? context.subjects;
    const variant = change.variant ?? context.variant;
    // The count is the images actually sent, matching the bridge's own image order.
    const shape = subjectShape(mode, !!subjectImage);
    const subjectCount = shape === "many" ? subjects.length : shape === "one" && subjectImage ? 1 : 0;
    const referenceIndex = Math.min(change.referenceIndex ?? context.referenceIndex, subjectCount);
    const instruction = adaptDefaultInstruction(change.instruction ?? context.instruction, mode, subjectCount, referenceIndex, variant);
    const sessionIds = mode === "session" ? change.sessionIds ?? context.sessions.map(item => item.id) : undefined;
    env.setBusy(true);
    try {
      await env.inputWriter.save({ selection, mode, referenceJobId: context.job?.id, image, instruction, subjectImage, subjects,
        sessionIds, referenceIndex, variant }, next => {
        env.selectionRevision.current++;
        env.dispatchCreation({ type: "adopt", selection: next, savedMode: mode });
        env.setSelection(next); env.setError(""); env.reloadProject();
        env.setView("editor");
        change.onSaved?.();
      });
    } catch (error) {
      if (shown()) env.setError((error as Error).message);
      throw error;
    } finally { env.setBusy(false); }
  };

  /** Saves for an action no caller awaits: a refusal is reported here, a later failure by save itself. */
  const saveUnawaited = async (change: InputChange) => {
    if (refused()) { env.setError(REFUSED); return; }
    await save(view.mode, change).catch(() => {});
  };

  /** Uploads a reference as a new project; the quick panel carries its typed instruction and subject over. */
  const uploadReference = async (file?: Blob) => {
    if (!file || view.busy) return;
    const shown = captureView(), { mode } = view;
    env.setBusy(true); env.setError("");
    try {
      const image = await readUpload(file);
      if (!shown()) return;
      const next = await env.request<Selection>({ type: "alchemy:upload-reference", image });
      if (!shown()) throw new Error("当前输入已切换，请重新选择图片");
      if (!env.workspace && next.projectId && view.selection) {
        const context = view.context(mode);
        env.dispatchCreation({ type: "edit", key: `${next.projectId}:${mode}`, version: "new", instruction: context.instruction,
          subjectImage: subjectShape(mode, true) === "none" ? undefined : context.subjectImage });
      }
      env.selectionRevision.current++;
      env.setProjectMode(next.projectId, mode);
      env.setSelection(next); env.setView("editor"); env.setNewProjectOpen(false);
    } catch (error) { env.setError((error as Error).message); }
    finally { env.setBusy(false); }
  };

  return {
    save,
    uploadReference,
    /** Replaces the open project's reference; without a project it starts one. */
    async replaceReference(file?: Blob) {
      if (!view.selection?.projectId) return uploadReference(file);
      if (!file || view.busy) return;
      const shown = captureView();
      env.setBusy(true); env.setError("");
      let image: string;
      try { image = await readUpload(file); }
      catch (error) { if (shown()) env.setError((error as Error).message); return; }
      finally { env.setBusy(false); }
      if (shown()) await saveUnawaited({ image });
    },
    async rotateReference(image: string) {
      if (!view.context(view.mode).image) throw new Error(REFUSED);
      await save(view.mode, { image });
    },
    chooseSessions: (sessionIds: string[]) => save("session", { image: undefined, subjectImage: "", subjects: [], sessionIds }),
    /** The reference keeps its place behind the subjects that were before it and remain. */
    changeSubjects(subjects: MultiSubject[]) {
      const context = view.context("multi-reenact");
      const referenceIndex = context.subjects.slice(0, context.referenceIndex).filter(item => subjects.some(next => next.id === item.id)).length;
      return save("multi-reenact", { subjectImage: "", subjects, referenceIndex });
    },
    /** The subject becomes the reference; the old reference becomes the subject, shrunk only past the subject limit. */
    async swapImages(subjectId?: string) {
      const { mode } = view, context = view.context(mode), reference = context.image;
      const image = mode === "multi-reenact" ? context.subjects.find(item => item.id === subjectId)?.subjectImage : context.subjectImage;
      if (subjectShape(mode, true) === "none" || view.blocked || !reference || !image) return;
      const shown = captureView();
      let subject: string;
      try {
        const blob = await env.readImage(reference);
        subject = blob.size <= LIMITS.subjectBytes ? reference : await env.normalizeImage(blob, LIMITS.subjectBytes);
      } catch (error) {
        if (shown()) env.setError((error as Error).message || "无法互换图片，请重试");
        return;
      }
      if (!shown()) return;
      await saveUnawaited({ image, subjectImage: subject, subjects: context.subjects.map(item => item.id === subjectId
        ? { ...item, subjectImage: subject, role: "自动", detail: "" } : item) });
    },
  };
}
