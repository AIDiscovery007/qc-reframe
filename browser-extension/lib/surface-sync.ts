import { createEntryReader } from "./creation-entry.ts";
import { creationKey } from "./creation-context.ts";
import { isProjectId, isTaskId } from "./ids.ts";
import type { UiState } from "./client";
import { recoveryTargetFrom } from "./recovery.ts";
import { noticeParams, type TaskNotice } from "./task-reminders.ts";
import type { SurfaceState, SurfaceStore } from "./surface-store";
import type { GalleryWork, Mode, Selection } from "./types";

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

const PLACE_KEYS = ["page", "project", "board"];
const PAGES = new Set(["history", "gallery", "boards"]);

/** The tab's place as its address keeps it: the page, the project behind it and, on the boards page, the open board. */
export function placeParams(state: Pick<SurfaceState, "view" | "selection" | "boardOpen">) {
  const params = new URLSearchParams();
  if (state.view !== "editor") params.set("page", state.view);
  if (state.selection?.projectId) params.set("project", state.selection.projectId);
  if (state.view === "boards" && state.boardOpen) params.set("board", state.boardOpen);
  return params;
}

/**
 * Keeps the workspace in step with the background and owns every navigation that changes its open project:
 * restores project views, consumes handoff and reminder entries, opens projects and gallery works, and
 * polls the background state. Every navigation bumps selectionRevision so older responses and polls are
 * discarded. A workspace opened without an entry shows the global selection, the last image opened from
 * a web page; once it navigates on its own it no longer follows it. The tab keeps its place in its address
 * (`placeParams`), so a reload returns to that page and project instead of the global selection.
 */
export function createSurfaceSync(store: SurfaceStore, io: SurfaceSyncIo) {
  const { request, query } = io, { selectionRevision } = store;
  let cancelled = false;
  let ready = false;
  let stopPolling = () => {}, stopPlace = () => {};
  let previous: Selection | undefined;
  let initialized = false;
  let ownContext = false;
  const entryReader = createEntryReader({ request, query, revision: () => selectionRevision.current });
  const refresh = async () => {
    try {
      const visibility = store.visibilityRevision.current;
      const snapshotRevision = selectionRevision.current;
      const value = await io.readState(previous?.image ? previous.id : undefined, previous?.jobId);
      if (cancelled || snapshotRevision !== selectionRevision.current) return 1500;
      const firstRefresh = !initialized;
      store.update(({ preferences: current }) => ({ preferences: { ...value.preferences,
        mode: firstRefresh && !ownContext ? value.preferences.mode : current.mode,
        showHiddenProjects: visibility === store.visibilityRevision.current ? value.preferences.showHiddenProjects : current.showHiddenProjects,
      } }));
      initialized = true;
      if (firstRefresh && !ownContext && !store.deletingProjects.current && snapshotRevision === selectionRevision.current) {
        if (!value.selection) {
          previous = undefined;
          store.update({ selection: undefined, project: undefined });
        } else {
          const next = { ...value.selection,
            image: value.selection.image || (previous?.id === value.selection.id ? previous.image : undefined),
          };
          if (previous?.id !== next.id) store.update({ error: "" });
          previous = next;
          store.update(({ selection: current }) => ({ selection: current?.projectId === next.projectId && current?.inputs && (next.inputRevision || 0) > (current.inputRevision || 0)
            ? current : current?.id === next.id ? { ...next, inputs: current.inputs } : next }));
        }
      }
      // Only after the selection is applied: drafts belong to it, and the first restore must not settle on the empty surface in between.
      store.update({ draftReady: true });
    } catch (e) { if (!cancelled) store.update({ error: (e as Error).message }); }
    return 1500;
  };
  /** Commits a navigation's project; the surface stops following the global selection. */
  const adopt = (selection: Selection) => { previous = selection; ownContext = true; store.update({ selection }); };
  /** Shows one job as the open version: a generation is selected and revealed on the board, otherwise its prompt is. */
  const showJob = (selection: Selection, target: JobTarget, revealRequest: number) => {
    adopt(selection);
    store.dispatch({ type: "revision", projectId: target.projectId, revision: selection.inputRevision || 0 });
    store.update({ view: "editor", tasksOpen: false, error: "" });
    store.setMode(target.projectId, target.mode);
    store.dispatch({ type: "select", key: creationKey(target.projectId, target.mode), version: target.jobId });
    const { generationId } = target;
    store.update({ targetGeneration: generationId ? { jobId: target.jobId, id: generationId } : undefined,
      targetPrompt: generationId ? undefined : { jobId: target.jobId, request: revealRequest } });
  };
  /**
   * Opens a project as the background's global selection; a newer navigation or disposal discards the response.
   * The workspace waits as `opening` meanwhile; a `quiet` open (re-reading the project already shown) does not wait at all.
   */
  const openSelection = async (id: string, commit: (selection: Selection, revision: number) => void, quiet = false) => {
    const revision = ++selectionRevision.current;
    const current = () => !cancelled && revision === selectionRevision.current;
    store.update(quiet ? { error: "" } : { busy: true, opening: true, error: "" });
    try {
      const next = await request<Selection>({ type: "alchemy:open-project", id });
      if (current()) commit(next, revision);
    } catch (error) {
      if (current()) throw error;
    } finally { if (!quiet) store.update({ busy: false, opening: false }); }
  };
  const navigateReminder = async (params: URLSearchParams) => {
    const revision = ++selectionRevision.current;
    store.update({ settings: false, newProjectOpen: false });
    if (params.get("tasks") === "unread") { store.update({ tasksOpen: true }); return; }
    // A mood board run opens its board at that run; the board page reads it and reports a missing board itself.
    const boardId = params.get("board"), runId = params.get("run");
    if (isTaskId(boardId)) { store.update({ view: "boards", tasksOpen: false, error: "", boardTarget: { boardId, ...(isTaskId(runId) ? { runId } : {}) } }); return; }
    const taskId = params.get("task");
    if (!isTaskId(taskId)) return;
    ownContext = true;
    await entryReader.read({ task: taskId }, event => {
      if (event.kind === "error") { store.update({ error: event.message }); return; }
      if (event.kind !== "reminder") return;
      const { job, selection } = event;
      const generationId = params.get("generation");
      // The target is one image, or a whole group of images.
      const shown = generationId && job.generations?.some(item => item.id === generationId || item.group?.id === generationId) ? generationId : undefined;
      // The reader only delivers a reminder after resolving the job's project reference.
      showJob(selection, { projectId: job.projectId!, mode: job.mode, jobId: job.id, generationId: shown }, revision);
    });
  };
  const navigateHandoff = async (params: URLSearchParams) => {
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
      const { selection } = event;
      // An unreadable project keeps the source reference; the error explains it on the canvas.
      if (!selection?.error) previous = selection;
      store.update({ selection });
      if (params.get("view") === "settings")
        store.update({ settingsTarget: recoveryTargetFrom(params.get("section"), params.get("agent")) ?? { section: "models" }, settings: true });
      if (params.get("view") === "tasks") store.update({ tasksOpen: true });
    });
  };
  const onHashChange = () => {
    const { location } = io;
    if (!/^#(?:reminder|workspace)=/.test(location.hash)) return;
    const params = new URLSearchParams(location.hash.slice(location.hash.indexOf("=") + 1));
    io.history.replaceState(null, "", location.pathname + location.search);
    void (params.has("handoff") ? navigateHandoff(params) : navigateReminder(params));
  };
  const consumeSearch = (params: URLSearchParams, keys: string[]) => {
    for (const key of keys) params.delete(key);
    io.history.replaceState(null, "", io.location.pathname + (params.size ? `?${params}` : "") + io.location.hash);
  };
  /** Mirrors the tab's place into its address, leaving every other parameter and the fragment as they are. */
  const writePlace = () => {
    const params = new URLSearchParams(io.location.search);
    for (const key of PLACE_KEYS) params.delete(key);
    for (const [key, value] of placeParams(store.getState())) params.set(key, value);
    const search = params.size ? `?${params}` : "";
    if (search !== io.location.search) io.history.replaceState(null, "", io.location.pathname + search + io.location.hash);
  };
  /** A reload reopens the tab's own project; one that can no longer be opened is reported, never swapped for another. */
  const restoreProject = async (id: string) => {
    ownContext = true;
    try { await openSelection(id, next => adopt(next)); }
    catch (error) { store.update({ error: `无法恢复刷新前的项目：${(error as Error).message}` }); }
  };
  const initialize = async () => {
    const place = new URLSearchParams(io.location.search);
    const page = place.get("page");
    // Synchronously, so a reload paints its page and not the editor first.
    if (page && PAGES.has(page)) store.update({ view: page as SurfaceState["view"] });
    try {
      const views = await request<ProjectViews>({ type: "alchemy:project-views" }) || {};
      if (cancelled) return;
      store.update({ projectModes: Object.fromEntries(Object.entries(views).map(([id, view]) => [id, view.mode])) });
      store.dispatch({ type: "views", views });
      store.update({ viewsReady: true });
    } catch (error) { if (!cancelled) store.update({ error: `项目选择恢复失败：${(error as Error).message}`, viewsFailed: true }); }
    const params = new URLSearchParams(io.location.search);
    if (params.has("task") || params.has("board") || params.get("tasks") === "unread") {
      await navigateReminder(params);
      consumeSearch(params, ["task", "tasks", "generation", "board", "run"]);
    }
    if (params.has("handoff")) {
      await navigateHandoff(params);
      consumeSearch(params, ["handoff", "view"]);
    }
    const project = params.get("project");
    if (!ownContext && isProjectId(project)) await restoreProject(project);
    if (cancelled) return;
    ready = true;
    stopPlace = store.subscribe(writePlace);
    writePlace();
    stopPolling = io.pollWhileVisible(refresh);
    io.window.addEventListener("hashchange", onHashChange);
    onHashChange();
  };
  const route = (params: URLSearchParams) => {
    if (!ready) { store.update({ error: "正在恢复界面，请稍后重试" }); return Promise.resolve(); }
    return navigateReminder(params);
  };
  return {
    start() { void initialize(); },
    dispose() {
      cancelled = true; ready = false;
      entryReader.dispose(); stopPolling(); stopPlace();
      io.window.removeEventListener("hashchange", onHashChange);
    },
    /** Opens a toast/unread entry inside this surface; never opens a tab or changes the host URL. */
    openNotice(notice?: Pick<TaskNotice, "id" | "jobId" | "generationId" | "run">) {
      return route(notice ? noticeParams(notice) : new URLSearchParams({ tasks: "unread" }));
    },
    /** Task center: opens a mood board at one of its runs. */
    openRun(boardId: string, runId: string) {
      return route(new URLSearchParams({ board: boardId, run: runId }));
    },
    /** Task-center navigation; silently waits for initialization instead of reporting an error. */
    async openTask(jobId: string, generationId?: string) {
      if (ready) await navigateReminder(new URLSearchParams({ task: jobId, ...(generationId ? { generation: generationId } : {}) }));
    },
    /**
     * Project list and sidebar: reopening drops loaded inputs so they rehydrate, the explicit recovery for a stale window.
     * Clicking the project the editor already shows re-reads it in the background: the workspace never dims or waits for it.
     */
    async openProject(id: string) {
      const { view } = store.getState(), shown = view === "editor" && store.derived().selection?.projectId === id;
      try {
        await openSelection(id, next => {
          adopt({ ...next, inputs: undefined });
          store.update(current => ({ inputReload: current.inputReload + 1, view: "editor" }));
        }, shown);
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
