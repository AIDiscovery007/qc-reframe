import { LIMITS, subjectShape, uploadProblem } from "./creation-modes.mjs";
import { creationKey, type createInputWriter } from "./creation-context.ts";
import { adaptDefaultInstruction } from "./task-instruction.ts";
import type { SurfaceFacts, SurfaceState, SurfaceStore } from "./surface-store";
import type { Mode, MultiSubject, Project, ReenactVariant, Selection } from "./types";

type Request = <T>(message: Record<string, unknown>) => Promise<T>;

/** A loaded working input is never replaced silently when another window committed a newer revision. */
export const inputConflict = (selection: Selection | undefined, project: Project | undefined) =>
  !!selection?.inputs && (project?.inputRevision || 0) > (selection.inputRevision || 0);

/** What decides whether the open project's durable inputs must be (re)loaded. */
export const hydrationDependencies = (state: SurfaceState, { activeProject, selection }: Pick<SurfaceFacts, "activeProject" | "selection">) =>
  [activeProject?.id, activeProject?.inputRevision, state.viewsReady, selection?.id, state.inputReload];

/** Loads durable inputs for the open project once per revision; returns the effect cleanup. */
export function hydrateProjectInput(store: SurfaceStore, io: { request: Request }) {
  const { viewsReady, creation: { inputRevisions } } = store.getState(), { activeProject: project, selection } = store.derived();
  if (!project || !viewsReady) return;
  const id = project.id, revision = project.inputRevision || 0;
  if (revision <= (inputRevisions[id] ?? 0) && selection?.inputs !== undefined) return;
  if (inputConflict(selection, project)) { store.update({ error: "项目输入已在其他窗口更新，请重新打开项目后继续。" }); return; }
  let cancelled = false;
  const snapshot = store.selectionRevision.current;
  void io.request<Selection>({ type: "alchemy:project-reference", id }).then(next => {
    if (cancelled || snapshot !== store.selectionRevision.current) return;
    store.dispatch({ type: "adopt", selection: next });
    store.update({ selection: { ...next, inputs: next.inputs || {} } });
  }).catch(error => { if (!cancelled) store.update({ error: error.message }); });
  return () => { cancelled = true; };
}

/** Loads the shown historical job's frozen reference once; a navigation cleanup discards the late snapshot. */
export function restoreJobReference(store: SurfaceStore, io: { request: Request }) {
  const { job, referenceError } = store.derived();
  if (!job || store.getState().references[job.id] || referenceError) return;
  let cancelled = false;
  const { id } = job;
  void io.request<Selection>({ type: "alchemy:reference", id }).then(
    value => { if (!cancelled) store.update(({ references }) => ({ references: { ...references, [id]: value } })); },
    (error: Error) => { if (!cancelled) store.update(({ referenceErrors }) => ({ referenceErrors: { ...referenceErrors, [id]: error.message } })); },
  );
  return () => { cancelled = true; };
}

/**
 * Fields a save changes; everything left out keeps the mode's current input. An explicit `image: undefined` keeps the stored reference.
 * `onSaved` runs synchronously as the save commits, before the view moves to the version the save produced.
 */
export type InputChange = {
  image?: string; instruction?: string; subjectImage?: string; subjects?: MultiSubject[];
  sessionIds?: string[]; referenceIndex?: number; variant?: ReenactVariant; onSaved?: () => void;
};
export type InputActionsIo = {
  request: Request;
  inputWriter: ReturnType<typeof createInputWriter>;
  normalizeImage(image: Blob, maxBytes: number): Promise<string>;
  readImage(url: string): Promise<Blob>;
};

const REFUSED = "当前无法修改图片，请稍后重试";

/**
 * Every change to the open project's durable input. A save reports its failure only while the user still sees
 * the input it was made for, so a superseded change never shows its error on another image.
 */
export function projectInputActions(store: SurfaceStore, io: InputActionsIo) {
  const facts = () => store.derived();
  const setError = (error: string) => store.update({ error });
  const readUpload = (file: Blob) => {
    const problem = uploadProblem(file);
    if (problem) throw new Error(problem);
    return io.normalizeImage(file, LIMITS.referenceBytes);
  };

  const refused = () => facts().blocked || io.inputWriter.pending || !facts().selection?.projectId;

  const save = async (mode: Mode, change: InputChange = {}) => {
    const { selection } = facts();
    if (refused() || !selection?.projectId) throw new Error(REFUSED);
    const context = facts().contextFor(mode), shown = store.scope();
    const image = "image" in change ? change.image : context.image;
    const subjectImage = change.subjectImage ?? context.subjectImage, subjects = change.subjects ?? context.subjects;
    const variant = change.variant ?? context.variant;
    // The count is the images actually sent, matching the bridge's own image order.
    const shape = subjectShape(mode, !!subjectImage);
    const subjectCount = shape === "many" ? subjects.length : shape === "one" && subjectImage ? 1 : 0;
    const referenceIndex = Math.min(change.referenceIndex ?? context.referenceIndex, subjectCount);
    const instruction = adaptDefaultInstruction(change.instruction ?? context.instruction, mode, subjectCount, referenceIndex, variant);
    const sessionIds = mode === "session" ? change.sessionIds ?? context.sessions.map(item => item.id) : undefined;
    store.update({ busy: true });
    try {
      await io.inputWriter.save({ selection, mode, referenceJobId: context.job?.id, image, instruction, subjectImage, subjects,
        sessionIds, referenceIndex, variant }, next => {
        store.selectionRevision.current++;
        store.dispatch({ type: "adopt", selection: next, savedMode: mode });
        store.update(({ refreshNonce }) => ({ selection: next, error: "", refreshNonce: refreshNonce + 1, view: "editor" }));
        change.onSaved?.();
      });
    } catch (error) {
      if (shown()) setError((error as Error).message);
      throw error;
    } finally { store.update({ busy: false }); }
  };

  /** Saves for an action no caller awaits: a refusal is reported here, a later failure by save itself. */
  const saveUnawaited = async (change: InputChange) => {
    if (refused()) { setError(REFUSED); return; }
    await save(facts().mode, change).catch(() => {});
  };

  /** Uploads a reference as a new project; the quick panel carries its typed instruction and subject over. */
  const uploadReference = async (file?: Blob) => {
    if (!file || store.getState().busy) return;
    const shown = store.scope(), { mode } = facts();
    store.update({ busy: true, error: "" });
    try {
      const image = await readUpload(file);
      if (!shown()) return;
      const next = await io.request<Selection>({ type: "alchemy:upload-reference", image });
      if (!shown()) throw new Error("当前输入已切换，请重新选择图片");
      if (!store.getState().workspace && next.projectId && facts().selection) {
        const context = facts().contextFor(mode);
        store.dispatch({ type: "edit", key: creationKey(next.projectId, mode), version: "new", instruction: context.instruction,
          subjectImage: subjectShape(mode, true) === "none" ? undefined : context.subjectImage });
      }
      store.selectionRevision.current++;
      store.setMode(next.projectId, mode);
      store.update({ selection: next, view: "editor", newProjectOpen: false });
    } catch (error) { setError((error as Error).message); }
    finally { store.update({ busy: false }); }
  };

  return {
    save,
    uploadReference,
    /** Replaces the open project's reference; without a project it starts one. */
    async replaceReference(file?: Blob) {
      if (!facts().selection?.projectId) return uploadReference(file);
      if (!file) return;
      if (refused()) { setError(REFUSED); return; }
      const shown = store.scope();
      store.update({ busy: true, error: "" });
      let image: string;
      try { image = await readUpload(file); }
      catch (error) { if (shown()) setError((error as Error).message); return; }
      finally { store.update({ busy: false }); }
      if (shown()) await saveUnawaited({ image });
    },
    async rotateReference(image: string, onSaved?: () => void) {
      const { mode, context } = facts();
      if (!context.image) throw new Error(REFUSED);
      await save(mode, { image, onSaved });
    },
    chooseSessions: (sessionIds: string[]) => save("session", { image: undefined, subjectImage: "", subjects: [], sessionIds }),
    /** The reference keeps its place behind the subjects that were before it and remain. */
    changeSubjects(subjects: MultiSubject[], onSaved?: () => void) {
      const context = facts().contextFor("multi-reenact");
      const referenceIndex = context.subjects.slice(0, context.referenceIndex).filter(item => subjects.some(next => next.id === item.id)).length;
      return save("multi-reenact", { subjectImage: "", subjects, referenceIndex, onSaved });
    },
    /** The subject becomes the reference; the old reference becomes the subject, shrunk only past the subject limit. */
    async swapImages(subjectId?: string) {
      const { mode, context } = facts(), reference = context.image;
      const image = mode === "multi-reenact" ? context.subjects.find(item => item.id === subjectId)?.subjectImage : context.subjectImage;
      if (subjectShape(mode, true) === "none" || !reference || !image) return;
      if (refused()) { setError(REFUSED); return; }
      const shown = store.scope();
      let subject: string;
      try {
        const blob = await io.readImage(reference);
        subject = blob.size <= LIMITS.subjectBytes ? reference : await io.normalizeImage(blob, LIMITS.subjectBytes);
      } catch (error) {
        if (shown()) setError((error as Error).message || "无法互换图片，请重试");
        return;
      }
      if (!shown()) return;
      await saveUnawaited({ image, subjectImage: subject, subjects: context.subjects.map(item => item.id === subjectId
        ? { ...item, subjectImage: subject, role: "自动", detail: "" } : item) });
    },
  };
}
