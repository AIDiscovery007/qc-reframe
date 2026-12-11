// The service's durable records and the values passed between its modules. Types only: Node erases this file's imports.
// A record read from disk is checked where it is loaded (task-records.ts, projects.ts, batches.ts, boards.ts) before it is used as one of these.
import type { BoardMode, BoardSettings } from "../lib/boards.ts";
import type { AdmittedSubject, ImageFormat, Mode, ReenactVariant, SpriteSettings, SubjectRole } from "../lib/creation-modes.ts";
import type { PromptLanguage } from "../lib/generation-request.ts";
import type { ImageSize } from "../lib/image-size.ts";
import type { EditProfile, EditSnapshot } from "../lib/recreate-edit.ts";
import type { SpriteFrame, SpritePlan } from "../lib/sprite.ts";
import type { SpriteCells } from "../lib/sprite-template.ts";

export type { ImageFormat, ImageSize, Mode, PromptLanguage, ReenactVariant };
export type AspectRatio = { width: number; height: number };
export type TaskStatus = "running" | "completed" | "failed" | "cancelled";
export type ImageProvider = "codex" | "openai" | "gemini" | "magpie";
export type Capture = "original" | "screenshot";

/** Image bytes whose header matches their extension (http.ts checkImage). */
export type ImageBytes = { bytes: Buffer; extension: ImageFormat };
/** A stored reference or subject image as images.ts loads it. */
export type LoadedImage = ImageBytes & { path: string; asset?: string };
export type SavedSubject = { id: string; role: SubjectRole; detail: string; subjectAsset: string };
export type DecodedSubject = Omit<AdmittedSubject, "subjectImage"> & ImageBytes;
export type LoadedSubject = Omit<SavedSubject, "subjectAsset"> & LoadedImage;

export type SessionSource = { id: string; title: string; updatedAt: number };
export type SessionContext = { sources: SessionSource[]; snapshotId?: string; hash?: string; capturedAt?: string; messageCount?: number; attachmentCount?: number };

export type ReverseResult = {
  title: string;
  observations: string[];
  promptZh: string;
  promptEn: string;
  negativePrompt: string;
  uncertainties: string[];
  editProfile?: EditProfile;
  /** 互动精灵的分帧计划（lib/sprite.ts parseSpritePlan）；其他路径与旧记录没有。 */
  sprite?: SpritePlan;
};

export type Generation = {
  id: string;
  /** 互动精灵的定稿帧（"anchor"）或帧序号；其他生成与旧记录没有，读取用 lib/sprite.ts spriteFrameOf。 */
  spriteFrame?: SpriteFrame;
  /** 互动精灵这张图的朝向：只有背面才带；缺省（含旧记录）即正面，读取用 lib/sprite.ts spriteFacingOf。 */
  spriteFacing?: "back";
  /** 带姿态的计划才有：这张图照着画的站姿模板或姿态模板（图片资源），随记录冻结；旧记录没有。 */
  spriteTemplateAsset?: string;
  /** 只有整表（spriteFrame 为 "sheet"）才有：模板的格子，切帧与拼表只认它（lib/sprite-template.ts SpriteCells）。 */
  spriteCells?: SpriteCells;
  group?: { id: string; size: number; index: number };
  status: TaskStatus;
  stage: string;
  /** When the user deleted this image with its group (lib/generation-groups.ts); records without it are shown. */
  deletedAt?: string;
  createdAt: string;
  language: PromptLanguage;
  prompt: string;
  negativePrompt: string;
  provider?: ImageProvider;
  baseUrl?: string;
  /** The API key an OpenAI-compatible or Gemini generation used, by ID and the name it had then; never the secret. */
  keyId?: string;
  keyLabel?: string;
  model?: string;
  reasoningEffort?: string;
  threadId?: string;
  aspectRatio?: AspectRatio;
  referenceAspectRatio?: AspectRatio;
  imageSize?: ImageSize;
  submittedImageSize?: ImageSize | null;
  sizeRule?: string;
  sizeMode?: "gateway-default" | "explicit";
  referenceIndex?: number;
  edit?: EditSnapshot;
  subjects?: SavedSubject[];
  subjectAsset?: string;
  subjectExtension?: ImageFormat;
  imageAsset?: string;
  extension?: ImageFormat;
  revisedPrompt?: string;
  gatewayReportedModel?: string;
  /** The gateway task a Seedream generation submitted (bridge/image-api.ts), kept so a restart can name it; older records have none. */
  gatewayTaskId?: string;
  outputSize?: { width: number; height: number };
  resultSavePending?: boolean;
  hidden?: boolean;
  error?: string;
  recovery?: string;
  code?: unknown;
};

export type AutoGeneration = {
  status: "pending" | "started" | "failed" | "cancelled";
  language: PromptLanguage;
  aspectRatio?: AspectRatio;
  imageSize?: ImageSize;
  submittedImageSize?: ImageSize | null;
  sizeRule?: string;
  provider?: ImageProvider;
  generationId?: string;
  error?: string;
};

export type Job = {
  id: string;
  projectId: string;
  mode: Mode;
  status: TaskStatus;
  stage: string;
  createdAt: string;
  updatedAt?: string;
  sourceUrl: string;
  capture: Capture;
  agent?: string;
  provider?: string;
  model?: string;
  reasoningEffort?: string;
  threadId?: string;
  instruction?: string;
  variant?: ReenactVariant;
  /** 互动精灵任务冻结的精灵设置；其他路径与旧记录没有。 */
  sprite?: SpriteSettings;
  referenceIndex?: number;
  imageAsset?: string;
  subjectAsset?: string;
  subjectExtension?: ImageFormat;
  subjects?: SavedSubject[];
  reenact?: { basePrompt?: string; subjects?: SavedSubject[]; variant?: ReenactVariant };
  sessionContext?: SessionContext;
  result?: ReverseResult;
  /** 互动精灵已确认的定稿帧（那次生成的 id）；分帧生成都以它为准。旧记录与未确认的任务没有。 */
  spriteAnchor?: string;
  /** 互动精灵已确认的背面定稿帧（那次生成的 id）；背面各帧都以它为准。只有选了背面并已确认的任务有。 */
  spriteBackAnchor?: string;
  autoGeneration?: AutoGeneration;
  generations?: Generation[];
  /** The batch that started this job, while the job is one of its items. */
  batchId?: string;
  error?: string;
  recovery?: string;
  code?: unknown;
};

/** A task the runtime runs: a reverse (its job) or one image of a job. */
export type Task = { id: string; status: TaskStatus; stage: string; error?: string; recovery?: string; code?: unknown };

export type ProjectInput = {
  instruction?: string;
  referenceIndex?: number;
  subjectAsset?: string;
  subjects?: SavedSubject[];
  sessions?: SessionSource[];
  variant?: ReenactVariant;
  /** 互动精灵的精灵设置：草稿按输入原样保存（可半填），由任务带回时是冻结的设置；其他路径与旧记录没有。 */
  sprite?: Partial<SpriteSettings>;
};

export type Project = {
  id: string;
  hidden: boolean;
  createdAt: string;
  updatedAt: string;
  sourceUrl: string;
  capture: Capture;
  imageAsset?: string;
  extension?: ImageFormat;
  inputRevision?: number;
  inputVersions?: Partial<Record<Mode, string>>;
  inputs?: Partial<Record<Mode, ProjectInput>>;
};

export type BatchItemStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "rejected";
export type BatchItem = {
  projectId: string;
  title: string;
  status: BatchItemStatus;
  stage: string;
  inputRevision?: number;
  error?: string;
  jobId?: string;
  generationId?: string;
  reversed?: boolean;
  generateOnly?: boolean;
  count?: number;
  images?: { id: string; status: TaskStatus; stage?: string }[];
  /** A 「一张参考 · 多个主体」 run's item: the subject it reverses with, frozen at acceptance; protected while the item is active. */
  subject?: { asset: string };
  /** What the item froze when it was accepted; its image is protected from collection while the item is active. */
  snapshot?: BatchItemSnapshot;
};
/** A batch item's reference and input as accepted (batch-admission.ts); a generation-only retry also freezes its prompt. */
export type BatchItemSnapshot = {
  imageAsset?: string; instruction?: string; referenceIndex?: number; sourceUrl?: string; capture?: Capture; inputRevision?: number; promptResult?: ReverseResult;
};

export type Batch = {
  id: string;
  requestId: string;
  requestHash: string;
  createdAt: string;
  language: PromptLanguage;
  aspectRatio?: AspectRatio;
  imageSize?: ImageSize;
  submittedImageSize?: ImageSize | null;
  sizeRule?: string;
  boardId?: string;
  boardName?: string;
  mode?: BoardMode;
  /** A mood board run that pairs one reference with each subject of the board's list; each item freezes its own subject. */
  direction?: "subjects";
  count?: number;
  generates?: boolean;
  hasSubject?: boolean;
  variant?: ReenactVariant;
  sizeMode?: "reference";
  retryOf?: string;
  instruction?: string;
  subject?: { asset: string; extension?: ImageFormat };
  /** The reverse Agent and model, frozen at acceptance. */
  modelSettings: ModelSelection & { agent?: string };
  /** The plugin instructions frozen at acceptance; absent in batches from before they existed. */
  pluginInstructions?: string;
  /** The generation channel frozen at acceptance, without its API key (kept only in memory until the batch settles). */
  generationModelSettings?: GenerationSettings;
  items: BatchItem[];
};

export type Board = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  projectIds: string[];
  settings: BoardSettings;
  subjects?: Partial<Record<"reenact" | "style", string>>;
  /** The subject list of 「一张参考 · 多个主体」: stored subject images in order, absent in boards from before it. */
  subjectList?: string[];
};

/** One item of a reverse task's ordered Agent input (agent.ts buildInput); every Agent adapter receives the same list. */
export type AgentInputItem =
  | { type: "text"; text: string }
  | { type: "localImage"; path: string }
  | { type: "skill"; name: string; path: string };

/** A model the user verified for an Agent (models.ts), or the CLI's own for Codex built-in generation (`codexGeneration`). */
export type ModelSelection = {
  model: string;
  reasoningEffort?: string;
  provider?: string;
  accountKey?: string;
  verifiedAt?: string;
  codexGeneration?: boolean;
};
export type ReasoningOption = { reasoningEffort: string; description?: string };
/** One image-input model an Agent offers, as its catalog reader found it. */
export type CatalogModel = {
  model: string;
  label: string;
  provider?: string;
  reasoningEffort?: string;
  supportedReasoningEfforts?: ReasoningOption[];
  isDefault?: boolean;
};
/** An Agent's models for the account and configuration identified by `accountKey`. */
export type ModelCatalog = { accountKey: string; accountLabel?: string; provider?: string; models: CatalogModel[] };

export type AgentProgress = { stage?: string; model?: string; threadId?: string };
/** Tells the Agent gate the run is alive (agent-gate.ts). */
export type AgentSession = { heard(): void };
/** The runner contract every Agent adapter implements; see agent.ts runAgent. */
export type AgentRunOptions = {
  input: AgentInputItem[];
  schema?: object;
  instructions?: string;
  cwd?: string;
  dataDir?: string;
  signal?: AbortSignal;
  onProgress?: (progress: AgentProgress) => void;
  modelSettings: ModelSelection;
  probe?: boolean;
  session?: AgentSession;
  /** Codex only: run built-in image generation instead of a reverse. */
  generation?: boolean;
};
/** `text` is the Agent's final answer; Codex generation also returns its image items as the app-server reported them. */
export type AgentRunResult = { text: string; images: unknown[] };
export type AgentRun = (options: AgentRunOptions) => Promise<AgentRunResult>;

/** What an image generator (generation.ts for Codex, image-api.ts for API channels) draws from, in the accepted image order. */
export type GenerationRequest = {
  mode: Mode;
  imagePath?: string;
  /**
   * 互动精灵这张图所依据的已确认定稿帧（图 1，照片随后）：分帧依据本朝向的定稿帧，背面定稿帧依据正面定稿帧；
   * 正面定稿帧与其他路径没有。
   */
  anchorPath?: string;
  /** 互动精灵的背面图与照着模板画的图才带：定稿帧（"anchor"）、整表（"sheet"）还是第几帧，决定随附哪些图与分工文案（lib/sprite.ts spriteAttachment）。 */
  spriteFrame?: SpriteFrame;
  /** 互动精灵这张图的朝向：只有背面才带，缺省即正面。 */
  spriteFacing?: "back";
  /** 互动精灵带姿态的计划才有：这张图照着画的站姿模板或姿态模板；它排在第几张由 spriteAttachment 给出。 */
  templatePath?: string;
  /** 模板画布的像素尺寸，成品与它同比例。API 通道另收画面比例或像素尺寸；Codex 自己填 image_gen 的参数，只能用文字要求。 */
  templateSize?: ImageSize;
  subjectImagePath?: string;
  subjectImagePaths?: string[];
  subjects?: Pick<SavedSubject, "id" | "role" | "detail">[];
  referenceIndex?: number;
  prompt: string;
  negativePrompt?: string;
  signal?: AbortSignal;
  onProgress?: (progress: AgentProgress) => void;
};
/** One generated image, checked as a PNG, JPEG or WebP. */
export type GeneratedImage = ImageBytes & { revisedPrompt?: string; gatewayReportedModel?: string; outputSize?: { width: number; height: number } };

/**
 * The channel a generation runs on, frozen when it is accepted: Codex built-in generation (no `imageProvider`, the CLI's
 * model and account) or an API channel with its private configuration, which is never written to records.
 */
export type GenerationSettings = ModelSelection & { imageProvider?: Exclude<ImageProvider, "codex">; baseUrl?: string; apiKey?: string; keyId?: string; keyLabel?: string };
/** The pixel size a Magpie generation submits, computed once when it is accepted. */
export type SizeSnapshot = { imageSize?: ImageSize; submittedImageSize: ImageSize | null; sizeRule?: string };
