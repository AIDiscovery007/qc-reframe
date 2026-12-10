import { adaptDefaultInstruction } from "./task-instruction.ts";
import { subjectShape, type SpriteSettings } from "./creation-modes.ts";
import { spriteDraft } from "./sprite.ts";
import type { Mode, MultiSubject, Project, ReenactVariant, Selection } from "./types.ts";

/** Working inputs belong to a project, mode and prompt version. Job references stay immutable. */
export type CreationState = {
  /** Unsaved task instructions, keyed by `project:mode:version`. */
  instructions: Record<string, string>;
  /** The shown version of each `project:mode` lane. */
  versions: Record<string, string>;
  inputRevisions: Record<string, number>;
  /** Unsaved 互动精灵 settings, keyed like instructions; dropped once saved unchanged. */
  sprites?: Record<string, Partial<SpriteSettings>>;
};
export const emptyCreationState: CreationState = {
  instructions: {}, versions: {}, inputRevisions: {},
};
type ProjectViews = Record<string, { versions: Record<string, string>; inputRevision?: number }>;

/** A project's drafts are keyed by its ID, or by the collected image's ID before it joins a project. */
export const projectKey = (selection?: Pick<Selection, "id" | "projectId">) => selection?.projectId || selection?.id;
/** The lane of one project and path, `project:mode`; the shown version is stored under it. */
export const creationKey = (project: string | undefined, mode: Mode) => `${project}:${mode}`;
/** One prompt version in a lane, `project:mode:version` with `new` for the current input: drafts, result drawers and the shown context use it. */
export const versionKey = (project: string | undefined, mode: Mode, version?: string) => `${creationKey(project, mode)}:${version || "new"}`;
/** Whether a draft, version or view key belongs to the project. */
export const ownedBy = (key: string, project: string | undefined) => key.startsWith(`${project}:`);
export type CreationAction =
  | { type: "views"; views: ProjectViews }
  | { type: "revision"; projectId: string; revision: number }
  | { type: "select"; key: string; version: string }
  | { type: "edit"; key: string; version: string; instruction: string }
  | { type: "sprite"; key: string; version: string; sprite?: Partial<SpriteSettings> }
  | { type: "adopt"; selection: Selection; savedMode?: Mode }
  | { type: "delete"; projectIds: string[] };

const without = <T>(items: Record<string, T>, discard: (key: string) => boolean) =>
  Object.fromEntries(Object.entries(items).filter(([key]) => !discard(key)));
const versionKeys = (id: string, versions: Record<string, string>) =>
  Object.fromEntries(Object.entries(versions).map(([mode, version]) => [creationKey(id, mode as Mode), version]));

export function creationContext(state: CreationState, action: CreationAction): CreationState {
  switch (action.type) {
    case "views": return { ...state,
      inputRevisions: Object.fromEntries(Object.entries(action.views).map(([id, view]) => [id, view.inputRevision || 0])),
      versions: Object.fromEntries(Object.entries(action.views).flatMap(([id, view]) => Object.entries(versionKeys(id, view.versions)))),
    };
    case "revision": return { ...state, inputRevisions: { ...state.inputRevisions, [action.projectId]: action.revision } };
    case "select": return { ...state, versions: { ...state.versions, [action.key]: action.version } };
    case "edit": {
      const draftKey = `${action.key}:${action.version}`;
      return { ...state, versions: { ...state.versions, [action.key]: action.version }, instructions: { ...state.instructions, [draftKey]: action.instruction } };
    }
    case "sprite": {
      const draftKey = `${action.key}:${action.version}`, sprites = { ...state.sprites };
      if (action.sprite) sprites[draftKey] = action.sprite; else delete sprites[draftKey];
      return { ...state, versions: { ...state.versions, [action.key]: action.version }, sprites };
    }
    case "adopt": {
      const { selection, savedMode } = action, id = selection.projectId!;
      const newer = (selection.inputRevision || 0) > (state.inputRevisions[id] ?? 0);
      // A save replaces only its working draft; an externally refreshed input invalidates project drafts.
      const key = savedMode && versionKey(id, savedMode, selection.inputVersions?.[savedMode]);
      const discard = (name: string) => savedMode ? name === key : newer && ownedBy(name, id);
      // A save keeps the sprite draft as typed; a newer input saved elsewhere replaces it.
      const sprites = without(state.sprites || {}, name => !savedMode && newer && ownedBy(name, id));
      // A save that moves its lane to another version (a confirmed job to "new") moves the draft typed meanwhile with it,
      // so the form keeps the newer edit and the next save finds it under the version now shown.
      if (savedMode) {
        const from = versionKey(id, savedMode, state.versions[creationKey(id, savedMode)]), to = key as string;
        const draft = sprites[from];
        if (from !== to && draft) { sprites[to] = draft; delete sprites[from]; }
      }
      return { ...state,
        inputRevisions: { ...state.inputRevisions, [id]: selection.inputRevision || 0 },
        versions: newer || savedMode ? { ...state.versions, ...versionKeys(id, selection.inputVersions || {}) } : state.versions,
        instructions: without(state.instructions, discard),
        sprites,
      };
    }
    case "delete": {
      const discard = (key: string) => action.projectIds.some(id => ownedBy(key, id));
      return { instructions: without(state.instructions, discard), versions: without(state.versions, discard), sprites: without(state.sprites || {}, discard),
        inputRevisions: without(state.inputRevisions, id => action.projectIds.includes(id)) };
    }
  }
}

export function resolveCreation(state: CreationState, selection: Selection | undefined, project: Project | undefined,
  references: Record<string, Selection>, mode: Mode, defaultInstruction: string) {
  const jobs = project?.id === selection?.projectId ? project?.jobs.filter(job => job.mode === mode) || [] : [];
  const key = creationKey(projectKey(selection), mode);
  const job = state.versions[key] === "new" ? undefined : jobs.find(job => job.id === state.versions[key]) || jobs[0];
  const draftKey = versionKey(projectKey(selection), mode, job?.id);
  const input = !job || job.id === selection?.inputVersions?.[mode] ? selection?.inputs?.[mode] : undefined;
  const reference = job && references[job.id];
  const subjectImage = (input ? input.subjectImage || "" : undefined) ?? reference?.generationSubjectImage ?? reference?.reenact?.subjectImage ?? "";
  const subjectError = input ? input.subjectError : reference?.subjectError;
  const subjects = input?.subjects ?? reference?.generationSubjects ?? reference?.reenact?.subjects ?? [];
  const savedIndex = job?.referenceIndex ?? (mode === "multi-reenact" ? job?.reenact?.subjects?.length || 0 : job?.reenact ? 1 : 0);
  // Only the subjects this path takes are numbered; a subject left over from another path is not.
  const shape = subjectShape(mode, !!subjectImage);
  const subjectCount = shape === "many" ? subjects.length : shape === "one" ? 1 : 0;
  // Inputs from before explicit ordering put the subjects first.
  const referenceIndex = input ? input.referenceIndex ?? subjectCount : job ? reference?.referenceIndex ?? savedIndex : 0;
  const orderStale = !!job?.result && referenceIndex !== savedIndex;
  // The generation method belongs to reenact: the working input decides it, a reviewed version keeps its own, and old records mean the default.
  const method = (value?: string): ReenactVariant | undefined => mode !== "reenact" ? undefined : value === "figure" ? "figure" : "template";
  const variant = method(input ? input.variant : job?.reenact?.variant), savedVariant = method(job?.reenact?.variant);
  const variantStale = !!job?.result && variant !== savedVariant;
  const instruction = adaptDefaultInstruction(state.instructions[draftKey] ?? input?.instruction ?? job?.instruction ?? job?.reenact?.basePrompt ?? defaultInstruction, mode, subjectCount, referenceIndex, variant);
  const savedSubjects = reference?.reenact?.subjects || [];
  const instructionStale = !!job?.result && instruction.trim() !== adaptDefaultInstruction(job.instruction ?? job.reenact?.basePrompt ?? defaultInstruction, mode, mode === "multi-reenact" ? job.reenact?.subjects?.length || 0 : job.reenact ? 1 : 0, savedIndex, savedVariant).trim();
  const multiStale = !!job?.result && (subjects.length !== savedSubjects.length || subjects.some((item, index) => {
    const saved = savedSubjects[index];
    return !saved || item.id !== saved.id || item.subjectImage !== saved.subjectImage || item.role !== saved.role || item.detail !== saved.detail;
  }) || instructionStale);
  // 互动精灵: the unsaved draft, else the saved input, else the version's frozen settings, over the defaults.
  const sprite = spriteDraft(state.sprites?.[draftKey] ?? input?.sprite ?? job?.sprite);
  return { key, draftKey, jobs, job, input, sprite, subjectImage, subjectError, subjects, referenceIndex, variant, variantStale, instruction, instructionStale, orderStale, multiStale,
    sessions: input?.sessions ?? job?.sessionContext?.sources ?? [], image: job ? reference?.image : selection?.image };
}

type InputSave = {
  selection: Selection; mode: Mode; referenceJobId?: string; image?: string; instruction: string;
  subjectImage?: string; subjects?: MultiSubject[]; sessionIds?: string[]; referenceIndex?: number; variant?: ReenactVariant;
  sprite?: Partial<SpriteSettings>;
};

/** One writer owns the in-flight input commit. Navigation invalidates delivery, never the durable write. */
export function createInputWriter(send: (message: Record<string, unknown>) => Promise<Selection>,
  scope: () => { context: object; revision: number }) {
  let pending = false;
  return {
    get pending() { return pending; },
    async save(input: InputSave, commit: (selection: Selection) => void) {
      if (pending || !input.selection.projectId) throw new Error("当前无法修改图片，请稍后重试");
      const started = scope();
      pending = true;
      try {
        const { selection, mode, referenceJobId, image, instruction, subjectImage, subjects, sessionIds, referenceIndex, variant, sprite } = input;
        const next = await send({ type: "alchemy:update-project-input", projectId: selection.projectId,
          expectedRevision: selection.inputRevision || 0, referenceJobId, image, mode, instruction, referenceIndex,
          ...(mode === "session" ? { sessionIds } : mode === "multi-reenact" ? { subjects } : mode !== "recreate" ? { subjectImage } : {}),
          ...(mode === "reenact" && variant === "figure" ? { variant } : {}),
          ...(mode === "sprite" && sprite ? { sprite } : {}),
        });
        const current = scope();
        if (started.context !== current.context || started.revision !== current.revision) return;
        commit(next);
        return next;
      } finally { pending = false; }
    },
  };
}
