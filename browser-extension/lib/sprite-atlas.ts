// The sprite sheet's atlas: TexturePacker JSON-Hash with one animation, as PixiJS reads it.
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

export type SpriteAtlasPlayback = {
  animation: string;
  size: SpriteSize;
  frames: { name: string; frame: SpriteRect; durationMs: number; contact: SpriteContact; pivot: SpritePivot }[];
};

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

  const names = Object.keys(animations);
  if (names.length !== 1) invalid("须恰好有一个动画");
  const [animation] = names as [string];
  const order = own(animations, animation);
  if (!Array.isArray(order) || order.length === 0) invalid(`动画「${animation}」没有帧`);

  const checked = new Map<string, SpriteAtlasPlayback["frames"][number]>();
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

  return {
    animation,
    size,
    frames: order.map((name: unknown) => {
      const frame = typeof name === "string" ? checked.get(name) : undefined;
      if (!frame) invalid(`动画「${animation}」引用了不存在的帧「${String(name)}」`);
      return { ...frame, frame: { ...frame.frame }, pivot: { ...frame.pivot } };
    }),
  };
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
