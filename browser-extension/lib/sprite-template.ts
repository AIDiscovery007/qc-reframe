// 互动精灵的姿态模板 Sprite Template（docs/plans/sprite-pose-sheet.md §4）：把一组姿态画成一张带格子的火柴人图，
// 交给生图模型当第二张参考图。模型照着它在每格里画角色，所以模板同时决定了整表的布局、每帧的姿态、角色的大小和落点；
// 切帧与拼表（bridge/sprite-sheet.ts）只认这里给出的格子，不再从画面里猜。纯计算，输出 SVG 文本。
import type { SpriteView } from "./creation-modes.ts";
import { LIMITS } from "./creation-modes.ts";
import { RIG_CAMERAS, STANCE, rigFigure, type RigFacing, type RigFigure, type RigJoint, type SpritePose } from "./sprite-rig.ts";

/** 一张模板的画布：几列几行等大的格子，画布的像素尺寸与交给通道的画面比例。 */
export type SpriteLayout = Readonly<{ columns: number; rows: number; width: number; height: number; aspectRatio: "1:1" | "3:2" | "3:4" }>;
/**
 * 模板上的格子：切帧与拼表靠它对位。`pivot` 是角色站立处在每格里的位置（占格宽、格高的比例），
 * `standing` 是角色以中立站姿站直时在这个机位下画出来的高度占格高的比例（一组全是蹲姿的帧里它可以大于 1）。
 * `heights` 是每格骨架自己的高度（头顶到最低处）占格高的比例，按帧序；拼表拿它与画出来的高度相比，让两个朝向一样大。
 * 随生成记录冻结，之后模板的画法再变也不影响已生成的整表；此前冻结的格子没有 `heights`。
 */
export type SpriteCells = Readonly<{ columns: number; rows: number; pivot: Readonly<{ x: number; y: number }>; standing: number; heights?: readonly number[] }>;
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
const n = (value: number) => (Math.round(value * 10) / 10).toString();

/** One stick figure about (`x`, `y`), `unit` pixels per % of the character's height. Far limbs first, so the near ones cover them. */
function figureSvg({ joints, headRadius }: RigFigure, x: number, y: number, unit: number): string {
  const at = (joint: RigJoint) => [x + joints[joint].x * unit, y + joints[joint].y * unit] as const;
  const stroke = Math.max(3, unit * 1.7);
  const line = (from: readonly [number, number], to: readonly [number, number], colour: string, width: number) =>
    `<line x1="${n(from[0])}" y1="${n(from[1])}" x2="${n(to[0])}" y2="${n(to[1])}" stroke="${colour}" stroke-width="${n(width)}" stroke-linecap="round"/>`;
  const bone = (from: RigJoint, to: RigJoint, colour: string, width = stroke) => line(at(from), at(to), colour, width);
  const side = (name: "left" | "right") => {
    const colour = INK[name], [hand, wrist] = [at(`${name}Wrist`), stroke * 0.9];
    return {
      depth: joints[`${name}Hip`].depth + joints[`${name}Shoulder`].depth,
      svg: bone(`${name}Hip`, `${name}Knee`, colour, stroke * 1.25) + bone(`${name}Knee`, `${name}Ankle`, colour, stroke * 1.1) + bone(`${name}Ankle`, `${name}Toe`, colour, stroke * 1.1)
        + bone(`${name}Shoulder`, `${name}Elbow`, colour) + bone(`${name}Elbow`, `${name}Wrist`, colour) + `<circle cx="${n(hand[0])}" cy="${n(hand[1])}" r="${n(wrist)}" fill="${colour}"/>`,
    };
  };
  const [leftHip, rightHip, neck, skull, nose] = [at("leftHip"), at("rightHip"), at("neck"), at("head"), at("nose")];
  const pelvis = [(leftHip[0] + rightHip[0]) / 2, (leftHip[1] + rightHip[1]) / 2] as const;
  const trunk = line(pelvis, neck, INK.trunk, stroke * 1.6) + bone("leftShoulder", "rightShoulder", INK.trunk, stroke * 1.2)
    + bone("leftHip", "rightHip", INK.trunk, stroke * 1.2) + line(neck, skull, INK.trunk, stroke);
  // The tick runs from the skull's centre out through the nose, so the facing reads under every camera.
  const face = [skull[0] + (nose[0] - skull[0]) * 1.3, skull[1] + (nose[1] - skull[1]) * 1.3] as const;
  const head = `<circle cx="${n(skull[0])}" cy="${n(skull[1])}" r="${n(headRadius * unit)}" fill="${INK.skull}" stroke="${INK.trunk}" stroke-width="${n(stroke * 0.7)}"/>`
    + line(skull, face, INK.trunk, stroke * 0.8);
  const right = side("right"), left = side("left"), [far, near] = right.depth < left.depth ? [right, left] : [left, right];
  return far.svg + (joints.head.depth < joints.neck.depth ? head + trunk : trunk + head) + near.svg;
}

/**
 * Draw `poses` as a pose template, one stick figure per cell in reading order: grey head (its tick points where the face
 * looks) and trunk, the character's own right limbs red and left limbs blue, on a white canvas with a mark for the ground.
 * Every cell stands the character on the same point at the same scale, chosen so the whole set fits. The layout defaults
 * to the sheet's for that many frames, and the camera's `tilt` to the view's own. Throws (status 400) when the poses do
 * not fit the layout's cells, a head count or tilt is out of range, or the view has no such facing.
 */
export function spriteTemplate({ poses, heads, view, facing = "front", layout = spriteSheetLayout(poses.length), tilt = RIG_CAMERAS[view].tilt }: {
  poses: readonly SpritePose[]; heads: number; view: SpriteView; facing?: RigFacing; layout?: SpriteLayout; tilt?: number;
}): SpriteTemplate {
  const { columns, rows, width, height } = layout;
  if (poses.length === 0 || poses.length > columns * rows) throw fail("姿态数量与模板格数不符");
  const figures = poses.map(pose => rigFigure(pose, heads, view, facing, tilt));
  const reach = figures.reduce((all, { box }) => ({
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
    body += figureSvg(figure, x, y, unit);
  }
  const upright = rigFigure(STANCE, heads, view, facing, tilt).box;
  return {
    ...layout, pivot: { x: pivotX / cellWidth, y: pivotY / cellHeight }, standing: (upright.bottom - upright.top) * unit / cellHeight,
    heights: figures.map(({ box }) => (box.bottom - box.top) * unit / cellHeight),
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`,
  };
}
