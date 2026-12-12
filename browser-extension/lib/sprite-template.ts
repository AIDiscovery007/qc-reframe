// 互动精灵的姿态模板 Sprite Template（docs/plans/sprite-pose-sheet.md §4）：把一组姿态画成一张带格子的火柴人图，
// 交给生图模型当第二张参考图。模型照着它在每格里画角色，所以模板同时决定了整表的布局、每帧的姿态、角色的大小和落点；
// 切帧与拼表（bridge/sprite-sheet.ts）只认这里给出的格子，不再从画面里猜。纯计算，输出 SVG 文本。
import type { SpriteView } from "./creation-modes.ts";
import { LIMITS } from "./creation-modes.ts";
import { RIG_CAMERAS, STANCE, plantedEnds, rigFigure, type RigDetail, type RigFacing, type RigFigure, type RigJoint, type SpritePose } from "./sprite-rig.ts";

/** 一张模板的画布：几列几行等大的格子，画布的像素尺寸与交给通道的画面比例。 */
export type SpriteLayout = Readonly<{ columns: number; rows: number; width: number; height: number; aspectRatio: "1:1" | "3:2" | "3:4" }>;
/**
 * 模板上的格子：切帧与拼表靠它对位。`pivot` 是角色站立处在每格里的位置（占格宽、格高的比例），
 * `standing` 是角色以自己的站姿（计划写的 `character.stance`；没写站姿的旧计划是直立的人台站姿）正面站着时在这个机位下画出来的高度占格高的比例（一组全是蹲姿的帧里它可以大于 1）；
 * 背面的模板也取正面的站姿高度，因为两个朝向画的是同一个身体、同一个比例尺。
 * `heights` 是每格骨架自己的高度（头顶到最低处）占格高的比例，按帧序；拼表拿它与画出来的高度相比，让两个朝向一样大。
 * `planted` 表示这个朝向上每帧最低的一点都是同一处踩定的脚尖或脚跟（两只脚每帧都踩在第 1 帧的位置，最低处既不抬起、也不是手），
 * 拼表时各帧最低的墨迹落在同一条线上；没有它的格子各帧照模板的落点放。`soles` 随 `planted` 一起给出：每只踩定的脚（或撑地的手）
 * 从脚跟到脚尖、两边各放宽骨架单位 4（直立人台站高的 4%）的横向范围（占格宽的比例，与 `pivot.x` 同一量法），拼表只在这些列里找最低的墨迹，
 * 两脚之间或脚外垂得更低的尾巴、披风下摆与手持物不当作脚底；只有 `planted`、没有 `soles` 的旧格子仍在整帧里找。
 * 随生成记录冻结，之后模板的画法再变也不影响已生成的整表；此前冻结的格子没有 `heights`，也没有 `planted`，
 * 更早冻结的背面格子的 `standing` 是背面站姿自己的高度。
 */
export type SpriteCells = Readonly<{
  columns: number; rows: number; pivot: Readonly<{ x: number; y: number }>; standing: number; heights?: readonly number[]; planted?: true;
  soles?: readonly (readonly [number, number])[];
}>;
export type SpriteTemplate = SpriteLayout & SpriteCells & { heights: readonly number[]; svg: string };

const fail = (message: string) => Object.assign(new Error(message), { status: 400 });

/** 定稿帧的站姿模板：一格，竖幅。 */
export const SPRITE_ANCHOR_LAYOUT: SpriteLayout = Object.freeze({ columns: 1, rows: 1, width: 768, height: 1024, aspectRatio: "3:4" });
const SQUARE = { width: 1024, height: 1024, aspectRatio: "1:1" } as const, WIDE = { width: 1536, height: 1024, aspectRatio: "3:2" } as const;

/**
 * The canvas a sheet of `frameCount` frames is drawn on: two rows, on a size every image channel offers.
 * Throws (status 400) for a count outside the frame limits.
 */
export function spriteSheetLayout(frameCount: number): SpriteLayout {
  const { min, max } = LIMITS.sprite.frames;
  if (!Number.isInteger(frameCount) || frameCount < min || frameCount > max) throw fail(`精灵帧数须为 ${min}–${max} 帧`);
  const columns = Math.ceil(frameCount / 2);
  return { columns, rows: 2, ...(columns === 2 ? SQUARE : WIDE) };
}

// 骨架只占格子的这一部分，其余留给骨架之外的头发、衣摆和手持物，也让相邻两格的角色不相连。
const FILL = 0.72;
const INK = { trunk: "#495057", skull: "#dee2e6", right: "#e03131", left: "#1c7ed6", line: "#b8b8b8", ground: "#eef1f4", groundEdge: "#c9d2da" } as const;
/**
 * The deep shade a side's limbs take when they are all the way behind the body (side-on): still clearly its red or blue,
 * darker the way a far limb is shaded, so a channel tells the far leg from the near one where both make the same shape.
 */
const DEEP = { right: "#8c1515", left: "#0b3d91" } as const;
/** The body's band: its pale grey, and its breadth in head radii (a torso seen from the side is about a head across). */
const BODY = { colour: "#ced4da", breadth: 1.7 } as const;
/** How much further from the camera, in summed hip and shoulder depth (% of height), a side is when the figure is side-on. */
const SIDE_ON = 40;
const mix = (from: string, to: string, share: number) => `#${[1, 3, 5].map(at => {
  const [a, b] = [from, to].map(hex => parseInt(hex.slice(at, at + 2), 16));
  return Math.round(a! + (b! - a!) * share).toString(16).padStart(2, "0");
}).join("")}`;
const n = (value: number) => (Math.round(value * 10) / 10).toString();

/**
 * One stick figure about (`x`, `y`), `unit` pixels per % of the character's height. Far limbs first, so the near ones cover them.
 * A `sized` figure draws each hand as a stub from the wrist to the fingertips and each foot as a wedge from the ankle down to
 * heel and toe, so their length and the way they point read, and draws the far side's limbs in a deeper shade of their colour
 * the further behind the near side they are (DEEP when side-on, full colour square to the camera). It also draws the body as
 * a broad pale band (BODY) over the bones behind it and under those in front, which are rimmed in white where they cross it
 * or the other side's limbs behind it:
 * a walk's second half makes the same shapes as its first with the sides swapped, and channels drew it as a copy of the
 * first half until the far legs went behind the body. Otherwise a hand is a dot at the wrist, a foot a line to the toe and
 * both sides one shade, as figures were drawn before sizes.
 */
function figureSvg({ joints, headRadius }: RigFigure, x: number, y: number, unit: number, sized: boolean, tilt: number, id: number): string {
  const at = (joint: RigJoint) => [x + joints[joint].x * unit, y + joints[joint].y * unit] as const;
  const stroke = Math.max(3, unit * 1.7);
  const line = (from: readonly [number, number], to: readonly [number, number], colour: string, width: number) =>
    `<line x1="${n(from[0])}" y1="${n(from[1])}" x2="${n(to[0])}" y2="${n(to[1])}" stroke="${colour}" stroke-width="${n(width)}" stroke-linecap="round"/>`;
  const bone = (from: RigJoint, to: RigJoint, colour: string, width = stroke) => line(at(from), at(to), colour, width);
  const depth = (name: "left" | "right") => joints[`${name}Hip`].depth + joints[`${name}Shoulder`].depth;
  const behind = (name: "left" | "right") => sized ? Math.min(1, Math.max(0, (depth(name === "left" ? "right" : "left") - depth(name)) / SIDE_ON)) : 0;
  // One side's limbs bone by bone, each drawn in a colour with every stroke `pad` wider: padded and white, a bone is the rim
  // a limb in front of the body cuts out of what it crosses.
  const limbs = (name: "left" | "right"): { ends: RigJoint[]; draw: (colour: string, pad: number) => string }[] => {
    const [hand, wrist] = [at(`${name}Wrist`), stroke * 0.9], [ankle, heel, toe] = [at(`${name}Ankle`), at(`${name}Heel`), at(`${name}Toe`)];
    const foot = (colour: string, pad: number) => sized
      ? `<path d="M${n(ankle[0])} ${n(ankle[1])}L${n(heel[0])} ${n(heel[1])}L${n(toe[0])} ${n(toe[1])}Z" fill="${colour}" stroke="${colour}" stroke-width="${n(stroke * 0.8 + pad)}" stroke-linejoin="round"/>`
        + bone(`${name}Heel`, `${name}Toe`, colour, stroke * 1.1 + pad)
      : bone(`${name}Ankle`, `${name}Toe`, colour, stroke * 1.1);
    const palm = (colour: string, pad: number) => sized
      ? bone(`${name}Wrist`, `${name}Fingertip`, colour, stroke * 1.4 + pad) : `<circle cx="${n(hand[0])}" cy="${n(hand[1])}" r="${n(wrist)}" fill="${colour}"/>`;
    const span = (from: RigJoint, to: RigJoint, width: number) => ({ ends: [from, to], draw: (colour: string, pad: number) => bone(from, to, colour, width + pad) });
    return [
      span(`${name}Hip`, `${name}Knee`, stroke * 1.25), span(`${name}Knee`, `${name}Ankle`, stroke * 1.1),
      { ends: [`${name}Ankle`, `${name}Heel`, `${name}Toe`], draw: foot },
      span(`${name}Shoulder`, `${name}Elbow`, stroke), span(`${name}Elbow`, `${name}Wrist`, stroke),
      { ends: [`${name}Wrist`, `${name}Fingertip`], draw: palm },
    ];
  };
  const side = (name: "left" | "right") => ({ name, depth: depth(name), colour: behind(name) > 0 ? mix(INK[name], DEEP[name], behind(name)) : INK[name] });
  const [leftHip, rightHip, neck, skull, nose] = [at("leftHip"), at("rightHip"), at("neck"), at("head"), at("nose")];
  const pelvis = [(leftHip[0] + rightHip[0]) / 2, (leftHip[1] + rightHip[1]) / 2] as const;
  const trunk = line(pelvis, neck, INK.trunk, stroke * 1.6) + bone("leftShoulder", "rightShoulder", INK.trunk, stroke * 1.2)
    + bone("leftHip", "rightHip", INK.trunk, stroke * 1.2) + line(neck, skull, INK.trunk, stroke);
  // The tick runs from the skull's centre out through the nose, so the facing reads under every camera.
  const face = [skull[0] + (nose[0] - skull[0]) * 1.3, skull[1] + (nose[1] - skull[1]) * 1.3] as const;
  const head = `<circle cx="${n(skull[0])}" cy="${n(skull[1])}" r="${n(headRadius * unit)}" fill="${INK.skull}" stroke="${INK.trunk}" stroke-width="${n(stroke * 0.7)}"/>`
    + line(skull, face, INK.trunk, stroke * 0.8);
  const right = side("right"), left = side("left"), [far, near] = right.depth < left.depth ? [right, left] : [left, right];
  const middle = joints.head.depth < joints.neck.depth ? head + trunk : trunk + head;
  if (!sized) return limbs(far.name).map(piece => piece.draw(far.colour, 0)).join("") + middle + limbs(near.name).map(piece => piece.draw(near.colour, 0)).join("");
  // A bone is behind the body when, back on the ground, it is further from the camera than the trunk where it crosses it: so a
  // far leg goes behind the body side-on, while a far hand reaching across in front of the belly stays in front of it.
  const [cos, sin] = [Math.cos(tilt * Math.PI / 180), Math.sin(tilt * Math.PI / 180)];
  const ground = (...ends: RigJoint[]) => ends.map(end => joints[end]).reduce((sum, { x, y, depth }) =>
    ({ across: sum.across + x / ends.length, up: sum.up + (depth * sin - y * cos) / ends.length, away: sum.away - (y * sin + depth * cos) / ends.length }), { across: 0, up: 0, away: 0 });
  const [hips, shoulders] = [ground("leftHip", "rightHip"), ground("neck")], [spanAcross, spanUp] = [shoulders.across - hips.across, shoulders.up - hips.up];
  const hidden = (ends: RigJoint[]) => {
    const point = ground(...ends), span = spanAcross ** 2 + spanUp ** 2;
    const share = span === 0 ? 0 : Math.min(1, Math.max(0, ((point.across - hips.across) * spanAcross + (point.up - hips.up) * spanUp) / span));
    return point.away > hips.away + (shoulders.away - hips.away) * share;
  };
  const pieces = [far, near].flatMap(({ name, colour }) => limbs(name).map(({ ends, draw }) => ({ name, ends, svg: draw(colour, 0), rim: draw("#ffffff", stroke * 0.9), shape: draw("#ffffff", 0) })));
  const [back, front] = [pieces.filter(piece => hidden(piece.ends)), pieces.filter(piece => !hidden(piece.ends))];
  const band = (colour: string) => line(pelvis, neck, colour, headRadius * unit * BODY.breadth);
  // A rim shows only over the body and the other side's limbs behind it: anywhere else it would only cut a white ring through a
  // limb where it passes from behind the body to in front of it.
  const rims = [far.name, near.name].map(name => {
    const own = front.filter(piece => piece.name === name);
    if (own.length === 0) return "";
    const under = band("#ffffff") + middle.replace(/#[0-9a-f]{6}/g, "#ffffff") + back.filter(piece => piece.name !== name).map(piece => piece.shape).join("");
    return `<mask id="rim-${id}-${name}">${under}</mask><g mask="url(#rim-${id}-${name})">${own.map(piece => piece.rim).join("")}</g>`;
  });
  return back.map(piece => piece.svg).join("") + band(BODY.colour) + middle + rims.join("") + front.map(piece => piece.svg).join("");
}

/** The joints of an end that can be the lowest point of a figure standing on it. */
const CONTACTS = {
  leftFoot: ["leftAnkle", "leftHeel", "leftToe"], rightFoot: ["rightAnkle", "rightHeel", "rightToe"],
  leftHand: ["leftWrist", "leftFingertip"], rightHand: ["rightWrist", "rightFingertip"],
} as const satisfies Record<string, readonly RigJoint[]>;
/** How far apart, in % of the standing height, two template points may be and still count as one: well under a pixel. */
const SAME = 0.05;
/**
 * How far either side of a planted end's heel-to-toe span its sole may be drawn, in rig units (% of the upright
 * mannequin's height, whatever the character's own stance): the drawn foot's own width and the channels' placement error
 * (limbs land within 1–2.5% of the standing height on real sheets).
 */
const SOLE_MARGIN = 4;

/**
 * Whether a sheet of in-place poses has one still contact as its lowest point: both feet planted (plantedEnds), and in every
 * figure the lowest point is a planted toe, heel or ankle (or a planted hand) lying where it lay in the first. A heel that
 * rises while it was lowest, or a hand reaching below the feet, fails it: there the lowest ink is not one still sole.
 */
function standsStill(poses: readonly SpritePose[], figures: readonly RigFigure[]): boolean {
  const ends = plantedEnds(poses), [first] = figures;
  if (!first || !ends.includes("leftFoot") || !ends.includes("rightFoot")) return false;
  const lowest = (figure: RigFigure, joint: RigJoint) =>
    Math.max(figure.box.bottom, figure.joints.head.y + figure.headRadius) - figure.joints[joint].y <= SAME;
  const held = ends.flatMap(end => CONTACTS[end]).filter(joint => lowest(first, joint));
  return figures.every(figure => held.some(joint => lowest(figure, joint)
    && Math.hypot(figure.joints[joint].x - first.joints[joint].x, figure.joints[joint].y - first.joints[joint].y) <= SAME));
}

/**
 * Draw `poses` as a pose template, one stick figure per cell in reading order: grey head (its tick points where the face
 * looks) and trunk, the character's own right limbs red and left limbs blue, on a white canvas with a mark for the ground.
 * Every cell stands the character on the same point at the same scale, chosen so the whole set fits. With `back` (the task
 * also draws its back facing; implied when drawing the back) it must fit from both facings: the front and back templates
 * of one set of poses share that scale and point, and both give the front stance's height as `standing`, so the two
 * facings are drawn, and packed, as one body. The stance is the character's own (`stance`, as its plan writes it: on all
 * fours, hunched, hovering), or the upright mannequin's when none is given; it changes only `standing`, never the drawing. Without it the front poses alone size it. The layout defaults to the sheet's for that
 * many frames, and the camera's `tilt` to the view's own. `detail` gives the character's hand and foot sizes; with it hands
 * and feet are drawn at their size and direction. The cells are `planted` when this facing's lowest point is one still
 * contact in every cell (standsStill), with the `soles`: the columns each planted end stands in. Throws (status 400) when the poses do not fit the layout's cells, a head
 * count, tilt or size is out of range, a sized pose leaves an end unaimed, the view has no such facing, or the back is drawn
 * for a task said to have none.
 */
export function spriteTemplate({ poses, heads, view, facing = "front", back = facing === "back", layout = spriteSheetLayout(poses.length), tilt = RIG_CAMERAS[view].tilt, detail, stance = STANCE }: {
  poses: readonly SpritePose[]; heads: number; view: SpriteView; facing?: RigFacing; back?: boolean; layout?: SpriteLayout; tilt?: number; detail?: RigDetail; stance?: SpritePose;
}): SpriteTemplate {
  const { columns, rows, width, height } = layout;
  if (poses.length === 0 || poses.length > columns * rows) throw fail("姿态数量与模板格数不符");
  if (facing === "back" && !back) throw fail("没有背面朝向的任务不画背面模板");
  const figures = poses.map(pose => rigFigure(pose, heads, view, facing, tilt, detail));
  const facings: readonly RigFacing[] = view === "platformer" || !back ? ["front"] : ["front", "back"];
  const seen = facings.flatMap(side => side === facing ? figures : poses.map(pose => rigFigure(pose, heads, view, side, tilt, detail)));
  const reach = seen.reduce((all, { box }) => ({
    left: Math.min(all.left, box.left), right: Math.max(all.right, box.right), top: Math.min(all.top, box.top), bottom: Math.max(all.bottom, box.bottom),
  }), { left: 0, right: 0, top: 0, bottom: 0 });
  const cellWidth = width / columns, cellHeight = height / rows;
  const unit = Math.min(cellWidth * FILL / (reach.right - reach.left), cellHeight * FILL / (reach.bottom - reach.top));
  const pivotX = cellWidth / 2 - (reach.left + reach.right) / 2 * unit, pivotY = cellHeight / 2 - (reach.top + reach.bottom) / 2 * unit;
  // How tall a circle lying on the ground is drawn, as a share of its width.
  const depth = Math.sin(tilt * Math.PI / 180);
  let body = `<rect width="${width}" height="${height}" fill="white"/>`;
  for (const [index, figure] of figures.entries()) {
    const left = (index % columns) * cellWidth, top = Math.floor(index / columns) * cellHeight, x = left + pivotX, y = top + pivotY;
    body += `<rect x="${n(left)}" y="${n(top)}" width="${n(cellWidth)}" height="${n(cellHeight)}" fill="none" stroke="${INK.line}" stroke-width="2"/>`;
    // The ground: a disc as the tilted cameras see it, a line from the side.
    body += depth > 0
      ? `<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(unit * 22)}" ry="${n(unit * 22 * depth)}" fill="${INK.ground}" stroke="${INK.groundEdge}" stroke-width="1.5"/>`
      : `<line x1="${n(x - unit * 30)}" y1="${n(y)}" x2="${n(x + unit * 30)}" y2="${n(y)}" stroke="${INK.groundEdge}" stroke-width="3"/>`;
    body += figureSvg(figure, x, y, unit, detail !== undefined, tilt, index);
  }
  const standing = rigFigure(stance, heads, view, "front", tilt, detail).box;
  return {
    ...layout, pivot: { x: pivotX / cellWidth, y: pivotY / cellHeight }, standing: (standing.bottom - standing.top) * unit / cellHeight,
    heights: figures.map(({ box }) => (box.bottom - box.top) * unit / cellHeight),
    ...(standsStill(poses, figures) ? {
      planted: true as const,
      // Every planted end lies where it lay in the first figure, so one set of columns holds for every cell.
      soles: plantedEnds(poses).map(end => {
        const xs = CONTACTS[end].map(joint => (pivotX + figures[0]!.joints[joint].x * unit) / cellWidth);
        const margin = SOLE_MARGIN * unit / cellWidth;
        return [Math.max(0, Math.min(...xs) - margin), Math.min(1, Math.max(...xs) + margin)] as const;
      }),
    } : {}),
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`,
  };
}
