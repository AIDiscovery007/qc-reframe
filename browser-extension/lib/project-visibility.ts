import type { SurfaceStore } from "./surface-store";

type Ref<T> = { current: T };
export type VisibilityNotice = { ids: string[]; hidden: boolean; undone: boolean };
export type ProjectVisibilityIo = {
  request<T>(message: Record<string, unknown>): Promise<T>;
  document: Pick<Document, "activeElement">;
  requestAnimationFrame(callback: () => void): unknown;
  visibilityFeedback: Ref<HTMLElement | null>;
};

/**
 * Hiding/restoring projects and switching the hidden-project scope. Only server-confirmed IDs change
 * local state, and a response never replaces a project the user opened while the request was pending.
 * What the user saw when they clicked (selection, scope, hidden IDs) decides what the response may close.
 */
export function projectVisibilityActions(store: SurfaceStore, io: ProjectVisibilityIo) {
  const setProjectsHidden = async (ids: string[], hidden: boolean, undo = false) => {
    if (store.visibilityPending.current) return [];
    const { selection, showHidden } = store.derived(), { hiddenProjectIds } = store.getState();
    const changed = [...new Set(ids)].filter(id => hiddenProjectIds.includes(id) !== hidden);
    if (!changed.length) {
      if (undo) store.update({ visibilityNotice: undefined, visibilityError: "项目状态已恢复，无需撤销。" });
      return [];
    }
    store.visibilityPending.current = true;
    const focus = io.document.activeElement;
    const keyboardFocus = focus?.matches(":focus-visible");
    store.update({ busy: true, visibilityError: "" });
    const revision = ++store.selectionRevision.current;
    store.projectRevision.current++;
    store.deletingProjects.current = true;
    try {
      const response = await io.request<{ updatedIds: string[] }>({ type: "alchemy:set-project-hidden", ids: changed, hidden });
      const updatedIds = [...new Set(response.updatedIds)].filter(id => changed.includes(id));
      store.update(current => ({
        hiddenProjectIds: hidden ? [...new Set([...current.hiddenProjectIds, ...updatedIds])] : current.hiddenProjectIds.filter(id => !updatedIds.includes(id)),
        project: current.project && updatedIds.includes(current.project.id) ? { ...current.project, hidden } : current.project,
      }));
      if (hidden && !showHidden && selection?.projectId && updatedIds.includes(selection.projectId) && revision === store.selectionRevision.current)
        store.update({ selection: undefined, project: undefined, view: "history" });
      if (updatedIds.length) {
        const remaining = changed.filter(id => !updatedIds.includes(id));
        store.update({ visibilityNotice: undo && remaining.length ? { ids: remaining, hidden: !hidden, undone: false } : { ids: updatedIds, hidden, undone: undo } });
        if (undo && remaining.length) store.update({ visibilityError: `还有 ${remaining.length} 个项目未撤销，请重试。` });
        io.requestAnimationFrame(() => { if (keyboardFocus && focus && (!focus.isConnected || focus.matches(":disabled"))) io.visibilityFeedback.current?.focus(); });
      }
      store.reloadLibrary();
      if (!updatedIds.length) {
        store.update({ visibilityNotice: undefined });
        throw new Error("项目状态未变化，请刷新后重试。");
      }
      return updatedIds;
    } finally {
      store.visibilityPending.current = false; store.deletingProjects.current = false;
      store.selectionRevision.current++; store.projectRevision.current++; store.update({ busy: false });
    }
  };
  const toggleHiddenProjects = async () => {
    if (store.visibilityPending.current) return;
    const { selection, showHidden } = store.derived(), { project, hiddenProjectIds } = store.getState();
    store.visibilityPending.current = true;
    store.update({ busy: true, visibilityError: "" });
    store.visibilityRevision.current++;
    store.projectRevision.current++;
    const revision = store.selectionRevision.current;
    try {
      const shown = await io.request<boolean>({ type: "alchemy:show-hidden-projects", show: !showHidden });
      store.visibilityRevision.current++;
      store.update(({ preferences }) => ({ preferences: { ...preferences, showHiddenProjects: shown } }));
      if (!shown && revision === store.selectionRevision.current && (project?.hidden || (selection?.projectId && hiddenProjectIds.includes(selection.projectId)))) {
        store.selectionRevision.current++; store.update({ selection: undefined, project: undefined, view: "history" });
      }
    } catch (e) { store.update({ visibilityError: (e as Error).message }); }
    finally { store.visibilityPending.current = false; store.update({ busy: false }); }
  };
  return { setProjectsHidden, toggleHiddenProjects };
}
