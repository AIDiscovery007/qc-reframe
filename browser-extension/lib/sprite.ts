// 互动精灵（sprite）的规则：Agent 产出的分帧计划如何受理，生成记录属于哪一帧。纯计算，不依赖 Node 或浏览器 API。
// 计划不合规时整份拒绝（status 400），不返回部分可用的计划；旧记录缺字段时含义不变。
import { isDeleted } from "./generation-groups.ts";
import { admitSpriteSettings, LIMITS, SPRITE_VIEWS, type Fields, type SpriteSettings, type SpriteView } from "./creation-modes.ts";

export type SpriteContact = "ground" | "air";
/** 计划中的一帧：英文短名、中英文姿态、播放时长，以及该帧是否接地（air 的高度由试玩物理给出）。 */
export type SpritePlanFrame = { name: string; poseZh: string; poseEn: string; durationMs: number; contact: SpriteContact };
/** 试玩时帧怎么播：once 空格播一次（跳跃、挥手），move 按住方向键时循环（跑步、走路），loop 不按键也一直循环（待机呼吸）。 */
export type SpritePlayback = "once" | "move" | "loop";
export const SPRITE_PLAYBACKS: readonly SpritePlayback[] = ["once", "move", "loop"];
export const SPRITE_PLAYBACK_LABELS: Readonly<Record<SpritePlayback, string>> = { once: "单次", move: "移动循环", loop: "持续循环" };
/** 设置里一点即填的预设动作；技能的播放方式例子表必须给每一个唯一答案（tests/sprite-agent.test.mjs）。 */
export const SPRITE_ACTION_PRESETS = ["待机呼吸", "跑步", "跳跃", "挥手"] as const;
const PLAYBACK_HINTS: Readonly<Record<SpritePlayback, string>> = { once: "方向键移动，空格播放动作", move: "按住方向键边移动边播放", loop: "动画持续循环，方向键移动" };
/** Agent 用 sprite 技能读图后给出的分帧计划（docs/plans/sprite.md §3.1），存于任务结果 `result.sprite`。 */
export type SpritePlan = {
  title: string;
  character: { anchorsZh: string[]; anchorsEn: string[]; palette: string[]; proportion: string };
  style: { zh: string; en: string };
  anchorPrompt: { zh: string; en: string };
  /** 播放方式；播放方式出现前的旧记录没有，按 once 读（spritePlayback）。 */
  playback: SpritePlayback;
  frames: SpritePlanFrame[];
  negativePrompt: string;
  uncertainties: string[];
};
/** 一条生成记录在精灵任务中的位置：定稿帧，或计划中的帧序号（从 0 起）。 */
export type SpriteFrame = "anchor" | number;

const fail = (message: string) => Object.assign(new Error(message), { status: 400 });
const isObject = (value: unknown): value is Fields => value !== null && typeof value === "object" && !Array.isArray(value);
const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const FRAME_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const SUBJECT_PLACEHOLDER = /\[subject\]/i;
const CONTACTS: readonly SpriteContact[] = ["ground", "air"];

/** A bilingual pair that must hold text in both languages; trimmed. */
function pair(value: unknown, missing: string): { zh: string; en: string } {
  if (!isObject(value)) throw fail("精灵计划无效");
  if (!filled(value.zh) || !filled(value.en)) throw fail(missing);
  return { zh: value.zh.trim(), en: value.en.trim() };
}

function anchors(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || !value.every(filled)) throw fail("精灵计划缺少角色锚点");
  return value.map(item => item.trim());
}

/**
 * Read the Agent's sprite plan against the settings it was asked for.
 * Returns a new plan with only the known fields and trimmed text; throws (status 400) on the first broken rule.
 */
export function parseSpritePlan(raw: unknown, settings: Pick<SpriteSettings, "frameCount">): SpritePlan {
  if (!isObject(raw) || !isObject(raw.character) || !Array.isArray(raw.frames) || !raw.frames.every(isObject)
    || typeof raw.negativePrompt !== "string" || !Array.isArray(raw.uncertainties) || !raw.uncertainties.every(item => typeof item === "string"))
    throw fail("精灵计划无效");
  if (!filled(raw.title)) throw fail("精灵计划缺少标题");

  const character = raw.character;
  const anchorsZh = anchors(character.anchorsZh), anchorsEn = anchors(character.anchorsEn);
  if (typeof character.proportion !== "string") throw fail("精灵计划无效");
  const { palette } = character;
  if (!Array.isArray(palette) || palette.length < 1 || palette.length > 8 || !palette.every(color => typeof color === "string" && COLOR.test(color.trim())))
    throw fail("精灵计划配色无效");
  const style = pair(raw.style, "精灵计划缺少画风");
  const anchorPrompt = pair(raw.anchorPrompt, "精灵计划缺少定稿帧提示词");
  const playback = SPRITE_PLAYBACKS.find(item => item === raw.playback);
  if (!playback) throw fail("精灵计划播放方式无效");

  const frames: Fields[] = raw.frames;
  if (frames.length !== settings.frameCount) throw fail(`精灵计划帧数与设置不符（应为 ${settings.frameCount} 帧）`);
  const names = new Set<string>();
  const { min, max } = LIMITS.sprite.durationMs;
  const parsedFrames = frames.map((frame, index): SpritePlanFrame => {
    const name = typeof frame.name === "string" ? frame.name.trim() : "";
    if (!FRAME_NAME.test(name) || names.has(name)) throw fail("帧名称无效或重复");
    names.add(name);
    if (!filled(frame.poseZh) || !filled(frame.poseEn)) throw fail(`第 ${index + 1} 帧缺少姿态`);
    const { durationMs, contact } = frame;
    if (typeof durationMs !== "number" || !Number.isInteger(durationMs) || durationMs < min || durationMs > max) throw fail(`第 ${index + 1} 帧时长无效`);
    if (!CONTACTS.some(item => item === contact)) throw fail(`第 ${index + 1} 帧接地状态无效`);
    return { name, poseZh: frame.poseZh.trim(), poseEn: frame.poseEn.trim(), durationMs, contact: contact as SpriteContact };
  });

  const plan: SpritePlan = {
    title: raw.title.trim(),
    character: { anchorsZh, anchorsEn, palette: palette.map(color => (color as string).trim()), proportion: character.proportion.trim() },
    style,
    anchorPrompt,
    playback,
    frames: parsedFrames,
    negativePrompt: raw.negativePrompt.trim(),
    uncertainties: raw.uncertainties.map(item => item.trim()),
  };
  const texts = [plan.title, ...anchorsZh, ...anchorsEn, plan.character.proportion, style.zh, style.en, anchorPrompt.zh, anchorPrompt.en,
    ...parsedFrames.flatMap(frame => [frame.poseZh, frame.poseEn]), plan.negativePrompt, ...plan.uncertainties];
  if (texts.some(text => SUBJECT_PLACEHOLDER.test(text))) throw fail("精灵计划含未替换的 [SUBJECT]");
  return plan;
}

/** How a stored plan plays; plans made before playback modes, and a missing plan, play once on space as they always did. */
export function spritePlayback(plan: { playback?: unknown } | undefined): SpritePlayback {
  return spritePlannedPlayback(plan) ?? "once";
}

/** The playback the Agent itself chose in a stored plan; undefined for plans made before playback modes (nothing was chosen, so nothing is marked as its choice). */
export function spritePlannedPlayback(plan: { playback?: unknown } | undefined): SpritePlayback | undefined {
  return SPRITE_PLAYBACKS.find(item => item === plan?.playback);
}

/**
 * The hover hint of a playback button: how the user plays in that mode, and, when it is the playback the plan chose,
 * that the Agent picked it for this action. `planned` is the plan's own playback (undefined for plans made before
 * playback modes, which mark none). An unknown playback on either side throws instead of yielding an empty hint.
 */
export function spritePlaybackHint(playback: SpritePlayback, planned?: SpritePlayback): string {
  if (!SPRITE_PLAYBACKS.includes(playback) || planned !== undefined && !SPRITE_PLAYBACKS.includes(planned)) throw new Error("精灵播放方式无效");
  const hint = PLAYBACK_HINTS[playback];
  return playback === planned ? `${hint}（Agent 为这个动作选的播放方式）` : hint;
}

/** The sprite frame a stored generation belongs to: "anchor", a frame index, or undefined for records written before sprites or malformed ones. */
export function spriteFrameOf(generation: { spriteFrame?: unknown } | undefined): SpriteFrame | undefined {
  const value = generation?.spriteFrame;
  if (value === "anchor") return value;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < LIMITS.sprite.frames.max ? value : undefined;
}

/** 互动精灵随附图片的分工：定稿帧只用照片（图 1）；分帧生成先附定稿帧（图 1）再附照片（图 2）。各生图通道共用。 */
export const SPRITE_IMAGE_ROLES = {
  anchor: "图 1 为用户的照片，角色身份以它为准。",
  frame: "图 1 为已确认的定稿帧，角色外形、比例、画风与配色以它为准；图 2 为用户的照片，仅用于核对角色身份。",
} as const;

/**
 * The prompt one sprite image is drawn from (docs/plans/sprite.md §3.2): the plan's anchor stance for "anchor", else that
 * frame's own pose, in place; every prompt carries the identity anchors, the style and the transparent-background rule.
 * The negative prompt is the plan's. Throws (status 400) for a frame outside the plan.
 */
export function spritePrompt(plan: SpritePlan, frame: SpriteFrame, language: "zh" | "en"): { prompt: string; negativePrompt: string } {
  if (frame !== "anchor" && (typeof frame !== "number" || !Number.isInteger(frame) || frame < 0 || frame >= plan.frames.length)) throw fail("精灵帧序号无效");
  const zh = language === "zh";
  const { character, style } = plan;
  const pose = frame === "anchor"
    ? zh ? `${plan.anchorPrompt.zh}。单个角色，中立姿态，全身完整入画。` : `${plan.anchorPrompt.en}. A single character in a neutral stance, full body in frame.`
    : zh ? `同一角色的动画第 ${frame + 1} 帧，原地动画（角色不发生位移）：${plan.frames[frame]!.poseZh}。机位、朝向与比例与图中已确认的角色一致，全身完整入画。`
      : `Frame ${frame + 1} of the same character's animation, in place (the character does not travel): ${plan.frames[frame]!.poseEn}. Keep the camera, facing and proportions of the confirmed character; full body in frame.`;
  const identity = zh
    ? `角色身份锚点：${character.anchorsZh.join("；")}。${character.proportion ? `比例：${character.proportion}。` : ""}配色：${character.palette.join("、")}。`
    // The plan writes its proportion once, in Chinese, so only the Chinese prompt carries it.
    : `Identity anchors: ${character.anchorsEn.join("; ")}. Palette: ${character.palette.join(", ")}.`;
  const look = zh ? `画风：${style.zh}。` : `Style: ${style.en}.`;
  const transparent = zh
    ? "透明背景：只画这一个角色，不被画布边缘裁切；无地面、无投影、无场景、无其他物体。"
    : "Transparent background: only this one character, not cropped by the canvas edge; no ground, no shadow, no scenery, no other objects.";
  return { prompt: [pose, identity, look, transparent].join("\n"), negativePrompt: plan.negativePrompt };
}

/**
 * Where the 定稿帧 stands: none yet, the latest run's state, or the one confirmed for the frames. `error` only when failed;
 * `savePending` (only when true) when that failed run made its image but could not save it, so a retry saves it instead.
 */
export type SpriteAnchorProgress =
  | { status: "none" }
  | { status: "running" | "completed" | "confirmed" | "cancelled"; generationId: string }
  | { status: "failed"; generationId: string; error?: string; savePending?: true };
/** A cancelled run is over and made no image, like a failed one. */
export type SpriteFrameStatus = "waiting" | "running" | "completed" | "failed" | "cancelled";
/**
 * One planned frame: its latest run (`generationId`, `status`, `error`, and `savePending` only when that run made an image
 * it could not save) and its latest finished image (`completedId`).
 */
export type SpriteFrameProgress = {
  index: number; name: string; durationMs: number; contact: SpriteContact;
  status: SpriteFrameStatus; generationId?: string; completedId?: string; error?: string; savePending?: true;
};
export type SpriteProgress = { anchor: SpriteAnchorProgress; frames: SpriteFrameProgress[]; missing: number; ready: boolean };

type SpriteGeneration = { id: string; status?: string; error?: string; spriteFrame?: unknown; deletedAt?: string; resultSavePending?: boolean };
type SpriteJob = { mode?: unknown; spriteAnchor?: unknown; result?: { sprite?: Pick<SpritePlan, "frames"> }; generations?: readonly SpriteGeneration[] };

const runStatus = (status: unknown): Exclude<SpriteFrameStatus, "waiting"> =>
  status === "completed" || status === "failed" || status === "cancelled" ? status : "running";
const savePending = (run: SpriteGeneration | undefined) => run?.resultSavePending === true ? { savePending: true as const } : {};

/**
 * Read a sprite task's progress from its plan and generation records, in the order they were made (the latest last).
 * Returns undefined for any other path or before the plan exists. Records the path does not own are ignored, and so are
 * deleted ones: a deleted run counts as never made, as when the service packs the sheet.
 * The sheet is `ready` only once the 定稿帧 is confirmed and every planned frame has a finished image.
 */
export function spriteProgress(job: SpriteJob | undefined): SpriteProgress | undefined {
  const plan = job?.mode === "sprite" ? job.result?.sprite : undefined;
  if (!plan || !Array.isArray(plan.frames)) return undefined;
  const runs = new Map<SpriteFrame, SpriteGeneration[]>();
  for (const generation of job?.generations || []) {
    const frame = spriteFrameOf(generation);
    if (frame === undefined || (frame !== "anchor" && frame >= plan.frames.length) || isDeleted(generation)) continue;
    runs.set(frame, [...runs.get(frame) || [], generation]);
  }
  const latest = (frame: SpriteFrame) => runs.get(frame)?.at(-1);
  const confirmed = typeof job?.spriteAnchor === "string" && job.spriteAnchor ? job.spriteAnchor : undefined;
  const lastAnchor = latest("anchor");
  const anchorStatus = lastAnchor && runStatus(lastAnchor.status);
  const anchor: SpriteAnchorProgress = confirmed ? { status: "confirmed", generationId: confirmed }
    : !lastAnchor || !anchorStatus ? { status: "none" }
    : anchorStatus === "failed" ? { status: "failed", generationId: lastAnchor.id, ...(lastAnchor.error ? { error: lastAnchor.error } : {}), ...savePending(lastAnchor) }
    : { status: anchorStatus, generationId: lastAnchor.id };
  const frames = plan.frames.map(({ name, durationMs, contact }, index): SpriteFrameProgress => {
    const last = latest(index), status = last ? runStatus(last.status) : "waiting";
    const completedId = runs.get(index)?.findLast(item => item.status === "completed")?.id;
    return { index, name, durationMs, contact, status, generationId: last?.id, completedId, error: status === "failed" ? last?.error : undefined,
      ...status === "failed" ? savePending(last) : {} };
  });
  const missing = frames.filter(item => !item.completedId).length;
  return { anchor, frames, missing, ready: anchor.status === "confirmed" && missing === 0 };
}

const UNSAFE_NAME = /[\\/:*?"<>|\p{Cc}]+/gu;
const NAME_LENGTH = 60;

/** The exported sheet and atlas file names, after the task title; an unusable title falls back to "sprite". */
export function spriteExportNames(title: unknown): { sheet: string; atlas: string } {
  const cleaned = typeof title === "string" ? title.replace(UNSAFE_NAME, " ").replace(/\s+/g, " ") : "";
  const trimmed = [...cleaned.replace(/^[.\s]+/, "")].slice(0, NAME_LENGTH).join("").trim();
  const base = trimmed || "sprite";
  return { sheet: `${base}-sheet.png`, atlas: `${base}-atlas.json` };
}

/** A pixel-art style is drawn without smoothing, so its pixels stay square. */
export const spritePixelArt = (settings: Pick<SpriteSettings, "style"> | undefined): boolean => /像素|pixel/i.test(settings?.style || "");

/** Specific, fresh actions for the examples drawer; each is complete sprite settings the path accepts unchanged. */
export const SPRITE_EXAMPLES: readonly Readonly<SpriteSettings>[] = Object.freeze([
  Object.freeze({ view: "platformer", action: "收伞甩水", frameCount: 6 } as const),
  Object.freeze({ view: "platformer", action: "滑板急停", frameCount: 6, style: "像素风" } as const),
  Object.freeze({ view: "isometric", action: "打喷嚏后揉鼻子", frameCount: 5 } as const),
  Object.freeze({ view: "platformer", action: "被风吹掉帽子回头抓", frameCount: 8 } as const),
  Object.freeze({ view: "top-down", action: "低头系鞋带后起身", frameCount: 6 } as const),
  Object.freeze({ view: "isometric", action: "接住落下的苹果咬一口", frameCount: 7, style: "16 位像素" } as const),
]);

/** The settings form as shown: every field present, a blank style kept as "". */
export type SpriteDraft = { view: SpriteView; action: string; frameCount: number; style: string };
/** What a new sprite form starts from: side view, no action yet, six frames, no style. */
export const SPRITE_DEFAULTS: Readonly<SpriteDraft> = Object.freeze({ view: "platformer", action: "", frameCount: 6, style: "" });

/** A saved draft or frozen settings over the defaults; fields of the wrong type are shown as the default. */
export function spriteDraft(value: Partial<SpriteSettings> | undefined): SpriteDraft {
  const { view, action, frameCount, style } = value || {};
  return {
    view: SPRITE_VIEWS.some(item => item === view) ? view! : SPRITE_DEFAULTS.view,
    action: typeof action === "string" ? action : SPRITE_DEFAULTS.action,
    frameCount: typeof frameCount === "number" && Number.isFinite(frameCount) ? frameCount : SPRITE_DEFAULTS.frameCount,
    style: typeof style === "string" ? style : SPRITE_DEFAULTS.style,
  };
}

/** Why the shown settings cannot start a sprite yet, in the user's words; undefined when they can. */
export function spriteSettingsProblem(draft: SpriteDraft): string | undefined {
  try { admitSpriteSettings(draft); return undefined; }
  catch (error) { return (error as Error).message; }
}

/** The frame a sprite generation asks for: the 定稿帧, every planned frame at once, or one frame by index. */
export type SpriteFrameRequest = SpriteFrame | "all";
/** Admit the frame a sprite generation names; throws (status 400) 精灵帧序号无效 on anything else. Whether an index is in the plan is checked later. */
export function admitSpriteFrameRequest(value: unknown): SpriteFrameRequest {
  if (value === "all") return value;
  const frame = spriteFrameOf({ spriteFrame: value });
  if (frame === undefined) throw fail("精灵帧序号无效");
  return frame;
}

/** The message that recovers one sprite run: an image made but not saved is saved, anything else is drawn again. */
export type SpriteRetryMessage =
  | { type: "alchemy:save-generation"; jobId: string; generationId: string }
  | { type: "alchemy:generate"; id: string; spriteFrame: SpriteFrame; language: "zh" | "en" };
/**
 * How to retry `frame` given its latest run. The service refuses a new generation while an image waits to be saved, so a
 * run with `savePending` is only ever saved again, never redrawn.
 */
export function spriteRetry(jobId: string, frame: SpriteFrame, run: { generationId?: string; savePending?: boolean }, language: "zh" | "en"): SpriteRetryMessage {
  return run.savePending && run.generationId
    ? { type: "alchemy:save-generation", jobId, generationId: run.generationId }
    : { type: "alchemy:generate", id: jobId, spriteFrame: frame, language };
}
