import { creationContext, emptyCreationState, resolveCreation, type CreationAction, type CreationState } from "./creation-context.ts";
import { initialGenerationChannel, type GenerationChannel } from "./generation-settings.ts";
import { validAspectRatio } from "./generation-request.ts";
import { chainTargetSize } from "./generation-size.ts";
import { validImageSizeRequest } from "./image-size.ts";
import { inputConflict, inputsCurrent } from "./project-inputs.ts";
import { resultDrawers, type ResultDrawerAction, type ResultDrawers } from "./result-drawer.ts";
import { deriveReverseAction, jobActive, reverseRunning } from "./reverse-action.ts";
import { initialServiceStatus, type ServiceStatus } from "./service-health.ts";
import { defaultInstructions } from "./task-instruction.ts";
import type { UiState } from "./client";
import type { VisibilityNotice } from "./project-visibility";
import type { SettingsTarget } from "./recovery";
import type { AspectRatio, Job, Mode, Project, Selection } from "./types";

/** An unsaved prompt edit, keyed by the job it edits. */
export type PromptDraft = Pick<NonNullable<Job["result"]>, "promptZh" | "promptEn" | "negativePrompt">;

/** The page a surface shows; history, gallery and mood boards replace the editor rather than overlaying it. */
export type SurfaceView = "editor" | "history" | "gallery" | "boards";

/**
 * Everything the workspace knows that its modules change or that decides what the user may do.
 * Creation facts stay in the `creation` reducer; layout, focus, media queries and portal targets stay in React.
 */
export type SurfaceState = {
  /** The background's preferences; `mode` is the mode of a surface without a project. */
  preferences: UiState["preferences"];
  projectModes: Record<string, Mode>;
  viewsReady: boolean;
  /** The project views read failed, so working inputs (which wait for the views) will not be read this page load. */
  viewsFailed: boolean;
  /** The stored selection; a hidden project is not shown while hidden projects are filtered out. */
  selection?: Selection;
  project?: Project;
  creation: CreationState;
  /** Frozen job references by job ID, and why one could not be read. */
  references: Record<string, Selection>;
  referenceErrors: Record<string, string>;
  /** Subjects a component reports as not ready (uploading or invalid), by creation key. */
  subjectUnavailable: Record<string, boolean>;
  promptDrafts: Record<string, PromptDraft>;
  /** The job whose edited prompt is being saved. */
  savingPrompt: string;
  lang: "zh" | "en";
  /** The first state read has finished; the mode picker, inputs and project views wait for it. */
  draftReady: boolean;
  /** The project (`""` for none) whose health poll has finished a round, with the project read that round makes. */
  healthPolled?: string;
  /** The project whose durable working inputs read has finished, failed or not; the first restore waits for it. */
  inputsRead?: string;
  /**
   * The surface's first restore has settled (see `restoreSettled`). Set once and never cleared: later navigation shows
   * its own loading states, while a refresh does not paint the empty and loading states it passes through.
   */
  restored: boolean;
  error: string;
  busy: boolean;
  /** The busy wait is a project opening, not a submission: nothing may say 正在提交 for it. */
  opening: boolean;
  view: SurfaceView;
  settings: boolean;
  settingsTarget?: SettingsTarget;
  newProjectOpen: boolean;
  tasksOpen: boolean;
  /** A mood board (and run) to open, from a reminder or the task center; the boards page takes it and clears it. */
  boardTarget?: { boardId: string; runId?: string };
  /** The mood board the boards page shows, if one is open. */
  boardOpen?: string;
  targetGeneration?: { jobId: string; id: string };
  targetPrompt?: { jobId: string; request: number };
  /** Bumped by every explicit open, so reopening the same revision still rehydrates. */
  inputReload: number;
  drawers: ResultDrawers;
  /** The size picked for chained generation, kept only for the version it was picked on. */
  chainSize?: { key: string; pixelSize: boolean; size?: AspectRatio };
  continuousJobId: string;
  cancellingJobs: string[];
  hiddenProjectIds: string[];
  visibilityError: string;
  visibilityNotice?: VisibilityNotice;
  service: ServiceStatus;
  channel: GenerationChannel;
  serviceBusy: boolean;
  activeCount: number;
  dataRevision: string;
  /** Restarts health polling, which refetches the open project. */
  refreshNonce: number;
  /** Reloads the project lists after a committed delete or visibility change. */
  libraryReload: number;
};

export const initialSurfaceState: SurfaceState = {
  preferences: { paired: false, mode: "style" }, projectModes: {}, viewsReady: false, viewsFailed: false, creation: emptyCreationState,
  references: {}, referenceErrors: {}, subjectUnavailable: {}, promptDrafts: {}, savingPrompt: "", lang: "zh", draftReady: false,
  restored: false, error: "", busy: false, opening: false, view: "editor", settings: false, newProjectOpen: false, tasksOpen: false, inputReload: 0,
  drawers: {}, continuousJobId: "", cancellingJobs: [], hiddenProjectIds: [], visibilityError: "", service: initialServiceStatus,
  channel: initialGenerationChannel, serviceBusy: false, activeCount: 0, dataRevision: "", refreshNonce: 0, libraryReload: 0,
};

/** What the surface shows and allows, derived from its state alone; both the UI and the modules read the same answers. */
export function deriveSurface(state: SurfaceState) {
  const { service, channel } = state, stored = state.selection;
  const showHidden = !!state.preferences.showHiddenProjects;
  const mode = stored?.projectId ? state.projectModes[stored.projectId] || "style" : state.preferences.mode;
  const selection = !showHidden && stored?.projectId && state.hiddenProjectIds.includes(stored.projectId) ? undefined : stored;
  const activeProject = state.project?.id === selection?.projectId ? state.project : undefined;
  const contexts = new Map<Mode, ReturnType<typeof resolveCreation>>();
  const contextFor = (value: Mode) => {
    if (!contexts.has(value)) contexts.set(value, resolveCreation(state.creation, selection, activeProject, state.references, value, defaultInstructions[value]));
    return contexts.get(value)!;
  };
  const context = contextFor(mode), { job } = context;
  const running = reverseRunning(job);
  const loadingProject = !!selection && !activeProject;
  const promptDraft = job && state.promptDrafts[job.id];
  const reading = !!selection && !selection.image && !selection.error;
  const referenceError = job && state.referenceErrors[job.id];
  const restoring = !!job && !state.references[job.id] && !referenceError;
  const inputBlocked = inputConflict(selection, activeProject) || !state.draftReady || !service.connected || state.busy
    || service.modelBusy || service.cliBusy || running || loadingProject || restoring;
  const blocked = inputBlocked || !service.selectedModel;
  const generationBlocked = inputBlocked || channel.pending || !channel.ready;
  const subjectUnavailable = !!state.subjectUnavailable[context.key];
  const targetSize = chainTargetSize({ pixelSize: channel.magpie, chainSize: state.chainSize, drawerKey: context.draftKey, job, targetGeneration: state.targetGeneration });
  const reverseAction = deriveReverseAction({ mode, context, hasSelection: !!selection, referenceError, subjectUnavailable,
    blocked, generationBlocked, promptEditing: !!promptDraft,
    sizeValid: channel.magpie ? validImageSizeRequest(targetSize) : validAspectRatio(targetSize) });
  return {
    mode, preferences: { ...state.preferences, mode }, showHidden, selection, activeProject, contextFor, context, job,
    /** The shown version, `project:mode:version`: result drawers, chained size and operation ownership follow it. */
    contextKey: context.draftKey,
    running, loadingProject, promptDraft, reading, referenceError, restoring, inputBlocked, blocked, generationBlocked,
    /** The mode picker waits for restored drafts and any submission. */
    modeDisabled: state.busy || !state.draftReady,
    subjectUnavailable, cancelling: !!job && state.cancellingJobs.includes(job.id), targetSize, reverseAction,
  };
}
export type SurfaceFacts = ReturnType<typeof deriveSurface>;

/**
 * Whether what a refresh restores has arrived: the stored selection and drafts, a health round (with its project read)
 * for the project that selection shows, that project's working inputs, and the shown version's frozen reference. The
 * inputs can replace what the frozen version shows (image order, instruction), so painting before them would flash it.
 * Each settles on failure too, so a missing service or an unreadable input or reference ends the wait and shows its error.
 */
export function restoreSettled(state: SurfaceState, facts: SurfaceFacts) {
  const project = facts.activeProject?.id;
  // A conflict is reported instead of read, and failed views mean the read never starts: both end the wait.
  const inputsSettled = !project || inputsCurrent(state, facts) || state.inputsRead === project || state.viewsFailed
    || inputConflict(facts.selection, facts.activeProject);
  return state.draftReady && state.healthPolled === (facts.selection?.projectId || "") && inputsSettled && !facts.restoring;
}
type Change = Partial<SurfaceState> | ((state: SurfaceState) => Partial<SurfaceState>);
type Ref<T> = { current: T };

/**
 * The single owner of one surface's state. Updates apply immediately and notify subscribers; React re-renders through
 * `useSyncExternalStore`. Navigation and response ownership use the revision counters and the shown context's identity,
 * which changes as soon as the shown version does, so leaving a context and returning to it still retires old operations.
 */
export function createSurfaceStore(initial: Partial<SurfaceState> = {}) {
  let state: SurfaceState = { ...initialSurfaceState, ...initial };
  let facts: { state: SurfaceState; value: SurfaceFacts } | undefined;
  const derived = (value = state) => {
    if (facts?.state !== value) facts = { state: value, value: deriveSurface(value) };
    return facts.value;
  };
  let context = { key: derived().contextKey };
  const listeners = new Set<() => void>();
  const selectionRevision: Ref<number> = { current: 0 }, projectRevision: Ref<number> = { current: 0 };
  const update = (change: Change) => {
    const patch = typeof change === "function" ? change(state) : change;
    if ((Object.keys(patch) as (keyof SurfaceState)[]).every(key => Object.is(state[key], patch[key]))) return;
    state = { ...state, ...patch };
    if (!state.restored && restoreSettled(state, derived())) state = { ...state, restored: true };
    const key = derived().contextKey;
    if (key !== context.key) context = { key };
    for (const listener of [...listeners]) listener();
  };
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update,
    derived,
    dispatch: (action: CreationAction) => update(current => ({ creation: creationContext(current.creation, action) })),
    drawer: (action: ResultDrawerAction) => update(current => ({ drawers: resultDrawers(current.drawers, action) })),
    /** Chooses the mode of a project, or of the surface while no project is open. */
    setMode: (project: string | undefined, mode: Mode) => update(current => project
      ? { projectModes: { ...current.projectModes, [project]: mode } } : { preferences: { ...current.preferences, mode } }),
    /** Records a job's latest snapshot in the open project; health polling and the shown project follow it. */
    recordJob(updated: Job) {
      projectRevision.current++;
      update(current => ({ serviceBusy: current.serviceBusy || jobActive(updated), refreshNonce: current.refreshNonce + 1,
        project: current.project && current.project.id === updated.projectId
          ? { ...current.project, jobs: [updated, ...current.project.jobs.filter(item => item.id !== updated.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }
          : current.project }));
    },
    reloadLibrary: () => update(current => ({ libraryReload: current.libraryReload + 1, refreshNonce: current.refreshNonce + 1 })),
    /** The identity of the shown creation context; it is replaced whenever the shown version changes. */
    get context(): object { return context; },
    /** Captures the context the user sees; the check fails once they navigate or the shown version changes. */
    scope() {
      const shown = context, seen = selectionRevision.current;
      return () => shown === context && seen === selectionRevision.current;
    },
    selectionRevision,
    projectRevision,
    visibilityRevision: { current: 0 } as Ref<number>,
    /** Held while projects are deleted or hidden, so polls neither restore them nor move the data revision. */
    deletingProjects: { current: false } as Ref<boolean>,
    /** One visibility mutation at a time; duplicates are dropped, never queued. */
    visibilityPending: { current: false } as Ref<boolean>,
    /** Held from a reverse click to its response, so a repeated click never sends a second request. */
    starting: { current: false } as Ref<boolean>,
  };
}
export type SurfaceStore = ReturnType<typeof createSurfaceStore>;
