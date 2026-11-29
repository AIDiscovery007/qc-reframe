import type { MultiSubject } from "./types";
import { isCreationMode, LIMITS } from "./creation-modes.mjs";
import { EDIT_LIMITS, type EditRequest } from "./recreate-edit.mjs";

// Pure format checks for UI messages; the background rejects malformed input before it touches storage or the bridge.
// What each creation path accepts is ruled by lib/creation-modes.mjs.
const validSubjectImage = (image: unknown) => {
  if (typeof image !== "string" || image.length > 3 * 1024 * 1024 || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)) return false;
  const data = image.slice(image.indexOf(",") + 1);
  return data.length % 4 === 0 && data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0) <= LIMITS.subjectBytes;
};
export const validSubjects = (subjects: unknown, minimum: number = LIMITS.subjects.min): subjects is MultiSubject[] => Array.isArray(subjects)
  && subjects.length >= minimum && subjects.length <= LIMITS.subjects.max
  && subjects.every(subject => subject && typeof subject === "object" && !Array.isArray(subject)
    && typeof subject.id === "string" && /^[\w-]{1,100}$/.test(subject.id)
    && (validSubjectImage(subject.subjectImage) || minimum === 0 && subject.subjectImage === "") && LIMITS.roles.includes(subject.role)
    && typeof subject.detail === "string" && subject.detail.length <= LIMITS.detail)
  && new Set(subjects.map(subject => subject.id)).size === subjects.length;

// 原图编辑的形状检查；修改项是否属于当前提示词版本由本机服务判断。
export const validEditRequest = (edit: unknown): edit is EditRequest => !!edit && typeof edit === "object" && !Array.isArray(edit)
  && Object.keys(edit).every(key => key === "changes" || key === "note")
  && Array.isArray((edit as EditRequest).changes) && (edit as EditRequest).changes.length <= EDIT_LIMITS.elements
  && (edit as EditRequest).changes.every(change => !!change && typeof change === "object" && !Array.isArray(change)
    && Object.keys(change).every(key => key === "id" || key === "value")
    && typeof change.id === "string" && /^e\d{1,2}$/.test(change.id)
    && typeof change.value === "string" && change.value.length <= EDIT_LIMITS.value)
  && ((edit as EditRequest).note === undefined || typeof (edit as EditRequest).note === "string" && (edit as EditRequest).note!.length <= EDIT_LIMITS.note);

export const validateDraft = (draft: any) => {
  if (draft !== undefined && (typeof draft !== "object" || draft === null || Array.isArray(draft) || new TextEncoder().encode(JSON.stringify(draft)).length > 8 * 1024 * 1024))
    throw new Error("草稿过大，请在工作台保存后重试");
  if (draft?.multiSubjectDrafts !== undefined && (!draft.multiSubjectDrafts || typeof draft.multiSubjectDrafts !== "object" || Array.isArray(draft.multiSubjectDrafts)
    || Object.values(draft.multiSubjectDrafts).some(subjects => !validSubjects(subjects, 0))))
    throw new Error("多图草稿无效，请重新选择主体图");
};
export const handoffContext = (context: any) => {
  if (!context || !isCreationMode(context.mode)) throw new Error("无效工作台模式");
  const value = context.selection;
  if (value !== null && (!value || typeof value.id !== "string" || value.id.length > 100 || (value.projectId !== undefined && !/^[\da-f]{64}$/.test(value.projectId))
    || (value.inputRevision !== undefined && (!Number.isSafeInteger(value.inputRevision) || value.inputRevision < 0))))
    throw new Error("无效工作台项目");
  return { mode: context.mode, selection: value ? { id: value.id, projectId: value.projectId, sourceUrl: typeof value.sourceUrl === "string" ? value.sourceUrl : "", capture: value.capture, inputRevision: value.inputRevision } : null };
};
