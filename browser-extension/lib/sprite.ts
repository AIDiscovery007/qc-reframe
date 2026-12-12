// 互动精灵（sprite）的规则：Agent 产出的分帧计划如何受理，生成记录属于哪一帧。纯计算，不依赖 Node 或浏览器 API。
// 计划不合规时整份拒绝（status 400），不返回部分可用的计划；旧记录缺字段时含义不变。
import { isDeleted } from "./generation-groups.ts";
import { admitSpriteSettings, LIMITS, SPRITE_VIEWS, spriteOffersBack, type Fields, type SpriteSettings, type SpriteView } from "./creation-modes.ts";
import { RIG_CAMERAS, RIG_LIMITS, STANCE, parseSpritePose, plantedEnds, poseAirborne, type RigDetail, type SpritePose } from "./sprite-rig.ts";
import { spriteSheetLayout, type SpriteCells } from "./sprite-template.ts";

export type SpriteContact = "ground" | "air";
/** 精灵的朝向：正面朝画面右下，背面朝画面右上（docs/plans/sprite-facing.md §3.1）。背面只在设置里选了它的精灵里存在。 */
export type SpriteFacing = "front" | "back";
export const SPRITE_FACING_LABELS: Readonly<Record<SpriteFacing, string>> = { front: "正面", back: "背面" };
/** 设置里「背面」开关的悬停说明：它多画什么、何时显示、要多少张图。只在悬停时出现，界面上不常驻。 */
export const SPRITE_BACK_HINT = "再画一套背面朝向，向上移动时显示；出图张数约翻倍";
/**
 * 计划中的一帧：英文短名、中英文姿态、播放时长，以及该帧是否接地（air 的高度由试玩物理给出）。
 * `pose` 是该帧的骨架姿态（docs/plans/sprite-pose-sheet.md §5），骨架出现前的旧计划没有；两个朝向共用同一副骨架。
 * `back` 是同一时刻的背面姿态，只在含背面的计划里有；帧名、时长与接地两个朝向共用。
 */
export type SpritePlanFrame = { name: string; poseZh: string; poseEn: string; durationMs: number; contact: SpriteContact; pose?: SpritePose; back?: { poseZh: string; poseEn: string } };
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
  /**
   * `heads` 是角色的头身比（不计发髻与帽子），骨架按它定身体各段的长短；骨架出现前的旧计划没有。
   * `foot`（脚跟到脚尖）与 `hand`（手腕到指尖）以头长计，规划器按角色整体定；有它们的计划，每只手、每只脚都写了指向，
   * 模板把手脚按这长短与指向画出来。手脚尺寸出现前的旧计划没有它们，模板照旧只画手点与脚线。
   * `leg`（髋到脚底）、`trunk`（髋到肩）与 `arm`（肩到手腕）也以头长计，规划器按角色整体定（四足的躯干长、巨人的手臂长），
   * 骨架按它们画身体各段；身体比例出现前的计划没有，身体各段照旧按头身比推算。
   * `stance` 是角色自己的站姿（人是直立的人台站姿，四足、佝偻、悬浮的角色各按它的体型），定稿帧的站姿模板画它，
   * 拼表按它站着的高度定大小；站姿出现前的旧计划没有，按直立的人台站姿读（spriteStance）。
   */
  character: { anchorsZh: string[]; anchorsEn: string[]; palette: string[]; proportion: string; heads?: number; foot?: number; hand?: number; leg?: number; trunk?: number; arm?: number; stance?: SpritePose };
  style: { zh: string; en: string };
  anchorPrompt: { zh: string; en: string };
  /** 背面定稿帧的提示词；只在设置里选了背面的计划里有，没有它的计划（含旧记录）只有正面。 */
  backAnchorPrompt?: { zh: string; en: string };
  /** 播放方式；播放方式出现前的旧记录没有，按 once 读（spritePlayback）。 */
  playback: SpritePlayback;
  /** 骨架的镜头俯角（度），计划生成时记下，与提示词里写的是同一个；记下它之前的计划没有，按当时的镜头读（spriteTilt）。 */
  tilt?: number;
  frames: SpritePlanFrame[];
  negativePrompt: string;
  uncertainties: string[];
};
/** 一条生成记录在精灵任务中的位置：定稿帧，带姿态的计划一次画出全部帧的整表，或逐帧画的计划中的帧序号（从 0 起）。 */
export type SpriteFrame = "anchor" | "sheet" | number;

const fail = (message: string) => Object.assign(new Error(message), { status: 400 });
const isObject = (value: unknown): value is Fields => value !== null && typeof value === "object" && !Array.isArray(value);
const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const FRAME_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const SUBJECT_PLACEHOLDER = /\[subject\]/i;
const CONTACTS: readonly SpriteContact[] = ["ground", "air"];
const SPRITE_ENDS = ["leftHand", "rightHand", "leftFoot", "rightFoot"] as const;
const BACK_MISSING = "精灵计划缺少背面";
const NO_BACK = "这个精灵没有背面朝向";
const NO_SINGLE_FRAME = "整表生成的精灵没有单帧，请重画整表";
const NO_SHEET = "这个精灵逐帧生成，没有整表";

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
 * With `settings.back`, the plan must also carry the back anchor prompt and every frame's back pose (精灵计划缺少背面);
 * without it the back fields are not read at all, so the plan has no back whatever the Agent wrote.
 * A new plan must carry its skeleton: the head count (精灵计划头身比无效), the hand and foot sizes (精灵计划手脚尺寸无效), the
 * character's own stance with every hand and foot aimed and on the ground (精灵计划站姿无效), and every
 * frame's pose (第 N 帧骨架姿态无效) with every hand and foot aimed (第 N 帧缺少手脚方向), and a frame's `contact` must agree with
 * its pose — every hand and foot off the ground exactly when it is in the air, a planted hand holding it down as a foot does
 * (第 N 帧接地状态与骨架不符).
 * The plan freezes the tilt of the camera its view has today, the one the planner's reference wrote into its prompts.
 * Stored plans are never read again through here, so one made before skeletons keeps its meaning.
 */
export function parseSpritePlan(raw: unknown, settings: Pick<SpriteSettings, "frameCount" | "back" | "view">): SpritePlan {
  if (!isObject(raw) || !isObject(raw.character) || !Array.isArray(raw.frames) || !raw.frames.every(isObject)
    || typeof raw.negativePrompt !== "string" || !Array.isArray(raw.uncertainties) || !raw.uncertainties.every(item => typeof item === "string"))
    throw fail("精灵计划无效");
  if (!filled(raw.title)) throw fail("精灵计划缺少标题");

  const character = raw.character;
  const anchorsZh = anchors(character.anchorsZh), anchorsEn = anchors(character.anchorsEn);
  if (typeof character.proportion !== "string") throw fail("精灵计划无效");
  const { palette, heads } = character;
  if (typeof heads !== "number" || !(heads >= RIG_LIMITS.heads.min && heads <= RIG_LIMITS.heads.max)) throw fail("精灵计划头身比无效");
  const { foot, hand } = character;
  const sized = (value: unknown, { min, max }: { min: number; max: number }): value is number => typeof value === "number" && value >= min && value <= max;
  if (!sized(foot, RIG_LIMITS.foot) || !sized(hand, RIG_LIMITS.hand)) throw fail("精灵计划手脚尺寸无效");
  const { leg, trunk, arm } = character;
  if (!sized(leg, RIG_LIMITS.leg) || !sized(trunk, RIG_LIMITS.trunk) || !sized(arm, RIG_LIMITS.arm)) throw fail("精灵计划身体比例无效");
  const neck = heads - 1 - leg - trunk;
  if (!(neck >= RIG_LIMITS.neck.min && neck <= RIG_LIMITS.neck.max)) throw fail("精灵计划身体比例无效");
  const stance = parseStance(character.stance);
  if (!Array.isArray(palette) || palette.length < 1 || palette.length > 8 || !palette.every(color => typeof color === "string" && COLOR.test(color.trim())))
    throw fail("精灵计划配色无效");
  const style = pair(raw.style, "精灵计划缺少画风");
  const anchorPrompt = pair(raw.anchorPrompt, "精灵计划缺少定稿帧提示词");
  const wantsBack = settings.back === true;
  const backAnchorPrompt = wantsBack ? pair(isObject(raw.backAnchorPrompt) ? raw.backAnchorPrompt : {}, BACK_MISSING) : undefined;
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
    const pose = parseSpritePose(frame.pose, `第 ${index + 1} 帧`);
    if (SPRITE_ENDS.some(end => pose[end].turn === undefined)) throw fail(`第 ${index + 1} 帧缺少手脚方向`);
    if (poseAirborne(pose) !== (contact === "air")) throw fail(`第 ${index + 1} 帧接地状态与骨架不符`);
    const parsed: SpritePlanFrame = { name, poseZh: frame.poseZh.trim(), poseEn: frame.poseEn.trim(), durationMs, contact: contact as SpriteContact, pose };
    if (!wantsBack) return parsed;
    if (!filled(frame.backPoseZh) || !filled(frame.backPoseEn)) throw fail(BACK_MISSING);
    return { ...parsed, back: { poseZh: frame.backPoseZh.trim(), poseEn: frame.backPoseEn.trim() } };
  });

  const plan: SpritePlan = {
    title: raw.title.trim(),
    character: { anchorsZh, anchorsEn, palette: palette.map(color => (color as string).trim()), proportion: character.proportion.trim(), heads, foot, hand, leg, trunk, arm, stance },
    style,
    anchorPrompt,
    ...(backAnchorPrompt ? { backAnchorPrompt } : {}),
    playback,
    tilt: RIG_CAMERAS[settings.view].tilt,
    frames: parsedFrames,
    negativePrompt: raw.negativePrompt.trim(),
    uncertainties: raw.uncertainties.map(item => item.trim()),
  };
  const texts = [plan.title, ...anchorsZh, ...anchorsEn, plan.character.proportion, style.zh, style.en, anchorPrompt.zh, anchorPrompt.en,
    ...backAnchorPrompt ? [backAnchorPrompt.zh, backAnchorPrompt.en] : [],
    ...parsedFrames.flatMap(frame => [frame.poseZh, frame.poseEn, ...frame.back ? [frame.back.poseZh, frame.back.poseEn] : []]), plan.negativePrompt, ...plan.uncertainties];
  if (texts.some(text => SUBJECT_PLACEHOLDER.test(text))) throw fail("精灵计划含未替换的 [SUBJECT]");
  return plan;
}

/**
 * Whether a stored plan carries its skeleton: a head count and a pose on every frame. Such a plan is drawn as one sheet per
 * facing from a pose template; any other plan, as every one made before skeletons, is drawn frame by frame as it always was.
 */
export function spritePosed(plan: { character?: { heads?: unknown }; frames?: readonly { pose?: unknown }[] } | undefined): boolean {
  const frames = plan?.frames ?? [];
  return typeof plan?.character?.heads === "number" && frames.length > 0 && frames.every(frame => isObject(frame.pose));
}

/**
 * The hand and foot sizes a posed plan's templates draw, with its body lengths when it has them, or undefined for a plan
 * stored before sizes: its templates keep the hand dots and foot lines they were drawn with. A plan stored before lengths
 * draws its body from its head count, as it was drawn then.
 */
export function spriteDetail(plan: Pick<SpritePlan, "character">): RigDetail | undefined {
  const { foot, hand, leg, trunk, arm } = plan.character;
  if (foot === undefined || hand === undefined) return undefined;
  return leg === undefined || trunk === undefined || arm === undefined ? { foot, hand } : { foot, hand, leg, trunk, arm };
}

/** The character's own stance as its plan wrote it: every end aimed and at least one foot on the ground. */
function parseStance(raw: unknown): SpritePose {
  const invalid = fail("精灵计划站姿无效");
  let stance: SpritePose;
  try {
    stance = parseSpritePose(raw, "精灵计划站姿");
  } catch {
    throw invalid;
  }
  if (SPRITE_ENDS.some(end => stance[end].turn === undefined) || (stance.leftFoot.up > 0 && stance.rightFoot.up > 0)) throw invalid;
  return stance;
}

/**
 * The stance a posed plan's 定稿帧 is drawn in and its sheets are sized by: the character's own, or for a plan stored
 * before stances, the upright mannequin's it was drawn and packed with.
 */
export function spriteStance(plan: Pick<SpritePlan, "character">): SpritePose {
  return plan.character.stance ?? STANCE;
}

/**
 * The one line a sized plan's 定稿帧 prompt adds: how long its hands and feet are, and its legs, trunk and arms when the plan
 * has them, as the stance template draws them.
 */
function sizesLine(plan: SpritePlan, zh: boolean): string[] {
  const detail = spriteDetail(plan);
  if (!detail) return [];
  const { leg, trunk, arm } = detail;
  const body = leg === undefined ? "" : zh
    ? `腿从髋到脚底约 ${leg} 个头长，躯干从髋到肩约 ${trunk} 个头长，手臂从肩到手腕约 ${arm} 个头长，`
    : `the legs from hip to sole about ${leg} head lengths, the trunk from hip to shoulder about ${trunk} head lengths, the arms from shoulder to wrist about ${arm} head lengths, `;
  return [zh
    ? `手和脚按角色自己的比例画：${body}手从手腕到指尖约 ${detail.hand} 个头长，脚从脚跟到脚尖约 ${detail.foot} 个头长，与站姿模板上${leg === undefined ? "手脚" : "身体各段"}的长短一致。`
    : `Draw the ${leg === undefined ? "hands and feet" : "legs, trunk, arms, hands and feet"} to the character's own proportions: ${body}wrist to fingertips about ${detail.hand} head lengths, heel to toe about ${detail.foot} head lengths, as long as ${leg === undefined ? "the hands and feet" : "they are"} on the stance template.`];
}

/** 记下俯角之前，带骨架的计划用的镜头：俯视当时是 62°，提示词写约 70°。 */
const FIRST_TILTS: Readonly<Record<SpriteView, number>> = { platformer: 0, isometric: 30, "top-down": 62 };
/**
 * The camera tilt a stored plan's skeleton is drawn under, in degrees: the one frozen on it, or for a plan made before
 * plans kept theirs, the camera of that time — so its 定稿帧 and sheets stay on the skeleton its prompts were written for.
 */
export const spriteTilt = (plan: Pick<SpritePlan, "tilt">, view: SpriteView): number => plan.tilt ?? FIRST_TILTS[view];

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

/** The sprite frame a stored generation belongs to: "anchor", "sheet", a frame index, or undefined for records written before sprites or malformed ones. */
export function spriteFrameOf(generation: { spriteFrame?: unknown } | undefined): SpriteFrame | undefined {
  const value = generation?.spriteFrame;
  if (value === "anchor" || value === "sheet") return value;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < LIMITS.sprite.frames.max ? value : undefined;
}

/** The facing a stored generation belongs to: the back only when the record says so; a missing facing, as on every record made before back facings, is the front. */
export function spriteFacingOf(generation: { spriteFacing?: unknown } | undefined): SpriteFacing {
  return generation?.spriteFacing === "back" ? "back" : "front";
}

/** Admit the facing a sprite generation names. On the wire the front is the absent field, so only `undefined` and "back" pass; throws (status 400) 精灵朝向无效 on anything else. */
export function admitSpriteFacing(value: unknown): SpriteFacing {
  if (value === undefined) return "front";
  if (value !== "back") throw fail("精灵朝向无效");
  return value;
}

/**
 * 互动精灵随附图片的分工：定稿帧只用照片（图 1）；分帧生成先附定稿帧（图 1）再附照片（图 2）。各生图通道共用。
 * 背面沿用同一形状，图 1 换成该图所依据的定稿帧：背面定稿帧依据已确认的正面定稿帧，背面各帧依据已确认的背面定稿帧。
 */
export const SPRITE_IMAGE_ROLES = {
  anchor: "图 1 为用户的照片，角色身份以它为准。",
  frame: "图 1 为已确认的定稿帧，角色外形、比例、画风与配色以它为准；图 2 为用户的照片，仅用于核对角色身份。",
  backAnchor: "图 1 为已确认的正面定稿帧，要画的是同一角色的背面，角色外形、比例、画风与配色以它为准；图 2 为用户的照片，仅用于核对角色身份。",
  backFrame: "图 1 为已确认的背面定稿帧，角色外形、比例、画风与配色以它为准；图 2 为用户的照片，仅用于核对角色身份。",
} as const;

/** Which of the four role texts goes with one sprite image drawn without a template: the anchor or a frame, of the front or the back. */
export function spriteImageRole(frame: "anchor" | number, facing: SpriteFacing): string {
  if (facing === "back") return frame === "anchor" ? SPRITE_IMAGE_ROLES.backAnchor : SPRITE_IMAGE_ROLES.backFrame;
  return frame === "anchor" ? SPRITE_IMAGE_ROLES.anchor : SPRITE_IMAGE_ROLES.frame;
}

// 站姿模板只定站姿、朝向、大小与落点；怎么读它、成品里不画它，随图片分工一起说（docs/plans/sprite-pose-sheet.md §6.1）。
const STANCE_TEMPLATE = "站姿模板（火柴人骨架：灰色圆是头，圆上的短线指向脸的朝向；红色是角色自己右侧的肢体（从肩伸出的右臂或右前腿、从髋伸出的右腿或右后腿），蓝色是左侧的；同一种颜色越深，那一侧离镜头越远（在身体后面）；红蓝只区分左右，不是角色身上的颜色；浅色的椭圆或横线是地面，它的中心是站立点）："
  + "角色的站姿、朝向、大小与落点按它：头（不算发髻、帽子、角）画在灰色圆上，脚底落在骨架脚的位置，头顶到脚底不比骨架高也不比它矮（镜头有俯角时，骨架的躯干与腿已按俯角缩短，照它画）；画风、细节与身体结构不受它影响（角色没有的肢体不画，骨架没标出的尾巴、翅膀等照画），成品里不画模板上的任何东西";
/**
 * 带姿态的计划随附图片的分工（docs/plans/sprite-pose-sheet.md §6）：定稿帧多附一张站姿模板，整表附定稿帧与姿态模板。
 * 整表的提示词自己说明怎么读姿态模板（spritePrompt），这里只说哪张图是什么。
 */
export const SPRITE_TEMPLATE_ROLES = {
  anchor: `图 1 为用户的照片，角色身份以它为准；图 2 为${STANCE_TEMPLATE}。`,
  backAnchor: `图 1 为已确认的正面定稿帧，要画的是同一角色的背面，角色外形、比例、画风与配色以它为准；图 2 为${STANCE_TEMPLATE}；图 3 为用户的照片，仅用于核对角色身份。`,
  sheet: "图 1 为已确认的定稿帧，角色外形、比例、画风与配色以它为准；图 2 为姿态模板，整表的布局与每一帧的姿态、大小和落点以它为准。",
  backSheet: "图 1 为已确认的背面定稿帧，角色外形、比例、画风与配色以它为准；图 2 为姿态模板，整表的布局与每一帧的姿态、大小和落点以它为准。",
} as const;

/** One image a sprite generation attaches: the user's photo, the confirmed anchor it follows, or its pose template. */
export type SpriteAttachedImage = "photo" | "anchor" | "template";
export type SpriteAttachment = { role?: string; images?: SpriteAttachedImage[]; problem?: string };

const backAnchorMissing = (frame: SpriteFrame) =>
  `互动精灵背面缺少定稿帧：${frame === "anchor" ? "背面定稿帧依据已确认的正面定稿帧" : "背面各帧依据已确认的背面定稿帧"}`;

/** The images of a sprite generation drawn with a template: only the 定稿帧 and the sheet are, each from what it follows. */
function templatedAttachment(frame: SpriteFrame | undefined, facing: SpriteFacing, anchor: boolean, template: boolean): SpriteAttachment {
  if (frame === undefined) return { problem: "精灵帧序号无效" };
  if (typeof frame === "number") return { problem: NO_SINGLE_FRAME };
  const back = facing === "back";
  if (frame === "sheet") {
    if (!template) return { problem: "互动精灵整表缺少姿态模板" };
    if (!anchor) return { problem: `互动精灵整表缺少定稿帧：整表依据已确认的${back ? "背面" : ""}定稿帧` };
    return { role: back ? SPRITE_TEMPLATE_ROLES.backSheet : SPRITE_TEMPLATE_ROLES.sheet, images: ["anchor", "template"] };
  }
  if (back) return anchor ? { role: SPRITE_TEMPLATE_ROLES.backAnchor, images: ["anchor", "template", "photo"] } : { problem: backAnchorMissing(frame) };
  if (anchor) return { problem: "互动精灵的正面定稿帧不依据别的定稿帧" };
  return { role: SPRITE_TEMPLATE_ROLES.anchor, images: ["photo", "template"] };
}

/**
 * What one generation says of its attached images when it belongs to a sprite, as each channel checks it again where it runs
 * (after creation-modes.ts attachmentProblem): `{ role, images }` — the role text for the prompt and the images to attach in
 * that order — or `{ problem }` in the user's words; `{}` on another path.
 * `anchor` says whether an anchor image is attached, `template` whether a pose template is.
 * Without a template the front is the absent `spriteFacing` and is read from what it attaches, as before back facings: the
 * photo alone is the 定稿帧, an anchor before it a frame. The back is always drawn from an anchor, and its `spriteFrame` says
 * which role applies; a back image without that anchor or without a frame is a problem, never guessed. Only a sprite has a facing.
 * With a template, or for a sheet, `spriteFrame` must say what is drawn: the 定稿帧 (photo and stance template; the back's
 * after the front anchor) or the sheet (anchor and pose template). A sheet missing either image is a problem.
 */
export function spriteAttachment(mode: unknown, { spriteFrame, spriteFacing, anchor, template = false }: {
  spriteFrame?: unknown; spriteFacing?: unknown; anchor: boolean; template?: boolean;
}): SpriteAttachment {
  if (mode !== "sprite") return spriteFacing !== undefined ? { problem: "只有互动精灵的生成带朝向" } : template ? { problem: "只有互动精灵的生成带姿态模板" } : {};
  if (spriteFacing !== undefined && spriteFacing !== "back") return { problem: "精灵朝向无效" };
  const frame = spriteFrameOf({ spriteFrame });
  if (template || frame === "sheet") return templatedAttachment(frame, spriteFacing === "back" ? "back" : "front", anchor, template);
  if (spriteFacing === undefined) return anchor ? { role: SPRITE_IMAGE_ROLES.frame, images: ["anchor", "photo"] } : { role: SPRITE_IMAGE_ROLES.anchor, images: ["photo"] };
  if (frame === undefined) return { problem: "精灵帧序号无效" };
  if (!anchor) return { problem: backAnchorMissing(frame) };
  return { role: spriteImageRole(frame, "back"), images: ["anchor", "photo"] };
}

/** The files a sprite generation attaches, in the attachment's order; none for another path. */
export const spriteAttachedPaths = (attachment: SpriteAttachment, paths: Partial<Record<SpriteAttachedImage, string>>): string[] =>
  (attachment.images ?? []).flatMap(image => paths[image] ?? []);

/** The identity anchors, palette and style every sprite prompt carries. */
function spriteIdentity({ character, style }: SpritePlan, zh: boolean): string[] {
  return [zh
    ? `角色身份锚点：${character.anchorsZh.join("；")}。${character.proportion ? `比例：${character.proportion}。` : ""}配色：${character.palette.join("、")}。`
    // The plan writes its proportion once, in Chinese, so only the Chinese prompt carries it.
    : `Identity anchors: ${character.anchorsEn.join("; ")}. Palette: ${character.palette.join(", ")}.`,
  zh ? `画风：${style.zh}。` : `Style: ${style.en}.`];
}

/**
 * The feet a posed plan keeps planted on one spot through every frame (plantedEnds: a heel may lift or drop, the foot
 * rolling on its ball). The sheet names them, so a crouch is not drawn turned to show the hands.
 */
export const plantedFeet = (plan: SpritePlan): ("leftFoot" | "rightFoot")[] =>
  plantedEnds(plan.frames.map(frame => frame.pose!)).filter(end => end === "leftFoot" || end === "rightFoot");

/**
 * The prompt a posed plan's whole sheet is drawn from (docs/plans/sprite-pose-sheet.md §6.2): what the two images are, the
 * grid of the template and the frame order, one head size and body proportion in every cell, that each cell follows its
 * skeleton down to where the head, soles and limb ends land, how to read a skeleton, each frame's pose
 * text, and that nothing of the template is drawn. The negative prompt is the plan's plus the template's own marks.
 */
function sheetPrompt(plan: SpritePlan, zh: boolean, back: boolean): { prompt: string; negativePrompt: string } {
  const poses = plan.frames.map(frame => back ? frame.back : frame);
  if (back && !plan.backAnchorPrompt || poses.some(pose => !pose)) throw fail(NO_BACK);
  const { columns, rows } = spriteSheetLayout(plan.frames.length), count = plan.frames.length, detail = spriteDetail(plan);
  const planted = plantedFeet(plan), still = planted.length === 0 ? [] : [zh
    ? `${planted.length === 2 ? "两只脚" : planted[0] === "leftFoot" ? "左脚" : "右脚"}一直踩在地上：每一格都踩在同一处、脚尖朝同一方向，与第 1 格对齐，不挪步；骨盆的朝向也每格不变，上身与头怎样转都照骨架。`
    : `${planted.length === 2 ? "Both feet stay" : planted[0] === "leftFoot" ? "The left foot stays" : "The right foot stays"} planted throughout: in every cell on the same spot with the toes the same way, lined up with cell 1, never stepping; the hips face the same way in every cell too, and the upper body and head turn only as the skeleton does.`];
  const lines = zh ? [
    `图 1 是已确认的${back ? "背面" : ""}定稿帧：角色的外形、比例、画风与配色以它为准。图 2 是姿态模板：白底上分格的火柴人骨架，每格一个姿态。`,
    `按图 2 的布局画一张精灵表：${columns} 列 × ${rows} 行，共 ${count} 格，格子与图 2 一一对应，从左到右、从上到下依次是第 1 至第 ${count} 帧；各格角色的头一样大、身体比例一样，不越出自己的格子。`,
    "每一格画同一个角色，严格按图 2 同一格的骨架摆姿态，头顶、脚底和四肢末端都落在骨架对应的位置，角色的大小与落点也与该格的骨架一致。",
    "骨架的读法：灰色圆是头，圆上的短线指向脸的朝向，灰色粗线是躯干；红色是角色自己右侧的肢体（从肩伸出的右臂或右前腿、从髋伸出的右腿或右后腿），蓝色是角色自己左侧的；同一种颜色越深，那一侧离镜头越远（在身体后面）；浅色的椭圆或横线是地面，它的中心是站立点。",
    "左右两侧各是各的样子：角色右侧的肢体（连同手脚、鞋袜与颜色深浅）每一格都照定稿帧里右侧的画，左侧同理；哪一侧在前、在后，只看图 2 这一格的红蓝与深浅。骨架左右前后互换的格子（如走路的后半个循环），画出来的两侧也跟着互换，不照抄别的格子。",
    "角色保持自己的身体结构：骨架只标出头、躯干与四肢的位置，角色没有的肢体不画、不添五官；骨架没标出的部分（尾巴、翅膀、触手、披风等）照定稿帧画，跟着动作自然摆动、稍滞后于身体。",
    ...detail ? [`手是从手腕伸出的粗短线，末端是指尖；脚是踝下的楔形，底边从脚跟到脚尖，脚尖那一角指向脚指的方向。每格的手脚照骨架的长短与指向画（手从手腕到指尖约 ${detail.hand} 个头长，脚从脚跟到脚尖约 ${detail.foot} 个头长）：脚平踩、踮起脚尖还是脚跟着地，脚尖朝哪边，手往哪边伸，都照骨架。`] : [],
    "动作是原地动画（角色不发生位移），左右都指角色自己的左右。各帧姿态：",
    ...poses.map((pose, index) => `第 ${index + 1} 帧：${pose!.poseZh}`),
    ...still,
    "头发、衣摆与手持物随动作逐帧重画，不照搬定稿帧里的形状；定稿帧里手上拿着的东西，每一格都仍在同一只手里，一格也不漏画。",
    "图 2 上的东西都不画进成品：没有网格线、火柴人、骨架、地面标记、编号与文字；骨架的红蓝只区分左右，不是角色身上的颜色，角色的衣服、鞋袜与皮肤照图 1 的颜色画。",
    ...spriteIdentity(plan, zh),
    `整张图为透明背景：只有这 ${count} 个角色，每个角色完整地在自己的格子里，互不相连，不被画布边缘裁切；无地面、无投影、无场景、无其他物体。`,
  ] : [
    `Image 1 is the confirmed ${back ? "back " : ""}anchor frame: the character's look, proportions, style and palette follow it. Image 2 is the pose template: stick-figure skeletons in a grid on white, one pose per cell.`,
    `Draw one sprite sheet in the layout of image 2: ${columns} columns × ${rows} rows, ${count} cells matching image 2 cell for cell, frames 1 to ${count} in reading order (left to right, top to bottom); every cell's character has the same head size and body proportions and stays inside its own cell.`,
    "In every cell draw the same character, posed exactly as the skeleton in the same cell of image 2: the top of the head, the soles and the ends of the limbs land where the skeleton has them, at that skeleton's size and standing on its landing point.",
    "How to read a skeleton: the grey circle is the head and its short tick points where the face looks; the grey bar is the trunk; red is the character's own right side (from the shoulder, its right arm or right foreleg, and from the hip, its right leg or right hind leg), blue is the character's own left side; the deeper a red or blue, the further that side is from the camera (behind the body); the light ellipse or line is the ground and its centre is where the character stands.",
    "Each side keeps its own look: the character's right limbs (with their hands or feet, footwear and shade) are drawn in every cell as the right ones on the anchor frame, and the left likewise; which side is in front or behind follows only the red and blue of that cell in image 2, and their shade. Where the skeleton swaps its sides front to back (a walk's second half, say), the drawn sides swap too: never copy another cell.",
    "The character keeps its own body: the skeleton only marks where the head, trunk and limbs are; do not add limbs it does not have or a face it lacks, and draw what the skeleton does not mark (a tail, wings, tentacles, a cape) as on the anchor frame, swinging with the motion and trailing slightly behind the body.",
    ...detail ? [`Each hand is the short thick stroke from the wrist, ending at the fingertips; each foot is the wedge below the ankle whose bottom edge runs from the heel to the toe, the toe corner pointing where the toes point. Draw every cell's hands and feet at the skeleton's lengths and aims (wrist to fingertips about ${detail.hand} head lengths, heel to toe about ${detail.foot} head lengths): whether a foot is flat, up on its toes or down on its heel, which way its toes point and which way a hand reaches all follow the skeleton.`] : [],
    "The action is animated in place (the character does not travel); left and right always mean the character's own. The pose of each frame:",
    ...poses.map((pose, index) => `Frame ${index + 1}: ${pose!.poseEn}`),
    ...still,
    "Redraw hair, loose clothing and held items for each frame's motion instead of copying their shape from the anchor frame. Whatever the anchor frame holds stays in the same hand in every cell, missing from none.",
    "Nothing of image 2 appears in the result: no grid lines, stick figures, skeletons, ground marks, numbers or text; the skeleton's red and blue only tell its left from its right and are not the character's colours — its clothes, shoes and skin keep image 1's colours.",
    ...spriteIdentity(plan, zh),
    `The whole sheet has a transparent background: only these ${count} characters, each whole inside its own cell, not touching another, not cropped by the canvas edge; no ground, no shadow, no scenery, no other objects.`,
  ];
  const marks = zh ? "网格线, 火柴人, 骨架, 编号" : "grid lines, stick figure, skeleton, numbers";
  return { prompt: lines.join("\n"), negativePrompt: plan.negativePrompt ? `${plan.negativePrompt}, ${marks}` : marks };
}

/**
 * The prompt one sprite image is drawn from (docs/plans/sprite.md §3.2): the plan's anchor stance for "anchor", else that
 * frame's own pose, in place; every prompt carries the identity anchors, the style and the transparent-background rule.
 * The back facing is written the same way from the plan's back anchor prompt and each frame's back pose; the front reads
 * the same whether or not the plan has a back.
 * A posed plan (spritePosed) draws its frames as one "sheet" (sheetPrompt) and has no single frame; any other plan has no sheet.
 * The negative prompt is the plan's. Throws (status 400) for a frame outside the plan or of the other way of drawing, or for
 * the back of a plan without one.
 */
export function spritePrompt(plan: SpritePlan, frame: SpriteFrame, language: "zh" | "en", facing: SpriteFacing = "front"): { prompt: string; negativePrompt: string } {
  if (frame !== "anchor" && frame !== "sheet" && (typeof frame !== "number" || !Number.isInteger(frame) || frame < 0 || frame >= plan.frames.length)) throw fail("精灵帧序号无效");
  const zh = language === "zh";
  const back = facing === "back";
  if (frame === "sheet") {
    if (!spritePosed(plan)) throw fail(NO_SHEET);
    return sheetPrompt(plan, zh, back);
  }
  if (frame !== "anchor" && spritePosed(plan)) throw fail(NO_SINGLE_FRAME);
  const anchorText = back ? plan.backAnchorPrompt : plan.anchorPrompt;
  const poseText = frame === "anchor" ? undefined : back ? plan.frames[frame]!.back : plan.frames[frame]!;
  if (!anchorText || (frame !== "anchor" && !poseText)) throw fail(NO_BACK);
  const pose = frame === "anchor" || !poseText
    ? zh ? `${anchorText.zh}。单个角色，中立姿态，全身完整入画。` : `${anchorText.en}. A single character in a neutral stance, full body in frame.`
    : zh ? `同一角色的动画第 ${frame + 1} 帧，原地动画（角色不发生位移）：${poseText.poseZh}。机位、朝向与比例与图中已确认的角色一致，全身完整入画。`
      : `Frame ${frame + 1} of the same character's animation, in place (the character does not travel): ${poseText.poseEn}. Keep the camera, facing and proportions of the confirmed character; full body in frame.`;
  const transparent = zh
    ? "透明背景：只画这一个角色，不被画布边缘裁切；无地面、无投影、无场景、无其他物体。"
    : "Transparent background: only this one character, not cropped by the canvas edge; no ground, no shadow, no scenery, no other objects.";
  return { prompt: [pose, ...frame === "anchor" ? sizesLine(plan, zh) : [], ...spriteIdentity(plan, zh), transparent].join("\n"), negativePrompt: plan.negativePrompt };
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
/**
 * A posed plan's sheet of one facing: not drawn yet, or its latest run (`generationId`, `status`, `error` only when failed,
 * `savePending` only when that run made an image it could not save) and its latest finished sheet (`completedId`).
 */
export type SpriteSheetProgress =
  | { status: "waiting" }
  | { status: Exclude<SpriteFrameStatus, "waiting">; generationId: string; completedId?: string; error?: string; savePending?: true };
/**
 * One facing's own anchor and frames; `missing` counts that facing's frames without a finished image.
 * `sheet` only on a posed plan (spritePosed): its frames are drawn together, so every frame mirrors the sheet's runs.
 */
export type SpriteFacingProgress = { anchor: SpriteAnchorProgress; frames: SpriteFrameProgress[]; missing: number; sheet?: SpriteSheetProgress };
/**
 * The front's anchor and frames, and `back` only when the task's frozen settings ask for a back facing.
 * `missing` counts both facings; `ready` needs both.
 */
export type SpriteProgress = SpriteFacingProgress & { ready: boolean; back?: SpriteFacingProgress };

type SpriteGeneration = { id: string; status?: string; error?: string; spriteFrame?: unknown; spriteFacing?: unknown; deletedAt?: string; resultSavePending?: boolean };
type SpriteJob = {
  mode?: unknown; sprite?: { back?: unknown }; spriteAnchor?: unknown; spriteBackAnchor?: unknown;
  result?: { sprite?: Pick<SpritePlan, "frames"> & { character?: { heads?: unknown } } }; generations?: readonly SpriteGeneration[];
};

const runStatus = (status: unknown): Exclude<SpriteFrameStatus, "waiting"> =>
  status === "completed" || status === "failed" || status === "cancelled" ? status : "running";
const savePending = (run: SpriteGeneration | undefined) => run?.resultSavePending === true ? { savePending: true as const } : {};

/**
 * Read a sprite task's progress from its plan and generation records, in the order they were made (the latest last).
 * Returns undefined for any other path or before the plan exists. Records the path does not own are ignored, and so are
 * deleted ones: a deleted run counts as never made, as when the service packs the sheet.
 * The sheet is `ready` only once the 定稿帧 is confirmed and every planned frame has a finished image.
 * A task whose frozen settings ask for a back facing also reports `back`, read only from records marked as the back, and
 * is ready only when both facings are; on any other task those records belong to nothing and there is no `back`.
 * A posed plan (spritePosed) reads each facing's frames from that facing's sheet runs and reports them as `sheet`; single
 * frame records belong to nothing there, as sheet records belong to nothing on a plan drawn frame by frame.
 */
export function spriteProgress(job: SpriteJob | undefined): SpriteProgress | undefined {
  const plan = job?.mode === "sprite" ? job.result?.sprite : undefined;
  if (!plan || !Array.isArray(plan.frames)) return undefined;
  const posed = spritePosed(plan);
  const progress = (facing: SpriteFacing, confirmedId: unknown): SpriteFacingProgress => {
    const runs = new Map<SpriteFrame, SpriteGeneration[]>();
    for (const generation of job?.generations || []) {
      const frame = spriteFrameOf(generation);
      if (frame === undefined || spriteFacingOf(generation) !== facing || isDeleted(generation)) continue;
      if (frame !== "anchor" && (posed ? frame !== "sheet" : frame === "sheet" || frame >= plan.frames.length)) continue;
      runs.set(frame, [...runs.get(frame) || [], generation]);
    }
    const confirmed = typeof confirmedId === "string" && confirmedId ? confirmedId : undefined;
    const lastAnchor = runs.get("anchor")?.at(-1);
    const anchorStatus = lastAnchor && runStatus(lastAnchor.status);
    const anchor: SpriteAnchorProgress = confirmed ? { status: "confirmed", generationId: confirmed }
      : !lastAnchor || !anchorStatus ? { status: "none" }
      : anchorStatus === "failed" ? { status: "failed", generationId: lastAnchor.id, ...(lastAnchor.error ? { error: lastAnchor.error } : {}), ...savePending(lastAnchor) }
      : { status: anchorStatus, generationId: lastAnchor.id };
    const frames = plan.frames.map(({ name, durationMs, contact }, index): SpriteFrameProgress => {
      const own = runs.get(posed ? "sheet" : index);
      const last = own?.at(-1), status = last ? runStatus(last.status) : "waiting";
      const completedId = own?.findLast(item => item.status === "completed")?.id;
      return { index, name, durationMs, contact, status, generationId: last?.id, completedId, error: status === "failed" ? last?.error : undefined,
        ...status === "failed" ? savePending(last) : {} };
    });
    const facingProgress = { anchor, frames, missing: frames.filter(item => !item.completedId).length };
    if (!posed) return facingProgress;
    const last = runs.get("sheet")?.at(-1), status = last && runStatus(last.status);
    const completedId = runs.get("sheet")?.findLast(item => item.status === "completed")?.id;
    const sheet: SpriteSheetProgress = !last || !status ? { status: "waiting" }
      : { status, generationId: last.id, ...(completedId ? { completedId } : {}), ...(status === "failed" && last.error ? { error: last.error } : {}), ...status === "failed" ? savePending(last) : {} };
    return { ...facingProgress, sheet };
  };
  const front = progress("front", job?.spriteAnchor);
  if (job?.sprite?.back !== true) return { ...front, ready: front.anchor.status === "confirmed" && front.missing === 0 };
  const back = progress("back", job.spriteBackAnchor);
  const missing = front.missing + back.missing;
  return { ...front, missing, ready: front.anchor.status === "confirmed" && back.anchor.status === "confirmed" && missing === 0, back };
}

const UNSAFE_NAME = /[\\/:*?"<>|\p{Cc}]+/gu;
const NAME_LENGTH = 60;

/** The fractions of a drawn sheet cut away on each side so that one frame's cell is all that shows. */
export type SpriteSheetCrop = { top: number; right: number; bottom: number; left: number };

/**
 * Where frame `index` lies in a sheet drawn over a pose template (docs/plans/sprite-pose-sheet.md §7): the cells are in
 * reading order and the cell index is the frame index. Undefined when the sheet has no such cell or `cells` is no grid,
 * so a frame is never shown as another frame's cell.
 */
export function spriteSheetCrop(cells: Partial<Pick<SpriteCells, "columns" | "rows">> | undefined, index: number): SpriteSheetCrop | undefined {
  const { columns, rows } = cells ?? {};
  const whole = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);
  if (!whole(columns) || !whole(rows) || columns < 1 || rows < 1 || !whole(index) || index < 0 || index >= columns * rows) return undefined;
  const column = index % columns, row = Math.floor(index / columns);
  return { top: row / rows, right: (columns - column - 1) / columns, bottom: (rows - row - 1) / rows, left: column / columns };
}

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

/** The settings form as shown: every field present, a blank style kept as ""; `back` only when the back facing is on. */
export type SpriteDraft = { view: SpriteView; action: string; frameCount: number; style: string; back?: true };
/** What a new sprite form starts from: side view, no action yet, six frames, no style. */
export const SPRITE_DEFAULTS: Readonly<SpriteDraft> = Object.freeze({ view: "platformer", action: "", frameCount: 6, style: "" });

/**
 * A saved draft or frozen settings over the defaults; fields of the wrong type are shown as the default.
 * The back facing is shown only when it is on and the shown view offers it; otherwise the form has no such key.
 */
export function spriteDraft(value: Partial<SpriteSettings> | undefined): SpriteDraft {
  const { view, action, frameCount, style, back } = value || {};
  const shownView = SPRITE_VIEWS.some(item => item === view) ? view! : SPRITE_DEFAULTS.view;
  return {
    view: shownView,
    action: typeof action === "string" ? action : SPRITE_DEFAULTS.action,
    frameCount: typeof frameCount === "number" && Number.isFinite(frameCount) ? frameCount : SPRITE_DEFAULTS.frameCount,
    style: typeof style === "string" ? style : SPRITE_DEFAULTS.style,
    ...(back === true && spriteOffersBack(shownView) ? { back: true as const } : {}),
  };
}

/**
 * The form after one edit. A view that offers no back facing clears it, so switching to 横版 leaves a draft that can
 * still be saved; asking for the back facing on such a view is refused (status 400), not dropped.
 */
export function spriteSettingsPatch(current: SpriteDraft, patch: Partial<SpriteSettings>): SpriteDraft {
  const { back, ...merged } = { ...current, ...patch };
  const offered = spriteOffersBack(merged.view);
  if (patch.back === true && !offered) throw fail("横版不提供背面朝向");
  return back === true && offered ? { ...merged, back: true } : merged;
}

/**
 * The settings in a few words for the toolbar: the frame count, and that a back facing is included when it is on and the
 * view offers one (a stale flag on 横版, or anything but `true`, is not announced).
 */
export function spriteSummary(settings: { view?: unknown; frameCount: number; back?: unknown }): string {
  return `${settings.frameCount} 帧${settings.back === true && spriteOffersBack(settings.view) ? " · 含背面" : ""}`;
}

/** Why the shown settings cannot start a sprite yet, in the user's words; undefined when they can. */
export function spriteSettingsProblem(draft: SpriteDraft): string | undefined {
  try { admitSpriteSettings(draft); return undefined; }
  catch (error) { return (error as Error).message; }
}

/** The frame a sprite generation asks for: the 定稿帧, every planned frame at once ("all", or "sheet" by name on a posed plan), or one frame by index. */
export type SpriteFrameRequest = SpriteFrame | "all";
/** Admit the frame a sprite generation names; throws (status 400) 精灵帧序号无效 on anything else. Whether an index is in the plan is checked later. */
export function admitSpriteFrameRequest(value: unknown): SpriteFrameRequest {
  if (value === "all") return value;
  const frame = spriteFrameOf({ spriteFrame: value });
  if (frame === undefined) throw fail("精灵帧序号无效");
  return frame;
}

/**
 * The images a request for `frame` draws on this plan, as the frames their records carry: the 定稿帧; on a posed plan
 * (spritePosed) the one sheet, asked for as "all" or "sheet"; on a plan drawn frame by frame every index ("all") or the one named.
 * Throws (status 400) for what the plan does not have: a single frame of a posed plan, the sheet of a plan drawn frame by
 * frame, an index past its last frame.
 */
export function spritePlannedFrames(plan: Pick<SpritePlan, "character" | "frames">, frame: SpriteFrameRequest): SpriteFrame[] {
  if (frame === "anchor") return ["anchor"];
  if (spritePosed(plan)) {
    if (typeof frame === "number") throw fail(NO_SINGLE_FRAME);
    return ["sheet"];
  }
  if (frame === "sheet") throw fail(NO_SHEET);
  if (frame === "all") return plan.frames.map((_, index) => index);
  if (frame >= plan.frames.length) throw fail("精灵帧序号无效");
  return [frame];
}

/**
 * The body the local service takes for one sprite generation (POST /jobs/:id/generations), read from a canvas message:
 * the frame, and `spriteFacing: "back"` only for the back, so a front request is the body it always was. Nothing else of
 * the message is carried; the caller adds the language. Throws (status 400) 精灵帧序号无效 or 精灵朝向无效.
 */
export function spriteGenerationBody(message: { spriteFrame?: unknown; spriteFacing?: unknown }): { spriteFrame: SpriteFrameRequest; spriteFacing?: "back" } {
  const spriteFrame = admitSpriteFrameRequest(message.spriteFrame);
  return admitSpriteFacing(message.spriteFacing) === "back" ? { spriteFrame, spriteFacing: "back" } : { spriteFrame };
}

/** A request to draw sprite images of one facing. The front is the absent `spriteFacing`, as before back facings. */
export type SpriteGenerateMessage<Frame extends SpriteFrameRequest = SpriteFrameRequest> =
  { type: "alchemy:generate"; id: string; spriteFrame: Frame; spriteFacing?: "back"; language: "zh" | "en" };
const generateMessage = <Frame extends SpriteFrameRequest>(id: string, spriteFrame: Frame, facing: SpriteFacing, language: "zh" | "en"): SpriteGenerateMessage<Frame> =>
  ({ type: "alchemy:generate", id, spriteFrame, ...(facing === "back" ? { spriteFacing: "back" as const } : {}), language });

/** The message that draws `frame` of `facing`: its 定稿帧, one frame, or every planned frame at once. */
export function spriteGenerate<Frame extends SpriteFrameRequest>(jobId: string, frame: Frame, language: "zh" | "en", facing: SpriteFacing = "front"): SpriteGenerateMessage<Frame> {
  return generateMessage(jobId, frame, facing, language);
}

/**
 * What to generate once the 定稿帧 of `facing` is confirmed (docs/plans/sprite-facing.md §3.4), as messages to send in order.
 * The front anchor starts every front frame and, when the task's frozen settings ask for a back facing, the back anchor;
 * the back anchor starts every back frame. Throws (status 400) for the back of a task without one.
 */
export function spriteAfterConfirm(job: { id: string; sprite?: { back?: unknown } }, facing: SpriteFacing, language: "zh" | "en"): SpriteGenerateMessage[] {
  const hasBack = job.sprite?.back === true;
  if (facing === "back") {
    if (!hasBack) throw fail(NO_BACK);
    return [generateMessage(job.id, "all", "back", language)];
  }
  return [generateMessage(job.id, "all", "front", language), ...hasBack ? [generateMessage(job.id, "anchor", "back", language)] : []];
}

/** The message that recovers one sprite run: an image made but not saved is saved, anything else is drawn again. */
export type SpriteRetryMessage =
  | { type: "alchemy:save-generation"; jobId: string; generationId: string }
  | SpriteGenerateMessage<SpriteFrame>;
/**
 * How to retry `frame` of `facing` given its latest run. The service refuses a new generation while an image waits to be
 * saved, so a run with `savePending` is only ever saved again, never redrawn.
 */
export function spriteRetry(jobId: string, frame: SpriteFrame, run: { generationId?: string; savePending?: boolean }, language: "zh" | "en",
  facing: SpriteFacing = "front"): SpriteRetryMessage {
  return run.savePending && run.generationId
    ? { type: "alchemy:save-generation", jobId, generationId: run.generationId }
    : generateMessage(jobId, frame, facing, language);
}
