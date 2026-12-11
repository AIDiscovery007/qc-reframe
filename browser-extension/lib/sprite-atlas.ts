// The sprite sheet's atlas: TexturePacker JSON-Hash, as PixiJS reads it, with one animation, or with a front animation
// and the same frames drawn from behind as `<animation>-back`.
// Shared by the bridge (which writes it) and the extension (which plays it), so it uses no Node APIs.
import { LIMITS } from "./creation-modes.ts";
import type { SpriteContact } from "./sprite.ts";

export type SpriteRect = { x: number; y: number; w: number; h: number };
export type SpriteSize = { w: number; h: number };
export type SpritePivot = { x: number; y: number };

export type SpriteAtlasFrame = {
  frame: SpriteRect;
  rotated: false;
  trimmed: false;
  spriteSourceSize: SpriteRect;
  sourceSize: SpriteSize;
  pivot: SpritePivot;
  duration: number;
  contact: SpriteContact;
};

export type SpriteAtlas = {
  frames: Record<string, SpriteAtlasFrame>;
  animations: Record<string, string[]>;
  meta: { app: "QC-Reframe"; version: "1"; image: string; format: "RGBA8888"; size: SpriteSize; scale: "1" };
};

export type SpriteAtlasPlaybackFrame = { name: string; frame: SpriteRect; durationMs: number; contact: SpriteContact; pivot: SpritePivot };

export type SpriteAtlasPlayback = {
  animation: string;
  size: SpriteSize;
  frames: SpriteAtlasPlaybackFrame[];
  /** The back facing's frames in the same play order, present only when the atlas has one. */
  back?: SpriteAtlasPlaybackFrame[];
};

const BACK_SUFFIX = "-back";

function invalid(detail: string): never {
  throw new Error(`精灵 atlas 无效：${detail}`);
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) invalid(`${label}不是对象`);
  return value as Record<string, unknown>;
}

function own(value: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
}

const count = (value: unknown, min: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= min;

function readSize(value: unknown, label: string): SpriteSize {
  const size = record(value, label);
  const w = own(size, "w"), h = own(size, "h");
  if (!count(w, 1) || !count(h, 1)) invalid(`${label}须为正整数`);
  return { w, h };
}

/** Checks an atlas, as written by the bridge or read back from an export, and returns its frames in play order. */
export function readSpriteAtlas(value: unknown): SpriteAtlasPlayback {
  const atlas = record(value, "atlas ");
  const meta = record(own(atlas, "meta"), "meta ");
  const size = readSize(own(meta, "size"), "meta.size ");
  const frames = record(own(atlas, "frames"), "frames ");
  const animations = record(own(atlas, "animations"), "animations ");

  // One animation, or one animation and its back facing.
  const names = Object.keys(animations);
  const [first, second] = names;
  let animation: string, backAnimation: string | undefined;
  if (names.length === 1 && first !== undefined) animation = first;
  else if (names.length === 2 && first !== undefined && second !== undefined) {
    if (second === first + BACK_SUFFIX) [animation, backAnimation] = [first, second];
    else if (first === second + BACK_SUFFIX) [animation, backAnimation] = [second, first];
    else invalid(`两个动画须是同一个动作和它的「${BACK_SUFFIX}」`);
  } else invalid(`须恰好有一个动画，或一个动画和它的「${BACK_SUFFIX}」`);
  const orderOf = (name: string): unknown[] => {
    const order = own(animations, name);
    if (!Array.isArray(order) || order.length === 0) invalid(`动画「${name}」没有帧`);
    return order;
  };
  const frontOrder = orderOf(animation), backOrder = backAnimation === undefined ? undefined : orderOf(backAnimation);

  const checked = new Map<string, SpriteAtlasPlaybackFrame>();
  for (const name of Object.keys(frames)) {
    const entry = record(own(frames, name), `帧「${name}」`);
    const rect = record(own(entry, "frame"), `帧「${name}」的 frame `);
    const x = own(rect, "x"), y = own(rect, "y"), w = own(rect, "w"), h = own(rect, "h");
    if (!count(x, 0) || !count(y, 0) || !count(w, 1) || !count(h, 1)) invalid(`帧「${name}」的 frame 须为非负整数`);
    if (x + w > size.w || y + h > size.h) invalid(`帧「${name}」超出精灵表`);
    const duration = own(entry, "duration");
    const { min, max } = LIMITS.sprite.durationMs;
    if (!count(duration, min) || duration > max) invalid(`帧「${name}」的时长须为 ${min}–${max} 毫秒整数`);
    const contact = own(entry, "contact");
    if (contact !== "ground" && contact !== "air") invalid(`帧「${name}」的 contact 须为 ground 或 air`);
    const pivot = record(own(entry, "pivot"), `帧「${name}」的 pivot `);
    const px = own(pivot, "x"), py = own(pivot, "y");
    if (typeof px !== "number" || typeof py !== "number" || !(px >= 0 && px <= 1) || !(py >= 0 && py <= 1)) invalid(`帧「${name}」的 pivot 须在 0–1 之间`);
    checked.set(name, { name, frame: { x, y, w, h }, durationMs: duration, contact, pivot: { x: px, y: py } });
  }

  const play = (name: string, order: unknown[]): SpriteAtlasPlaybackFrame[] => order.map((key) => {
    const frame = typeof key === "string" ? checked.get(key) : undefined;
    if (!frame) invalid(`动画「${name}」引用了不存在的帧「${String(key)}」`);
    return { ...frame, frame: { ...frame.frame }, pivot: { ...frame.pivot } };
  });
  const front = play(animation, frontOrder);
  if (backAnimation === undefined || backOrder === undefined) return { animation, size, frames: front };

  // The back is the same frames drawn from behind: the two cycles stay in step frame for frame.
  const back = play(backAnimation, backOrder);
  if (back.length !== front.length) invalid(`动画「${backAnimation}」须与「${animation}」帧数相同`);
  for (const [index, frame] of front.entries()) {
    const other = back[index]!;
    if (other.durationMs !== frame.durationMs) invalid(`背面帧「${other.name}」的时长须与正面帧「${frame.name}」相同`);
    if (other.contact !== frame.contact) invalid(`背面帧「${other.name}」的 contact 须与正面帧「${frame.name}」相同`);
  }
  return { animation, size, frames: front, back };
}

/**
 * The atlas as exported beside its sheet: checked like any atlas, copied, and pointing at the sheet's exported file name,
 * so a game engine that loads the atlas finds the sheet next to it.
 */
export function atlasForSheet(value: unknown, image: string): SpriteAtlas {
  readSpriteAtlas(value);
  if (typeof image !== "string" || !image.trim() || /[\\/]/.test(image)) invalid("精灵表文件名无效");
  const atlas = structuredClone(value) as SpriteAtlas;
  return { ...atlas, meta: { ...atlas.meta, image } };
}
