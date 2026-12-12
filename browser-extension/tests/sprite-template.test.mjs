import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
    // `standing` is the front's neutral stance in both facings: one yardstick, so the packer sizes both alike.
    const cellHeight = template.height / template.rows, upright = rigFigure(STANCE, 5, view).box, unit = template.standing * cellHeight / (upright.bottom - upright.top);
    assert.equal(template.heights.length, poses.length);
    if (facing === "front") assert.ok(Math.abs(template.heights[0] - template.standing) < 1e-9, "the neutral stance is as tall as `standing`");
    for (const [index, pose] of poses.entries()) {
      const { box } = rigFigure(pose, 5, view, facing);
      assert.ok(Math.abs(template.heights[index] - (box.bottom - box.top) * unit / cellHeight) < 1e-9, `${view} ${facing} cell ${index + 1}`);
    }
  }
});

// 角色自己的站姿（docs/plans/sprite-pose-sheet.md §3.5）：四足、佝偻的角色站着时不是直立人台的高度，打包按它站着的高度定大小。
const ON_ALL_FOURS = {
  hips: { forward: -14, up: 33 }, torso: { lean: 90, turn: 0 }, head: { nod: -75, turn: 0 },
  leftHand: { out: 9, forward: 15, up: 0, turn: 0, pitch: 0 }, rightHand: { out: 9, forward: 15, up: 0, turn: 0, pitch: 0 },
  leftFoot: { out: 8, forward: -22, up: 0, turn: 0, pitch: -55 }, rightFoot: { out: 8, forward: -22, up: 0, turn: 0, pitch: -55 },
};

test("user: Given a character whose own stance is not the upright mannequin, When its template is drawn, Then `standing` is that stance's height in both facings; without a stance it is the upright one's as before", () => {
  const detail = { foot: 0.8, hand: 0.6 }, poses = [ON_ALL_FOURS, ...[30, 31, 32].map(up => ({ ...ON_ALL_FOURS, hips: { forward: -14, up } }))];
  for (const [view, facing] of [["platformer", "front"], ["isometric", "front"], ["isometric", "back"]]) {
    const own = spriteTemplate({ poses, heads: 4, view, facing, detail, stance: ON_ALL_FOURS }), before = spriteTemplate({ poses, heads: 4, view, facing, detail });
    const cellHeight = own.height / own.rows, unit = own.standing * cellHeight / (rigFigure(ON_ALL_FOURS, 4, view, "front", undefined, detail).box.bottom - rigFigure(ON_ALL_FOURS, 4, view, "front", undefined, detail).box.top);
    if (facing === "front") assert.ok(Math.abs(own.heights[0] - own.standing) < 1e-9, `${view}: the stance cell is as tall as \`standing\``);
    assert.ok(unit > 0 && own.standing < before.standing, `${view} ${facing}: on all fours it stands lower than the upright mannequin`);
    // The stance changes only the yardstick: the cells, the scale and the drawing are the same.
    assert.deepEqual({ ...own, standing: 0 }, { ...before, standing: 0 }, `${view} ${facing}`);
    const upright = rigFigure(STANCE, 4, view, "front", undefined, detail).box;
    assert.ok(Math.abs(before.standing - (upright.bottom - upright.top) * unit / cellHeight) < 1e-9, `${view} ${facing}: without a stance the yardstick is the upright mannequin`);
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

// 两个朝向一样大（docs/plans/sprite-pose-sheet.md §4.3）：正面与背面的模板共用一个比例尺与站立点，`standing` 都取正面中立站姿的高度。
// The colours a template draws limbs in: each `<line>`'s stroke, by count.
const strokes = svg => [...svg.matchAll(/<line [^>]*stroke="(#[0-9a-f]{6})"/g)].map(match => match[1]);
const rgb = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
const lightness = hex => rgb(hex).reduce((sum, value) => sum + value, 0);

test("user: Given a character seen side-on, When its template is drawn, Then the limbs on the far side of its body are a deeper shade of their own red or blue, the deeper the further the body is turned from the camera, so a channel can tell which leg is behind even where the near and far legs make the same shape; a plan stored before hand and foot sizes keeps both sides one shade", () => {
  const detail = { hand: 0.75, foot: 1 };
  // A channel drew a dog's walk with the light near legs doing in frames 5–8 what they did in 1–4: red and blue alone did
  // not say which of two same-shaped legs was the far one.
  const redOrBlue = hex => { const [r, g, b] = rgb(hex); return r - g > 70 && r - b > 70 ? "red" : b - g > 70 && b - r > 70 ? "blue" : undefined; };
  const sides = svg => {
    const byHue = { red: new Set(), blue: new Set() };
    for (const colour of strokes(svg)) { const hue = redOrBlue(colour); if (hue) byHue[hue].add(colour); }
    return byHue;
  };
  // Side-on, facing right: the right side (red) is near, the left (blue) behind the body.
  const side = sides(spriteTemplate({ poses: [STANCE], heads: 6.5, view: "platformer", layout: SPRITE_ANCHOR_LAYOUT, detail }).svg);
  assert.deepEqual([...side.red], ["#e03131"], "the near side keeps its full red");
  assert.equal(side.blue.size, 1, "one shade for the far side's limbs");
  const [far] = side.blue;
  assert.ok(lightness(far) < lightness("#1c7ed6") * 0.75, `the far side is a deeper blue: ${far}`);
  // Turned three-quarters, the far side is deeper than full colour but not as deep as side-on.
  const turned = sides(spriteTemplate({ poses: [STANCE], heads: 6.5, view: "isometric", layout: SPRITE_ANCHOR_LAYOUT, detail }).svg);
  const [halfway] = turned.blue;
  assert.deepEqual([...turned.red], ["#e03131"]);
  assert.ok(lightness(far) < lightness(halfway) && lightness(halfway) < lightness("#1c7ed6"), `three-quarters: ${halfway}`);
  // Seen from above, the body is turned less from the camera than three-quarters: lighter still, though not full colour.
  const above = sides(spriteTemplate({ poses: [STANCE], heads: 6.5, view: "top-down", layout: SPRITE_ANCHOR_LAYOUT, detail }).svg);
  const [higher] = above.blue;
  assert.ok(lightness(halfway) < lightness(higher) && lightness(higher) < lightness("#1c7ed6"), `top-down: ${higher}`);
  // Failure path: a plan stored before sizes draws side-on as it always did, both sides at full colour.
  const old = sides(spriteTemplate({ poses: [STANCE], heads: 6.5, view: "platformer", layout: SPRITE_ANCHOR_LAYOUT }).svg);
  assert.deepEqual([[...old.red], [...old.blue]], [["#e03131"], ["#1c7ed6"]], "stored before sizes");
});

const skull = svg => [...svg.matchAll(/<circle cx="[\d.]+" cy="[\d.]+" r="([\d.]+)" fill="#dee2e6"/g)].map(match => Number(match[1]));

test("user: Given a tilted view and a task with a back facing, When the front and back templates are drawn for the same poses, Then both draw the character at one scale about one point, and both say the front stance is how tall it stands", () => {
  for (const view of ["isometric", "top-down"]) for (const [label, poses, layout] of [["anchor", [STANCE], SPRITE_ANCHOR_LAYOUT], ["sheet", POSES, undefined]]) {
    const front = spriteTemplate({ poses, heads: 6.5, view, layout, back: true }), back = spriteTemplate({ poses, heads: 6.5, view, facing: "back", layout });
    const name = `${view} ${label}`;
    assert.deepEqual(back.pivot, front.pivot, `${name}: one standing point`);
    assert.equal(back.standing, front.standing, `${name}: one standing height`);
    assert.deepEqual(skull(back.svg), skull(front.svg), `${name}: the head is drawn the same size`);
    // The scale is the front stance's: its drawn height over its rig height.
    const cellHeight = front.height / front.rows, upright = rigFigure(STANCE, 6.5, view).box, unit = front.standing * cellHeight / (upright.bottom - upright.top);
    for (const [index, pose] of poses.entries()) {
      const { box } = rigFigure(pose, 6.5, view, "back");
      assert.ok(Math.abs(back.heights[index] - (box.bottom - box.top) * unit / cellHeight) < 1e-9, `${name}: back cell ${index + 1} at the shared scale`);
    }
  }
  // Failure path: a back drawn as though the task had no back facing is refused, not drawn at a scale of its own.
  assert.throws(() => spriteTemplate({ poses: POSES, heads: 6.5, view: "isometric", facing: "back", back: false }), badRequest(/背面/));
  // A side view has no back: its template is sized by its own poses, as before.
  const side = spriteTemplate({ poses: [STANCE], heads: 6.5, view: "platformer", layout: SPRITE_ANCHOR_LAYOUT });
  const own = rigFigure(STANCE, 6.5, "platformer").box;
  assert.ok(Math.abs(side.standing - 0.72 * (own.bottom - own.top) / (Math.max(0, own.bottom) - Math.min(0, own.top))) < 1e-9, "the side stance fills its cell's height, ground point included, as before");
});

test("user: Given a tilted view and a task without a back facing, When its templates are drawn, Then they are sized by the front poses alone, as they were before back facings shared a scale", () => {
  for (const view of ["isometric", "top-down"]) for (const [label, poses, layout] of [["anchor", [STANCE], SPRITE_ANCHOR_LAYOUT], ["sheet", POSES, undefined]]) {
    const name = `${view} ${label}`, alone = spriteTemplate({ poses, heads: 6.5, view, layout }), shared = spriteTemplate({ poses, heads: 6.5, view, layout, back: true });
    // The widest or tallest reach of the front poses alone, ground point included, fills its cell to the usual margin.
    const figures = poses.map(pose => rigFigure(pose, 6.5, view).box), cellWidth = alone.width / alone.columns, cellHeight = alone.height / alone.rows;
    const reach = figures.reduce((all, box) => ({ left: Math.min(all.left, box.left), right: Math.max(all.right, box.right), top: Math.min(all.top, box.top), bottom: Math.max(all.bottom, box.bottom) }), { left: 0, right: 0, top: 0, bottom: 0 });
    const upright = rigFigure(STANCE, 6.5, view).box, unit = alone.standing * cellHeight / (upright.bottom - upright.top);
    assert.ok(Math.abs(Math.max((reach.right - reach.left) * unit / cellWidth, (reach.bottom - reach.top) * unit / cellHeight) - 0.72) < 1e-9, `${name}: the front's own reach fills the cell`);
    assert.ok(Math.abs(alone.pivot.x * cellWidth - (cellWidth / 2 - (reach.left + reach.right) / 2 * unit)) < 1e-6, `${name}: centred on the front's own reach`);
    assert.ok(alone.standing >= shared.standing, `${name}: never smaller than when it shares its scale with a back`);
  }
});

test("user: Given a character's hand and foot sizes, When the template is drawn, Then each hand reaches its fingertips and each foot its heel and toe; without sizes it is drawn as before", async () => {
  const sizes = { foot: 1, hand: 0.75 };
  const reaching = { ...structuredClone(STANCE), rightHand: { out: 14, forward: 30, up: 70, turn: 0, pitch: 0 }, leftHand: { out: 16, forward: 0, up: 47, turn: 0, pitch: -90 },
    leftFoot: { out: 8, forward: 0, up: 0, turn: 0, pitch: 0 }, rightFoot: { out: 8, forward: 0, up: 0, turn: 0, pitch: 0 } };
  const sized = spriteTemplate({ poses: [reaching], heads: 6.5, view: "platformer", layout: SPRITE_ANCHOR_LAYOUT, detail: sizes });
  const plain = spriteTemplate({ poses: [reaching], heads: 6.5, view: "platformer", layout: SPRITE_ANCHOR_LAYOUT });
  const { joints } = rigFigure(reaching, 6.5, "platformer", "front", undefined, sizes);
  const upright = rigFigure(STANCE, 6.5, "platformer", "front", undefined, sizes).box, unit = sized.standing * sized.height / (upright.bottom - upright.top);
  const pixel = (template, point, share = 1, from = point) => [
    Math.round(template.pivot.x * template.width + (from.x + (point.x - from.x) * share) * unit),
    Math.round(template.pivot.y * template.height + (from.y + (point.y - from.y) * share) * unit)];
  const image = await raster(sized.svg);
  // Most of the way from the wrist to the fingertips is red ink: the hand is drawn, not just a dot at the wrist.
  assert.ok(limb(image, ...pixel(sized, joints.rightFingertip, 0.8, joints.rightWrist)), "the right hand reaches toward its fingertips");
  assert.ok(limb(image, ...pixel(sized, joints.rightToe, 0.9, joints.rightHeel)), "the right foot runs to its toe");
  assert.ok(limb(image, ...pixel(sized, joints.rightHeel, 0.1, joints.rightToe)), "the right foot starts at its heel");
  // Sizes change the figure; a pose's directions alone do not.
  assert.notEqual(sized.svg, plain.svg);
  const undirected = { ...structuredClone(STANCE), rightHand: { out: 14, forward: 30, up: 70 } };
  assert.equal(plain.svg, spriteTemplate({ poses: [undirected], heads: 6.5, view: "platformer", layout: SPRITE_ANCHOR_LAYOUT }).svg);
  // A sized figure draws a wedge for each foot and a stub for each hand; without sizes a hand is a dot and a foot a line.
  const hands = svg => (svg.match(/<circle [^>]*fill="#[0-9a-f]{6}"\/>/g) ?? []).length, wedges = svg => (svg.match(/<path /g) ?? []).length;
  assert.deepEqual([hands(sized.svg), wedges(sized.svg)], [0, 2], "sized: two foot wedges, no hand dots");
  assert.deepEqual([hands(plain.svg), wedges(plain.svg)], [2, 0], "without sizes: two hand dots, no wedges");
  // Sizes a character cannot have are refused, like a head count out of range.
  assert.throws(() => spriteTemplate({ poses: [STANCE], heads: 6.5, view: "platformer", layout: SPRITE_ANCHOR_LAYOUT, detail: { foot: 3, hand: 0.7 } }), badRequest(/手脚尺寸无效/));
});

test("user: Given a task planned before hand and foot sizes and without a back facing, When its templates are drawn today, Then they are the very images drawn before sizes existed", () => {
  // Hashes of the templates the rig drew before hands and feet had sizes (b130225).
  const hop = pose({ hips: { forward: 2, up: 60 }, rightHand: { out: 14, forward: 20, up: 98 }, leftFoot: { out: 9, forward: 6, up: 20 }, rightFoot: { out: 9, forward: -4, up: 12 } });
  const sha = svg => createHash("sha256").update(svg).digest("hex").slice(0, 16);
  for (const [view, anchor, sheet] of [["platformer", "088fa39a763b2e20", "b07859c7025bbaee"], ["isometric", "3bd045f995c88140", "a0a99955be4d04f3"], ["top-down", "d49eb2245afb3125", "9c5ce6cbfecd2c33"]]) {
    assert.equal(sha(spriteTemplate({ poses: [STANCE], heads: 3, view, layout: SPRITE_ANCHOR_LAYOUT }).svg), anchor, `${view}: the 定稿帧 template`);
    assert.equal(sha(spriteTemplate({ poses: [STANCE, hop, STANCE, hop], heads: 7.5, view }).svg), sheet, `${view}: the sheet template`);
  }
});

// 原地踩定的拼表（docs/plans/sprite-pose-sheet.md §7）：只有模板上每帧最低处都是同一只踩定的脚尖或脚跟、位置不动时，
// 各帧最低的墨迹才是那只脚，拼表才能把它们放到一条线上。后脚踮起时从背后看抬起的脚跟原本最低，手伸到脚前比脚还低，
// 这两种都不标，照模板的落点放。
const reach = (out, forward, up, turn, pitch) => ({ out, forward, up, turn, pitch });
const crouch = (hips, lean, nod, leftHand, rightHand, rightFoot) => ({
  hips: { forward: hips[0], up: hips[1] }, torso: { lean, turn: 0 }, head: { nod, turn: 0 },
  leftHand: reach(...leftHand), rightHand: reach(...rightHand), leftFoot: reach(9, 3, 0, 0, 0), rightFoot: reach(...rightFoot),
});
// The skill's 下蹲够地: the rear foot rolls onto its toes (pitch −15, −35) and both hands reach in front of the feet.
const SQUAT = [
  crouch([0, 51], 8, 20, [17, 2, 47, 0, -90], [17, 2, 47, 0, -90], [9, -3, 0, 0, 0]),
  crouch([-8, 38], 34, 18, [13, 20, 30, 0, -60], [10, 20, 30, 0, -60], [9, -3, 0, 0, -15]),
  crouch([-11, 24], 42, 16, [10, 14, 12, 0, -80], [4, 14, 12, 0, -80], [9, -3, 0, 0, -35]),
  crouch([-6, 40], 26, 10, [14, 14, 36, 0, -60], [12, 14, 36, 0, -60], [9, -3, 0, 0, -15]),
];
test("user: Given poses whose feet both stay where the first put them, When the sheet template is drawn, Then its cells are marked planted only for a facing where one planted toe or heel is the lowest point of every frame and never moves: a raised heel that was lowest (下蹲够地 from behind), a hand reaching lower than the feet, or a foot that steps leaves them unmarked", () => {
  const draw = (poses, facing) => spriteTemplate({ poses, heads: 7, view: "top-down", facing, back: true, detail: { hand: 0.75, foot: 1 } });
  const handsHigh = SQUAT.map(pose => ({ ...pose, leftHand: { ...pose.leftHand, up: Math.max(30, pose.leftHand.up) }, rightHand: { ...pose.rightHand, up: Math.max(30, pose.rightHand.up) } }));
  const flat = handsHigh.map(pose => ({ ...pose, rightFoot: { ...pose.rightFoot, pitch: 0 } }));
  // Feet flat, hands above the feet: the front's lowest point is the planted toe, the back's the planted heel, in every frame.
  assert.equal(draw(flat, "front").planted, true, "front, feet flat");
  assert.equal(draw(flat, "back").planted, true, "back, feet flat");
  // The rear foot rolls onto its toes: from the front its toe stays lowest and still; from behind the heel that was lowest rises.
  assert.equal(draw(handsHigh, "front").planted, true, "front, the toe stays down");
  assert.equal(draw(handsHigh, "back").planted, undefined, "back, the lowest heel rises");
  // As written in the skill, the deep squat's fingertips reach lower than the toes.
  assert.equal(draw(SQUAT, "front").planted, undefined, "front, a hand below the feet");
  assert.equal(draw(SQUAT, "back").planted, undefined, "back");
  // A foot that steps is not planted, whichever point is lowest.
  const stepping = flat.map((pose, index) => index === 2 ? { ...pose, leftFoot: { ...pose.leftFoot, forward: 9 } } : pose);
  assert.equal(draw(stepping, "front").planted, undefined, "a foot steps");
  const lifted = { ...STANCE, leftFoot: { ...STANCE.leftFoot, up: 6 } }, low = { ...STANCE, hips: { forward: 0, up: 40 } };
  assert.equal(spriteTemplate({ poses: [STANCE, lifted, STANCE, lifted], heads: 7, view: "isometric" }).planted, undefined, "a foot lifts");
  assert.equal(spriteTemplate({ poses: [STANCE, low, STANCE, low], heads: 7, view: "isometric" }).planted, true, "an unsized character crouching on flat feet");
});

test("user: Given poses whose feet both stay where the first put them, When the sheet template is drawn, Then its planted cells say which columns each planted foot stands in — its own heel to toe and a little either side, whatever the character's stance, not the rest of the cell, where a tail or a held thing may hang lower — and cells that are not planted say none", () => {
  const detail = { hand: 0.75, foot: 1 };
  const draw = (poses, facing) => spriteTemplate({ poses, heads: 7, view: "top-down", facing, back: true, detail });
  const handsHigh = SQUAT.map(pose => ({ ...pose, leftHand: { ...pose.leftHand, up: Math.max(30, pose.leftHand.up) }, rightHand: { ...pose.rightHand, up: Math.max(30, pose.rightHand.up) } }));
  const flat = handsHigh.map(pose => ({ ...pose, rightFoot: { ...pose.rightFoot, pitch: 0 } }));
  for (const facing of ["front", "back"]) {
    const template = draw(flat, facing), cellWidth = template.width / template.columns, cellHeight = template.height / template.rows;
    const upright = rigFigure(STANCE, 7, "top-down", "front", undefined, detail).box, unit = template.standing * cellHeight / (upright.bottom - upright.top);
    const joints = rigFigure(flat[0], 7, "top-down", facing, undefined, detail).joints, at = joint => template.pivot.x + joints[joint].x * unit / cellWidth;
    assert.equal(template.soles.length, 2, facing);
    for (const side of ["left", "right"]) {
      const xs = [`${side}Heel`, `${side}Toe`, `${side}Ankle`].map(at), [from, to] = template.soles[side === "left" ? 0 : 1];
      assert.ok(from < Math.min(...xs) && Math.max(...xs) < to, `${facing}: the ${side} range holds the ${side} foot from heel to toe`);
      // A little either side: no more than 5 rig units (5% of the upright height, before the camera foreshortens it) beyond the foot.
      const slack = 5 * unit / cellWidth;
      assert.ok(Math.min(...xs) - from < slack && to - Math.max(...xs) < slack, `${facing}: the ${side} range ends close to the foot`);
    }
    // The character's own stance changes how tall it stands, not where its feet are.
    const hunched = spriteTemplate({ poses: flat, heads: 7, view: "top-down", facing, back: true, detail, stance: { ...STANCE, hips: { forward: 0, up: 40 } } });
    assert.deepEqual(hunched.soles, template.soles, `${facing}: a hunched stance`);
  }
  // Unplanted cells have no soles: the back's lowest heel rises, a hand reaches below the feet.
  assert.equal(draw(handsHigh, "back").soles, undefined);
  assert.equal(draw(SQUAT, "front").soles, undefined);
});
