import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { admitSpriteFrame, packSpriteSheet } from "../bridge/sprite-sheet.ts";
import { readSpriteAtlas } from "../lib/sprite-atlas.ts";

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
