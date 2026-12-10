// 互动精灵（sprite）的规则：Agent 产出的分帧计划如何受理，生成记录属于哪一帧。纯计算，不依赖 Node 或浏览器 API。
// 计划不合规时整份拒绝（status 400），不返回部分可用的计划；旧记录缺字段时含义不变。
import { LIMITS, type Fields, type SpriteSettings } from "./creation-modes.ts";

export type SpriteContact = "ground" | "air";
/** 计划中的一帧：英文短名、中英文姿态、播放时长，以及该帧是否接地（air 的高度由试玩物理给出）。 */
export type SpritePlanFrame = { name: string; poseZh: string; poseEn: string; durationMs: number; contact: SpriteContact };
/** Agent 用 sprite 技能读图后给出的分帧计划（docs/plans/sprite.md §3.1），存于任务结果 `result.sprite`。 */
export type SpritePlan = {
  title: string;
  character: { anchorsZh: string[]; anchorsEn: string[]; palette: string[]; proportion: string };
  style: { zh: string; en: string };
  anchorPrompt: { zh: string; en: string };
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
    frames: parsedFrames,
    negativePrompt: raw.negativePrompt.trim(),
    uncertainties: raw.uncertainties.map(item => item.trim()),
  };
  const texts = [plan.title, ...anchorsZh, ...anchorsEn, plan.character.proportion, style.zh, style.en, anchorPrompt.zh, anchorPrompt.en,
    ...parsedFrames.flatMap(frame => [frame.poseZh, frame.poseEn]), plan.negativePrompt, ...plan.uncertainties];
  if (texts.some(text => SUBJECT_PLACEHOLDER.test(text))) throw fail("精灵计划含未替换的 [SUBJECT]");
  return plan;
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
