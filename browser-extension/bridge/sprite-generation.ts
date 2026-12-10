// 互动精灵生成 Sprite Generation（docs/plans/sprite.md）：先生成定稿帧，用户确认后各帧以它为图 1 并行生成，最后打包精灵表。
// 计划只读任务冻结的 `result.sprite`；没有计划的任务明确失败，不退回通用提示词。生成受理（generation-admission.ts）、
// 执行（server.ts launchGeneration）与路由（routes/jobs.ts）只调用这里。
import { MODE_LABELS } from "../lib/creation-modes.ts";
import { admitSpriteFrameRequest, spriteFrameOf, spriteProgress, spritePrompt, type SpriteFrame, type SpritePlan } from "../lib/sprite.ts";
import { createGenerationQueue } from "./generation-queue.ts";
import { packSpriteSheet } from "./sprite-sheet.ts";
import { bad } from "./http.ts";
import { errorCode, errorMessage } from "./errors.ts";
import type { Fields } from "../lib/creation-modes.ts";
import type { ImageStore } from "./images.ts";
import type { SaveJob } from "./task-records.ts";
import type { Generation, Job, Mode, PromptLanguage, ReverseResult } from "./types.ts";
import type { SpriteAtlas } from "../lib/sprite-atlas.ts";

/** How many frames of one 互动精灵 task reach the channel at once, on top of the service-wide generation queue. */
export const MAX_SPRITE_FRAME_CALLS = 4;
/** What one sprite generation request asks for: the anchor, every frame of the plan, or one frame by its 0-based index. */
export type SpriteRequest = "anchor" | "all" | number;
/** One image a sprite generation launches, with the prompt it is drawn from. */
export type SpriteImage = { spriteFrame: SpriteFrame; prompt: string; negativePrompt: string };

// A sprite image is drawn at the plan's own framing, one per frame, from the photo alone (and the anchor for a frame).
const REFUSED: [key: string, label: string][] = [["count", "张数"], ["aspectRatio", "画面比例"], ["imageSize", "像素尺寸"], ["edit", "原图编辑"], ["subjectImage", "主体图"], ["subjects", "主体图"]];

/**
 * The frame a generation request names, checked against the task's path before anything is read or reserved.
 * Other paths: undefined, and a request naming a frame is refused (`${label}不接受精灵帧`).
 * 互动精灵: refuses a count, an aspect ratio, a pixel size, an edit or subject images; the automatic generation after a reverse is the
 * anchor; a manual one names its frame as lib/sprite.ts admitSpriteFrameRequest admits it ("anchor", "all" or an index;
 * whether the index is in the plan is checked later).
 * Throws `Error` with `status: 400`.
 */
export function admitSpriteRequest(mode: Mode, body: Fields, automatic = false): SpriteRequest | undefined {
  if (mode !== "sprite") {
    if (body.spriteFrame !== undefined) throw bad(`${MODE_LABELS[mode]}不接受精灵帧`);
    return undefined;
  }
  for (const [key, label] of REFUSED) if (body[key] !== undefined) throw bad(`互动精灵不接受${label}`);
  if (automatic) {
    if (body.spriteFrame !== undefined) throw bad("逆向后自动生图只生成定稿帧");
    return "anchor";
  }
  if (body.spriteFrame === undefined) throw bad("互动精灵需要指定生成的帧");
  return admitSpriteFrameRequest(body.spriteFrame);
}

function planOf(result: ReverseResult | undefined): SpritePlan {
  if (!result?.sprite) throw bad("缺少精灵计划，请重新逆向", 409);
  return result.sprite;
}

/** The confirmed anchor's generation; 409 before one is confirmed. */
function confirmedAnchor(job: Job): Generation & { imageAsset: string } {
  if (!job.spriteAnchor) throw bad("请先确认定稿帧", 409);
  const anchor = job.generations?.find(item => item.id === job.spriteAnchor);
  if (!anchor || typeof anchor.imageAsset !== "string") throw bad("已确认的定稿帧图片已不存在", 409);
  return anchor as Generation & { imageAsset: string };
}

/**
 * The images one sprite request launches, with their prompts from the frozen plan (`promptResult.sprite`), and the
 * confirmed anchor a frame is drawn from. Refuses (409) without a plan, a second anchor once one is confirmed, frames
 * before the anchor is confirmed, and a frame (or the whole set) while that frame (or any frame) is still drawing;
 * an index outside the plan is 400 精灵帧序号无效. `running` says whether a generation is still drawing.
 */
export function planSpriteImages(job: Job, request: SpriteRequest, { language, promptResult = job.result, running }: {
  language: PromptLanguage; promptResult?: ReverseResult; running: (generation: Generation) => boolean;
}): { images: SpriteImage[]; anchor?: Generation & { imageAsset: string } } {
  const plan = planOf(promptResult);
  if (typeof request === "number" && request >= plan.frames.length) throw bad("精灵帧序号无效");
  const drawing = (job.generations ?? []).filter(running).map(spriteFrameOf);
  const image = (spriteFrame: SpriteFrame): SpriteImage => ({ spriteFrame, ...spritePrompt(plan, spriteFrame, language) });
  if (request === "anchor") {
    if (job.spriteAnchor) throw bad("定稿帧已确认", 409);
    if (drawing.includes("anchor")) throw bad("定稿帧正在生成", 409);
    return { images: [image("anchor")] };
  }
  const anchor = confirmedAnchor(job);
  if (request === "all") {
    if (drawing.some(frame => typeof frame === "number")) throw bad("还有帧正在生成", 409);
    return { anchor, images: plan.frames.map((_, index) => image(index)) };
  }
  if (drawing.includes(request)) throw bad(`第 ${request + 1} 帧正在生成`, 409);
  return { anchor, images: [image(request)] };
}

/**
 * Freezes a finished anchor as the one every frame starts from (`job.spriteAnchor`, saved with the job).
 * 400 for another path; 409 once one is confirmed, and for anything but a completed, kept anchor generation.
 */
export async function confirmSpriteAnchor(job: Job, generationId: unknown, save: SaveJob): Promise<Job> {
  if (job.mode !== "sprite") throw bad("不是互动精灵任务");
  if (job.spriteAnchor) throw bad("定稿帧已确认", 409);
  const generation = typeof generationId === "string" ? job.generations?.find(item => item.id === generationId) : undefined;
  if (!generation || spriteFrameOf(generation) !== "anchor" || generation.status !== "completed" || generation.deletedAt || typeof generation.imageAsset !== "string")
    throw bad("只能确认已完成的定稿帧", 409);
  job.spriteAnchor = generation.id;
  try { await save(job); }
  catch (error) { delete job.spriteAnchor; throw error; }
  return job;
}

/**
 * Packs the confirmed anchor and each plan frame's latest finished image into one transparent sheet and atlas
 * (bridge/sprite-sheet.ts), with the plan's names, durations and contacts. `sources` names the generations used.
 * Which image each frame uses, and whether the sheet is ready, is lib/sprite.ts spriteProgress's reading, the one the
 * canvas shows (a deleted image counts as never made); this only resolves the images to files.
 * 400 for another path; 409 without a plan, before the anchor is confirmed, while a frame has no finished image
 * (还有 N 帧未完成), or when an image cannot be packed; 404 when a chosen image is gone.
 */
export async function packSpriteJob(job: Job, images: Pick<ImageStore, "read">): Promise<{ atlas: SpriteAtlas; sheet: string; sources: { anchor: string; frames: string[] } }> {
  if (job.mode !== "sprite") throw bad("不是互动精灵任务");
  const plan = planOf(job.result);
  const anchor = confirmedAnchor(job);
  const progress = spriteProgress(job)!;
  if (!progress.ready) throw bad(`还有 ${progress.missing} 帧未完成`, 409);
  const frames = progress.frames.map(({ completedId }) => job.generations!.find(item => item.id === completedId)!);
  const read = async ({ imageAsset }: { imageAsset?: string }) => {
    if (typeof imageAsset !== "string") throw bad("生成图片已不存在，请重新生成该帧", 404);
    try { return await images.read(imageAsset); }
    catch (error) { if (errorCode(error) === "ENOENT") throw bad("生成图片已不存在，请重新生成该帧", 404); throw error; }
  };
  const anchorImage = await read(anchor);
  const inputs = await Promise.all(plan.frames.map(async ({ name, durationMs, contact }, index) => ({ name, durationMs, contact, image: await read(frames[index]!) })));
  try {
    const { sheet, atlas } = await packSpriteSheet({ anchor: anchorImage, frames: inputs });
    return { atlas, sheet: `data:image/png;base64,${sheet.toString("base64")}`, sources: { anchor: anchor.id, frames: frames.map(item => item.id) } };
  } catch (error) {
    if ((error as { problem?: unknown }).problem) throw bad(errorMessage(error), 409);
    throw error;
  }
}

/**
 * Per-task frame slots: at most `limit` images of one 互动精灵 task talk to the channel at once, first in, first out.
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
