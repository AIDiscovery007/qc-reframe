import { createInputWriter, creationKey, ownedBy, projectKey } from "./creation-context.ts";
import { createGenerationSettings } from "./generation-settings.ts";
import { hydrateProjectInput, projectInputActions, restoreJobReference } from "./project-inputs.ts";
import { projectVisibilityActions, type ProjectVisibilityIo } from "./project-visibility.ts";
import { createReverseCancellation, submitReverse } from "./reverse-action.ts";
import { pollServiceHealth } from "./service-health.ts";
import { createSurfaceStore, type SurfaceState } from "./surface-store.ts";
import { createSurfaceSync, type SurfaceSync, type SurfaceSyncIo } from "./surface-sync.ts";
import { createWorkspaceOpener, draftSnapshot, projectDraft, workspaceContext, type PromptDraft } from "./workspace-handoff.ts";
import type { RecoveryTarget } from "./recovery";
import type { TaskNotice } from "./task-reminders";
import type { GalleryWork, Job, Mode, MultiSubject, Selection } from "./types";

/** Everything a surface needs from the page it runs in; tests pass fakes. */
export type CreationSurfaceIo = SurfaceSyncIo & ProjectVisibilityIo & {
  normalizeImage(image: Blob, maxBytes: number): Promise<string>;
  readImage(url: string): Promise<Blob>;
  extensionVersion: string;
};

const omit = <T,>(items: Record<string, T>, ids: string[]) => Object.fromEntries(Object.entries(items).filter(([id]) => !ids.includes(id)));

/**
 * One creation surface (quick panel or workspace) behind a single interface: its store, every action the user can
 * take on it, and the bodies of the effects that keep it in step with the background. React subscribes to the store,
 * lays out what it derives, and calls these methods; the effect methods each return their cleanup.
 */
export function createCreationSurface(io: CreationSurfaceIo, workspace: boolean) {
  const store = createSurfaceStore({ workspace });
  const { request, query } = io;
  const setError = (error: string) => store.update({ error });
  const generation = createGenerationSettings({ request, query, publish: next => store.update(({ channel }) => ({ channel: next(channel) })) });
  const inputWriter = createInputWriter(message => request<Selection>(message),
    () => ({ context: store.context, revision: store.selectionRevision.current }));
  const opener = createWorkspaceOpener({ request, setBusy: busy => store.update({ busy }), setError });
  const canceller = createReverseCancellation({ request, onUpdate: job => store.recordJob(job), onError: setError,
    onPending: cancellingJobs => store.update({ cancellingJobs }) });
  const inputs = projectInputActions(store, { request, inputWriter, normalizeImage: io.normalizeImage, readImage: io.readImage });
  const { setProjectsHidden, toggleHiddenProjects } = projectVisibilityActions(store, io);
  let sync: SurfaceSync | undefined;

  /** The unsaved working state, pinned to the shown version. */
  const shownDraft = () => {
    const { creation, promptDrafts, lang } = store.getState(), { activeProject, context, job } = store.derived();
    return draftSnapshot(creation, { promptDrafts, lang, shown: activeProject ? { key: context.key, version: job?.id || "new" } : undefined });
  };
  /** The open project's mode, input revision and chosen versions, as the background stores them. */
  const projectView = (state: SurfaceState = store.getState()) => {
    const { mode, selection } = store.derived(state), projectId = selection?.projectId;
    return JSON.stringify({ mode, inputRevision: state.creation.inputRevisions[projectId || ""] || 0, versions: Object.fromEntries(
      Object.entries(state.creation.versions).filter(([key]) => ownedBy(key, projectId))
        .map(([key, value]) => [key.slice(key.indexOf(":") + 1), value])) });
  };
  const setPromptDraft = (id: string, draft?: PromptDraft) => store.update(({ promptDrafts }) =>
    ({ promptDrafts: draft ? { ...promptDrafts, [id]: draft } : omit(promptDrafts, [id]) }));
  const openWorkspace = (view?: "tasks" | "settings", target?: RecoveryTarget) => {
    const { busy, service } = store.getState(), { mode, selection, activeProject, subjectUnavailable, reading, loadingProject } = store.derived();
    return opener({
      blocked: busy || subjectUnavailable || reading || (service.connected && loadingProject),
      view, target, context: workspaceContext(mode, selection),
      draft: projectDraft(shownDraft(), projectKey(selection), activeProject?.jobs.map(item => item.id) || []),
    });
  };

  return {
    store,
    inputs,
    setProjectsHidden,
    toggleHiddenProjects,
    projectView,

    /** Starts background sync for this mount; returns its disposal. */
    start() {
      const next = createSurfaceSync(store, io);
      sync = next;
      next.start();
      return () => { next.dispose(); if (sync === next) sync = undefined; };
    },
    /** Polls service health for the open project; returns its cleanup. */
    pollHealth: (projectId?: string) => pollServiceHealth(store, { ...io, generation }, projectId),
    /** Older extension selections join the same durable template project on first open. */
    ensureProject() {
      const { selection } = store.derived();
      if (!store.getState().preferences.paired || !selection?.image || selection.projectId) return;
      let cancelled = false;
      void request<Selection>({ type: "alchemy:ensure-project", id: selection.id }).then(
        next => { if (!cancelled) { store.selectionRevision.current++; store.update({ selection: next }); } },
        (error: Error) => { if (!cancelled) setError(error.message); },
      );
      return () => { cancelled = true; };
    },
    hydrateInput: () => hydrateProjectInput(store, io),
    restoreReference: () => restoreJobReference(store, io),
    /** Forgets a failed reference read, so the restore effect reads it again. */
    retryReference: (jobId: string) => store.update(({ referenceErrors }) => ({ referenceErrors: omit(referenceErrors, [jobId]) })),
    saveProjectView() {
      const { viewsReady, draftReady } = store.getState(), { selection, activeProject } = store.derived();
      if (!viewsReady || !draftReady || !selection?.projectId || !activeProject) return;
      void request({ type: "alchemy:save-project-view", projectId: selection.projectId, view: JSON.parse(projectView()) })
        .catch((error: Error) => setError(`项目选择暂未保存：${error.message}`));
    },
    /** The quick panel keeps its unsaved state in the background, so reopening it restores the same lane. */
    saveQuickDraft() {
      if (workspace || !store.getState().draftReady) return;
      let cancelled = false;
      const { mode, selection } = store.derived();
      void request({ type: "alchemy:quick-draft", context: workspaceContext(mode, selection), draft: shownDraft() }).then(
        () => { if (!cancelled) store.update({ draftError: "" }); },
        (error: Error) => { if (!cancelled) store.update({ draftError: `草稿暂未保存：${error.message}` }); },
      );
      return () => { cancelled = true; };
    },

    /** Opens a toast/unread entry; before sync is running it explains instead of dropping the click. */
    openNotice(notice?: Pick<TaskNotice, "jobId" | "generationId">) {
      if (sync) void sync.openNotice(notice);
      else setError("正在恢复界面，请稍后重试");
    },
    openTask: async (jobId: string, generationId?: string) => { await sync?.openTask(jobId, generationId); },
    openProject: (id: string) => { void sync?.openProject(id); },
    /** Rejects for the gallery to report. */
    openWork: async (work: Pick<GalleryWork, "projectId" | "mode" | "jobId" | "generationId">) => { await sync?.openWork(work); },
    openWorkspace,
    /** Settings open in place in the workspace; the quick panel hands the target over to the workspace. */
    openRecovery(target: RecoveryTarget) {
      if (!workspace) { void openWorkspace("settings", target); return; }
      store.update({ settingsTarget: target, settings: true });
    },
    saveImageSettings: (value: Record<string, unknown>) => generation.save(value),

    /** The mode picker waits for restored drafts and any submission. */
    saveMode(mode: Mode) {
      if (store.derived().modeDisabled) return;
      store.update({ error: "" });
      store.setMode(store.derived().selection?.projectId, mode);
    },
    selectVersion(version: string) {
      const { activeProject, mode } = store.derived();
      if (activeProject) store.dispatch({ type: "select", key: creationKey(activeProject.id, mode), version });
    },
    changeInstruction(instruction: string) {
      const { context, job } = store.derived();
      store.dispatch({ type: "edit", key: context.key, version: job?.id || "new", instruction });
    },
    /** Keyed by the context the reporting component rendered for, which may no longer be shown. */
    setSubjectAvailable(key: string, available: boolean) {
      store.update(({ subjectUnavailable }) => ({ subjectUnavailable: { ...subjectUnavailable, [key]: !available } }));
    },
    reverse: (generate = false) => { void submitReverse(store, io, generate); },
    cancel: () => canceller(store.derived().job),
    /** Records a job snapshot the user's action returned (cancel, retry, generation). */
    updateJob: (job: Job) => store.recordJob(job),
    /** A generation result, with the subjects it was made from kept on the job's frozen reference. */
    applyGeneration(updated: Job, image?: string, subjects?: MultiSubject[]) {
      const attach = (patch: Partial<Selection>) => store.update(({ references }) => references[updated.id]
        ? { references: { ...references, [updated.id]: { ...references[updated.id]!, ...patch } } } : {});
      if (subjects) attach({ generationSubjects: subjects });
      store.recordJob(updated);
      if (image) attach({ generationSubjectImage: image });
    },
    async deleteProjects(ids: string[]) {
      // What the user saw when they confirmed decides what the response may close.
      const { selection, activeProject } = store.derived();
      store.update({ busy: true, error: "" });
      store.selectionRevision.current++;
      store.projectRevision.current++;
      store.deletingProjects.current = true;
      try {
        const { deletedIds } = await request<{ deletedIds: string[] }>({ type: "alchemy:delete-projects", ids });
        const removedJobs = activeProject && deletedIds.includes(activeProject.id) ? activeProject.jobs.map(job => job.id) : [];
        store.reloadLibrary();
        store.dispatch({ type: "delete", projectIds: deletedIds });
        store.update(current => ({
          ...(selection?.projectId && deletedIds.includes(selection.projectId) ? { selection: undefined, project: undefined } : {}),
          projectModes: omit(current.projectModes, deletedIds),
          promptDrafts: omit(current.promptDrafts, removedJobs),
          references: Object.fromEntries(Object.entries(current.references)
            .filter(([id, value]) => !removedJobs.includes(id) && !deletedIds.includes(value.projectId || ""))),
          referenceErrors: omit(current.referenceErrors, removedJobs),
        }));
      } finally {
        store.deletingProjects.current = false;
        store.selectionRevision.current++;
        store.projectRevision.current++;
        store.update({ busy: false });
      }
    },

    editPrompt(job: Job) {
      const { result } = job;
      if (result) setPromptDraft(job.id, { promptZh: result.promptZh, promptEn: result.promptEn, negativePrompt: result.negativePrompt });
    },
    draftPrompt: (jobId: string, draft: PromptDraft) => setPromptDraft(jobId, draft),
    discardPrompt: (jobId: string) => setPromptDraft(jobId),
    /** One save at a time; the lock is the store's, so a second click before the response is dropped. */
    async savePrompt() {
      const { job, promptDraft } = store.derived();
      if (!job || !promptDraft || store.getState().savingPrompt) return;
      store.update({ savingPrompt: job.id, error: "" });
      try {
        store.recordJob(await request<Job>({ type: "alchemy:save-prompt", id: job.id, ...promptDraft }));
        setPromptDraft(job.id);
      } catch (error) { setError((error as Error).message); }
      finally { store.update({ savingPrompt: "" }); }
    },
    /** 补译: fills in the shown version's prompt in the language the user generates in, from the language it has. */
    async translatePrompt() {
      const { job } = store.derived(), { lang: language, translatingPrompt } = store.getState();
      if (!job || translatingPrompt) return;
      // The result always lands on its version; a failure is shown only while the user still sees that version.
      const shown = store.scope();
      store.update({ translatingPrompt: job.id, error: "" });
      try { store.recordJob(await request<Job>({ type: "alchemy:translate-prompt", id: job.id, language })); }
      catch (error) { if (shown()) setError((error as Error).message); }
      finally { store.update({ translatingPrompt: "" }); }
    },
    /** Captures the version shown now; the callback clears the targeted generation only while it is still shown. */
    revealer() {
      const shown = store.scope();
      return () => { if (shown()) store.update({ targetGeneration: undefined }); };
    },
  };
}
export type CreationSurface = ReturnType<typeof createCreationSurface>;
