import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { STANCE, rigFigure } from "../lib/sprite-rig.ts";
import { SPRITE_ANCHOR_LAYOUT, spriteSheetLayout, spriteTemplate } from "../lib/sprite-template.ts";

const pose = changes => ({ ...structuredClone(STANCE), ...changes });
// A stride, a crouch with the arms spread, and a reach overhead: together wider and taller than the stance.
const POSES = [
  STANCE,
  pose({ leftFoot: { out: 8, forward: 28, up: 0 }, rightFoot: { out: 8, forward: -30, up: 18 }, leftHand: { out: 14, forward: -20, up: 55 }, rightHand: { out: 13, forward: 22, up: 66 } }),
  pose({ hips: { forward: -10, up: 22 }, torso: { lean: 40, turn: 0 }, leftHand: { out: 34, forward: 10, up: 30 }, rightHand: { out: 34, forward: 10, up: 30 } }),
  pose({ leftHand: { out: 10, forward: 0, up: 128 }, rightHand: { out: 10, forward: 0, up: 128 } }),
];
const badRequest = pattern => error => error.status === 400 && pattern.test(error.message);

async function raster(svg) {
  const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
// Limb ink: the saturated red and blue the limbs are drawn in, nothing else on the template is.
const limb = ({ data, width }, x, y) => { const at = (y * width + x) * 4, r = data[at], g = data[at + 1], b = data[at + 2]; return Math.max(r, b) - g > 70 && Math.abs(r - b) > 70; };

test("user's sheet is laid out by its frame count on a canvas every channel can draw", () => {
  // Given 4 to 8 frames, When the sheet is laid out, Then 4 frames take 2×2 on a square, 5–6 take 3×2 and 7–8 take 4×2 on 3:2; any other count is refused.
  assert.deepEqual(spriteSheetLayout(4), { columns: 2, rows: 2, width: 1024, height: 1024, aspectRatio: "1:1" });
  for (const count of [5, 6]) assert.deepEqual(spriteSheetLayout(count), { columns: 3, rows: 2, width: 1536, height: 1024, aspectRatio: "3:2" });
  for (const count of [7, 8]) assert.deepEqual(spriteSheetLayout(count), { columns: 4, rows: 2, width: 1536, height: 1024, aspectRatio: "3:2" });
  for (const count of [0, 3, 9, 4.5, "6"]) assert.throws(() => spriteSheetLayout(count), badRequest(/帧数/));
});

test("user: Given poses of different height, When the template is drawn, Then it says how tall each cell's skeleton is, as a share of the cell", () => {
  // The packer compares these with what was drawn to bring two facings to one size, so they are the stick figure's own height: head top to its lowest point.
  for (const [view, facing] of [["platformer", "front"], ["isometric", "front"], ["isometric", "back"], ["top-down", "back"]]) {
    const poses = [STANCE, ...POSES], template = spriteTemplate({ poses, heads: 5, view, facing });
    const cellHeight = template.height / template.rows, upright = rigFigure(STANCE, 5, view, facing).box, unit = template.standing * cellHeight / (upright.bottom - upright.top);
    assert.equal(template.heights.length, poses.length);
    assert.ok(Math.abs(template.heights[0] - template.standing) < 1e-9, "the neutral stance is as tall as `standing`");
    for (const [index, pose] of poses.entries()) {
      const { box } = rigFigure(pose, 5, view, facing);
      assert.ok(Math.abs(template.heights[index] - (box.bottom - box.top) * unit / cellHeight) < 1e-9, `${view} ${facing} cell ${index + 1}`);
    }
  }
});

test("user's pose template stands every frame on the same point of its cell, at one scale, inside the cell", async () => {
  // Given four poses of different reach, When the template is drawn for each view, Then every cell holds one stick figure drawn about the shared pivot at the shared scale, with a clear margin to the cell's edge.
  for (const view of ["platformer", "isometric", "top-down"]) {
    const template = spriteTemplate({ poses: POSES, heads: 5, view });
    const { columns, rows, width, height, pivot, standing } = template;
    assert.deepEqual({ columns, rows, width, height }, { columns: 2, rows: 2, width: 1024, height: 1024 });
    const image = await raster(template.svg);
    assert.deepEqual([image.width, image.height], [width, height]);
    // `standing` is the neutral stance's drawn height as a share of the cell, so it gives back the template's scale.
    const upright = rigFigure(STANCE, 5, view).box, cellWidth = width / columns, cellHeight = height / rows, unit = standing * cellHeight / (upright.bottom - upright.top);
    for (const [index, each] of POSES.entries()) {
      const left = (index % columns) * cellWidth, top = Math.floor(index / columns) * cellHeight, { box } = rigFigure(each, 5, view);
      let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1;
      for (let y = top; y < top + cellHeight; y++) for (let x = left; x < left + cellWidth; x++) {
        if (!limb(image, x, y)) continue;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
      assert.ok(maxX >= 0, `${view} cell ${index + 1} holds a figure`);
      // The limbs lie inside the figure's box placed at the pivot, and reach its lowest point (a foot).
      const originX = left + pivot.x * cellWidth, originY = top + pivot.y * cellHeight, slack = unit * 4;
      assert.ok(minX >= originX + box.left * unit - slack && maxX <= originX + box.right * unit + slack, `${view} cell ${index + 1} is drawn about the pivot across`);
      assert.ok(minY >= originY + box.top * unit - slack && maxY <= originY + box.bottom * unit + slack, `${view} cell ${index + 1} is drawn about the pivot down`);
      assert.ok(Math.abs(maxY - (originY + box.bottom * unit)) <= slack, `${view} cell ${index + 1}'s lowest foot is where the rig puts it`);
      // Room for hair, clothes and props beyond the skeleton.
      const marginX = cellWidth * 0.08, marginY = cellHeight * 0.08;
      assert.ok(originX + box.left * unit >= left + marginX && originX + box.right * unit <= left + cellWidth - marginX, `${view} cell ${index + 1} keeps a side margin`);
      assert.ok(originY + box.top * unit >= top + marginY && originY + box.bottom * unit <= top + cellHeight - marginY, `${view} cell ${index + 1} keeps a top and bottom margin`);
    }
  }
});

test("user's anchor gets a one-cell stance template, and the back facing its own", async () => {
  // Given the neutral stance, When the anchor's template is drawn front and back, Then each is one 3:4 cell with one figure, and the back differs from the front.
  const front = spriteTemplate({ poses: [STANCE], heads: 3, view: "isometric", layout: SPRITE_ANCHOR_LAYOUT });
  const back = spriteTemplate({ poses: [STANCE], heads: 3, view: "isometric", facing: "back", layout: SPRITE_ANCHOR_LAYOUT });
  assert.deepEqual({ columns: front.columns, rows: front.rows, width: front.width, height: front.height, aspectRatio: front.aspectRatio }, { columns: 1, rows: 1, width: 768, height: 1024, aspectRatio: "3:4" });
  assert.notEqual(front.svg, back.svg);
  const image = await raster(front.svg);
  let ink = 0;
  for (let y = 0; y < image.height; y += 2) for (let x = 0; x < image.width; x += 2) if (limb(image, x, y)) ink++;
  assert.ok(ink > 200, "the stance is drawn");
});

test("user's template is refused when the poses do not fit the layout or the view has no such facing", () => {
  // Given a layout of four cells, When five poses or none are given, or a back facing for 横版, Then the template fails with status 400.
  assert.throws(() => spriteTemplate({ poses: [...POSES, STANCE], heads: 5, view: "isometric", layout: spriteSheetLayout(4) }), badRequest(/姿态/));
  assert.throws(() => spriteTemplate({ poses: [], heads: 5, view: "isometric", layout: SPRITE_ANCHOR_LAYOUT }), badRequest(/姿态/));
  assert.throws(() => spriteTemplate({ poses: POSES, heads: 5, view: "platformer", facing: "back" }), badRequest(/横版不提供背面朝向/));
});

test("user's template is drawn under the tilt it is given, ground mark included", () => {
  // Given a 俯视 stance, When the template is asked for under an earlier plan's 62° camera, Then both the figure and the ground mark differ from today's, and today's tilt gives today's template.
  const today = spriteTemplate({ poses: [STANCE], heads: 3, view: "top-down", layout: SPRITE_ANCHOR_LAYOUT });
  const then = spriteTemplate({ poses: [STANCE], heads: 3, view: "top-down", layout: SPRITE_ANCHOR_LAYOUT, tilt: 62 });
  assert.notEqual(then.svg, today.svg);
  assert.ok(then.standing < today.standing || then.pivot.y !== today.pivot.y, "the steeper camera stands the character differently in its cell");
  const depth = svg => Number(/<ellipse[^>]* ry="([\d.]+)"/.exec(svg)[1]) / Number(/<ellipse[^>]* rx="([\d.]+)"/.exec(svg)[1]);
  assert.ok(Math.abs(depth(then.svg) - Math.sin(62 * Math.PI / 180)) < 0.01, "the ground circle is as deep as that camera sees it");
  assert.ok(Math.abs(depth(today.svg) - Math.sin(55 * Math.PI / 180)) < 0.01);
  assert.throws(() => spriteTemplate({ poses: [STANCE], heads: 3, view: "top-down", layout: SPRITE_ANCHOR_LAYOUT, tilt: 120 }), badRequest(/镜头俯角无效/));
});
