import sharp from "sharp";
import { LIMITS } from "../lib/creation-modes.ts";
import type { SpriteContact } from "../lib/sprite.ts";
import type { SpriteAtlas, SpriteAtlasFrame } from "../lib/sprite-atlas.ts";
import type { SpriteCells } from "../lib/sprite-template.ts";

// Packs generated sprite frames into one sheet. The channels return native alpha: nothing here cuts out,
// thresholds or rewrites alpha. Content is judged by alpha >= 128; the crop box by alpha > 0.

export type SpriteFrameProblem = "unreadable" | "opaque" | "empty" | "edge" | "extra";
export type SpriteBounds = { x: number; y: number; width: number; height: number };
export type SpriteFrameMeta = { name: string; durationMs: number; contact: SpriteContact };
export type SpriteFrameInput = SpriteFrameMeta & { image: Buffer };
/** A facing drawn frame by frame: its anchor fixes the scale and every frame is placed by its own silhouette. */
export type SpriteFramesInput = { anchor: Buffer; frames: SpriteFrameInput[] };
/** A facing drawn as one image over a pose template: the template's cells say where each frame is and where it stands. */
export type SpriteDrawnInput = { drawn: Buffer; cells: SpriteCells; frames: SpriteFrameMeta[] };
export type SpriteFacingInput = SpriteFramesInput | SpriteDrawnInput;
/** The back facing: the same frames as the front, drawn from behind. */
export type SpriteBackInput = SpriteFacingInput;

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

/** A connected piece of ink: its pixels, how many of them are solid, and the box and centroid sums of all of them. */
type Part = { area: number; solid: number; sumX: number; sumY: number; left: number; right: number; top: number; bottom: number };

/** The 8-connected components of pixels with alpha >= `floor`; `labels` holds each pixel's index into `parts` plus one, 0 where there is none. */
function components(raw: Raw, floor: number): { labels: Int32Array; parts: Part[] } {
  const { data, width, height } = raw;
  const labels = new Int32Array(width * height);
  const stack = new Int32Array(width * height);
  const parts: Part[] = [];
  for (let start = 0; start < width * height; start++) {
    if (labels[start] || data[start * 4 + 3]! < floor) continue;
    const part: Part = { area: 0, solid: 0, sumX: 0, sumY: 0, left: width, right: -1, top: height, bottom: -1 };
    const label = parts.push(part);
    let top = 0;
    stack[top++] = start;
    labels[start] = label;
    while (top > 0) {
      const at = stack[--top]!;
      const x = at % width, y = (at - x) / width;
      part.area++; part.sumX += x + 0.5; part.sumY += y + 0.5;
      if (data[at * 4 + 3]! >= solid) part.solid++;
      if (x < part.left) part.left = x;
      if (x > part.right) part.right = x;
      if (y < part.top) part.top = y;
      if (y > part.bottom) part.bottom = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const next = ny * width + nx;
          if (labels[next] || data[next * 4 + 3]! < floor) continue;
          labels[next] = label;
          stack[top++] = next;
        }
      }
    }
  }
  return { labels, parts };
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
  const areas = components(raw, solid).parts.map(part => part.area);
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

const drawingProblems: Record<Exclude<SpriteFrameProblem, "empty" | "extra">, string> = {
  unreadable: "无法读取生成的整表，可重画",
  opaque: "通道未返回透明图，可重画",
  edge: "角色被画布边缘裁切，可重画",
};

type Drawing = { raw: Raw; labels: Int32Array; frames: { bounds: SpriteBounds; labels: Set<number> }[] };

/**
 * Cuts a sheet drawn over a pose template into its first `count` cells. A piece of ink belongs to the cell its centroid
 * is in; within a cell, pieces under 1% of its largest are stray specks and are left out. The sheet cannot be cut when
 * a cell holds nothing, or when a piece reaches the middle of another cell: two frames were drawn joined, or one
 * outgrew its cell.
 */
async function cut(image: Buffer, cells: SpriteCells, count: number): Promise<Drawing> {
  const { columns, rows, pivot, standing, heights, soles } = cells;
  const share = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0;
  const valid = Number.isInteger(columns) && Number.isInteger(rows) && columns > 0 && rows > 0 && Number.isInteger(count) && count > 0 && count <= columns * rows
    && [pivot?.x, pivot?.y].every(value => typeof value === "number" && value > 0 && value < 1) && share(standing)
    && (heights === undefined || Array.isArray(heights) && heights.length === count && heights.every(share))
    && (soles === undefined || Array.isArray(soles) && soles.length > 0 && soles.every(range => Array.isArray(range) && range.length === 2
      && range.every(value => typeof value === "number" && value >= 0 && value <= 1) && range[0]! < range[1]!));
  if (!valid) throw requestError("整表模板无效");
  let decoded;
  try { decoded = await decode(image); }
  catch { throw frameError("unreadable", drawingProblems.unreadable); }
  const { raw, hasAlpha } = decoded, { data, width, height } = raw;
  if (!hasAlpha) throw frameError("opaque", drawingProblems.opaque);
  let clear = 0, edge = false;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3]! < solid) clear++;
    else if (x === 0 || y === 0 || x === width - 1 || y === height - 1) edge = true;
  }
  if (clear < width * height * 0.05) throw frameError("opaque", drawingProblems.opaque);
  if (edge) throw frameError("edge", drawingProblems.edge);

  const { labels, parts } = components(raw, 1);
  const cellWidth = width / columns, cellHeight = height / rows;
  const owned: { part: Part; label: number }[][] = Array.from({ length: count }, () => []);
  for (const [index, part] of parts.entries()) {
    if (part.solid === 0) continue;
    const column = Math.min(columns - 1, Math.floor(part.sumX / part.area / cellWidth)), row = Math.min(rows - 1, Math.floor(part.sumY / part.area / cellHeight));
    owned[row * columns + column]?.push({ part, label: index + 1 });
  }
  const kept = owned.map(pieces => { const largest = Math.max(0, ...pieces.map(({ part }) => part.solid)); return pieces.filter(({ part }) => part.solid >= largest * 0.01); });
  for (const [index, pieces] of kept.entries()) for (const { part } of pieces) for (let other = 0; other < count; other++) {
    if (other === index) continue;
    const left = (other % columns + 0.25) * cellWidth, top = (Math.floor(other / columns) + 0.25) * cellHeight;
    if (part.right >= left && part.left < left + cellWidth / 2 && part.bottom >= top && part.top < top + cellHeight / 2)
      throw frameError("extra", `第 ${Math.min(index, other) + 1} 帧与第 ${Math.max(index, other) + 1} 帧连在一起，可重画`);
  }
  return {
    raw, labels,
    frames: kept.map((pieces, index) => {
      if (pieces.length === 0) throw frameError("empty", `第 ${index + 1} 帧没有画出来，可重画`);
      const left = Math.min(...pieces.map(({ part }) => part.left)), top = Math.min(...pieces.map(({ part }) => part.top));
      const right = Math.max(...pieces.map(({ part }) => part.right)), bottom = Math.max(...pieces.map(({ part }) => part.bottom));
      return { bounds: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }, labels: new Set(pieces.map(({ label }) => label)) };
    }),
  };
}

/**
 * Checks a sheet drawn over a pose template without changing it: it must cut into `count` frames on the template's
 * `cells`. Returns each frame's box; throws an Error with `problem` and a message naming the frame when it cannot be used.
 */
export async function admitSpriteDrawing(image: Buffer, cells: SpriteCells, count: number): Promise<{ width: number; height: number; frames: SpriteBounds[] }> {
  const { raw, frames } = await cut(image, cells, count);
  return { width: raw.width, height: raw.height, frames: frames.map(({ bounds }) => bounds) };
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

function checkRequest(frames: SpriteFrameMeta[], anchorHeight: number, padding: number, animation: string) {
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
function checkBack(frames: SpriteFrameMeta[], back: SpriteBackInput) {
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

/** Cuts one facing's drawn sheet; a sheet that cannot be cut fails as that facing's `sheet` image. */
async function cutFacing({ drawn, cells, frames }: SpriteDrawnInput, label: string, keyOf: (name: string) => string): Promise<Drawing> {
  try { return await cut(drawn, cells, frames.length); }
  catch (error) {
    const { problem } = error as { problem?: SpriteFrameProblem };
    if (!problem) throw error;
    throw Object.assign(new Error(`${label}整表：${(error as Error).message}`), { problem, frame: keyOf("sheet") });
  }
}

/**
 * How large a sheet's character is drawn against its skeletons: the median, over its cells, of the drawn height over
 * the height the template gave that cell's skeleton. Hair, hats and shoes put it above 1; what matters is that two
 * facings of one character should agree. Undefined for a sheet frozen before templates said their heights.
 */
function drawnSize({ raw, frames }: Drawing, cells: SpriteCells): number | undefined {
  if (!cells.heights) return undefined;
  const cellHeight = raw.height / cells.rows;
  const sizes = frames.map(({ bounds }, index) => bounds.height / (cells.heights![index]! * cellHeight)).sort((a, b) => a - b);
  const middle = (sizes.length - 1) / 2;
  return (sizes[Math.floor(middle)]! + sizes[Math.ceil(middle)]!) / 2;
}

/**
 * Places every frame of a cut sheet where the template stood it: the pivot at (0, 0) is the point of each cell the
 * template stood the character on, and the height the template draws it standing at becomes `standingHeight`.
 * No frame is measured on its own, so a foot drawn lower stays lower and an air frame stays up. The one exception is a
 * sheet whose template stands every cell on one still toe or heel (`cells.planted`): there every frame's lowest ink is
 * moved onto the median of where the frames drew it, so a standing frame drawn a little larger than the crouching ones
 * does not hop. The lowest ink is looked for only in the columns the template stands the feet in (`cells.soles`), so a
 * tail, cape or held thing hanging lower between or beside the feet is not taken for a sole; cells frozen before they
 * said so look across the whole frame.
 */
async function placeDrawn({ raw, labels, frames }: Drawing, cells: SpriteCells, standingHeight: number): Promise<Placed[]> {
  const cellWidth = raw.width / cells.columns, cellHeight = raw.height / cells.rows, scale = standingHeight / (cells.standing * cellHeight);
  const placed: Placed[] = [];
  for (const [index, { bounds, labels: own }] of frames.entries()) {
    // The frame's own ink only: a neighbour's overhang inside the box is left transparent.
    const data = Buffer.alloc(bounds.width * bounds.height * 4);
    for (let y = 0; y < bounds.height; y++) for (let x = 0; x < bounds.width; x++) {
      const at = (bounds.y + y) * raw.width + bounds.x + x;
      if (own.has(labels[at]!)) raw.data.copy(data, (y * bounds.width + x) * 4, at * 4, at * 4 + 4);
    }
    const frame = await cropAndScale({ data, width: bounds.width, height: bounds.height, bounds: { x: 0, y: 0, width: bounds.width, height: bounds.height } }, scale);
    const pivotX = (index % cells.columns + cells.pivot.x) * cellWidth, pivotY = (Math.floor(index / cells.columns) + cells.pivot.y) * cellHeight;
    placed.push({ raw: frame, left: Math.round((bounds.x - pivotX) * scale), top: Math.round((bounds.y - pivotY) * scale) });
  }
  if (!cells.planted) return placed;
  // A packed column's centre, from the pivot, back in the cell's own share of its width.
  const inSoles = (column: number) => !cells.soles || cells.soles.some(([from, to]) => {
    const x = cells.pivot.x + (column + 0.5) / (cellWidth * scale);
    return from <= x && x <= to;
  });
  return onOneLine(placed, inSoles, cells.soles ? standingHeight : undefined);
}

/** How far a planted frame may be moved sideways onto the others' feet, and how high a sole is looked at, as shares of the standing height. */
const SLIP = 0.08, SOLE_ROWS = 0.03;
/** How much of a slipped frame's soles must then lie on the others' (intersection over union) for the move to be made. */
const ON_FEET = 0.5;

/**
 * Moves each frame up or down so its lowest solid row in the sole columns (`inSoles`, by packed column from the pivot)
 * lands on the median of all frames' lowest rows there. A frame with no ink in those columns stays where it was.
 *
 * With a `standingHeight` (cells that say where the feet stand) a frame is also moved sideways, as a whole, by the
 * fewest pixels (at most `SLIP` of the standing height) that lay its soles (the lowest `SOLE_ROWS` of ink in those
 * columns) on the soles most frames drew, when they then lie there (`ON_FEET`): a planted foot the channel drew a pixel
 * or two aside does not slide. A frame whose soles lie further off, or nowhere near the others', stays where it was.
 */
function onOneLine(placed: Placed[], inSoles: (column: number) => boolean, standingHeight?: number): Placed[] {
  const soles = placed.map(({ raw: { data, width, height }, left, top }) => {
    for (let y = height - 1; y >= 0; y--) for (let x = 0; x < width; x++)
      if (data[(y * width + x) * 4 + 3]! >= solid && inSoles(left + x)) return top + y + 1;
    return undefined;
  });
  const sorted = soles.filter(sole => sole !== undefined).sort((a, b) => a - b), middle = (sorted.length - 1) / 2;
  if (sorted.length === 0) return placed;
  const line = Math.round((sorted[Math.floor(middle)]! + sorted[Math.ceil(middle)]!) / 2);
  const level = placed.map((item, index) => soles[index] === undefined ? item : { ...item, top: item.top + line - soles[index] });
  if (standingHeight === undefined) return level;
  // Each frame's soles as "column,row up from its lowest sole row" keys, columns from the pivot.
  const rows = Math.max(2, Math.round(SOLE_ROWS * standingHeight)), reach = Math.round(SLIP * standingHeight);
  const bands = placed.map(({ raw: { data, width }, left, top }, index) => {
    if (soles[index] === undefined) return undefined;
    const band: [number, number][] = [], lowest = soles[index] - top - 1;
    for (let up = 0; up < rows && lowest - up >= 0; up++) for (let x = 0; x < width; x++)
      if (data[((lowest - up) * width + x) * 4 + 3]! >= solid && inSoles(left + x)) band.push([left + x, up]);
    return band;
  });
  const drawn = bands.filter(band => band !== undefined), votes = new Map<string, number>();
  for (const band of drawn) for (const [x, up] of band) votes.set(`${x},${up}`, (votes.get(`${x},${up}`) ?? 0) + 1);
  const feet = new Set([...votes].filter(([, count]) => count * 2 >= drawn.length).map(([key]) => key));
  if (feet.size === 0) return level;
  const onFeet = (band: [number, number][], shift: number) => {
    const both = band.filter(([x, up]) => feet.has(`${x + shift},${up}`)).length;
    return both / (band.length + feet.size - both);
  };
  return level.map((item, index) => {
    const band = bands[index];
    if (!band?.length) return item;
    let best = 0, score = onFeet(band, 0);
    for (let step = 1; step <= reach; step++) for (const shift of [step, -step]) {
      const next = onFeet(band, shift);
      if (next > score) [best, score] = [shift, next];
    }
    return best !== 0 && score >= ON_FEET ? { ...item, left: item.left + best } : item;
  });
}

/** One facing admitted for packing: how to place its frames at a standing height, and its `drawnSize` when it has one. */
type Facing = { place: (standingHeight: number) => Promise<Placed[]>; size?: number };

async function admitFacing(input: SpriteFacingInput, label: string, keyOf: (name: string) => string): Promise<Facing> {
  if (!("drawn" in input)) return { place: height => placeFacing(input.anchor, input.frames, height, label, keyOf) };
  const drawing = await cutFacing(input, label, keyOf), size = drawnSize(drawing, input.cells);
  return { place: height => placeDrawn(drawing, input.cells, height), ...(size === undefined ? {} : { size }) };
}

/**
 * Packs frames into one RGBA sheet and a JSON-Hash atlas, every frame at one scale about one pivot.
 *
 * A facing drawn frame by frame takes its scale from its anchor's height (normalised by canvas height) and places each
 * frame by its silhouette: centroid on the cell's centre line, ground frames' feet on the baseline, air frames'
 * centroid where the standing anchor's is. A facing drawn as one sheet over a pose template takes both from the
 * template: its standing height becomes `anchorHeight` and each frame sits where the template stood it.
 *
 * With a back facing, each facing is scaled by its own cells; the template draws both facings at one scale and gives the
 * back the front stance's standing height, so the back stands as tall against the front as its skeletons do (back cells
 * frozen before that carry the back's own stance height and pack as they did). A channel does not hold a sheet to its
 * template's size exactly, so two drawn sheets are also compared: the back is scaled, as a whole, to the size the front
 * is drawn at against its skeletons (`drawnSize`); sheets frozen before templates said their heights are left as their
 * own template sizes them. The cell and pivot are the union of both facings and shared by the whole sheet. The front takes the first rows and the back the rows after them, as
 * `back/<name>` under the animation `<animation>-back`. A back image that cannot be used fails the sheet.
 */
export async function packSpriteSheet({ back, anchorHeight = 192, padding = 2, animation = "action", ...facing }: SpriteFacingInput & {
  back?: SpriteBackInput;
  anchorHeight?: number;
  padding?: number;
  animation?: string;
}): Promise<{ sheet: Buffer; atlas: SpriteAtlas }> {
  const { frames } = facing;
  checkRequest(frames, anchorHeight, padding, animation);
  if (back !== undefined) checkBack(frames, back);
  const ahead = await admitFacing(facing, "", (name) => name), front = await ahead.place(anchorHeight);
  const rear = back === undefined ? undefined : await admitFacing(back, "背面", backKey);
  const behind = rear === undefined ? [] : await rear.place(anchorHeight * (ahead.size !== undefined && rear.size !== undefined ? ahead.size / rear.size : 1));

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
