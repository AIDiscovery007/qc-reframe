import { createEntryReader } from "./creation-entry.ts";
import { creationKey, restoredQuickDraft, versionKey } from "./creation-context.ts";
import { isTaskId } from "./ids.mjs";
import type { UiState } from "./client";
import { recoveryTargetFrom, type RecoveryTarget } from "./recovery.ts";
import type { TaskNotice } from "./task-reminders";
import type { SurfaceStore } from "./surface-store";
import type { GalleryWork, Mode, Selection } from "./types";
import type { WorkspaceDraft, WorkspaceHandoff } from "./workspace-handoff";

type ProjectViews = Record<string, { mode: Mode; versions: Record<string, string>; inputRevision?: number }>;
type JobTarget = { projectId: string; mode: Mode; jobId: string; generationId?: string };

/** The surface's outside world: the background, the page's URL and the visibility-driven poll. */
export type SurfaceSyncIo = {
  request<T>(message: Record<string, unknown>): Promise<T>;
  query<T>(path: string): Promise<T>;
  readState(selectionId?: string, selectionJobId?: string): Promise<UiState>;
  pollWhileVisible(refresh: () => Promise<number>): () => void;
  location: Pick<Location, "search" | "hash" | "pathname">;
  history: Pick<History, "replaceState">;
  window: Pick<Window, "addEventListener" | "removeEventListener">;
};
export type SurfaceSync = ReturnType<typeof createSurfaceSync>;

/**
 * Keeps one Reframe surface (quick panel or workspace) in step with the background and owns every
 * navigation that changes its open project: restores drafts and project views, consumes handoff and
 * reminder entries, opens projects and gallery works, and polls the global selection. Every navigation
 * bumps selectionRevision so older responses and polls are discarded; a surface that navigated on its
 * own ignores the global selection (the workspace for good, the quick panel until a new image is collected).
 */
export function createSurfaceSync(store: SurfaceStore, io: SurfaceSyncIo) {
  const { request, query } = io, { selectionRevision } = store, { workspace } = store.getState();
  let cancelled = false;
  let ready = false;
  let stopPolling = () => {};
  let previous: Selection | undefined;
  let initialized = false;
  let ownContext = false;
  let lastGlobalSelection: string | null | undefined;
  let quickRestored = workspace;
  let savedQuick: WorkspaceHandoff | undefined;
  const entryReader = createEntryReader({ request, query, revision: () => selectionRevision.current });
  const restoreDraft = (draft?: WorkspaceDraft, merge = false) => {
    if (!draft) return;
    store.dispatch({ type: "restore", draft, merge });
    store.update(current => ({ promptDrafts: merge ? { ...current.promptDrafts, ...draft.promptDrafts } : draft.promptDrafts || {}, lang: draft.lang || "zh" }));
  };
  const refresh = async () => {
    try {
      const visibility = store.visibilityRevision.current;
      const snapshotRevision = selectionRevision.current;
      const value = await io.readState(previous?.image ? previous.id : undefined, previous?.jobId);
      if (cancelled || snapshotRevision !== selectionRevision.current) return 1500;
      const firstRefresh = !initialized;
      const globalSelection = value.selection?.id || null;
      const selectionChanged = lastGlobalSelection !== undefined && globalSelection !== lastGlobalSelection;
      lastGlobalSelection = globalSelection;
      store.update(({ preferences: current }) => ({ preferences: { ...value.preferences,
        mode: firstRefresh && !ownContext
          ? savedQuick && savedQuick.selection?.projectId === value.selection?.projectId && savedQuick.selection?.id === value.selection?.id ? savedQuick.mode : value.preferences.mode
          : current.mode,
        showHiddenProjects: visibility === store.visibilityRevision.current ? value.preferences.showHiddenProjects : current.showHiddenProjects,
      }, draftReady: quickRestored }));
      initialized = true;
      if (workspace && (ownContext || !firstRefresh)) return 1500;
      if (!workspace && ownContext) {
        if (!selectionChanged) return 1500;
        ownContext = false;
      }
      if (store.deletingProjects.current || snapshotRevision !== selectionRevision.current) return 1500;
      if (!value.selection) {
        previous = undefined;
        store.update({ selection: undefined, project: undefined });
      } else {
        const next = { ...value.selection,
          image: value.selection.image || (previous?.id === value.selection.id ? previous.image : undefined),
        };
        if (previous?.id !== next.id) store.update(firstRefresh ? { error: "" } : { view: "editor", error: "" });
        previous = next;
        store.update(({ selection: current }) => ({ selection: current?.projectId === next.projectId && current?.inputs && (next.inputRevision || 0) > (current.inputRevision || 0)
          ? current : current?.id === next.id ? { ...next, inputs: current.inputs } : next }));
      }
    } catch (e) { if (!cancelled) store.update({ error: (e as Error).message }); }
    return 1500;
  };
  /** Commits a navigation's project; the surface stops following the global selection. */
  const adopt = (selection: Selection) => { previous = selection; ownContext = true; store.update({ selection }); };
  /** Shows one job as the open version: a generation opens the result drawer on it, otherwise its prompt is revealed. */
  const showJob = (selection: Selection, target: JobTarget, revealRequest: number) => {
    adopt(selection);
    store.dispatch({ type: "revision", projectId: target.projectId, revision: selection.inputRevision || 0 });
    store.update({ view: "editor", tasksOpen: false, error: "" });
    store.setMode(target.projectId, target.mode);
    store.dispatch({ type: "select", key: creationKey(target.projectId, target.mode), version: target.jobId });
    const { generationId } = target;
    store.update({ targetGeneration: generationId ? { jobId: target.jobId, id: generationId } : undefined,
      targetPrompt: generationId ? undefined : { jobId: target.jobId, request: revealRequest } });
    store.drawer({ type: "toggle", key: versionKey(target.projectId, target.mode, target.jobId), open: !!generationId, seen: "" });
  };
  /** Opens a project as the background's global selection; a newer navigation or disposal discards the response. */
  const openSelection = async (id: string, commit: (selection: Selection, revision: number) => void) => {
    const revision = ++selectionRevision.current;
    const current = () => !cancelled && revision === selectionRevision.current;
    store.update({ busy: true, error: "" });
    try {
      const next = await request<Selection>({ type: "alchemy:open-project", id });
      if (current()) commit(next, revision);
    } catch (error) {
      if (current()) throw error;
    } finally { store.update({ busy: false }); }
  };
  const navigateReminder = async (params: URLSearchParams) => {
    const revision = ++selectionRevision.current;
    store.update({ settings: false, newProjectOpen: false });
    if (params.get("tasks") === "unread") { store.update({ tasksOpen: true }); return; }
    const taskId = params.get("task");
    if (!isTaskId(taskId)) return;
    ownContext = true;
    await entryReader.read({ task: taskId }, event => {
      if (event.kind === "error") { store.update({ error: event.message }); return; }
      if (event.kind !== "reminder") return;
      const { job, selection } = event;
      const generationId = params.get("generation");
      const shown = generationId && job.generations?.some(item => item.id === generationId) ? generationId : undefined;
      // The reader only delivers a reminder after resolving the job's project reference.
      showJob(selection, { projectId: job.projectId!, mode: job.mode, jobId: job.id, generationId: shown }, revision);
    });
  };
  const navigateHandoff = async (params: URLSearchParams, merge = true) => {
    const id = params.get("handoff");
    selectionRevision.current++;
    ownContext = true;
    if (id === null) return;
    await entryReader.read({ handoff: id }, event => {
      if (event.kind === "error") { store.update({ error: event.message }); return; }
      if (event.kind === "handoff-source") {
        const { handoff } = event;
        store.update({ settings: false, newProjectOpen: false, view: "editor", tasksOpen: false, error: "" });
        store.setMode(handoff.selection?.projectId, handoff.mode);
        previous = handoff.selection || undefined;
        store.update(previous ? { selection: previous } : { selection: undefined, project: undefined });
        return;
      }
      if (event.kind !== "handoff") return;
      const { handoff, selection: reference, freshness } = event;
      const projectId = handoff.selection?.projectId;
      if (freshness === "fresh" && projectId && reference) {
        restoreDraft(handoff.draft, merge);
        store.dispatch({ type: "revision", projectId, revision: reference.inputRevision || 0 });
      } else if (freshness === "stale" && projectId) {
        store.dispatch({ type: "revision", projectId, revision: -1 });
        store.update({ error: "项目输入已更新，已打开最新输入；旧窗口草稿未覆盖当前项目。" });
      }
      if (freshness !== "unavailable") previous = reference;
      store.update({ selection: reference });
      if (params.get("view") === "settings")
        store.update({ settingsTarget: recoveryTargetFrom(params.get("section"), params.get("agent")) ?? { section: "models" }, settings: true });
      if (params.get("view") === "tasks") store.update({ tasksOpen: true });
    });
  };
  const onHashChange = () => {
    const { location } = io;
    if (!workspace || !/^#(?:reminder|workspace)=/.test(location.hash)) return;
    const params = new URLSearchParams(location.hash.slice(location.hash.indexOf("=") + 1));
    io.history.replaceState(null, "", location.pathname + location.search);
    void (params.has("handoff") ? navigateHandoff(params) : navigateReminder(params));
  };
  const consumeSearch = (params: URLSearchParams, keys: string[]) => {
    for (const key of keys) params.delete(key);
    io.history.replaceState(null, "", io.location.pathname + (params.size ? `?${params}` : "") + io.location.hash);
  };
  const initialize = async () => {
    let views: ProjectViews = {};
    try {
      views = await request<ProjectViews>({ type: "alchemy:project-views" }) || {};
      if (cancelled) return;
      store.update({ projectModes: Object.fromEntries(Object.entries(views).map(([id, view]) => [id, view.mode])) });
      store.dispatch({ type: "views", views });
      store.update({ viewsReady: true });
    } catch (error) { if (!cancelled) store.update({ error: `项目选择恢复失败：${(error as Error).message}` }); }
    const params = new URLSearchParams(io.location.search);
    if (workspace && (params.has("task") || params.get("tasks") === "unread")) {
      await navigateReminder(params);
      consumeSearch(params, ["task", "tasks", "generation"]);
    }
    if (workspace && params.has("handoff")) {
      await navigateHandoff(params, false);
      consumeSearch(params, ["handoff", "view"]);
    }
    if (!workspace) {
      try {
        savedQuick = await request<WorkspaceHandoff | undefined>({ type: "alchemy:quick-draft" });
        if (cancelled) return;
        const projectId = savedQuick?.selection?.projectId;
        const current = projectId ? await request<Selection>({ type: "alchemy:project-reference", id: projectId }) : undefined;
        if (cancelled) return;
        const stale = !!projectId && (savedQuick?.selection?.inputRevision || 0) !== (current?.inputRevision || 0);
        if (projectId && !stale) store.dispatch({ type: "revision", projectId, revision: current?.inputRevision || 0 });
        if (savedQuick?.draft) restoreDraft(restoredQuickDraft(savedQuick.draft, projectId, stale, views));
        if (savedQuick && !views[savedQuick.selection?.projectId || ""]) store.setMode(savedQuick.selection?.projectId, savedQuick.mode);
      } catch (error) {
        if (!cancelled) store.update({ draftError: `草稿恢复失败：${(error as Error).message}` });
      }
      quickRestored = true;
    }
    if (cancelled) return;
    ready = true;
    stopPolling = io.pollWhileVisible(refresh);
    if (workspace) { io.window.addEventListener("hashchange", onHashChange); onHashChange(); }
  };
  const route = (params: URLSearchParams) => {
    if (!ready) { store.update({ error: "正在恢复界面，请稍后重试" }); return Promise.resolve(); }
    return navigateReminder(params);
  };
  return {
    start() { void initialize(); },
    dispose() {
      cancelled = true; ready = false;
      entryReader.dispose(); stopPolling();
      io.window.removeEventListener("hashchange", onHashChange);
    },
    /** Opens a toast/unread entry inside this surface; never opens a tab or changes the host URL. */
    openNotice(notice?: Pick<TaskNotice, "jobId" | "generationId">) {
      return route(new URLSearchParams(notice
        ? { task: notice.jobId, ...(notice.generationId ? { generation: notice.generationId } : {}) }
        : { tasks: "unread" }));
    },
    /** Task-center navigation; silently waits for initialization instead of reporting an error. */
    async openTask(jobId: string, generationId?: string) {
      if (ready) await navigateReminder(new URLSearchParams({ task: jobId, ...(generationId ? { generation: generationId } : {}) }));
    },
    /** Project list and sidebar: reopening drops loaded inputs so they rehydrate, the explicit recovery for a stale window. */
    async openProject(id: string) {
      try {
        await openSelection(id, next => {
          adopt({ ...next, inputs: undefined });
          store.update(current => ({ inputReload: current.inputReload + 1, view: "editor" }));
        });
      } catch (error) { store.update({ error: (error as Error).message }); }
    },
    /** Gallery: opens the work's project at its version with the image shown; failures reject for the gallery to report. */
    openWork(work: Pick<GalleryWork, "projectId" | "mode" | "jobId" | "generationId">) {
      return openSelection(work.projectId, (next, revision) => showJob(next, work, revision));
    },
    navigateReminder,
    navigateHandoff,
    onHashChange,
  };
}
