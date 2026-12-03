// 灵感板 Board：命名、持久的参考图集合，按顺序引用项目库中的项目（不复制图片）。一次运行让每张参考图各自逆向、再生图。
// 界面、扩展后台与本机服务共用这一份规则；本文件只做纯计算，不依赖 Node 或浏览器 API。
import { LIMITS, MODE_LABELS, subjectShape } from "./creation-modes.mjs";
import { admitGenerationCount, PROMPT_LANGUAGES, validAspectRatio, ASPECT_RATIO_RULE } from "./generation-request.mjs";
import { validImageSize } from "./image-size.mjs";

/** 灵感板可用的路径，按选择器顺序；多图重演与会话创作不适用。 */
export const BOARD_MODES = Object.freeze(["reenact", "style", "recreate"]);
/** 一个灵感板最多引用的参考图数。 */
export const MAX_BOARD_REFERENCES = 100;
export const MAX_BOARD_NAME = 40;
export const MAX_BOARDS = 200;
/** 一次运行的尺寸方式：跟随各参考图比例、统一比例（Codex / OpenAI 兼容 / Gemini）、统一像素尺寸（Magpie）。 */
export const BOARD_SIZE_MODES = Object.freeze(["reference", "ratio", "pixels"]);

const fail = message => Object.assign(new Error(message), { status: 400 });
const plain = value => !!value && typeof value === "object" && !Array.isArray(value);

export const defaultBoardSettings = () => ({ mode: "reenact", paths: { reenact: {}, style: {}, recreate: {} }, count: 1, size: { mode: "reference" }, language: "zh" });

/** 灵感板名称：去掉首尾空白后 1–40 字。 */
export function admitBoardName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > MAX_BOARD_NAME) throw fail(`灵感板名称须为 1–${MAX_BOARD_NAME} 字`);
  return name;
}

/** 灵感板引用的项目：不重复，最多 100 个。`isProjectId` 由调用方提供，避免本文件导入其他规则。 */
export function admitBoardProjects(value, isProjectId) {
  if (!Array.isArray(value) || value.length > MAX_BOARD_REFERENCES || value.some(id => !isProjectId(id))) throw fail(`灵感板最多 ${MAX_BOARD_REFERENCES} 张有效参考图`);
  if (new Set(value).size !== value.length) throw fail("灵感板包含重复的参考图");
  return [...value];
}

/**
 * 运行设置（不含主体图，主体由本机服务按资产保存）：路径、各路径的任务指令与生成方式、每张参考图生成的张数、尺寸方式与提示词语言。
 * 返回规范化副本；缺少的字段取默认值。
 */
export function admitBoardSettings(value) {
  if (!plain(value)) throw fail("无效灵感板设置");
  const settings = defaultBoardSettings();
  if (value.mode !== undefined) {
    if (!BOARD_MODES.includes(value.mode)) throw fail("灵感板只支持主体重演、提取风格和完整复刻");
    settings.mode = value.mode;
  }
  if (value.paths !== undefined) {
    if (!plain(value.paths) || Object.keys(value.paths).some(key => !BOARD_MODES.includes(key))) throw fail("无效灵感板路径设置");
    for (const [mode, path] of Object.entries(value.paths)) {
      if (!plain(path) || Object.keys(path).some(key => !["instruction", "variant"].includes(key))) throw fail("无效灵感板路径设置");
      if (path.instruction !== undefined && (typeof path.instruction !== "string" || path.instruction.length > LIMITS.instruction)) throw fail(`任务指令最多 ${LIMITS.instruction} 字符`);
      if (path.variant !== undefined && !(mode === "reenact" && path.variant === "figure")) throw fail("只有主体重演可以选择身材重建");
      settings.paths[mode] = { ...(path.instruction !== undefined ? { instruction: path.instruction } : {}), ...(path.variant ? { variant: path.variant } : {}) };
    }
  }
  if (value.count !== undefined) settings.count = admitGenerationCount(value.count);
  if (value.language !== undefined) {
    if (!PROMPT_LANGUAGES.includes(value.language)) throw fail("无效提示词语言");
    settings.language = value.language;
  }
  if (value.size !== undefined) settings.size = admitBoardSize(value.size);
  return settings;
}

function admitBoardSize(size) {
  if (!plain(size) || !BOARD_SIZE_MODES.includes(size.mode)) throw fail("无效尺寸方式");
  if (size.mode === "reference") {
    if (Object.keys(size).length !== 1) throw fail("无效尺寸方式");
    return { mode: "reference" };
  }
  if (size.mode === "ratio") {
    if (Object.keys(size).some(key => !["mode", "aspectRatio"].includes(key)) || !size.aspectRatio || !validAspectRatio(size.aspectRatio)) throw fail(ASPECT_RATIO_RULE);
    return { mode: "ratio", aspectRatio: { width: size.aspectRatio.width, height: size.aspectRatio.height } };
  }
  if (Object.keys(size).some(key => !["mode", "imageSize"].includes(key)) || !size.imageSize || !validImageSize(size.imageSize)) throw fail("像素尺寸须为有效的宽高");
  return { mode: "pixels", imageSize: { width: size.imageSize.width, height: size.imageSize.height } };
}

/** 一次运行的路径要求：主体重演必须有主体，完整复刻不接受主体；有主体的路径必须有任务指令。没有问题时返回空串。 */
export function boardRunProblem(mode, { hasSubject, instruction }) {
  if (!BOARD_MODES.includes(mode)) return "灵感板只支持主体重演、提取风格和完整复刻";
  if (mode === "reenact" && !hasSubject) return "主体重演需要主体图";
  if (subjectShape(mode, hasSubject) !== "none" && !instruction?.trim()) return `${MODE_LABELS[mode]}需要任务指令`;
  return "";
}

/** 一次运行是否生图：提取风格没有主体时只得到通用风格提示词，不生图。 */
export const boardRunGenerates = (mode, hasSubject) => !(mode === "style" && !hasSubject);

/** 预检计数：每张能参加的参考图逆向一次、生成 count 张。 */
export const boardRunCounts = (eligible, { mode, hasSubject, count }) => ({ reverses: eligible, images: boardRunGenerates(mode, hasSubject) ? eligible * count : 0 });

/**
 * 一次运行作为一个任务的状态：有条目排队或进行中即进行中；全部结束后，任一条目完成即完成，没有完成而有失败即失败，全部取消即已取消。
 * 未受理的条目不计。
 */
export function runProgress(items) {
  const counted = items.filter(item => item.status !== "rejected");
  const count = status => counted.filter(item => item.status === status).length;
  const active = count("queued") + count("running"), completed = count("completed"), failed = count("failed");
  return { status: active ? "running" : completed ? "completed" : failed ? "failed" : "cancelled", size: counted.length, active, completed, failed };
}
