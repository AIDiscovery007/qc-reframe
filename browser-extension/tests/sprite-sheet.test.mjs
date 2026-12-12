import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { admitSpriteDrawing, admitSpriteFrame, packSpriteSheet } from "../bridge/sprite-sheet.ts";
import { atlasForSheet, readSpriteAtlas } from "../lib/sprite-atlas.ts";
import { STANCE, rigFigure } from "../lib/sprite-rig.ts";
import { spriteTemplate } from "../lib/sprite-template.ts";

// Synthetic frames only: rectangles of a body alpha on a transparent canvas, as the measured channels return them.
async function canvas(width, height, shapes, { alpha = 252, channels = 4, background = 0 } = {}) {
  const data = Buffer.alloc(width * height * channels);
  if (channels === 4) for (let i = 3; i < data.length; i += 4) data[i] = background;
  for (const [left, top, w, h, a = alpha] of shapes)
    for (let y = top; y < top + h; y++) for (let x = left; x < left + w; x++) {
      const at = (y * width + x) * channels;
      data[at] = 200; data[at + 1] = 60; data[at + 2] = 40;
      if (channels === 4) data[at + 3] = a;
    }
  return sharp(data, { raw: { width, height, channels } }).png().toBuffer();
}

async function pixels(png) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

// Content (alpha >= 128) inside one atlas cell: its bounds, area and centroid, relative to the cell.
function content(sheet, { x, y, w, h }) {
  let top = Infinity, bottom = -1, left = Infinity, right = -1, area = 0, sumX = 0, sumY = 0;
  for (let row = 0; row < h; row++) for (let col = 0; col < w; col++) {
    if (sheet.data[((y + row) * sheet.width + x + col) * 4 + 3] < 128) continue;
    top = Math.min(top, row); bottom = Math.max(bottom, row); left = Math.min(left, col); right = Math.max(right, col);
    area++; sumX += col + 0.5; sumY += row + 0.5;
  }
  return { top, bottom, left, right, height: bottom - top + 1, width: right - left + 1, area, cx: sumX / area, cy: sumY / area };
}

const near = (actual, expected, tolerance, label) => assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} is not within ${tolerance} of ${expected}`);

test("user's generated frame with a transparent background and a semi-opaque body is accepted as drawn", async () => {
  // Given a frame whose body alpha is 252 (GPT and Codex never reach 255) and whose bottom edge fades out, When it is admitted, Then it passes and reports the content box by alpha > 0.
  const frame = await canvas(100, 120, [[30, 20, 40, 80], [30, 100, 40, 2, 40]]);
  const info = await admitSpriteFrame(frame);
  assert.equal(info.width, 100);
  assert.equal(info.height, 120);
  assert.deepEqual(info.bounds, { x: 30, y: 20, width: 40, height: 82 });
});

test("user's frame keeps small flying pieces such as water drops", async () => {
  // Given a body and a few small separate drops, When the frame is admitted, Then it passes and the drops stay inside the content box.
  const frame = await canvas(120, 120, [[40, 20, 40, 80], [10, 30, 4, 4], [100, 40, 5, 5]]);
  const info = await admitSpriteFrame(frame);
  assert.deepEqual(info.bounds, { x: 10, y: 20, width: 95, height: 80 });
});

test("user gets an explicit failure for a frame the channel did not return transparent", async () => {
  // Given frames without an alpha channel, or with alpha that never lets the background through, When each is admitted, Then it fails as opaque; nothing is cut out by code.
  const refuse = async (png, problem, message) => assert.rejects(admitSpriteFrame(png), error => error.problem === problem && message.test(error.message));
  await refuse(await canvas(100, 120, [[30, 20, 40, 80]], { channels: 3 }), "opaque", /通道未返回透明图/);
  await refuse(await canvas(100, 120, [[30, 20, 40, 80]], { background: 255 }), "opaque", /通道未返回透明图/);
  await refuse(await canvas(100, 120, [[30, 20, 40, 80]], { background: 200 }), "opaque", /通道未返回透明图/);
  await refuse(await sharp({ create: { width: 64, height: 64, channels: 3, background: "#fff" } }).jpeg().toBuffer(), "opaque", /通道未返回透明图/);
});

test("user gets an explicit failure for an empty, cut-off or crowded frame", async () => {
  // Given an empty frame, a body touching the edge, and two figures of similar size, When each is admitted, Then each fails with its own reason.
  const refuse = async (png, problem, message) => assert.rejects(admitSpriteFrame(png), error => error.problem === problem && message.test(error.message));
  await refuse(await canvas(100, 120, [[30, 20, 40, 80, 60]]), "empty", /画面里没有角色/);
  await refuse(await canvas(100, 120, [[30, 40, 40, 80]]), "edge", /角色被裁切/);
  await refuse(await canvas(100, 120, [[0, 20, 40, 80]]), "edge", /角色被裁切/);
  await refuse(await canvas(140, 120, [[10, 20, 40, 80], [80, 30, 30, 60]]), "extra", /出现多余物体/);
  await refuse(Buffer.from("not an image"), "unreadable", /无法读取生成的帧/);
});

test("user's frames are packed at one scale, on one pivot, into a sheet and an atlas", async () => {
  // Given an anchor 80 px tall on a 100×120 canvas, and frames drawn on canvases of different sizes:
  //   ready  — the same body on the same canvas
  //   big    — the same body drawn at twice the size on a 200×240 canvas
  //   crouch — a shorter, wider body on the anchor's canvas
  //   apex   — the same body in the air, high on its canvas
  const anchor = await canvas(100, 120, [[30, 20, 40, 80]]);
  const frames = [
    { name: "ready", image: await canvas(100, 120, [[30, 20, 40, 80]]), durationMs: 80, contact: "ground" },
    { name: "big", image: await canvas(200, 240, [[60, 40, 80, 160]]), durationMs: 90, contact: "ground" },
    { name: "crouch", image: await canvas(100, 120, [[20, 50, 64, 50]]), durationMs: 100, contact: "ground" },
    { name: "apex", image: await canvas(100, 120, [[30, 5, 40, 80]]), durationMs: 120, contact: "air" },
  ];
  // When they are packed with the anchor scaled to 160 px,
  const { sheet, atlas } = await packSpriteSheet({ anchor, frames, anchorHeight: 160, animation: "jump" });
  const image = await pixels(sheet);
  // Then the sheet is a transparent PNG whose size the atlas states,
  assert.deepEqual((await sharp(sheet).metadata()).format, "png");
  assert.deepEqual(atlas.meta.size, { w: image.width, h: image.height });
  assert.equal(atlas.meta.image, "sheet.png");
  assert.equal(atlas.meta.format, "RGBA8888");
  assert.equal(image.data[3], 0, "the sheet's corner stays transparent");
  // and the atlas lists the frames in order under the animation, with their durations.
  assert.deepEqual(atlas.animations, { jump: ["ready", "big", "crouch", "apex"] });
  assert.deepEqual(Object.keys(atlas.frames), ["ready", "big", "crouch", "apex"]);
  assert.deepEqual(frames.map(item => atlas.frames[item.name].duration), [80, 90, 100, 120]);
  // Every cell is the same size, inside the sheet, apart from the others, with the same pivot.
  const cells = frames.map(item => atlas.frames[item.name].frame);
  const [{ w, h }] = cells;
  const pivot = atlas.frames.ready.pivot;
  for (const [index, cell] of cells.entries()) {
    assert.deepEqual([cell.w, cell.h], [w, h]);
    assert.ok(cell.x >= 0 && cell.y >= 0 && cell.x + cell.w <= image.width && cell.y + cell.h <= image.height);
    for (const other of cells.slice(index + 1)) assert.ok(cell.x + cell.w <= other.x || other.x + other.w <= cell.x || cell.y + cell.h <= other.y || other.y + other.h <= cell.y, "cells overlap");
    const entry = atlas.frames[frames[index].name];
    assert.deepEqual(entry.pivot, pivot);
    assert.deepEqual(entry.sourceSize, { w, h });
    assert.equal(entry.rotated, false);
  }
  assert.equal(pivot.x, 0.5);
  const baseline = pivot.y * h, centre = pivot.x * w;
  const [ready, big, crouch, apex] = cells.map(cell => content(image, cell));
  // The anchor's 80 px body is 160 px; a body drawn at twice the size on a twice-as-large canvas comes out the same.
  near(ready.height, 160, 1, "ready height");
  near(big.height, 160, 2, "big height");
  near(big.width, ready.width, 2, "big width");
  // The crouch keeps its own shape at the shared scale: it is not stretched to the anchor's height.
  near(crouch.height, 100, 1, "crouch height");
  near(crouch.width, 128, 1, "crouch width");
  // Ground frames stand on the baseline; every frame is centred on the pivot by its centroid.
  for (const [label, item] of [["ready", ready], ["big", big], ["crouch", crouch]]) near(item.bottom + 1, baseline, 1, `${label} feet`);
  for (const [label, item] of [["ready", ready], ["big", big], ["crouch", crouch], ["apex", apex]]) near(item.cx, centre, 1, `${label} centre`);
  // The air frame holds its centroid where the standing anchor's is; the playground supplies the jump.
  near(apex.cy, baseline - 80, 1, "apex centroid");
});

test("user's packed frame keeps the alpha the channel returned", async () => {
  // Given frames at the anchor's own scale, When they are packed, Then the body's alpha is stored as returned, not rounded to opaque.
  const anchor = await canvas(100, 120, [[30, 20, 40, 80]]);
  const frames = ["a", "b", "c", "d"].map(name => ({ name, durationMs: 100, contact: "ground", image: anchor }));
  const { sheet, atlas } = await packSpriteSheet({ anchor, frames, anchorHeight: 80 });
  const image = await pixels(sheet);
  const cell = atlas.frames.a.frame, inner = content(image, cell);
  const at = ((cell.y + Math.round(inner.cy)) * image.width + cell.x + Math.round(inner.cx)) * 4;
  assert.equal(image.data[at + 3], 252);
  assert.deepEqual(atlas.animations, { action: ["a", "b", "c", "d"] });
});

test("user gets an explicit failure naming the frame that cannot be packed", async () => {
  // Given one frame that came back opaque, When the sheet is packed, Then packing fails and names that frame instead of leaving it out.
  const anchor = await canvas(100, 120, [[30, 20, 40, 80]]);
  const good = { durationMs: 100, contact: "ground", image: anchor };
  const frames = [{ ...good, name: "a" }, { ...good, name: "b", image: await canvas(100, 120, [[30, 20, 40, 80]], { channels: 3 }) }, { ...good, name: "c" }, { ...good, name: "d" }];
  await assert.rejects(packSpriteSheet({ anchor, frames, anchorHeight: 160 }), error => error.frame === "b" && /第 2 帧「b」.*通道未返回透明图/.test(error.message));
  // Given an anchor that came back cut off, Then packing fails on the anchor.
  await assert.rejects(packSpriteSheet({ anchor: await canvas(100, 120, [[30, 40, 40, 80]]), frames: frames.map(item => ({ ...item, image: anchor })), anchorHeight: 160 }), error => error.frame === "anchor" && /定稿帧.*角色被裁切/.test(error.message));
  // Given no frames or a target height out of range, Then the request itself is refused.
  await assert.rejects(packSpriteSheet({ anchor, frames: [], anchorHeight: 160 }), /精灵帧不能为空/);
  await assert.rejects(packSpriteSheet({ anchor, frames: frames.map(item => ({ ...item, image: anchor })), anchorHeight: 4 }), /目标高度须为 16–1024 像素/);
});

test("user's exported atlas is read back as frames in play order; a damaged atlas is refused", async () => {
  // Given a packed sheet's atlas as JSON text, When it is read back, Then the frames come in animation order with cell, duration and pivot.
  const anchor = await canvas(100, 120, [[30, 20, 40, 80]]);
  const frames = ["a", "b", "c", "d"].map((name, index) => ({ name, durationMs: 100 + index, contact: index === 2 ? "air" : "ground", image: anchor }));
  const { atlas } = await packSpriteSheet({ anchor, frames, anchorHeight: 120 });
  const read = readSpriteAtlas(JSON.parse(JSON.stringify(atlas)));
  assert.equal(read.animation, "action");
  assert.deepEqual(read.frames.map(item => [item.name, item.durationMs, item.contact]), [["a", 100, "ground"], ["b", 101, "ground"], ["c", 102, "air"], ["d", 103, "ground"]]);
  assert.deepEqual(read.frames[0].frame, atlas.frames.a.frame);
  assert.deepEqual(read.frames[0].pivot, atlas.frames.a.pivot);
  assert.deepEqual(read.size, atlas.meta.size);
  // Given damaged atlases, When they are read, Then each is refused rather than partly played.
  for (const damaged of [null, { ...atlas, animations: {} }, { ...atlas, animations: { action: ["a", "missing"] } }, { ...atlas, frames: { ...atlas.frames, a: { ...atlas.frames.a, duration: -1 } } }, { ...atlas, frames: { ...atlas.frames, c: { ...atlas.frames.c, contact: "wall" } } }])
    assert.throws(() => readSpriteAtlas(damaged), /精灵 atlas 无效/);
});

// A sprite with a back facing (docs/plans/sprite-facing.md §3.6): the same frames drawn twice, front and back.
// The back anchor is head-heavy and drawn smaller than the front one, as a channel may return it.
const BACK_BODY = [[25, 30, 50, 20], [40, 50, 20, 40]];
const lifted = (shapes, by) => shapes.map(([left, top, w, h]) => [left, top - by, w, h]);
const META = [["step-1", 80, "ground"], ["hop", 90, "air"], ["step-2", 100, "ground"], ["rest", 110, "ground"]];
async function bothFacings() {
  const anchor = await canvas(100, 120, [[30, 20, 40, 80]]), backAnchor = await canvas(100, 120, BACK_BODY);
  const frontShapes = [[[30, 20, 40, 80]], [[30, 5, 40, 80]], [[30, 20, 40, 80]], [[20, 50, 64, 50]]];
  const backShapes = [BACK_BODY, lifted(BACK_BODY, 20), BACK_BODY, BACK_BODY];
  const build = shapes => Promise.all(META.map(async ([name, durationMs, contact], index) => ({ name, durationMs, contact, image: await canvas(100, 120, shapes[index]) })));
  return { anchor, frames: await build(frontShapes), back: { anchor: backAnchor, frames: await build(backShapes) } };
}
const names = META.map(([name]) => name), backNames = names.map(name => `back/${name}`);

test("user: Given front and back frames, When they are packed, Then both facings share one cell and pivot at the same body size, the back rows after the front, each facing under its own animation", async () => {
  const { anchor, frames, back } = await bothFacings();
  const { sheet, atlas } = await packSpriteSheet({ anchor, frames, back, anchorHeight: 160 });
  const image = await pixels(sheet);
  assert.deepEqual(atlas.meta.size, { w: image.width, h: image.height });
  // The atlas lists the front frames, then the back ones under `back/<name>`, and one animation per facing in the same order.
  assert.deepEqual(atlas.animations, { action: names, "action-back": backNames });
  assert.deepEqual(Object.keys(atlas.frames), [...names, ...backNames]);
  // Durations and contact are shared, so the two cycles stay in step.
  for (const [name, duration, contact] of META) for (const key of [name, `back/${name}`]) assert.deepEqual([atlas.frames[key].duration, atlas.frames[key].contact], [duration, contact]);
  // Every cell of both facings is the same size with the same pivot, inside the sheet and apart from the others.
  const keys = [...names, ...backNames], cells = keys.map(key => atlas.frames[key].frame);
  const [{ w, h }] = cells, pivot = atlas.frames[names[0]].pivot;
  for (const [index, cell] of cells.entries()) {
    assert.deepEqual([cell.w, cell.h], [w, h]);
    assert.deepEqual(atlas.frames[keys[index]].pivot, pivot);
    assert.deepEqual(atlas.frames[keys[index]].sourceSize, { w, h });
    assert.ok(cell.x >= 0 && cell.y >= 0 && cell.x + cell.w <= image.width && cell.y + cell.h <= image.height);
    for (const other of cells.slice(index + 1)) assert.ok(cell.x + cell.w <= other.x || other.x + other.w <= cell.x || cell.y + cell.h <= other.y || other.y + other.h <= cell.y, "cells overlap");
  }
  // The front takes the first rows, the back the rows after them.
  assert.ok(Math.min(...cells.slice(4).map(cell => cell.y)) >= Math.max(...cells.slice(0, 4).map(cell => cell.y + cell.h)), "back rows come after the front rows");
  const baseline = pivot.y * h, centre = pivot.x * w;
  const drawn = Object.fromEntries(keys.map((key, index) => [key, content(image, cells[index])]));
  // Each facing is scaled by its own anchor to the same target height: the smaller back drawing comes out as tall as the front.
  near(drawn["step-1"].height, 160, 1, "front height");
  near(drawn["back/step-1"].height, 160, 2, "back height");
  // The cell is the union of both facings: the back's wide shoulders (50 px of a 60 px body) are the widest thing in the sheet and are not cut.
  near(drawn["back/step-1"].width, 133, 2, "back width");
  near(drawn.rest.width, 128, 1, "front crouch width");
  // Ground frames of both facings stand on the one baseline, and every frame is centred on the pivot.
  for (const key of keys.filter(key => !key.endsWith("hop"))) near(drawn[key].bottom + 1, baseline, 1.5, `${key} feet`);
  for (const key of keys) near(drawn[key].cx, centre, 1.5, `${key} centre`);
  // An air frame holds its centroid where its own facing's standing anchor has it: 80 px up for the front box, about 98 px for the head-heavy back.
  near(drawn.hop.cy, baseline - 80, 1, "front hop centroid");
  near(drawn["back/hop"].cy, baseline - 160 * (36 + 2 / 3) / 60, 2, "back hop centroid");
});

test("user: Given a back facing that cannot be packed, When the sheet is packed, Then it fails naming the back image, never a sheet with only the front", async () => {
  const { anchor, frames, back } = await bothFacings();
  const opaque = await canvas(100, 120, BACK_BODY, { channels: 3 });
  await assert.rejects(packSpriteSheet({ anchor, frames, back: { ...back, frames: back.frames.map((item, index) => index === 1 ? { ...item, image: opaque } : item) } }),
    error => error.frame === "back/hop" && /背面第 2 帧「hop」.*通道未返回透明图/.test(error.message));
  await assert.rejects(packSpriteSheet({ anchor, frames, back: { ...back, anchor: await canvas(100, 120, [[30, 40, 40, 80]]) } }),
    error => error.frame === "back/anchor" && /背面定稿帧.*角色被裁切/.test(error.message));
  // The back is the same frames drawn from behind: a different count, name, duration or contact is refused.
  const mismatched = [back.frames.slice(1), back.frames.map((item, index) => index === 0 ? { ...item, name: "walk" } : item),
    back.frames.map((item, index) => index === 2 ? { ...item, durationMs: 101 } : item), back.frames.map((item, index) => index === 1 ? { ...item, contact: "ground" } : item)];
  for (const wrong of mismatched) await assert.rejects(packSpriteSheet({ anchor, frames, back: { ...back, frames: wrong } }), /背面帧须与正面帧一一对应/);
});

test("user: Given an atlas with a back facing, When it is read back or exported, Then the back frames come in the same play order; two animations that are not one action's front and back are refused", async () => {
  const { anchor, frames, back } = await bothFacings();
  const { atlas } = await packSpriteSheet({ anchor, frames, back, anchorHeight: 120 });
  const read = readSpriteAtlas(JSON.parse(JSON.stringify(atlas)));
  assert.equal(read.animation, "action");
  assert.deepEqual(read.frames.map(item => [item.name, item.durationMs, item.contact]), META);
  assert.deepEqual(read.back.map(item => [item.name, item.durationMs, item.contact]), META.map(([name, ...rest]) => [`back/${name}`, ...rest]));
  assert.deepEqual(read.back[1].frame, atlas.frames["back/hop"].frame);
  assert.deepEqual(read.back[1].pivot, atlas.frames["back/hop"].pivot);
  // The exported atlas keeps both animations and points at the exported sheet.
  const exported = atlasForSheet(atlas, "旅人-sheet.png");
  assert.deepEqual(exported.animations, atlas.animations);
  assert.equal(exported.meta.image, "旅人-sheet.png");
  // A front-only atlas reads as before, with no back at all.
  const frontOnly = readSpriteAtlas((await packSpriteSheet({ anchor, frames })).atlas);
  assert.deepEqual(Object.keys(frontOnly).sort(), ["animation", "frames", "size"]);
  // Failure paths.
  const withFrame = (key, change) => ({ ...atlas, frames: { ...atlas.frames, [key]: { ...atlas.frames[key], ...change } } });
  for (const damaged of [
    { ...atlas, animations: { action: names, other: backNames } },
    { ...atlas, animations: { action: names, "action-back": backNames.slice(1) } },
    { ...atlas, animations: { action: names, "action-back": backNames, "action-side": names } },
    { ...atlas, animations: { action: names, "action-back": ["back/step-1", "back/missing", "back/step-2", "back/rest"] } },
    withFrame("back/hop", { duration: 95 }),
    withFrame("back/hop", { contact: "ground" }),
  ]) assert.throws(() => readSpriteAtlas(damaged), /精灵 atlas 无效/);
});

// A sheet drawn in one image over a pose template: 2 × 2 cells of 200 × 240, the character standing at (0.5, 0.75) of each cell, 100 px tall.
const CELLS = { columns: 2, rows: 2, pivot: { x: 0.5, y: 0.75 }, standing: 100 / 240 };
const DRAWN = [
  { name: "contact", durationMs: 90, contact: "ground" }, { name: "down", durationMs: 90, contact: "ground" },
  { name: "push", durationMs: 90, contact: "ground" }, { name: "flight", durationMs: 90, contact: "air" },
];
// Each figure as [left, top, width, height] from its own cell's pivot.
const FIGURES = [[-30, -104, 60, 104], [-22, -90, 50, 96], [-40, -100, 70, 88], [-28, -120, 56, 100]];
const origin = index => [(index % 2) * 200 + 100, Math.floor(index / 2) * 240 + 180];
const drawing = (figures = FIGURES, extra = [], options) => canvas(400, 480, [...figures.map(([left, top, w, h], index) => [origin(index)[0] + left, origin(index)[1] + top, w, h]), ...extra], options);

test("user's sheet drawn over a pose template is cut by the template's cells and packed where the template stood each frame", async () => {
  // Given one image holding four frames drawn about each cell's pivot, When it is packed at a standing height of 50, Then every atlas cell holds its frame at half size, at the same offset from the shared pivot the template gave it: feet that were lower stay lower and the air frame stays up.
  const { sheet, atlas } = await packSpriteSheet({ drawn: await drawing(), cells: CELLS, frames: DRAWN, anchorHeight: 50 });
  const image = await pixels(sheet);
  readSpriteAtlas(atlas);
  assert.deepEqual(atlas.animations, { action: DRAWN.map(frame => frame.name) });
  for (const [index, { name, durationMs, contact }] of DRAWN.entries()) {
    const frame = atlas.frames[name], seen = content(image, frame.frame), [left, top, w, h] = FIGURES[index];
    assert.equal(frame.duration, durationMs);
    assert.equal(frame.contact, contact);
    const pivotX = frame.pivot.x * frame.frame.w, pivotY = frame.pivot.y * frame.frame.h;
    near(seen.left - pivotX, left / 2, 1, `${name} left of the pivot`);
    near(seen.top - pivotY, top / 2, 1, `${name} above the pivot`);
    near(seen.width, w / 2, 1, `${name} width`);
    near(seen.height, h / 2, 1, `${name} height`);
  }
});

test("user's drawn sheet keeps each frame's own ink: stray specks and a neighbour's overhang are left out", async () => {
  // Given a speck beside the first figure and the second figure's prop reaching over the first cell's edge, When the sheet is packed at full size, Then the first frame is exactly its figure and the second keeps its whole prop.
  const prop = [origin(1)[0] - 115, origin(1)[1] - 60, 95, 6], speck = [origin(0)[0] + 60, origin(0)[1] - 150, 2, 2];
  const { sheet, atlas } = await packSpriteSheet({ drawn: await drawing(FIGURES, [prop, speck]), cells: CELLS, frames: DRAWN, anchorHeight: 100 });
  const image = await pixels(sheet), first = content(image, atlas.frames.contact.frame), second = content(image, atlas.frames.down.frame);
  assert.equal(first.area, 60 * 104, "the first frame is only its own figure");
  assert.equal(second.width, 115 + 28, "the second frame keeps its prop");
});

test("user: Given a sheet whose plan keeps both feet planted, and the standing frame was drawn with its feet lower than the crouching ones, When it is packed, Then every frame's feet stand on one line and nothing else moves; a sheet frozen without that mark keeps each frame where the template stood it", async () => {
  // One standing frame drawn 8 px too low, three crouching frames with their soles on the pivot, all on the ground.
  const planted = { ...CELLS, planted: true }, still = DRAWN.map(frame => ({ ...frame, contact: "ground" }));
  const figures = [[-30, -112, 60, 120], [-22, -70, 50, 70], [-40, -66, 70, 66], [-28, -72, 56, 72]];
  const packed = async cells => {
    const { sheet, atlas } = await packSpriteSheet({ drawn: await drawing(figures), cells, frames: still, anchorHeight: 50 });
    const image = await pixels(sheet);
    return still.map(({ name }) => {
      const frame = atlas.frames[name], seen = content(image, frame.frame), pivotX = frame.pivot.x * frame.frame.w, pivotY = frame.pivot.y * frame.frame.h;
      return { left: seen.left - pivotX, bottom: seen.top + seen.height - pivotY, height: seen.height, width: seen.width };
    });
  };
  const aligned = await packed(planted);
  for (const [index, frame] of aligned.entries()) {
    const [left, , w, h] = figures[index];
    near(frame.bottom, 0, 1, `${still[index].name}: the feet stand where most frames drew them`);
    near(frame.left, left / 2, 1, `${still[index].name}: sideways the frame stays where the template stood it`);
    near(frame.height, h / 2, 1, `${still[index].name}: the frame keeps its size`);
    near(frame.width, w / 2, 1, `${still[index].name}: the frame keeps its width`);
  }
  // Failure path: a sheet without the mark (every sheet frozen before it, and any plan whose feet move) keeps the drawn drop.
  const asDrawn = await packed(CELLS);
  near(asDrawn[0].bottom, 4, 1, "the standing frame's feet stay 8 px (4 at half size) below the pivot");
  near(asDrawn[1].bottom, 0, 1, "a crouching frame's feet stay on the pivot");
});

test("user: Given a planted sheet whose cells say which columns the feet stand in, and one frame's tail hangs between the feet below the soles, When it is packed, Then that frame's feet stand on the line with the others and its tail hangs below it; cells frozen before they said where the feet stand put the tail's tip on the line, and a frame with no ink where the feet stand keeps the template's placement", async () => {
  // The feet stand 10–40 px either side of the pivot (the cell is 200 wide, the pivot at 100): a tail, a cape's hem or a
  // held thing between them, lower than the soles, is not a sole.
  const still = DRAWN.map(frame => ({ ...frame, contact: "ground" })), soles = [[0.3, 0.45], [0.55, 0.7]];
  // Three frames with their soles on the pivot; the fourth drawn only between the feet, 8 px low.
  const figures = [[-30, -120, 60, 120], [-22, -70, 50, 70], [-40, -66, 70, 66], [-6, -64, 12, 72]];
  const [x0, y0] = origin(0), tail = [x0 - 4, y0 - 2, 8, 14];
  const packed = async cells => {
    const { sheet, atlas } = await packSpriteSheet({ drawn: await drawing(figures, [tail]), cells, frames: still, anchorHeight: 50 });
    const image = await pixels(sheet);
    return still.map(({ name }) => {
      const frame = atlas.frames[name], pivotX = frame.pivot.x * frame.frame.w, pivotY = frame.pivot.y * frame.frame.h;
      const whole = content(image, frame.frame), body = content(image, { ...frame.frame, w: Math.floor(pivotX - 3) });
      return { bottom: whole.top + whole.height - pivotY, body: body.top + body.height - pivotY };
    });
  };
  const [tailed, crouched, low, between] = await packed({ ...CELLS, planted: true, soles });
  near(tailed.body, 0, 1, "the tailed frame's feet stand on the line");
  near(tailed.bottom, 6, 1, "its tail hangs 12 px (6 at half size) below the feet");
  near(crouched.bottom, 0, 1, "a crouching frame's feet stand on the line");
  near(low.bottom, 0, 1, "another crouching frame's feet stand on the line");
  near(between.bottom, 4, 1, "a frame with no ink where the feet stand stays 8 px (4 at half size) low, where the template stood it");
  // Failure path: cells frozen with only the planted mark take the tail's tip for the sole, as they always did.
  const [oldTailed, oldCrouched] = await packed({ ...CELLS, planted: true });
  near(oldTailed.bottom, oldCrouched.bottom, 1, "the tail's tip lands where the other frame's feet stand");
  near(oldTailed.body, oldCrouched.bottom - 6, 1, "so the tailed frame's feet float 6 px above them");
  // Columns that do not describe the cells are refused as a bad template, not as a drawing to redraw.
  for (const bad of [[[0.45, 0.3]], [[0.3, 1.2]], [[-0.1, 0.2]], [[0.3]], [["0.3", 0.45]], "feet", [[Number.NaN, 0.4]]])
    await assert.rejects(packSpriteSheet({ drawn: await drawing(figures), cells: { ...CELLS, planted: true, soles: bad }, frames: still }), error => error.problem === undefined && /整表模板无效/.test(error.message));
});

test("user: Given a planted sheet whose cells say which columns the feet stand in, and one frame drew its feet a few pixels to the side of where the others drew theirs, When it is packed, Then that frame moves sideways as a whole until its feet lie on the others' and the rest stay where the template stood them; a frame whose feet lie further off than a slip is left alone, and cells frozen before they said where the feet stand move no frame sideways", async () => {
  // Each frame: a body down to 12 px above the pivot and two shoes 24 px wide either side of it on the pivot line.
  const still = DRAWN.map(frame => ({ ...frame, contact: "ground" })), soles = [[0.28, 0.49], [0.51, 0.74]];
  const shift = [0, 0, 6, 0], frames = shift.map((dx, index) => {
    const [x, y] = origin(index), [bodyTop, bodyHeight] = index % 2 ? [-70, 58] : [-100, 88];
    return [[x - 20 + dx, y + bodyTop, 40, bodyHeight], [x - 34 + dx, y - 15, 24, 15], [x + 12 + dx, y - 15, 24, 15]];
  });
  const packed = async (cells, drawnFrames = frames) => {
    const { sheet, atlas } = await packSpriteSheet({ drawn: await drawing([], drawnFrames.flat()), cells, frames: still, anchorHeight: 50 });
    const image = await pixels(sheet);
    return still.map(({ name }) => {
      const frame = atlas.frames[name], pivotX = frame.pivot.x * frame.frame.w, pivotY = Math.round(frame.pivot.y * frame.frame.h);
      const shoes = content(image, { ...frame.frame, y: frame.frame.y + pivotY - 3, h: 3 }), whole = content(image, frame.frame);
      return { shoes: shoes.left - pivotX, body: whole.left - pivotX, bottom: whole.top + whole.height - pivotY };
    });
  };
  const aligned = await packed({ ...CELLS, planted: true, soles });
  for (const [index, frame] of aligned.entries()) {
    near(frame.shoes, -17, 1, `${still[index].name}: the left shoe starts 34 px (17 at half size) left of the pivot`);
    near(frame.body, -17, 1, `${still[index].name}: the whole frame moved with its feet`);
    near(frame.bottom, 0, 1, `${still[index].name}: the feet stand on the line`);
  }
  // A frame drawn 24 px (12 at half size) off is not a slip: its left shoe would lie nearer the others' right one.
  const far = shift.map((dx, index) => index === 2 ? frames[index].map(([x, ...rest]) => [x + 18, ...rest]) : frames[index]);
  near((await packed({ ...CELLS, planted: true, soles }, far))[2].shoes, -5, 1, "a frame 24 px off stays where it was drawn");
  // Failure path: cells frozen without the feet's columns keep every frame where the template stood it sideways.
  const old = await packed({ ...CELLS, planted: true });
  near(old[2].shoes, -14, 1, "the slipped frame stays 6 px (3 at half size) to the side");
  near(old[0].shoes, -17, 1, "the others stay too");
});

test("user's drawn sheet with a back facing packs both at the size their own templates give", async () => {
  // Given a front sheet and a back sheet whose template drew the character 1.5 times as large, When both are packed, Then the back frames come out as tall as the front ones, under back/ names and the -back animation.
  const scale = 1.5, backCells = { ...CELLS, standing: CELLS.standing * scale };
  const big = FIGURES.map(([left, top, w, h]) => [left * scale, top * scale, w * scale, h * scale]);
  const { sheet, atlas } = await packSpriteSheet({ drawn: await drawing(), cells: CELLS, frames: DRAWN, anchorHeight: 100, back: { drawn: await drawing(big), cells: backCells, frames: DRAWN } });
  const image = await pixels(sheet);
  assert.deepEqual(atlas.animations["action-back"], DRAWN.map(frame => `back/${frame.name}`));
  for (const { name } of DRAWN) near(content(image, atlas.frames[`back/${name}`].frame).height, content(image, atlas.frames[name].frame).height, 1, `${name} back height`);
});

// What the template says each cell's skeleton spans, here exactly what FIGURES draws.
const HEIGHTS = FIGURES.map(([, , , h]) => h / 240);

test("user: Given a back sheet drawn larger against its skeleton than the front one, When both are packed, Then the character is one size in both facings", async () => {
  // Given two sheets over the same template, the front drawn as tall as its skeletons and the back half as tall again about each cell's pivot, as a channel that ignores the template's scale draws it.
  const big = FIGURES.map(([left, top, w, h]) => [left * 1.5, top * 1.5, w * 1.5, h * 1.5]), cells = { ...CELLS, heights: HEIGHTS };
  const pack = async (frontCells, backCells, back = big) => {
    const { sheet, atlas } = await packSpriteSheet({ drawn: await drawing(), cells: frontCells, frames: DRAWN, anchorHeight: 100, back: { drawn: await drawing(back), cells: backCells, frames: DRAWN } });
    const image = await pixels(sheet);
    return DRAWN.map(({ name }) => [name, content(image, atlas.frames[name].frame), content(image, atlas.frames[`back/${name}`].frame)]);
  };
  // When they are packed, Then every back frame comes out as tall as its front frame and sits where the front one does about the shared pivot: one scale for the whole facing.
  for (const [name, front, back] of await pack(cells, cells)) {
    near(back.height, front.height, 1, `${name} back height`);
    near(back.width, front.width, 1, `${name} back width`);
    near(back.top, front.top, 1, `${name} back top in its cell`);
  }
  // One frame drawn off-size does not move the facing's scale: the other three still match the front.
  const uneven = FIGURES.map(([left, top, w, h], index) => index === 1 ? [left, top * 1.2, w, h * 1.2] : [left, top, w, h]);
  for (const [name, front, back] of await pack(cells, cells, uneven)) if (name !== "down") near(back.height, front.height, 1, `${name} beside an off-size frame`);
  // A sheet frozen before templates said their heights keeps the size its own template gives: the back stays half as tall again.
  for (const [frontCells, backCells] of [[CELLS, CELLS], [cells, CELLS], [CELLS, cells]])
    for (const [name, front, back] of await pack(frontCells, backCells)) near(back.height, front.height * 1.5, 1, `${name} without heights`);
  // Heights that do not describe the sheet's cells are refused as a bad template, not as a drawing to redraw.
  for (const heights of [HEIGHTS.slice(0, 3), [...HEIGHTS.slice(0, 3), 0], [...HEIGHTS.slice(0, 3), "0.4"], HEIGHTS.map(() => Number.NaN), "tall"])
    await assert.rejects(packSpriteSheet({ drawn: await drawing(), cells: { ...CELLS, heights }, frames: DRAWN }), error => error.problem === undefined && /整表模板无效/.test(error.message));
});

test("user: Given a tilted view's front and back sheets drawn exactly as their templates stand the character, When both are packed, Then the back is the same body as the front, not a larger one", async () => {
  // A channel that follows the template draws, in each cell, a figure filling that cell's skeleton box about the pivot.
  // The back's skeleton is shorter than the front's in the same pose (the front's feet point toward the camera), so the
  // same body packs to each frame's own skeleton height: back over front as their skeletons are, for every frame.
  const stance = structuredClone(STANCE);
  const poses = [stance, { ...stance, hips: { forward: -10, up: 30 }, torso: { lean: 35, turn: 0 } }, { ...stance, leftFoot: { out: 8, forward: 24, up: 0 }, rightFoot: { out: 8, forward: -26, up: 14 } }, { ...stance, leftHand: { out: 10, forward: 0, up: 120 }, rightHand: { out: 10, forward: 0, up: 120 } }];
  const frames = poses.map((_, index) => ({ name: `f${index}`, durationMs: 90, contact: "ground" }));
  for (const view of ["isometric", "top-down"]) {
    const facing = async side => {
      const template = spriteTemplate({ poses, heads: 6.5, view, facing: side }), cellWidth = template.width / template.columns, cellHeight = template.height / template.rows;
      const shapes = poses.map((pose, index) => {
        const { box } = rigFigure(pose, 6.5, view, side), unit = template.heights[index] * cellHeight / (box.bottom - box.top);
        const x = (index % template.columns + template.pivot.x) * cellWidth, y = (Math.floor(index / template.columns) + template.pivot.y) * cellHeight;
        return [Math.round(x + box.left * unit), Math.round(y + box.top * unit), Math.round((box.right - box.left) * unit), Math.round((box.bottom - box.top) * unit)];
      });
      const { columns, rows, pivot, standing, heights } = template;
      return { drawn: await canvas(template.width, template.height, shapes), cells: { columns, rows, pivot, standing, heights }, frames };
    };
    const front = await facing("front"), back = await facing("back");
    const { sheet, atlas } = await packSpriteSheet({ ...front, anchorHeight: 192, back });
    const image = await pixels(sheet);
    for (const [index, pose] of poses.entries()) {
      const ahead = content(image, atlas.frames[`f${index}`].frame).height, behind = content(image, atlas.frames[`back/f${index}`].frame).height;
      const skeleton = side => { const { box } = rigFigure(pose, 6.5, view, side); return box.bottom - box.top; };
      near(behind, ahead * skeleton("back") / skeleton("front"), 2, `${view} frame ${index + 1}: back height against the front`);
    }
  }
});

test("user's drawn sheet that cannot be cut fails by naming what is wrong, and is checked the same way when it is generated", async () => {
  // Given sheets with a missing frame, two frames joined, an opaque background, a figure cut by the canvas edge, or unreadable bytes, When they are admitted or packed, Then each fails with its problem and a message that says which frame.
  const cases = [
    [await drawing(FIGURES.slice(0, 3)), "empty", /第 4 帧没有画出来/],
    [await drawing(FIGURES, [[origin(0)[0], origin(0)[1] - 60, 200, 8]]), "extra", /第 1 帧与第 2 帧连在一起/],
    [await drawing(FIGURES, [], { background: 255 }), "opaque", /未返回透明图/],
    [await drawing([[-100, -104, 60, 104], ...FIGURES.slice(1)]), "edge", /裁切/],
    [Buffer.from("not an image"), "unreadable", /无法读取/],
  ];
  for (const [image, problem, pattern] of cases) {
    await assert.rejects(admitSpriteDrawing(image, CELLS, 4), error => error.problem === problem && pattern.test(error.message), problem);
    await assert.rejects(packSpriteSheet({ drawn: image, cells: CELLS, frames: DRAWN }), error => error.problem === problem && pattern.test(error.message) && error.frame === "sheet", `${problem} when packed`);
  }
  await assert.rejects(packSpriteSheet({ drawn: await drawing(), cells: CELLS, frames: DRAWN, back: { drawn: await drawing(FIGURES.slice(0, 2)), cells: CELLS, frames: DRAWN } }),
    error => error.problem === "empty" && /^背面整表：第 3 帧没有画出来/.test(error.message) && error.frame === "back/sheet");
  const admitted = await admitSpriteDrawing(await drawing(), CELLS, 4);
  assert.deepEqual([admitted.width, admitted.height, admitted.frames.length], [400, 480, 4]);
  assert.deepEqual(admitted.frames[0], { x: 70, y: 76, width: 60, height: 104 });
});

test("user's drawn sheet with fewer frames than cells ignores the cells left over", async () => {
  // Given a 2 × 2 template used for three frames and a doodle in the fourth cell, When the sheet is packed, Then three frames come out and the doodle is not part of any.
  const { atlas } = await packSpriteSheet({ drawn: await drawing(), cells: CELLS, frames: DRAWN.slice(0, 3) });
  assert.deepEqual(Object.keys(atlas.frames), ["contact", "down", "push"]);
});
