// 灵感板 Board：命名、持久的参考图集合，按顺序引用项目库中的项目（不复制图片）。一次运行有两个方向：
// 「一个主体 · 多张参考」让每张参考图各自逆向、再生图；「一张参考 · 多个主体」让选定的一张参考图与主体列表中的每个主体各自逆向、再生图。
// 界面、扩展后台与本机服务共用这一份规则；本文件只做纯计算，不依赖 Node 或浏览器 API。
import { LIMITS, MODE_LABELS, subjectShape, type Fields } from "./creation-modes.ts";
import { isProjectId } from "./ids.ts";
import { admitGenerationCount, PROMPT_LANGUAGES, validAspectRatio, ASPECT_RATIO_RULE, type PromptLanguage } from "./generation-request.ts";
import { validImageSize } from "./image-size.ts";

export type BoardMode = "reenact" | "style" | "recreate";
export type BoardSize = { mode: "reference" } | { mode: "ratio"; aspectRatio: { width: number; height: number } } | { mode: "pixels"; imageSize: { width: number; height: number } };
export type BoardPathSettings = { instruction?: string; variant?: "figure" };
/** 运行方向：`references` 一个主体配多张参考图（缺省，旧记录即此方向）；`subjects` 一张参考图配多个主体。 */
export type BoardDirection = "references" | "subjects";
export type BoardSettings = {
  direction: BoardDirection;
  /** 「一张参考 · 多个主体」选定的参考图：灵感板成员的项目编号；未选时缺省。 */
  reference?: string;
  mode: BoardMode;
  paths: Record<BoardMode, BoardPathSettings>;
  count: number;
  size: BoardSize;
  language: PromptLanguage;
};
type RunStatus = "running" | "completed" | "failed" | "cancelled";

/** 灵感板可用的路径，按选择器顺序；多图重演与会话创作不适用。 */
export const BOARD_MODES: readonly BoardMode[] = Object.freeze(["reenact", "style", "recreate"]);
/** 一个灵感板最多引用的参考图数。 */
export const MAX_BOARD_REFERENCES = 100;
/** 一个灵感板主体列表最多的主体数。 */
export const MAX_BOARD_SUBJECTS = 100;
/** Batch items that may reverse at once, each in its own Agent CLI process. Manual reverses neither count nor wait. */
export const MAX_BATCH_REVERSES = 4;
export const BOARD_DIRECTIONS: readonly BoardDirection[] = Object.freeze(["references", "subjects"]);
export const BOARD_DIRECTION_LABELS: Readonly<Record<BoardDirection, string>> = Object.freeze({ references: "一个主体 · 多张参考", subjects: "一张参考 · 多个主体" });
/** 「一张参考 · 多个主体」可用的路径：主体必填，完整复刻不接收主体。 */
export const SUBJECT_LIST_MODES: readonly BoardMode[] = Object.freeze(["reenact", "style"]);
export const MAX_BOARD_NAME = 40;
export const MAX_BOARDS = 200;
/** 一次运行的尺寸方式：跟随各参考图比例、统一比例（Codex / OpenAI 兼容 / Gemini）、统一像素尺寸（Magpie）。 */
export const BOARD_SIZE_MODES: readonly BoardSize["mode"][] = Object.freeze(["reference", "ratio", "pixels"]);

const fail = (message: string) => Object.assign(new Error(message), { status: 400 });
const plain = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);
const isBoardMode = (value: unknown): value is BoardMode => BOARD_MODES.some(mode => mode === value);
const isLanguage = (value: unknown): value is PromptLanguage => PROMPT_LANGUAGES.some(language => language === value);

export const defaultBoardSettings = (): BoardSettings => ({ direction: "references", mode: "reenact", paths: { reenact: {}, style: {}, recreate: {} }, count: 1, size: { mode: "reference" }, language: "zh" });

/** 灵感板名称：去掉首尾空白后 1–40 字。 */
export function admitBoardName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > MAX_BOARD_NAME) throw fail(`灵感板名称须为 1–${MAX_BOARD_NAME} 字`);
  return name;
}

/** 灵感板引用的项目：不重复，最多 100 个。`isProjectId` 由调用方提供，避免本文件导入其他规则。 */
export function admitBoardProjects(value: unknown, isProjectId: (value: unknown) => boolean): string[] {
  if (!Array.isArray(value) || value.length > MAX_BOARD_REFERENCES || value.some(id => !isProjectId(id))) throw fail(`灵感板最多 ${MAX_BOARD_REFERENCES} 张有效参考图`);
  if (new Set(value).size !== value.length) throw fail("灵感板包含重复的参考图");
  return [...value as string[]];
}

/**
 * 运行设置（不含主体图，主体由本机服务按资产保存）：方向与选定的参考图、路径、各路径的任务指令与生成方式、每张参考图（或每个主体）
 * 生成的张数、尺寸方式与提示词语言。返回规范化副本；缺少的字段取默认值。参考图是否仍是灵感板成员由本机服务核对。
 */
export function admitBoardSettings(value: unknown): BoardSettings {
  if (!plain(value)) throw fail("无效灵感板设置");
  const settings = defaultBoardSettings();
  if (value.direction !== undefined) {
    if (!BOARD_DIRECTIONS.some(direction => direction === value.direction)) throw fail("无效运行方向");
    settings.direction = value.direction as BoardDirection;
  }
  if (value.reference !== undefined) {
    if (!isProjectId(value.reference)) throw fail("无效参考图");
    settings.reference = value.reference;
  }
  if (value.mode !== undefined) {
    if (!isBoardMode(value.mode)) throw fail("灵感板只支持主体重演、提取风格和完整复刻");
    settings.mode = value.mode;
  }
  if (value.paths !== undefined) {
    if (!plain(value.paths) || Object.keys(value.paths).some(key => !isBoardMode(key))) throw fail("无效灵感板路径设置");
    for (const [mode, path] of Object.entries(value.paths) as [BoardMode, unknown][]) {
      if (!plain(path) || Object.keys(path).some(key => !["instruction", "variant"].includes(key))) throw fail("无效灵感板路径设置");
      if (path.instruction !== undefined && (typeof path.instruction !== "string" || path.instruction.length > LIMITS.instruction)) throw fail(`任务指令最多 ${LIMITS.instruction} 字符`);
      if (path.variant !== undefined && !(mode === "reenact" && path.variant === "figure")) throw fail("只有主体重演可以选择身材重建");
      settings.paths[mode] = { ...(typeof path.instruction === "string" ? { instruction: path.instruction } : {}), ...(path.variant ? { variant: "figure" as const } : {}) };
    }
  }
  if (value.count !== undefined) settings.count = admitGenerationCount(value.count);
  if (value.language !== undefined) {
    if (!isLanguage(value.language)) throw fail("无效提示词语言");
    settings.language = value.language;
  }
  if (value.size !== undefined) settings.size = admitBoardSize(value.size);
  return settings;
}

function admitBoardSize(size: unknown): BoardSize {
  if (!plain(size) || !BOARD_SIZE_MODES.some(mode => mode === size.mode)) throw fail("无效尺寸方式");
  if (size.mode === "reference") {
    if (Object.keys(size).length !== 1) throw fail("无效尺寸方式");
    return { mode: "reference" };
  }
  if (size.mode === "ratio") {
    if (Object.keys(size).some(key => !["mode", "aspectRatio"].includes(key)) || !size.aspectRatio || !validAspectRatio(size.aspectRatio)) throw fail(ASPECT_RATIO_RULE);
    const { width, height } = size.aspectRatio;
    return { mode: "ratio", aspectRatio: { width, height } };
  }
  if (Object.keys(size).some(key => !["mode", "imageSize"].includes(key)) || !size.imageSize || !validImageSize(size.imageSize)) throw fail("像素尺寸须为有效的宽高");
  const { width, height } = size.imageSize;
  return { mode: "pixels", imageSize: { width, height } };
}

/** 主体列表：图片资产按顺序、不重复，最多 100 个。`isAsset` 由调用方提供。 */
export function admitBoardSubjectList(value: unknown, isAsset: (value: unknown) => boolean): string[] {
  if (!Array.isArray(value) || value.length > MAX_BOARD_SUBJECTS || value.some(asset => !isAsset(asset))) throw fail(`灵感板最多 ${MAX_BOARD_SUBJECTS} 个有效主体`);
  if (new Set(value).size !== value.length) throw fail("这张主体已在列表中");
  return [...value as string[]];
}

/**
 * 一次运行的路径要求：主体重演必须有主体，完整复刻不接受主体；有主体的路径必须有任务指令。没有问题时返回空串。
 * 「一张参考 · 多个主体」另须选定参考图、主体列表不为空，且只能是主体重演或提取风格。
 */
export function boardRunProblem(mode: string, { hasSubject, instruction, direction = "references", hasReference = true }: { hasSubject: boolean; instruction?: string; direction?: BoardDirection; hasReference?: boolean }): string {
  if (!isBoardMode(mode)) return "灵感板只支持主体重演、提取风格和完整复刻";
  if (direction === "subjects") {
    if (!SUBJECT_LIST_MODES.includes(mode)) return "「一张参考 · 多个主体」只支持主体重演和提取风格";
    if (!hasReference) return "先选一张参考图";
    if (!hasSubject) return "先加入主体";
  }
  if (mode === "reenact" && !hasSubject) return "主体重演需要主体图";
  if (subjectShape(mode, hasSubject) !== "none" && !instruction?.trim()) return `${MODE_LABELS[mode]}需要任务指令`;
  return "";
}

/** 一次运行是否生图：提取风格没有主体时只得到通用风格提示词，不生图。 */
export const boardRunGenerates = (mode: string, hasSubject: boolean): boolean => !(mode === "style" && !hasSubject);

/** 预检计数：每张能参加的参考图（「一张参考 · 多个主体」时为每个主体）逆向一次、生成 count 张。 */
export const boardRunCounts = (eligible: number, { mode, hasSubject, count }: { mode: string; hasSubject: boolean; count: number }): { reverses: number; images: number } => ({ reverses: eligible, images: boardRunGenerates(mode, hasSubject) ? eligible * count : 0 });

/**
 * 一次运行作为一个任务的状态：有条目排队或进行中即进行中；全部结束后，任一条目完成即完成，没有完成而有失败即失败，全部取消即已取消。
 * 未受理的条目不计。
 */
export function runProgress(items: { status: string }[]): { status: RunStatus; size: number; active: number; completed: number; failed: number } {
  const counted = items.filter(item => item.status !== "rejected");
  const count = (status: string) => counted.filter(item => item.status === status).length;
  const active = count("queued") + count("running"), completed = count("completed"), failed = count("failed");
  return { status: active ? "running" : completed ? "completed" : failed ? "failed" : "cancelled", size: counted.length, active, completed, failed };
}
