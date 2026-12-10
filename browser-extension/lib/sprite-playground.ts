// Pure playback state machine for the sprite playground: the canvas only draws what this returns.
import { LIMITS, SPRITE_VIEWS, type SpriteView } from "./creation-modes.ts";
import type { SpriteContact } from "./sprite.ts";

export type PlaygroundPhase = "idle" | "move" | "action";
export type PlaygroundFrame = { readonly durationMs: number; readonly contact: SpriteContact };
export type PlaygroundKeys = { left?: boolean; right?: boolean; up?: boolean; down?: boolean; action?: boolean };

export type PlaygroundOptions = {
  view: SpriteView;
  frames: readonly PlaygroundFrame[];
  bounds: { width: number; height: number };
  speed?: number;
  jumpHeight?: number;
};

export type PlaygroundState = {
  readonly view: SpriteView;
  readonly frames: readonly PlaygroundFrame[];
  readonly bounds: { readonly width: number; readonly height: number };
  readonly speed: number;
  readonly jumpHeight: number;
  readonly phase: PlaygroundPhase;
  readonly frame: number;
  /** Time into the current action; meaningful only while phase is "action". */
  readonly elapsedMs: number;
  readonly x: number;
  readonly y: number;
  readonly lift: number;
  readonly facing: 1 | -1;
  readonly paused: boolean;
  readonly fps: number | undefined;
};

const isPositive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

export function createPlayground({ view, frames, bounds, speed = 180, jumpHeight = 120 }: PlaygroundOptions): PlaygroundState {
  const { min, max } = LIMITS.sprite.durationMs;
  if (!Array.isArray(frames) || frames.length === 0) throw new Error("精灵没有可播放的帧");
  const checked = frames.map((frame, index): PlaygroundFrame => {
    const { durationMs, contact } = (frame ?? {}) as Partial<Record<keyof PlaygroundFrame, unknown>>;
    if (typeof durationMs !== "number" || !Number.isInteger(durationMs) || durationMs < min || durationMs > max) throw new Error(`第 ${index + 1} 帧时长无效`);
    if (contact !== "ground" && contact !== "air") throw new Error(`第 ${index + 1} 帧接地状态无效`);
    return { durationMs, contact };
  });
  if (!SPRITE_VIEWS.includes(view)) throw new Error("试玩视角无效");
  if (!isPositive(bounds?.width) || !isPositive(bounds?.height)) throw new Error("试玩画布尺寸须为正数");
  if (!isPositive(speed)) throw new Error("移动速度须为正数");
  if (!isPositive(jumpHeight)) throw new Error("跳跃高度须为正数");
  return {
    view, frames: checked, bounds: { width: bounds.width, height: bounds.height }, speed, jumpHeight,
    phase: "idle", frame: 0, elapsedMs: 0, x: bounds.width / 2, y: bounds.height / 2, lift: 0, facing: 1, paused: false, fps: undefined,
  };
}

const durationOf = (state: PlaygroundState, index: number) => state.fps === undefined ? state.frames[index]?.durationMs ?? 0 : 1000 / state.fps;
const isAir = (state: PlaygroundState, index: number) => state.frames[index]?.contact === "air";
const startOf = (state: PlaygroundState, index: number) => {
  let start = 0;
  for (let i = 0; i < index; i++) start += durationOf(state, i);
  return start;
};
const totalOf = (state: PlaygroundState) => startOf(state, state.frames.length);

// A frame boundary belongs to the next frame.
function frameAt(state: PlaygroundState, elapsedMs: number) {
  let end = 0;
  for (let i = 0; i < state.frames.length; i++) {
    end += durationOf(state, i);
    if (elapsedMs < end) return i;
  }
  return state.frames.length - 1;
}

// Each maximal run of consecutive air frames is one parabolic arc over the run's total duration.
function liftAt(state: PlaygroundState, frame: number, elapsedMs: number) {
  if (!isAir(state, frame)) return 0;
  let first = frame;
  while (isAir(state, first - 1)) first--;
  let last = frame;
  while (isAir(state, last + 1)) last++;
  const start = startOf(state, first);
  const span = startOf(state, last + 1) - start;
  const p = Math.min(Math.max((elapsedMs - start) / span, 0), 1);
  return 4 * state.jumpHeight * p * (1 - p);
}

const atActionTime = (state: PlaygroundState, elapsedMs: number): PlaygroundState => {
  const frame = frameAt(state, elapsedMs);
  return { ...state, phase: "action", elapsedMs, frame, lift: liftAt(state, frame, elapsedMs) };
};
const atRest = (state: PlaygroundState, moving: boolean): PlaygroundState =>
  ({ ...state, phase: moving ? "move" : "idle", elapsedMs: 0, frame: 0, lift: 0 });

const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);

export function stepPlayground(state: PlaygroundState, keys: PlaygroundKeys, dtMs: number): PlaygroundState {
  if (!Number.isFinite(dtMs) || dtMs < 0) throw new Error("试玩步长须为非负数");
  if (state.paused) return state;
  const horizontal = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
  const vertical = state.view === "platformer" ? 0 : (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
  const moving = Boolean(keys.left || keys.right || (state.view !== "platformer" && (keys.up || keys.down)));
  const length = Math.hypot(horizontal, vertical);
  const distance = length === 0 ? 0 : state.speed * dtMs / 1000 / length;
  const moved: PlaygroundState = {
    ...state,
    x: clamp(state.x + horizontal * distance, state.bounds.width),
    y: clamp(state.y + vertical * distance, state.bounds.height),
    facing: horizontal === 0 ? state.facing : horizontal > 0 ? 1 : -1,
  };
  // The press is taken as happening now, so a new action starts at 0 ms whatever dt is.
  if (state.phase !== "action") return keys.action ? atActionTime(moved, 0) : atRest(moved, moving);
  const elapsedMs = state.elapsedMs + dtMs;
  return elapsedMs >= totalOf(state) ? atRest(moved, moving) : atActionTime(moved, elapsedMs);
}

export function setFps(state: PlaygroundState, fps: number | undefined): PlaygroundState {
  if (fps !== undefined && (typeof fps !== "number" || !Number.isFinite(fps) || fps < 1 || fps > 60)) throw new Error("帧率须为 1–60");
  const next = { ...state, fps };
  if (state.phase !== "action") return next;
  // Keep the same point within the current frame so the action does not jump.
  const progress = (state.elapsedMs - startOf(state, state.frame)) / durationOf(state, state.frame);
  return atActionTime(next, startOf(next, state.frame) + progress * durationOf(next, state.frame));
}

export function setPaused(state: PlaygroundState, paused: boolean): PlaygroundState {
  if (paused) return { ...state, paused: true };
  const resumed = { ...state, paused: false };
  return state.phase === "action" ? resumed : atRest(resumed, false);
}

export function stepFrame(state: PlaygroundState, direction: 1 | -1): PlaygroundState {
  if (direction !== 1 && direction !== -1) throw new Error("逐帧方向须为 1 或 -1");
  const count = state.frames.length;
  const frame = (state.frame + direction + count) % count;
  // Park at the frame's midpoint so the lift shows that frame's height.
  return atActionTime({ ...state, paused: true }, startOf(state, frame) + durationOf(state, frame) / 2);
}

/** One sheet cell as the playground draws it: its size and its pivot as fractions of that size. */
export type PlaygroundCell = { readonly w: number; readonly h: number; readonly pivot: { readonly x: number; readonly y: number } };
/** Where to draw the current frame's pivot on the stage, lift included, and the one scale the whole sheet is drawn at. */
export type PlaygroundPlacement = { x: number; y: number; scale: number };

/** How much of the largest fit the character takes, leaving the stage room to walk. */
const PLAYGROUND_FILL = 0.85;
/** The platformer's ground sits this share of the stage height above the bottom edge, when the frame leaves room. */
const PLAYGROUND_FLOOR = 0.06;

/**
 * Places the current frame so the whole of every frame stays on the stage, for either facing and at every jump height.
 * One scale serves the whole sheet: it fits the widest reach either side of the pivots, the tallest reach above and below
 * them, and the jump height above whenever a frame is in the air. Pixel art keeps whole-pixel scaling when it fits at 1×
 * or more. The playground's x and y are mapped into the range where the frame stays inside; the platformer stands on a
 * ground near the bottom.
 */
export function playgroundPlacement(state: PlaygroundState, cells: readonly PlaygroundCell[], { pixelArt }: { pixelArt: boolean }): PlaygroundPlacement {
  if (cells.length !== state.frames.length) throw new Error(`精灵图集有 ${cells.length} 帧，试玩需要 ${state.frames.length} 帧`);
  cells.forEach(({ w, h, pivot }: Partial<PlaygroundCell>, index) => {
    if (!isPositive(w) || !isPositive(h) || !Number.isFinite(pivot?.x) || !Number.isFinite(pivot?.y)) throw new Error(`第 ${index + 1} 帧尺寸或锚点无效`);
  });
  const { width, height } = state.bounds;
  // Reach from the pivot in sheet pixels; sideways it covers either facing.
  const side = Math.max(...cells.map(({ w, pivot }) => Math.max(pivot.x, 1 - pivot.x) * w));
  const above = Math.max(0, ...cells.map(({ h, pivot }) => pivot.y * h));
  const below = Math.max(0, ...cells.map(({ h, pivot }) => (1 - pivot.y) * h));
  const reserve = state.frames.some(frame => frame.contact === "air") ? state.jumpHeight : 0;
  const fit = Math.min(width / (2 * side), (height - reserve) / (above + below));
  if (!(fit > 0)) throw new Error("试玩画布放不下精灵帧");
  const scale = pixelArt && fit >= 1 ? Math.max(1, Math.floor(fit * PLAYGROUND_FILL)) : fit * PLAYGROUND_FILL;
  const left = side * scale, right = width - side * scale;
  const top = reserve + above * scale, bottom = height - below * scale;
  const x = left + state.x / width * (right - left);
  const ground = state.view === "platformer" ? Math.max(top, bottom - height * PLAYGROUND_FLOOR) : top + state.y / height * (bottom - top);
  return { x, y: ground - state.lift, scale };
}
