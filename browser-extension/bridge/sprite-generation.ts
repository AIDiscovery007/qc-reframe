// 互动精灵生成 Sprite Generation（docs/plans/sprite.md、docs/plans/sprite-facing.md §3.4）：先生成定稿帧，用户确认后各帧以它为图 1
// 并行生成，最后打包精灵表。选了背面的精灵多一个朝向：背面定稿帧依据已确认的正面定稿帧，背面各帧依据已确认的背面定稿帧，
// 两个朝向各自受理、互不阻塞，拼表时两个朝向都要齐。
// 带骨架的计划（docs/plans/sprite-pose-sheet.md §6–§9）不逐帧画：定稿帧多附一张站姿模板，每个朝向的全部帧照着姿态模板
// 一次画成一张整表，生成记录冻结模板与它的格子，拼表按格子切帧；没有骨架的旧计划一切照旧。
// 计划只读任务冻结的 `result.sprite`；没有计划的任务明确失败，不退回通用提示词。生成受理（generation-admission.ts）、
// 执行（server.ts launchGeneration）与路由（routes/jobs.ts）只调用这里。
import { MODE_LABELS } from "../lib/creation-modes.ts";
import sharp from "sharp";
import { SPRITE_FACING_LABELS, admitSpriteFacing, admitSpriteFrameRequest, spriteFacingOf, spriteFrameOf, spritePlannedFrames, plantedFeet, spriteDetail, spritePosed, spriteProgress, spritePrompt, spriteStance, spriteTilt,
  type SpriteFacing, type SpriteFacingProgress, type SpriteFrame, type SpriteFrameRequest, type SpritePlan } from "../lib/sprite.ts";
import { SPRITE_ANCHOR_LAYOUT, spriteTemplate, type SpriteCells } from "../lib/sprite-template.ts";
import { createGenerationQueue } from "./generation-queue.ts";
import { admitSpriteDrawing, admitSpriteFrame, packSpriteSheet, type SpriteFacingInput } from "./sprite-sheet.ts";
import { bad } from "./http.ts";
import { errorCode, errorMessage } from "./errors.ts";
import type { Fields } from "../lib/creation-modes.ts";
import type { ImageStore } from "./images.ts";
import type { SaveJob } from "./task-records.ts";
import type { AspectRatio, Generation, Job, Mode, PromptLanguage, ReverseResult } from "./types.ts";
import type { SpriteAtlas } from "../lib/sprite-atlas.ts";

/** How many images of one 互动精灵 task reach the channel at once, both facings together, on top of the service-wide generation queue. */
export const MAX_SPRITE_FRAME_CALLS = 4;
/**
 * What one sprite generation request asks for, of one facing: the anchor, every frame of the plan ("all", or "sheet" by
 * name on a posed plan), or one frame by its 0-based index. On the wire the front is the absent `spriteFacing`.
 */
export type SpriteRequest = { frame: SpriteFrameRequest; facing: SpriteFacing };
/** One image a sprite generation launches, with the prompt it is drawn from; `spriteFacing` only on a back image. */
export type SpriteImage = { spriteFrame: SpriteFrame; spriteFacing?: "back"; prompt: string; negativePrompt: string };
/** How a drawn sheet is cut: the template's cells and how many of them hold a frame. */
export type SpriteSheetCut = { cells: SpriteCells; frames: number };
/**
 * The template a posed plan's image is drawn over: the `svg` to render and attach, the canvas the image shares with it
 * (`width` × `height` pixels, `aspectRatio`), and for a sheet how it is cut (`sheet`).
 */
export type SpriteTemplatePlan = { svg: string; width: number; height: number; aspectRatio: AspectRatio; sheet?: SpriteSheetCut };
type Anchor = Generation & { imageAsset: string };

// A sprite image is drawn at the plan's own framing, from the photo alone (and the anchor and template it is drawn from).
const REFUSED: [key: string, label: string][] = [["count", "张数"], ["aspectRatio", "画面比例"], ["imageSize", "像素尺寸"], ["edit", "原图编辑"], ["subjectImage", "主体图"], ["subjects", "主体图"]];
/** How a facing is named in a refusal: the front's messages are the ones written before back facings, the back's start with 背面. */
const named = (facing: SpriteFacing) => facing === "back" ? SPRITE_FACING_LABELS.back : "";
const hasBack = (job: Job) => job.sprite?.back === true;

/**
 * The frame and facing a generation request names, checked against the task's path before anything is read or reserved.
 * Other paths: undefined, and a request naming a frame or a facing is refused (`${label}不接受精灵帧` / `精灵朝向`).
 * 互动精灵: refuses a count, an aspect ratio, a pixel size, an edit or subject images; the automatic generation after a reverse is the
 * front anchor and names neither; a manual one names its frame as lib/sprite.ts admitSpriteFrameRequest admits it ("anchor",
 * "all" or an index; whether the index is in the plan is checked later) and its facing as admitSpriteFacing does (absent
 * for the front, "back"; whether the task has a back facing is checked later).
 * Throws `Error` with `status: 400`.
 */
export function admitSpriteRequest(mode: Mode, body: Fields, automatic = false): SpriteRequest | undefined {
  if (mode !== "sprite") {
    if (body.spriteFrame !== undefined) throw bad(`${MODE_LABELS[mode]}不接受精灵帧`);
    if (body.spriteFacing !== undefined) throw bad(`${MODE_LABELS[mode]}不接受精灵朝向`);
    return undefined;
  }
  for (const [key, label] of REFUSED) if (body[key] !== undefined) throw bad(`互动精灵不接受${label}`);
  if (automatic) {
    if (body.spriteFrame !== undefined || body.spriteFacing !== undefined) throw bad("逆向后自动生图只生成定稿帧");
    return { frame: "anchor", facing: "front" };
  }
  if (body.spriteFrame === undefined) throw bad("互动精灵需要指定生成的帧");
  return { frame: admitSpriteFrameRequest(body.spriteFrame), facing: admitSpriteFacing(body.spriteFacing) };
}

function planOf(result: ReverseResult | undefined): SpritePlan {
  if (!result?.sprite) throw bad("缺少精灵计划，请重新逆向", 409);
  return result.sprite;
}

/**
 * The template one image of a posed plan is drawn over, under the task's frozen view and the plan's own camera tilt: the
 * character's own stance (spriteStance) in one cell for a 定稿帧, the plan's poses in the sheet's cells for a sheet, both
 * sized by that stance. A plan with hand and foot sizes has them drawn at those sizes and aims; one stored before them keeps
 * its hand dots and foot lines, and one stored before stances stands upright. 409 when the task kept no view to draw it under.
 */
function templateOf(job: Job, plan: SpritePlan, frame: "anchor" | "sheet", facing: SpriteFacing): SpriteTemplatePlan {
  const view = job.sprite?.view, heads = plan.character.heads;
  if (!view || heads === undefined) throw bad("缺少精灵计划，请重新逆向", 409);
  const tilt = spriteTilt(plan, view), detail = spriteDetail(plan), back = hasBack(job), stance = spriteStance(plan);
  const { svg, width, height, aspectRatio, columns, rows, pivot, standing, heights } = frame === "anchor"
    ? spriteTemplate({ poses: [stance], heads, view, facing, back, tilt, detail, stance, layout: SPRITE_ANCHOR_LAYOUT })
    : spriteTemplate({ poses: plan.frames.map(item => item.pose!), heads, view, facing, back, tilt, detail, stance });
  const [ratioWidth = 1, ratioHeight = 1] = aspectRatio.split(":").map(Number);
  return { svg, width, height, aspectRatio: { width: ratioWidth, height: ratioHeight },
    ...(frame === "sheet" ? { sheet: { cells: { columns, rows, pivot, standing, heights, ...(plantedFeet(plan).length === 2 ? { planted: true as const } : {}) }, frames: plan.frames.length } } : {}) };
}

/** A template as the PNG a channel is sent, at the template's own pixel size. */
export const renderSpriteTemplate = (svg: string): Promise<Buffer> => sharp(Buffer.from(svg)).png().toBuffer();

/**
 * Checks a finished sprite image without changing it: a sheet must cut into its frames on its own cells, any other
 * image must hold one whole figure (bridge/sprite-sheet.ts). Throws an Error with `problem` saying what is wrong.
 */
export async function admitSpriteImage(image: Buffer, sheet?: SpriteSheetCut): Promise<void> {
  if (sheet) await admitSpriteDrawing(image, sheet.cells, sheet.frames);
  else await admitSpriteFrame(image);
}

/** The id of a facing's confirmed anchor, as the job stores it. */
const confirmedId = (job: Job, facing: SpriteFacing) => facing === "back" ? job.spriteBackAnchor : job.spriteAnchor;

/** A facing's confirmed anchor generation; 409 before one is confirmed (请先确认定稿帧 / 请先确认背面定稿帧). */
function confirmedAnchor(job: Job, facing: SpriteFacing = "front"): Anchor {
  const id = confirmedId(job, facing);
  if (!id) throw bad(`请先确认${named(facing)}定稿帧`, 409);
  const anchor = job.generations?.find(item => item.id === id);
  if (!anchor || typeof anchor.imageAsset !== "string") throw bad(`已确认的${named(facing)}定稿帧图片已不存在`, 409);
  return anchor as Anchor;
}

/**
 * The images one sprite request launches, with their prompts from the frozen plan (`promptResult.sprite`), and the
 * confirmed anchor they are drawn from: none for the front anchor, the front anchor for the back anchor, a facing's own
 * anchor for its frames.
 * A posed plan (lib/sprite.ts spritePosed) also returns the `template` its image is drawn over, and draws every frame of
 * a facing as one sheet: "all" and "sheet" are that one image.
 * A task whose frozen settings have no back facing refuses every back request (400 这个精灵没有背面朝向).
 * What the plan does not have is 400 (lib/sprite.ts spritePlannedFrames): an index outside the plan, a single frame of a
 * posed plan, the sheet of a plan drawn frame by frame.
 * Refuses (409) without a plan; anything of the back before the front anchor is confirmed; a facing's frames before that
 * facing's anchor is confirmed; a second anchor of a facing once one is confirmed or while one draws; a frame (or the
 * whole set) while that frame (or any frame) of the same facing is still drawing; and a sheet while that facing's sheet
 * is still drawing. One facing never blocks the other. `running` says whether a generation is still drawing.
 */
export function planSpriteImages(job: Job, { frame, facing }: SpriteRequest, { language, promptResult = job.result, running }: {
  language: PromptLanguage; promptResult?: ReverseResult; running: (generation: Generation) => boolean;
}): { images: SpriteImage[]; anchor?: Anchor; template?: SpriteTemplatePlan } {
  const back = facing === "back";
  if (back && !hasBack(job)) throw bad("这个精灵没有背面朝向");
  const plan = planOf(promptResult);
  const frames = spritePlannedFrames(plan, frame), [first] = frames;
  const posed = spritePosed(plan);
  const label = named(facing);
  const drawing = (job.generations ?? []).filter(item => running(item) && spriteFacingOf(item) === facing).map(spriteFrameOf);
  const image = (spriteFrame: SpriteFrame): SpriteImage =>
    ({ spriteFrame, ...(back ? { spriteFacing: "back" as const } : {}), ...spritePrompt(plan, spriteFrame, language, facing) });
  // Everything of the back starts from the confirmed front anchor.
  const front = back ? confirmedAnchor(job) : undefined;
  if (first === "anchor") {
    if (confirmedId(job, facing)) throw bad(`${label}定稿帧已确认`, 409);
    if (drawing.includes("anchor")) throw bad(`${label}定稿帧正在生成`, 409);
    return { ...(front ? { anchor: front } : {}), images: [image("anchor")], ...(posed ? { template: templateOf(job, plan, "anchor", facing) } : {}) };
  }
  const anchor = confirmedAnchor(job, facing);
  if (first === "sheet") {
    if (drawing.includes("sheet")) throw bad(`${label}整表正在生成`, 409);
    return { anchor, images: [image("sheet")], template: templateOf(job, plan, "sheet", facing) };
  }
  if (frame === "all") {
    if (drawing.some(item => typeof item === "number")) throw bad(`${label}还有帧正在生成`, 409);
  } else if (typeof first === "number" && drawing.includes(first)) throw bad(`${label}第 ${first + 1} 帧正在生成`, 409);
  return { anchor, images: frames.map(image) };
}

/**
 * Freezes a finished anchor as the one every frame of its facing starts from, saved with the job: the record's own facing
 * decides whether it becomes `job.spriteAnchor` or `job.spriteBackAnchor`.
 * 400 for another path, and for a back record on a task without a back facing; 409 once that facing's anchor is confirmed
 * (定稿帧已确认 / 背面定稿帧已确认), and for anything but a completed, kept anchor generation.
 */
export async function confirmSpriteAnchor(job: Job, generationId: unknown, save: SaveJob): Promise<Job> {
  if (job.mode !== "sprite") throw bad("不是互动精灵任务");
  const generation = typeof generationId === "string" ? job.generations?.find(item => item.id === generationId) : undefined;
  // A record that is not found has no facing to read; it is judged as the front, as before back facings.
  const facing = spriteFacingOf(generation);
  if (facing === "back" && !hasBack(job)) throw bad("这个精灵没有背面朝向");
  if (confirmedId(job, facing)) throw bad(`${named(facing)}定稿帧已确认`, 409);
  if (!generation || spriteFrameOf(generation) !== "anchor" || generation.status !== "completed" || generation.deletedAt || typeof generation.imageAsset !== "string")
    throw bad("只能确认已完成的定稿帧", 409);
  const key = facing === "back" ? "spriteBackAnchor" : "spriteAnchor";
  job[key] = generation.id;
  try { await save(job); }
  catch (error) { delete job[key]; throw error; }
  return job;
}

/** The generations a packed sheet was made from; `back` only for a sprite with a back facing. */
export type SpriteSheetSources = { anchor: string; frames: string[]; back?: { anchor: string; frames: string[] } };

/**
 * Packs the confirmed anchor and each plan frame's latest finished image into one transparent sheet and atlas
 * (bridge/sprite-sheet.ts), with the plan's names, durations and contacts. `sources` names the generations used.
 * A posed plan packs each facing from its latest finished sheet, cut by the cells that generation froze, so every frame's
 * source is that one sheet; a sheet kept without its cells cannot be cut (409 请重画整表).
 * A sprite with a back facing packs both facings or nothing: the back's confirmed anchor and frames go in beside the
 * front's (`sources.back`), and a front-only sheet is never made for it.
 * Which image each frame uses, whether the task has a back facing and whether the sheet is ready is lib/sprite.ts
 * spriteProgress's reading, the one the canvas shows (a deleted image counts as never made); this only resolves the images to files.
 * 400 for another path; 409 without a plan, before each facing's anchor is confirmed, while a frame of either facing has
 * no finished image (还有 N 帧未完成), or when an image cannot be packed; 404 when a chosen image is gone.
 */
export async function packSpriteJob(job: Job, images: Pick<ImageStore, "read">): Promise<{ atlas: SpriteAtlas; sheet: string; sources: SpriteSheetSources }> {
  if (job.mode !== "sprite") throw bad("不是互动精灵任务");
  const plan = planOf(job.result);
  const progress = spriteProgress(job)!;
  const anchor = confirmedAnchor(job);
  const backAnchor = progress.back && confirmedAnchor(job, "back");
  if (!progress.ready) throw bad(`还有 ${progress.missing} 帧未完成`, 409);
  const read = async ({ imageAsset }: { imageAsset?: string }, redo: string) => {
    if (typeof imageAsset !== "string") throw bad(`生成图片已不存在，${redo}`, 404);
    try { return await images.read(imageAsset); }
    catch (error) { if (errorCode(error) === "ENOENT") throw bad(`生成图片已不存在，${redo}`, 404); throw error; }
  };
  const metas = plan.frames.map(({ name, durationMs, contact }) => ({ name, durationMs, contact }));
  /** One facing's images, read from disk, and the generations they came from. */
  const facing = async (confirmed: Anchor, progressed: SpriteFacingProgress): Promise<{ input: SpriteFacingInput; sources: { anchor: string; frames: string[] } }> => {
    const frames = progressed.frames.map(({ completedId }) => job.generations!.find(item => item.id === completedId)!);
    const sources = { anchor: confirmed.id, frames: frames.map(item => item.id) };
    if (progressed.sheet) {
      const [sheet] = frames;
      if (!sheet?.spriteCells) throw bad("整表缺少模板格子，请重画整表", 409);
      return { input: { drawn: await read(sheet, "请重画整表"), cells: sheet.spriteCells, frames: metas }, sources };
    }
    const anchorImage = await read(confirmed, "请重新生成该帧");
    return { input: { anchor: anchorImage, frames: await Promise.all(metas.map(async (meta, index) => ({ ...meta, image: await read(frames[index]!, "请重新生成该帧") }))) }, sources };
  };
  const front = await facing(anchor, progress);
  const back = progress.back && backAnchor ? await facing(backAnchor, progress.back) : undefined;
  try {
    const { sheet, atlas } = await packSpriteSheet({ ...front.input, ...(back ? { back: back.input } : {}) });
    return { atlas, sheet: `data:image/png;base64,${sheet.toString("base64")}`, sources: { ...front.sources, ...(back ? { back: back.sources } : {}) } };
  } catch (error) {
    if ((error as { problem?: unknown }).problem) throw bad(errorMessage(error), 409);
    throw error;
  }
}

/**
 * Per-task frame slots: at most `limit` images of one 互动精灵 task, of either facing, talk to the channel at once, first in, first out.
 * `acquire` resolves to a release that frees the slot once; it rejects with the signal's reason when cancelled while waiting.
 */
export function createSpriteSlots(limit = MAX_SPRITE_FRAME_CALLS) {
  const queues = new Map<string, ReturnType<typeof createGenerationQueue>>();
  const forget = (jobId: string, queue: ReturnType<typeof createGenerationQueue>) => {
    if (queues.get(jobId) === queue && !queue.running && !queue.waiting) queues.delete(jobId);
  };
  return {
    /** Slots an image of this task asked for now would get without waiting. */
    free(jobId: string): number { return queues.get(jobId)?.free("interactive") ?? limit; },
    async acquire(jobId: string, signal?: AbortSignal): Promise<() => void> {
      let queue = queues.get(jobId);
      if (!queue) queues.set(jobId, queue = createGenerationQueue(limit));
      const held = queue;
      try {
        const release = await held.acquire("interactive", signal);
        return () => { release(); forget(jobId, held); };
      } catch (error) { forget(jobId, held); throw error; }
    },
  };
}
export type SpriteSlots = ReturnType<typeof createSpriteSlots>;
