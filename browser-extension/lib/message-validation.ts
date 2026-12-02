import { isCreationMode } from "./creation-modes.mjs";
import { isProjectId } from "./ids.mjs";
import { EDIT_LIMITS, type EditRequest } from "./recreate-edit.mjs";

// Pure format checks for UI messages; the background rejects malformed input before it touches storage or the bridge.
// What each creation path accepts is ruled by lib/creation-modes.mjs.

/** Refuses a malformed message with the reason the user sees. */
export function need(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}
// 原图编辑的形状检查；修改项是否属于当前提示词版本由本机服务判断。
export const validEditRequest = (edit: unknown): edit is EditRequest => !!edit && typeof edit === "object" && !Array.isArray(edit)
  && Object.keys(edit).every(key => key === "changes" || key === "note")
  && Array.isArray((edit as EditRequest).changes) && (edit as EditRequest).changes.length <= EDIT_LIMITS.elements
  && (edit as EditRequest).changes.every(change => !!change && typeof change === "object" && !Array.isArray(change)
    && Object.keys(change).every(key => key === "id" || key === "value")
    && typeof change.id === "string" && /^e\d{1,2}$/.test(change.id)
    && typeof change.value === "string" && change.value.length <= EDIT_LIMITS.value)
  && ((edit as EditRequest).note === undefined || typeof (edit as EditRequest).note === "string" && (edit as EditRequest).note!.length <= EDIT_LIMITS.note);

export const handoffContext = (context: any) => {
  if (!context || !isCreationMode(context.mode)) throw new Error("无效工作台模式");
  const value = context.selection;
  if (value !== null && (!value || typeof value.id !== "string" || value.id.length > 100 || (value.projectId !== undefined && !isProjectId(value.projectId))
    || (value.inputRevision !== undefined && (!Number.isSafeInteger(value.inputRevision) || value.inputRevision < 0))))
    throw new Error("无效工作台项目");
  return { mode: context.mode, selection: value ? { id: value.id, projectId: value.projectId, sourceUrl: typeof value.sourceUrl === "string" ? value.sourceUrl : "", capture: value.capture, inputRevision: value.inputRevision } : null };
};
