import type { BoardMode, BoardSettings } from "./boards.ts";
import type { AgentId } from "./agents";
import type { EditProfile, EditSnapshot } from "./recreate-edit.ts";
export type SessionSummary = { id: string; title: string; updatedAt: number };
export type SessionIndexIssue = { code: "content_limit" | "response_limit" | "page_limit" | "index_capacity" | "changed" | "timeout" | "read_failed"; count: number };
export type SessionIndexStatus = { state: "empty" | "stale" | "building" | "partial" | "ready"; indexed: number; processed?: number; total: number; failed: number; issues?: SessionIndexIssue[]; updatedAt: number | null; error?: string };
export type SessionSearchResult = SessionSummary & { match?: "title" | "content"; snippet?: string };
export type SessionPage = { data: SessionSearchResult[]; nextCursor: string | null; index?: SessionIndexStatus };
export type SessionContext = { sources: SessionSummary[]; snapshotId?: string; hash?: string; capturedAt?: string; messageCount?: number; attachmentCount?: number };

export type ImageProvider = "codex" | "openai" | "gemini" | "magpie";
export type PluginInstructions = { text: string; builtin: string; custom: boolean; revision: string; maxLength: number };
export type ApiImageProvider = "openai" | "gemini";
/** A model a key lists: read from its catalog, or added by hand (kept across refreshes). */
export type ApiKeyModel = { id: string; source: "catalog" | "manual" };
/** One saved API key as the bridge shows it: the secret stays in the bridge, only its last characters appear in `keyHint`. */
export type ApiKeyView = { id: string; label: string; baseUrl: string; keyHint: string; models: ApiKeyModel[]; checkedAt: string | null };
export type ApiChannelView = { defaultBaseUrl: string; keys: ApiKeyView[]; selected: { keyId: string; model: string } | null };
export type ImageSettings = { provider: ImageProvider; configs: Record<ApiImageProvider, ApiChannelView> & { magpie?: { baseUrl: string; model: string } } };

export type { Mode, ReenactVariant } from "./creation-modes.ts";
import type { Mode, ReenactVariant, SpriteSettings } from "./creation-modes.ts";
import type { SpriteFrame, SpritePlan } from "./sprite.ts";
import type { SpriteCells } from "./sprite-template.ts";
export type MultiSubject = { id: string; subjectImage: string; role: string; detail: string };
export type SavedSubject = Omit<MultiSubject, "subjectImage"> & { subjectAsset: string };
export type SubjectInput = {
  subjectImage?: string;
  subjects?: MultiSubject[];
  basePrompt: string; // User task instruction; keep the field name for saved jobs.
  variant?: "figure";
};
export type Preferences = { token: string; mode: Mode };
export type ProjectInput = {
  referenceIndex?: number;
  sessions?: SessionSummary[]; instruction: string; subjectError?: string; subjectImage?: string; subjects?: MultiSubject[]; variant?: "figure";
  /** 互动精灵的精灵设置，草稿可半填；其他路径与旧记录没有。 */
  sprite?: Partial<SpriteSettings> };
export type Selection = {
  referenceIndex?: number;
  id: string;
  projectId?: string;
  inputRevision?: number;
  inputVersions?: Partial<Record<Mode, string>>;
  inputs?: Partial<Record<Mode, ProjectInput>>;
  sourceUrl: string;
  image?: string;
  capture?: "original" | "screenshot";
  stage?: string;
  error?: string;
  jobId?: string;
  instruction?: string;
  reenact?: SubjectInput; // Shared two-image input; retain the saved field name.
  subjectError?: string;
  generationSubjectImage?: string;
  generationSubjects?: MultiSubject[];
};
export type Result = {
  title: string;
  observations: string[];
  promptZh: string;
  promptEn: string;
  negativePrompt: string;
  uncertainties: string[];
  /** 完整复刻逆向扫描出的可编辑元素；旧版本或其他模式没有。 */
  editProfile?: EditProfile;
  /** 互动精灵的分帧计划（lib/sprite.ts）；其他路径与旧记录没有。 */
  sprite?: SpritePlan;
};
export type Job = {
  agent?: AgentId;
  provider?: string;
  autoGeneration?: { submittedImageSize?: ImageSize | null; sizeRule?: string; provider?: ImageProvider; language: "zh" | "en"; aspectRatio?: AspectRatio; imageSize?: ImageSize; status: "pending" | "started" | "failed" | "cancelled"; generationId?: string; error?: string };
  referenceIndex?: number;
  sessionContext?: SessionContext;
  id: string;
  projectId?: string;
  imageAsset?: string;
  subjectAsset?: string;
  mode: Mode;
  instruction?: string;
  /** 互动精灵任务冻结的精灵设置；其他路径与旧记录没有。 */
  sprite?: SpriteSettings;
  status: "running" | "completed" | "failed" | "cancelled";
  stage: string;
  createdAt: string;
  sourceUrl: string;
  capture: "original" | "screenshot";
  result?: Result;
  /** 互动精灵已确认的定稿帧（那次生成的 id）；旧记录与未确认的任务没有。 */
  spriteAnchor?: string;
  /** 互动精灵已确认的背面定稿帧（那次生成的 id）；没有背面朝向的精灵、旧记录与未确认的任务没有。 */
  spriteBackAnchor?: string;
  error?: string;
  /** The settings section the service recorded for `error`; absent on older failures, which recover by their text. */
  recovery?: string;
  threadId?: string;
  model?: string;
  reasoningEffort?: string;
  reenact?: Omit<SubjectInput, "subjectImage" | "subjects"> & { subjects?: SavedSubject[] };
  generations?: Generation[];
};
export type ProjectSummary = {
  id: string;
  imageAsset?: string;
  inputRevision?: number;
  inputVersions?: Partial<Record<Mode, string>>;
  hidden?: boolean;
  title: string;
  createdAt: string;
  updatedAt: string;
  sourceUrl: string;
  capture: "original" | "screenshot";
  jobCount: number;
  busy: boolean;
  revision?: string;
  cover?: { jobId: string; generationId: string; imageAsset?: string };
  modes: Partial<Record<Mode, { status: string; hasImage: boolean }>>;
};
export type ImageThumbnail = {
  image: string;
  source?: { kind: "reference" } | { kind: "generation"; jobId: string; generationId: string };
};
export type Project = ProjectSummary & { jobs: Job[] };
export type ProjectPage = { items: ProjectSummary[]; total: number; page: number; pageSize: number; revision: string };
export type AspectRatio = { width: number; height: number };
export type ImageSize = { width: number; height: number };
export type BatchProject = { projectId: string; inputRevision: number };
export type BatchPreview = { model: string; items: (BatchProject & { title: string; eligible: boolean; error?: string })[] };
export type BatchItem = {
  projectId: string; title: string; status: "queued" | "running" | "completed" | "failed" | "cancelled" | "rejected"; stage: string; error?: string; jobId?: string; generationId?: string;
  /**
   * A mood board run's item: whether its reverse finished, whether it only generates again (and then how many images
   * when fewer than the run's count), and every image it asked for.
   */
  reversed?: boolean; generateOnly?: boolean; count?: number; images?: { id: string; status: Generation["status"]; stage?: string }[];
  /** A 「一张参考 · 多个主体」 run's item: the subject image it reverses with, as the run froze it. */
  subject?: { asset: string };
};
export type Batch = {
  submittedImageSize?: ImageSize | null;
  sizeRule?: string;
  id: string; createdAt: string; language: "zh" | "en"; aspectRatio?: AspectRatio; imageSize?: ImageSize; provider?: ImageProvider; model: string;
  /** Set on a mood board run (code calls it a batch; the UI says 运行). */
  boardId?: string; boardName?: string; mode?: BoardMode; direction?: "subjects"; count?: number; generates?: boolean; hasSubject?: boolean; variant?: ReenactVariant; sizeMode?: "reference"; retryOf?: string;
  /** Set on a run of a deleted board: the task center lists no such run but still counts its tasks as the run's. */
  boardDeleted?: true;
  /** A board run's number among the board's runs, oldest first (第 N 次). */
  ordinal?: number;
  items: BatchItem[];
};
/** A mood board: references (projects) in order, and the settings its next run uses. `subjects` names each path's stored subject. */
export type Board = { id: string; name: string; createdAt: string; updatedAt: string; revision: number; projectIds: string[];
  settings: BoardSettings; subjects: Partial<Record<"reenact" | "style", string>>; running: boolean;
  /** The subject list of 「一张参考 · 多个主体」: stored subject images (asset hashes) in order. */
  subjectList: string[];
  /** The first four references with their current image (`imageAsset` changes when a reference is replaced). */
  cover?: { projectId: string; imageAsset?: string }[] };
export type BoardDetail = Board & { members: { projectId: string; title: string; imageAsset?: string; missing?: boolean }[]; runs: Batch[] };
export type BoardRunPreview = { revision: number; mode: BoardMode; direction?: "subjects"; model: string; reverses: number; images: number;
  items: { projectId: string; title: string; eligible: boolean; error?: string; subject?: { asset: string } }[] };
/** An image a project can lend as a subject: its reference or a subject saved on one of its paths. */
export type ProjectSubject = { asset: string; label: string; image: string };
export type MagpieModels = { version: string; models: { id: string; name: string; inputImages: boolean }[] };
export type Generation = {
  /** 互动精灵的定稿帧（"anchor"）或帧序号；其他生成与旧记录没有，读取用 lib/sprite.ts spriteFrameOf。 */
  spriteFrame?: SpriteFrame;
  /** 互动精灵这张图的朝向：只有背面才带；缺省（含旧记录）即正面，读取用 lib/sprite.ts spriteFacingOf。 */
  spriteFacing?: "back";
  /** 只有整表（spriteFrame 为 "sheet"）才有：模板的格子，第 N 帧就是第 N 格（lib/sprite-template.ts SpriteCells）。 */
  spriteCells?: SpriteCells;
  /** One of `size` images accepted together (lib/generation-groups.ts); a single image has none. */
  group?: { id: string; size: number; index: number };
  submittedImageSize?: ImageSize | null;
  sizeRule?: string;
  sizeMode?: "gateway-default" | "explicit";
  imageSize?: ImageSize;
  resultSavePending?: boolean;
  gatewayReportedModel?: string;
  outputSize?: { width: number; height: number };
  provider?: ImageProvider;
  baseUrl?: string;
  /** The API key the generation used: its ID and the name it had then. */
  keyId?: string;
  keyLabel?: string;
  referenceIndex?: number;
  id: string;
  subjects?: SavedSubject[];
  imageAsset?: string;
  subjectAsset?: string;
  status: "running" | "completed" | "failed" | "cancelled";
  stage: string;
  /** When the user deleted this image with its group (lib/generation-groups.ts); records without it are shown. */
  deletedAt?: string;
  createdAt: string;
  language: "zh" | "en";
  aspectRatio?: AspectRatio;
  /** 完整复刻选「自动」时按参考图推得的比例。 */
  referenceAspectRatio?: AspectRatio;
  /** 原图编辑受理时冻结的修改项；缺省为文生图。 */
  edit?: EditSnapshot;
  prompt: string;
  negativePrompt: string;
  threadId?: string;
  model?: string;
  reasoningEffort?: string;
  extension?: "png" | "jpeg" | "webp";
  subjectExtension?: "png" | "jpeg" | "webp";
  revisedPrompt?: string;
  error?: string;
};
export type CollectionResult = { projectId: string; created: boolean };
export type ImageTarget = {
  captureId?: string;
  src: string;
  rect?: {
    x: number;
    y: number;
    width: number;
    height: number;
    viewportWidth: number;
    viewportHeight: number;
  };
};

export type ModelCatalog = {
  accountLabel?: string;
  /** When the service read the list from the CLI; services before 0.12 do not send it. */
  readAt?: string;
  selected: string | null;
  reasoningEffort?: string;
  verifiedAt?: string;
  models: { model: string; label: string; isDefault: boolean; defaultReasoningEffort?: string; supportedReasoningEfforts?: { reasoningEffort: string; description?: string }[]; status: "verified" | "unverified" | "unavailable" }[];
  verification?: { model: string; reasoningEffort?: string; status: "running" | "completed" | "failed"; error?: string };
};

export type GalleryWork = {
  id: string;
  hidden?: boolean;
  projectId: string;
  projectTitle: string;
  jobId: string;
  generationId: string;
  mode: Mode;
  version: number;
  title: string;
  createdAt: string;
  width: number;
  height: number;
};
export type GalleryPage = {
  items: GalleryWork[];
  total: number;
  totalWorks: number;
  projectCount: number;
  projects: { id: string; title: string }[];
  revision: string;
  offset: number;
  limit: number;
};
