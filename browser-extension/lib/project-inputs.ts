import { LIMITS, subjectShape, uploadProblem } from "./creation-modes.ts";
import type { createInputWriter } from "./creation-context.ts";
import { adaptDefaultInstruction } from "./task-instruction.ts";
import type { SurfaceFacts, SurfaceState, SurfaceStore } from "./surface-store";
import { isRecord } from "./unknown-value.ts";
import type { Mode, MultiSubject, Project, ReenactVariant, Selection } from "./types";
import type { SpriteSettings } from "./creation-modes.ts";
import { spriteSettingsPatch } from "./sprite.ts";

type Request = <T>(message: Record<string, unknown>) => Promise<T>;

/** A loaded working input is never replaced silently when another window committed a newer revision. */
export const inputConflict = (selection: Selection | undefined, project: Project | undefined) =>
  !!selection?.inputs && (project?.inputRevision || 0) > (selection.inputRevision || 0);

/** What decides whether the open project's durable inputs must be (re)loaded. */
export const hydrationDependencies = (state: SurfaceState, { activeProject, selection }: Pick<SurfaceFacts, "activeProject" | "selection">) =>
  [activeProject?.id, activeProject?.inputRevision, state.viewsReady, selection?.id, state.inputReload];

/** The open project's loaded inputs are its current revision, so there is nothing to read. */
export const inputsCurrent = (state: SurfaceState, { activeProject, selection }: Pick<SurfaceFacts, "activeProject" | "selection">) =>
  !!activeProject && (activeProject.inputRevision || 0) <= (state.creation.inputRevisions[activeProject.id] ?? 0) && selection?.inputs !== undefined;

/** Loads durable inputs for the open project once per revision; returns the effect cleanup. */
export function hydrateProjectInput(store: SurfaceStore, io: { request: Request }) {
  const state = store.getState(), facts = store.derived(), { activeProject: project, selection } = facts;
  if (!project || !state.viewsReady || inputsCurrent(state, facts)) return;
  const id = project.id;
  if (inputConflict(selection, project)) { store.update({ error: "项目输入已在其他窗口更新，请重新打开项目后继续。" }); return; }
  let cancelled = false;
  const snapshot = store.selectionRevision.current;
  void io.request<Selection>({ type: "alchemy:project-reference", id }).then(next => {
    if (cancelled || snapshot !== store.selectionRevision.current) return;
    store.dispatch({ type: "adopt", selection: next });
    store.update({ selection: { ...next, inputs: next.inputs || {} }, inputsRead: id });
  }).catch((error: unknown) => {
    if (!cancelled) store.update({ error: isRecord(error) && typeof error.message === "string" ? error.message : String(error), inputsRead: id });
  });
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
  sessionIds?: string[]; referenceIndex?: number; variant?: ReenactVariant; sprite?: Partial<SpriteSettings>; onSaved?: () => void;
  /** Saves without marking the surface busy, so the form being edited stays usable. */
  quiet?: boolean;
};
export type InputActionsIo = {
  request: Request;
  inputWriter: ReturnType<typeof createInputWriter>;
  normalizeImage(image: Blob, maxBytes: number): Promise<string>;
  readImage(url: string): Promise<Blob>;
};

const REFUSED = "当前无法修改图片，请稍后重试";
/** How long 互动精灵 settings wait after the last edit before they are saved. */
const SPRITE_SAVE_DELAY = 400;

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
    return io.normalizeImage(file, LIMITS.imageBytes);
  };

  const refused = () => facts().blocked || io.inputWriter.pending || !facts().selection?.projectId;
  /** Whether the save in flight committed into the shown input; undefined while none runs. */
  let inFlight: Promise<boolean> | undefined;

  const save = async (mode: Mode, change: InputChange = {}) => {
    const { selection } = facts();
    if (refused() || !selection?.projectId) throw new Error(REFUSED);
    const context = facts().contextFor(mode), shown = store.scope();
    const image = "image" in change ? change.image : context.image;
    const subjectImage = change.subjectImage ?? context.subjectImage, subjects = change.subjects ?? context.subjects;
    const variant = change.variant ?? context.variant;
    // 互动精灵 always saves its settings beside any other change, so replacing the photo keeps them.
    const sprite = mode === "sprite" ? change.sprite ?? context.sprite : undefined;
    // The count is the images actually sent, matching the bridge's own image order.
    const shape = subjectShape(mode, !!subjectImage);
    const subjectCount = shape === "many" ? subjects.length : shape === "one" && subjectImage ? 1 : 0;
    const referenceIndex = Math.min(change.referenceIndex ?? context.referenceIndex, subjectCount);
    const instruction = adaptDefaultInstruction(change.instruction ?? context.instruction, mode, subjectCount, referenceIndex, variant);
    const sessionIds = mode === "session" ? change.sessionIds ?? context.sessions.map(item => item.id) : undefined;
    if (!change.quiet) store.update({ busy: true });
    try {
      const saving = io.inputWriter.save({ selection, mode, referenceJobId: context.job?.id, image, instruction, subjectImage, subjects,
        sessionIds, referenceIndex, variant, sprite }, next => {
        store.selectionRevision.current++;
        store.dispatch({ type: "adopt", selection: next, savedMode: mode });
        // A quiet save answers while the user may have moved on to another view; only a save they waited on brings them back.
        store.update(({ refreshNonce }) => ({ selection: next, error: "", refreshNonce: refreshNonce + 1, ...change.quiet ? {} : { view: "editor" as const } }));
        change.onSaved?.();
      });
      // A save the user left before it answered is not committed here, so it counts as not settled into this input.
      const outcome = saving.then(next => next !== undefined, () => false);
      inFlight = outcome;
      void outcome.then(() => { if (inFlight === outcome) inFlight = undefined; });
      await saving;
    } catch (error) {
      if (shown()) setError((error as Error).message);
      throw error;
    } finally { if (!change.quiet) store.update({ busy: false }); }
  };

  // 互动精灵 settings are kept as a draft at once and saved to the project shortly after the last edit.
  // One save runs at a time; a save that finds another running waits for it, then saves the latest draft.
  let spriteTimer: ReturnType<typeof setTimeout> | undefined;
  const flushSprite = () => {
    spriteTimer = undefined;
    const { selection, contextFor } = facts(), context = contextFor("sprite");
    const draft = store.getState().creation.sprites?.[context.draftKey];
    if (!draft || !selection?.projectId) return;
    if (io.inputWriter.pending) { spriteTimer = setTimeout(flushSprite, SPRITE_SAVE_DELAY); return; }
    // While the surface refuses input the draft stays local; the next edit or the start carries it.
    if (facts().blocked) return;
    // A failed save is reported by save itself; the draft stays and the next edit saves it again.
    save("sprite", { sprite: draft, quiet: true }).catch(() => {});
  };
  const changeSprite = (patch: Partial<SpriteSettings>) => {
    const context = facts().contextFor("sprite");
    store.dispatch({ type: "sprite", key: context.key, version: context.job?.id || "new", sprite: spriteSettingsPatch(context.sprite, patch) });
    if (spriteTimer) clearTimeout(spriteTimer);
    spriteTimer = setTimeout(flushSprite, SPRITE_SAVE_DELAY);
  };

  /** Saves for an action no caller awaits: a refusal is reported here, a later failure by save itself. */
  const saveUnawaited = async (change: InputChange) => {
    if (refused()) { setError(REFUSED); return; }
    await save(facts().mode, change).catch(() => {});
  };

  /** Uploads a reference as a new project, opened in the current mode. */
  const uploadReference = async (file?: Blob) => {
    if (!file || store.getState().busy) return;
    const shown = store.scope(), { mode } = facts();
    store.update({ busy: true, error: "" });
    try {
      const image = await readUpload(file);
      if (!shown()) return;
      const next = await io.request<Selection>({ type: "alchemy:upload-reference", image });
      if (!shown()) throw new Error("当前输入已切换，请重新选择图片");
      store.selectionRevision.current++;
      store.setMode(next.projectId, mode);
      store.update({ selection: next, view: "editor", newProjectOpen: false });
    } catch (error) { setError((error as Error).message); }
    finally { store.update({ busy: false }); }
  };

  return {
    save,
    /**
     * Resolves once the input save in flight, if any, has answered: true when it committed (or none ran), false when it
     * failed or was left behind. A start waits on it so it is made from the input revision that save produced.
     */
    settled: (): Promise<boolean> => inFlight ?? Promise.resolve(true),
    changeSprite,
    uploadReference,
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
        subject = blob.size <= LIMITS.imageBytes ? reference : await io.normalizeImage(blob, LIMITS.imageBytes);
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
