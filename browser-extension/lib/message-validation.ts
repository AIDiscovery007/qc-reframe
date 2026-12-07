import { isCreationMode } from "./creation-modes.ts";
import { isProjectId } from "./ids.ts";
import { EDIT_LIMITS, type EditRequest } from "./recreate-edit.ts";
import type { ImageTarget } from "./types";

// Pure format checks for UI messages; the background rejects malformed input before it touches storage or the bridge.
// What each creation path accepts is ruled by lib/creation-modes.ts.

/** Refuses a malformed message with the reason the user sees. */
export function need(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}
// The same check as lib/unknown-value.ts. Message tests run this module with only the imports above, so it keeps its own copy
// and the background reads messages through it.
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type ImageRect = NonNullable<ImageTarget["rect"]>;
export const RECT_KEYS = ["x", "y", "width", "height", "viewportWidth", "viewportHeight"] as const;
/** An image's bounds as the content script measures them, or undefined for anything else (it answers null once the image moved away). */
export function imageRect(value: unknown): ImageRect | undefined {
  if (!isRecord(value) || RECT_KEYS.some(key => typeof value[key] !== "number")) return undefined;
  return value as ImageRect;
}
/** The image a page picked; capture reads only these fields. */
export function imageTarget(value: unknown): ImageTarget {
  need(isRecord(value) && typeof value.src === "string", "请选择有效图片");
  const { src, captureId, rect } = value;
  need(captureId === undefined || typeof captureId === "string", "请选择有效图片");
  if (rect === undefined) return { src, captureId };
  const bounds = imageRect(rect);
  need(bounds, "请选择有效图片");
  return { src, captureId, rect: bounds };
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

const optionalProjectId = (value: unknown): value is string | undefined => value === undefined || isProjectId(value);
const optionalRevision = (value: unknown): value is number | undefined =>
  value === undefined || typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export const handoffContext = (context: unknown) => {
  if (!isRecord(context) || !isCreationMode(context.mode)) throw new Error("无效工作台模式");
  const { mode, selection: value } = context;
  if (value === null) return { mode, selection: null };
  if (!isRecord(value)) throw new Error("无效工作台项目");
  const { id, projectId, sourceUrl, capture, inputRevision } = value;
  if (typeof id !== "string" || id.length > 100 || !optionalProjectId(projectId) || !optionalRevision(inputRevision))
    throw new Error("无效工作台项目");
  return { mode, selection: { id, projectId, sourceUrl: typeof sourceUrl === "string" ? sourceUrl : "", capture, inputRevision } };
};
