import sharp from "sharp";
import { LIMITS } from "../lib/creation-modes.ts";
import type { SpriteContact } from "../lib/sprite.ts";
import type { SpriteAtlas, SpriteAtlasFrame } from "../lib/sprite-atlas.ts";

// Packs generated sprite frames into one sheet. The channels return native alpha: nothing here cuts out,
// thresholds or rewrites alpha. Content is judged by alpha >= 128; the crop box by alpha > 0.

export type SpriteFrameProblem = "unreadable" | "opaque" | "empty" | "edge" | "extra";
export type SpriteBounds = { x: number; y: number; width: number; height: number };
export type SpriteFrameInput = { name: string; image: Buffer; durationMs: number; contact: SpriteContact };
/** The back facing: its own anchor and the same frames as the front, drawn from behind. */
export type SpriteBackInput = { anchor: Buffer; frames: SpriteFrameInput[] };

const solid = 128;
const problems: Record<SpriteFrameProblem, string> = {
  unreadable: "无法读取生成的帧，可单帧重试",
  opaque: "通道未返回透明图，可单帧重试",
  empty: "画面里没有角色，可单帧重试",
  edge: "角色被裁切，可单帧重试",
  extra: "出现多余物体，可单帧重试",
};

type Raw = { data: Buffer; width: number; height: number };
type Admitted = Raw & { bounds: SpriteBounds };

function frameError(problem: SpriteFrameProblem, message = problems[problem]) {
  return Object.assign(new Error(message), { problem });
}

async function decode(image: Buffer): Promise<{ raw: Raw; hasAlpha: boolean }> {
  try {
    const { hasAlpha } = await sharp(image, { failOn: "error" }).metadata();
    // Normalise grey, palette and 16-bit images to 8-bit RGBA; alpha values are carried over, not judged.
    const { data, info } = await sharp(image, { failOn: "error" }).ensureAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
    if (info.channels !== 4) throw new Error("unexpected channels");
    return { raw: { data, width: info.width, height: info.height }, hasAlpha: hasAlpha === true };
  } catch {
    throw frameError("unreadable");
  }
}

/** Areas of the 8-connected components of solid pixels. */
function componentAreas(raw: Raw): number[] {
  const { data, width, height } = raw;
  const seen = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  const areas: number[] = [];
  for (let start = 0; start < width * height; start++) {
    if (seen[start] || data[start * 4 + 3]! < solid) continue;
    let top = 0, area = 0;
    stack[top++] = start;
    seen[start] = 1;
    while (top > 0) {
      const at = stack[--top]!;
      area++;
      const x = at % width, y = (at - x) / width;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const next = ny * width + nx;
          if (seen[next] || data[next * 4 + 3]! < solid) continue;
          seen[next] = 1;
          stack[top++] = next;
        }
      }
    }
    areas.push(area);
  }
  return areas;
}

async function admit(image: Buffer): Promise<Admitted> {
  const { raw, hasAlpha } = await decode(image);
  const { data, width, height } = raw;
  if (!hasAlpha) throw frameError("opaque");
  let clear = 0, solidCount = 0, edge = false;
  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const alpha = data[(y * width + x) * 4 + 3]!;
    if (alpha < solid) clear++;
    else {
      solidCount++;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) edge = true;
    }
    if (alpha > 0) {
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (clear < width * height * 0.05) throw frameError("opaque");
  if (solidCount === 0) throw frameError("empty");
  if (edge) throw frameError("edge");
  const areas = componentAreas(raw);
  const largest = areas.reduce((max, area) => Math.max(max, area), 0);
  let largestSeen = false;
  for (const area of areas) {
    if (area === largest && !largestSeen) { largestSeen = true; continue; }
    if (area >= largest * 0.25) throw frameError("extra");
  }
  return { ...raw, bounds: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 } };
}

/** Checks a generated frame without changing it; throws an Error with `problem` when the frame cannot be used. */
export async function admitSpriteFrame(image: Buffer): Promise<{ width: number; height: number; bounds: SpriteBounds }> {
  const { width, height, bounds } = await admit(image);
  return { width, height, bounds };
}

/** Crops to the alpha > 0 box and scales; at a scale of exactly 1 the pixels are copied untouched. */
async function cropAndScale(frame: Admitted, scale: number): Promise<Raw> {
  const { bounds } = frame;
  let pipeline = sharp(frame.data, { raw: { width: frame.width, height: frame.height, channels: 4 } })
    .extract({ left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height });
  if (scale !== 1)
    pipeline = pipeline.resize(Math.max(1, Math.round(bounds.width * scale)), Math.max(1, Math.round(bounds.height * scale)), { fit: "fill" });
  const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Centroid (pixel centres) and lowest row of the solid pixels, or undefined when scaling left none. */
function measure({ data, width, height }: Raw) {
  let area = 0, sumX = 0, sumY = 0, lowest = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3]! < solid) continue;
    area++; sumX += x + 0.5; sumY += y + 0.5; lowest = y;
  }
  return area === 0 ? undefined : { cx: sumX / area, cy: sumY / area, lowest };
}

function requestError(message: string) {
  return new Error(message);
}

function checkRequest(frames: SpriteFrameInput[], anchorHeight: number, padding: number, animation: string) {
  if (!Array.isArray(frames) || frames.length === 0) throw requestError("精灵帧不能为空");
  if (!Number.isInteger(anchorHeight) || anchorHeight < 16 || anchorHeight > 1024) throw requestError("目标高度须为 16–1024 像素");
  if (!Number.isInteger(padding) || padding < 0 || padding > 64) throw requestError("单元格留白须为 0–64 像素");
  if (typeof animation !== "string" || animation.length === 0) throw requestError("动画名不能为空");
  const names = new Set<string>();
  for (const [index, frame] of frames.entries()) {
    const label = `第 ${index + 1} 帧`;
    if (typeof frame.name !== "string" || frame.name.length === 0) throw requestError(`${label}缺少名称`);
    if (names.has(frame.name)) throw requestError(`${label}名称「${frame.name}」重复`);
    names.add(frame.name);
    const { min, max } = LIMITS.sprite.durationMs;
    if (!Number.isInteger(frame.durationMs) || frame.durationMs < min || frame.durationMs > max) throw requestError(`${label}「${frame.name}」时长须为 ${min}–${max} 毫秒`);
    if (frame.contact !== "ground" && frame.contact !== "air") throw requestError(`${label}「${frame.name}」contact 须为 ground 或 air`);
  }
}

/** The atlas key of a back frame. Planned frame names never contain `/`; checkBack still refuses a collision. */
const backKey = (name: string) => `back/${name}`;

/** The back facing is the same frames drawn from behind: frame for frame the same name, duration and contact. */
function checkBack(frames: SpriteFrameInput[], back: SpriteBackInput) {
  const mismatch = requestError("背面帧须与正面帧一一对应");
  if (typeof back !== "object" || back === null || !Array.isArray(back.frames) || back.frames.length !== frames.length) throw mismatch;
  const names = new Set(frames.map((frame) => frame.name));
  for (const [index, frame] of frames.entries()) {
    const other = back.frames[index];
    if (!other || other.name !== frame.name || other.durationMs !== frame.durationMs || other.contact !== frame.contact) throw mismatch;
    // Frame names are unique across the whole atlas, the back facing's keys included.
    if (names.has(backKey(frame.name))) throw requestError(`第 ${index + 1} 帧的背面名称「${backKey(frame.name)}」与正面帧重复`);
  }
}

async function admitAs(image: Buffer, frame: string, prefix: string): Promise<Admitted> {
  try {
    return await admit(image);
  } catch (error) {
    const problem = (error as { problem?: SpriteFrameProblem }).problem ?? "unreadable";
    throw Object.assign(new Error(`${prefix}：${(error as Error).message}`), { problem, frame });
  }
}

type Placed = { raw: Raw; left: number; top: number };

/**
 * Admits one facing's anchor and frames and places every frame relative to the pivot at (0, 0), at integer offsets.
 * The facing's own anchor fixes its scale and the height its air frames hold their centroid at. `label` prefixes the
 * messages and `keyOf` names the image on the error, so a failure says which facing's image to retry.
 */
async function placeFacing(anchor: Buffer, frames: SpriteFrameInput[], anchorHeight: number, label: string, keyOf: (name: string) => string): Promise<Placed[]> {
  const anchorFrame = await admitAs(anchor, keyOf("anchor"), `${label}定稿帧`);
  const admitted: Admitted[] = [];
  for (const [index, frame] of frames.entries()) admitted.push(await admitAs(frame.image, keyOf(frame.name), `${label}第 ${index + 1} 帧「${frame.name}」`));

  const base = anchorHeight / anchorFrame.bounds.height;
  const scaleOf = (frame: Admitted) => base * anchorFrame.height / frame.height;
  const standing = measure(await cropAndScale(anchorFrame, base));
  if (!standing) throw Object.assign(new Error(`${label}定稿帧：${problems.empty}`), { problem: "empty" as const, frame: keyOf("anchor") });
  const centroidHeight = standing.lowest + 1 - standing.cy;

  const placed: Placed[] = [];
  for (const [index, frame] of admitted.entries()) {
    const { name, contact } = frames[index]!;
    const raw = await cropAndScale(frame, scaleOf(frame));
    const measured = measure(raw);
    if (!measured) throw Object.assign(new Error(`${label}第 ${index + 1} 帧「${name}」：${problems.empty}`), { problem: "empty" as const, frame: keyOf(name) });
    const left = Math.round(-measured.cx);
    const top = contact === "ground" ? -(measured.lowest + 1) : Math.round(-centroidHeight - measured.cy);
    placed.push({ raw, left, top });
  }
  return placed;
}

/**
 * Packs frames into one RGBA sheet and a JSON-Hash atlas. All frames share one scale (fixed by the anchor's
 * height, normalised by canvas height) and one pivot: centroid on the cell's centre line, ground frames' feet on
 * the baseline, air frames' centroid where the standing anchor's is.
 *
 * With a back facing, each facing is scaled and lifted by its own anchor, so both stand as tall; the cell and pivot
 * are the union of both and shared by the whole sheet. The front takes the first rows and the back the rows after
 * them, as `back/<name>` under the animation `<animation>-back`. A back image that cannot be used fails the sheet.
 */
export async function packSpriteSheet({ anchor, frames, back, anchorHeight = 192, padding = 2, animation = "action" }: {
  anchor: Buffer;
  frames: SpriteFrameInput[];
  back?: SpriteBackInput;
  anchorHeight?: number;
  padding?: number;
  animation?: string;
}): Promise<{ sheet: Buffer; atlas: SpriteAtlas }> {
  checkRequest(frames, anchorHeight, padding, animation);
  if (back !== undefined) checkBack(frames, back);
  const front = await placeFacing(anchor, frames, anchorHeight, "", (name) => name);
  const behind = back === undefined ? [] : await placeFacing(back.anchor, back.frames, anchorHeight, "背面", backKey);

  let half = 0, minTop = 0, maxBottom = 0;
  for (const { raw, left, top } of [...front, ...behind]) {
    half = Math.max(half, -left, left + raw.width);
    minTop = Math.min(minTop, top);
    maxBottom = Math.max(maxBottom, top + raw.height);
  }
  const pivotX = half + padding, baseline = -minTop + padding;
  const cellWidth = pivotX * 2, cellHeight = maxBottom - minTop + padding * 2;
  // Each facing is laid out as it would be alone; the back starts on the row after the front's last.
  const columns = frames.length <= 4 ? frames.length : Math.ceil(frames.length / 2);
  const facingRows = Math.ceil(frames.length / columns);
  const rows = back === undefined ? facingRows : facingRows * 2;
  const sheetWidth = cellWidth * columns, sheetHeight = cellHeight * rows;

  const pixels = Buffer.alloc(sheetWidth * sheetHeight * 4);
  const entries: [string, SpriteAtlasFrame][] = [];
  const pivot = { x: 0.5, y: baseline / cellHeight };
  const draw = (placed: Placed[], firstRow: number, keyOf: (name: string) => string) => {
    for (const [index, { raw, left, top }] of placed.entries()) {
      const cellX = (index % columns) * cellWidth, cellY = (firstRow + Math.floor(index / columns)) * cellHeight;
      const x0 = cellX + pivotX + left, y0 = cellY + baseline + top;
      for (let y = 0; y < raw.height; y++)
        raw.data.copy(pixels, ((y0 + y) * sheetWidth + x0) * 4, y * raw.width * 4, (y + 1) * raw.width * 4);
      const { name, durationMs, contact } = frames[index]!;
      entries.push([keyOf(name), {
        frame: { x: cellX, y: cellY, w: cellWidth, h: cellHeight },
        rotated: false,
        trimmed: false,
        spriteSourceSize: { x: 0, y: 0, w: cellWidth, h: cellHeight },
        sourceSize: { w: cellWidth, h: cellHeight },
        pivot: { ...pivot },
        duration: durationMs,
        contact,
      }]);
    }
  };
  draw(front, 0, (name) => name);
  if (back !== undefined) draw(behind, facingRows, backKey);

  const sheet = await sharp(pixels, { raw: { width: sheetWidth, height: sheetHeight, channels: 4 } }).png().toBuffer();
  const order = frames.map((frame) => frame.name);
  const animations: [string, string[]][] = [[animation, order]];
  if (back !== undefined) animations.push([`${animation}-back`, order.map(backKey)]);
  const atlas: SpriteAtlas = {
    frames: Object.fromEntries(entries),
    animations: Object.fromEntries(animations),
    meta: { app: "QC-Reframe", version: "1", image: "sheet.png", format: "RGBA8888", size: { w: sheetWidth, h: sheetHeight }, scale: "1" },
  };
  return { sheet, atlas };
}
