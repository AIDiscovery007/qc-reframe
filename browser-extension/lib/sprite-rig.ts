// 互动精灵的姿态骨架 Sprite Rig（docs/plans/sprite-pose-sheet.md §3）：把规划器写的一帧姿态算成一个画得出来的火柴人。
// 规划器只写骨盆、躯干、头和四个末端（手、脚）在标准人台上的位置；这里换算到角色自己的头身比，用两段骨骼的解析 IK
// 求出肘和膝，再按视角的机位正交投影到画面上。纯计算，不依赖 Node 或浏览器 API。
import type { SpriteView } from "./creation-modes.ts";

/**
 * 末端在人台空间里的位置，单位是人台站立身高的百分比：`out` 离开身体中线、朝该肢体自己那一侧为正（越过中线为负），
 * `forward` 朝角色面对的方向为正，`up` 从地面量起。原点是角色站立处的地面，整套帧共用。
 * `turn` 与 `pitch` 是这只手（指尖）或脚（脚尖）指向的方向，单位是度：`turn` 从正前方朝该肢体自己那一侧转为正，
 * `pitch` 朝上为正（−90 垂直朝下）。两者同写同缺；只有角色带手脚尺寸（RigDetail）时才画出来。
 */
export type RigReach = { out: number; forward: number; up: number; turn?: number; pitch?: number };
/**
 * 角色自己的手长与脚长，单位是它的头高：手从腕到指尖，脚从脚跟到脚尖。由规划器按角色整体给出。
 * `leg`（髋到脚底）、`trunk`（髋到肩）与 `arm`（肩到手腕）是身体各段的长度，同样以头高计，三者同写同缺；
 * 头、颈、躯干与腿加起来是头身比。没有它们的计划，身体各段按头身比照人推算。
 */
export type RigDetail = { foot: number; hand: number } & RigLengths;
export type RigLengths = { leg?: number; trunk?: number; arm?: number };
/** 一帧的姿态：骨盆中心、躯干与头的转动（度）、两只手的手腕与两只脚的脚底。肘和膝由 IK 给出，不写。 */
export type SpritePose = {
  hips: { forward: number; up: number };
  /** `lean` 前倾为正；`turn` 朝角色自己的左侧转为正。 */
  torso: { lean: number; turn: number };
  /** 相对躯干：`nod` 低头为正；`turn` 朝角色自己的左侧转为正。 */
  head: { nod: number; turn: number };
  leftHand: RigReach; rightHand: RigReach;
  leftFoot: RigReach; rightFoot: RigReach;
};
/** 精灵的朝向，与 lib/sprite.ts 的 SpriteFacing 取值相同；这里不引用它，骨架不依赖精灵规则。 */
export type RigFacing = "front" | "back";

/** 规划器写姿态时依据的标准人台：7.5 头身的成人，各关节离地高度与肢体长度，单位同 RigReach。 */
export const MANNEQUIN = Object.freeze({
  heads: 7.5, top: 100, headCentre: 93.3, shoulder: 82, hip: 53, knee: 28, ankle: 4,
  shoulderHalf: 13, hipHalf: 8, upperArm: 18, forearm: 17, foot: 11,
});
/** 人台的中立站姿：规划器从它出发改写每一帧，定稿帧的站姿模板也画它。双手垂在身侧，双脚平踩、脚尖朝前。 */
export const STANCE: Readonly<SpritePose> = Object.freeze({
  hips: Object.freeze({ forward: 0, up: MANNEQUIN.hip }),
  torso: Object.freeze({ lean: 0, turn: 0 }),
  head: Object.freeze({ nod: 0, turn: 0 }),
  leftHand: Object.freeze({ out: 16, forward: 0, up: 47, turn: 0, pitch: -90 }), rightHand: Object.freeze({ out: 16, forward: 0, up: 47, turn: 0, pitch: -90 }),
  leftFoot: Object.freeze({ out: 8, forward: 0, up: 0, turn: 0, pitch: 0 }), rightFoot: Object.freeze({ out: 8, forward: 0, up: 0, turn: 0, pitch: 0 }),
});
/** 姿态数值的受理范围：头身比，以及位置（%）与角度（度）各自的上下限。 */
export const RIG_LIMITS = Object.freeze({
  heads: Object.freeze({ min: 2, max: 9 }),
  reach: Object.freeze({ min: -150, max: 200 }),
  angle: Object.freeze({ min: -180, max: 180 }),
  pitch: Object.freeze({ min: -90, max: 90 }),
  foot: Object.freeze({ min: 0.3, max: 1.5 }),
  hand: Object.freeze({ min: 0.2, max: 1.2 }),
  leg: Object.freeze({ min: 0.3, max: 6 }),
  trunk: Object.freeze({ min: 0.3, max: 5 }),
  arm: Object.freeze({ min: 0.3, max: 6 }),
  // 颈：头身比减去头、躯干与腿。可以略负（Q 版的头陷在两肩之间），长颈的角色最多 3 个头长。
  neck: Object.freeze({ min: -0.25, max: 3 }),
});

const fail = (message: string) => Object.assign(new Error(message), { status: 400 });
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Read one frame's pose as the planner wrote it. Returns a new pose with only the known fields; throws (status 400)
 * `${label}骨架姿态无效` when a part is missing, not a finite number or outside RIG_LIMITS, a foot is below the ground,
 * or an end has only one of `turn` and `pitch`. An end with neither is read as before directions existed.
 */
export function parseSpritePose(raw: unknown, label: string): SpritePose {
  const invalid = fail(`${label}骨架姿态无效`);
  const number = (value: unknown, { min, max }: { min: number; max: number }) => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) throw invalid;
    return value;
  };
  const part = <Key extends string>(value: unknown, keys: readonly Key[], limits: { min: number; max: number }) => {
    if (!isObject(value)) throw invalid;
    return Object.fromEntries(keys.map(key => [key, number(value[key], limits)])) as Record<Key, number>;
  };
  if (!isObject(raw)) throw invalid;
  const reach = (value: unknown): RigReach => {
    const at = part(value, ["out", "forward", "up"], RIG_LIMITS.reach), { turn, pitch } = value as Record<string, unknown>;
    if (turn === undefined && pitch === undefined) return at;
    return { ...at, turn: number(turn, RIG_LIMITS.angle), pitch: number(pitch, RIG_LIMITS.pitch) };
  };
  const pose: SpritePose = {
    hips: part(raw.hips, ["forward", "up"], RIG_LIMITS.reach),
    torso: part(raw.torso, ["lean", "turn"], RIG_LIMITS.angle),
    head: part(raw.head, ["nod", "turn"], RIG_LIMITS.angle),
    leftHand: reach(raw.leftHand), rightHand: reach(raw.rightHand),
    leftFoot: reach(raw.leftFoot), rightFoot: reach(raw.rightFoot),
  };
  if (pose.hips.up < 0 || pose.leftFoot.up < 0 || pose.rightFoot.up < 0) throw invalid;
  return pose;
}

/**
 * The hands and feet that stay down on one spot through every pose: on the ground, at the same place and turned the same
 * way as in the first (a heel may lift or drop, the foot rolling on its ball; a planted hand's wrist may roll).
 */
export function plantedEnds(poses: readonly SpritePose[]): ("leftHand" | "rightHand" | "leftFoot" | "rightFoot")[] {
  const [opening] = poses;
  if (!opening) return [];
  return (["leftHand", "rightHand", "leftFoot", "rightFoot"] as const).filter(end => poses.every(pose => {
    const reach = pose[end], first = opening[end];
    return reach.up === 0 && reach.out === first.out && reach.forward === first.forward && (reach.turn ?? 0) === (first.turn ?? 0);
  }));
}

/**
 * Whether nothing of a pose touches the ground — both feet off it and no hand planted on it (a quadruped's forelegs, a hand
 * on the floor): the only thing a frame marked `air` must agree with.
 */
export const poseAirborne = (pose: SpritePose): boolean =>
  pose.leftFoot.up > 0 && pose.rightFoot.up > 0 && pose.leftHand.up > 0 && pose.rightHand.up > 0;

/** 角色自己的身体尺寸，单位是它站立身高的百分比（头顶 = 100）。 */
export type RigBody = {
  headRadius: number; headCentre: number; shoulder: number; hip: number; knee: number; ankle: number;
  shoulderHalf: number; hipHalf: number; upperArm: number; forearm: number; thigh: number; shank: number; foot: number;
};

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * The body of a character `heads` head-heights tall. At 7.5 it is the mannequin; with fewer heads the head grows and the
 * legs shorten faster than the trunk, the way chibi characters are drawn. With `lengths` (leg, trunk and arm in head heights,
 * checked by readDetail) the planner's own lengths stand instead: a dog's long trunk, an ogre's long arms. The joints keep the
 * mannequin's ratios within each segment. Throws (status 400) 头身比无效 outside RIG_LIMITS, 身体比例无效 when the neck the
 * lengths leave is outside it.
 */
export function rigBody(heads: number, lengths: RigLengths = {}): RigBody {
  const { min, max } = RIG_LIMITS.heads;
  if (typeof heads !== "number" || !Number.isFinite(heads) || heads < min || heads > max) throw fail("头身比无效");
  const head = 100 / heads, below = 100 - head, scale = below / (100 - 100 / MANNEQUIN.heads);
  const { leg: legLength, trunk, arm } = lengths;
  if (legLength !== undefined && trunk !== undefined && arm !== undefined) {
    const neck = heads - 1 - legLength - trunk;
    if (!(neck >= RIG_LIMITS.neck.min && neck <= RIG_LIMITS.neck.max)) throw fail("身体比例无效");
    const hip = legLength * head, leg = hip / MANNEQUIN.hip, reach = arm * head / (MANNEQUIN.upperArm + MANNEQUIN.forearm);
    const knee = MANNEQUIN.knee * leg, ankle = MANNEQUIN.ankle * leg;
    return {
      headRadius: head / 2, headCentre: 100 - head / 2, shoulder: hip + trunk * head, hip, knee, ankle,
      shoulderHalf: MANNEQUIN.shoulderHalf * scale, hipHalf: MANNEQUIN.hipHalf * scale,
      upperArm: MANNEQUIN.upperArm * reach, forearm: MANNEQUIN.forearm * reach,
      thigh: hip - knee, shank: knee - ankle, foot: MANNEQUIN.foot * leg,
    };
  }
  // The hip joint sits at 61% of the body below the chin on an adult and falls to 44% on a two-head chibi.
  const hip = below * lerp(0.44, MANNEQUIN.hip / (100 - 100 / MANNEQUIN.heads), clamp((heads - 2) / (MANNEQUIN.heads - 2), 0, 1));
  const leg = hip / MANNEQUIN.hip;
  const knee = MANNEQUIN.knee * leg, ankle = MANNEQUIN.ankle * leg;
  return {
    headRadius: head / 2, headCentre: 100 - head / 2, shoulder: MANNEQUIN.shoulder * scale, hip, knee, ankle,
    shoulderHalf: MANNEQUIN.shoulderHalf * scale, hipHalf: MANNEQUIN.hipHalf * scale,
    upperArm: MANNEQUIN.upperArm * scale, forearm: MANNEQUIN.forearm * scale,
    thigh: hip - knee, shank: knee - ankle, foot: MANNEQUIN.foot * leg,
  };
}

// 身体空间：x 朝角色自己的右侧，y 朝前，z 朝上（右手系）。
type Vec = readonly [number, number, number];
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const length = (a: Vec) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec): Vec => { const size = length(a); return size < 1e-9 ? [0, 0, 1] : mul(a, 1 / size); };
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** A unit vector at right angles to the unit vector `a`: its cross with the coordinate axis it leans on least. */
const perpendicular = (a: Vec): Vec => {
  const least = [0, 1, 2].reduce((best, index) => Math.abs(a[index]!) < Math.abs(a[best]!) ? index : best, 0);
  return unit(cross(a, [least === 0 ? 1 : 0, least === 1 ? 1 : 0, least === 2 ? 1 : 0]));
};
const radians = (degrees: number) => degrees * Math.PI / 180;
/** Pitch forward: up tips toward forward, forward tips toward the ground. */
const pitch = (v: Vec, degrees: number): Vec => {
  const c = Math.cos(radians(degrees)), s = Math.sin(radians(degrees));
  return [v[0], v[1] * c + v[2] * s, -v[1] * s + v[2] * c];
};
/** Turn about the vertical toward the character's own left. */
const yaw = (v: Vec, degrees: number): Vec => {
  const c = Math.cos(radians(degrees)), s = Math.sin(radians(degrees));
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
};

/**
 * Two-bone analytic IK: the middle joint of a limb of lengths `first` and `second` from `root` to `target`, bent toward `pole`.
 * A target out of reach is pulled in along its own direction to the limb's full length; one too close is pushed out to its fold.
 */
function bend(root: Vec, target: Vec, first: number, second: number, pole: Vec): { middle: Vec; end: Vec } {
  const toward = sub(target, root), axis = unit(toward);
  const distance = clamp(length(toward), Math.abs(first - second) + 1e-3, first + second - 1e-3);
  const along = (first * first - second * second + distance * distance) / (2 * distance);
  const rise = Math.sqrt(Math.max(0, first * first - along * along));
  const side = sub(pole, mul(axis, dot(pole, axis)));
  // A pole along the limb gives no bend direction: any perpendicular keeps the bone lengths, so take the limb's own.
  const out = length(side) < 1e-6 ? perpendicular(axis) : unit(side);
  return { middle: add(add(root, mul(axis, along)), mul(out, rise)), end: add(root, mul(axis, distance)) };
}

/** Piecewise-linear map between the mannequin's landmark heights and the character's own, so a hand at nose height stays at nose height. */
function heightOn(body: RigBody, up: number): number {
  const from = [0, MANNEQUIN.ankle, MANNEQUIN.knee, MANNEQUIN.hip, MANNEQUIN.shoulder, MANNEQUIN.headCentre, MANNEQUIN.top];
  const to = [0, body.ankle, body.knee, body.hip, body.shoulder, body.headCentre, 100];
  const reach = (body.upperArm + body.forearm) / (MANNEQUIN.upperArm + MANNEQUIN.forearm);
  if (up >= MANNEQUIN.top) return 100 + (up - MANNEQUIN.top) * reach;
  const index = Math.max(1, from.findIndex(height => up <= height));
  return lerp(to[index - 1]!, to[index]!, (up - from[index - 1]!) / (from[index]! - from[index - 1]!));
}

/**
 * The joints a figure is drawn from. `head` is the centre of the skull and `nose` the point on it the face looks out of.
 * `Heel` and `Fingertip` are only apart from `Ankle` and `Wrist` on a character with hand and foot sizes.
 */
export type RigJoint = "head" | "nose" | "neck"
  | `${"left" | "right"}${"Shoulder" | "Elbow" | "Wrist" | "Fingertip" | "Hip" | "Knee" | "Ankle" | "Heel" | "Toe"}`;
type Skeleton = Record<RigJoint, Vec>;

/** The way an end written with `turn` and `pitch` points, in body space, on the `side` (1 right, −1 left) it belongs to. */
const aim = (side: 1 | -1, { turn = 0, pitch = 0 }: RigReach): Vec => {
  const t = radians(turn), p = radians(pitch);
  return [side * Math.sin(t) * Math.cos(p), Math.cos(t) * Math.cos(p), Math.sin(p)];
};

/**
 * Check a character's hand and foot sizes, and its leg, trunk and arm lengths when it has them, against RIG_LIMITS; throws
 * (status 400) 手脚尺寸无效 or 身体比例无效 (lengths half-written or out of range).
 */
function readDetail(detail: unknown): RigDetail {
  const within = (value: unknown, { min, max }: { min: number; max: number }) => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
  if (!isObject(detail) || !within(detail.foot, RIG_LIMITS.foot) || !within(detail.hand, RIG_LIMITS.hand)) throw fail("手脚尺寸无效");
  const sizes = { foot: detail.foot as number, hand: detail.hand as number };
  const { leg, trunk, arm } = detail;
  if (leg === undefined && trunk === undefined && arm === undefined) return sizes;
  if (!within(leg, RIG_LIMITS.leg) || !within(trunk, RIG_LIMITS.trunk) || !within(arm, RIG_LIMITS.arm)) throw fail("身体比例无效");
  return { ...sizes, leg: leg as number, trunk: trunk as number, arm: arm as number };
}

/**
 * The character's joints in body space for one pose written on the mannequin. A hand is written as its wrist, as it always
 * was. With `detail` (sizes in head heights), each hand runs on from the wrist to its fingertips and each foot from heel to
 * toe, the way the end is aimed: a foot on the ground rolls about whichever end stays down, a lifted one about its ankle. Without it,
 * the figure is the one drawn before sizes existed: the hand ends at the wrist and the foot lies along the ground or hangs
 * along the shin.
 */
function solve(pose: SpritePose, body: RigBody, detail?: RigDetail): Skeleton {
  const legs = body.hip / MANNEQUIN.hip, arms = (body.upperArm + body.forearm) / (MANNEQUIN.upperArm + MANNEQUIN.forearm);
  // Hips raised above standing are raised by the legs (on its toes, in a leap): the lift is in the legs' scale, the same scale the
  // planner converts the foot's lift with, and it carries the whole body above the hips, so a hand written as much higher stays
  // where it was on the body. A plan made before sizes keeps the landmark scale it was drawn in.
  const lift = detail ? Math.max(0, pose.hips.up - MANNEQUIN.hip) : 0;
  const height = (up: number) => up <= MANNEQUIN.hip ? heightOn(body, up)
    : up <= MANNEQUIN.hip + lift ? body.hip + (up - MANNEQUIN.hip) * legs : heightOn(body, up - lift) + lift * legs;
  const hips: Vec = [0, pose.hips.forward * legs, height(pose.hips.up)];
  const torso = (v: Vec) => pitch(yaw(v, pose.torso.turn), pose.torso.lean);
  const head = (v: Vec) => torso(yaw(pitch(v, pose.head.nod), pose.head.turn));
  const neck = add(hips, torso([0, 0, body.shoulder - body.hip]));
  const centre = add(neck, head([0, 0, body.headCentre - body.shoulder]));
  const r = body.headRadius;
  // Hand and foot sizes are written in the character's own head heights.
  const headHeight = body.headRadius * 2;
  // With its own lengths, a character's trunk and arms need not be a person's: a hand written beside or ahead of the
  // mannequin's shoulder is as far from the character's own, so a dog's forepaw or a crawling chibi's palm written under the
  // mannequin's shoulder stands under its own, however long its trunk. From the mannequin's knee up that distance is in the
  // character's arm's lengths, so a hand at the nose or the chest lands on the same part of a long-armed and a short-armed body;
  // on the ground it is in the legs' scale, the way a foot is placed, so a paw or a palm down stays on its spot however the
  // hips move and walks the same ground as the feet; a chest bowing or turning over it moves it only as far as the
  // character's own trunk carries its shoulder beyond the mannequin's. In between it goes from the one to the other with its
  // height, so a hand lifting off does not jump. Its height maps landmark to landmark. On the mannequin this is where the hand
  // always was; without lengths it is placed from the midline, as before.
  const lengths = detail?.trunk !== undefined;
  const limb = (side: 1 | -1, hand: RigReach, foot: RigReach) => {
    const shoulder = add(neck, torso([side * body.shoulderHalf, 0, 0])), hip = add(hips, [side * body.hipHalf, 0, 0]);
    const mannequinShoulder = add([0, pose.hips.forward, 0], torso([side * MANNEQUIN.shoulderHalf, 0, MANNEQUIN.shoulder - MANNEQUIN.hip]));
    const scale = lerp(legs, arms, clamp(hand.up / MANNEQUIN.knee, 0, 1));
    const wrist: Vec = lengths
      ? [shoulder[0] + (side * hand.out - mannequinShoulder[0]) * scale, shoulder[1] + (hand.forward - mannequinShoulder[1]) * scale, height(hand.up)]
      : [side * hand.out * arms, hand.forward * arms, height(hand.up)];
    const sole: Vec = [side * foot.out * legs, foot.forward * legs, height(foot.up)];
    // Elbows fall back, out and down; knees point forward and a little out.
    const reachArm = (target: Vec) => bend(shoulder, target, body.upperArm, body.forearm, [side * 0.5, -0.7, -0.5]);
    const reachLeg = (target: Vec) => bend(hip, target, body.thigh, body.shank, [side * 0.15, 1, 0.2]);
    if (!detail) {
      const arm = reachArm(wrist), leg = reachLeg(add(sole, [0, 0, body.ankle]));
      // A planted foot lies flat; a lifted one lets its toes hang along the shin.
      const droop = clamp(sole[2] / (body.ankle * 4), 0, 1);
      const toe = add(leg.end, mul(unit(add([0, 1, -0.25], mul(unit(sub(leg.end, leg.middle)), droop))), body.foot));
      return { shoulder, elbow: arm.middle, wrist: arm.end, fingertip: arm.end, hip, knee: leg.middle, ankle: leg.end, heel: leg.end, toe };
    }
    if (hand.turn === undefined || hand.pitch === undefined || foot.turn === undefined || foot.pitch === undefined) throw fail("骨架缺少手脚方向");
    const hold = mul(aim(side, hand), detail.hand * headHeight), arm = reachArm(wrist);
    // The flat foot has its ankle over the back quarter. On the ground it rolls about the end that stays down: aimed down it
    // stands on its toes, aimed up it rocks on its heel. Lifted, it turns about its ankle, which stays over the point written,
    // and one written too low for the way it points rests on the ground instead of going through it.
    const length = detail.foot * headHeight, toward = aim(side, foot), flat = aim(side, { ...foot, pitch: 0 });
    const t = radians(foot.turn), p = radians(foot.pitch), up: Vec = [-side * Math.sin(t) * Math.sin(p), -Math.cos(t) * Math.sin(p), Math.cos(p)];
    const hung = sub(sub(add(sole, [0, 0, body.ankle]), mul(up, body.ankle)), mul(toward, length * 0.25));
    const heel = foot.up > 0 ? add(hung, [0, 0, Math.max(0, -Math.min(hung[2], hung[2] + toward[2] * length))])
      : foot.pitch <= 0 ? sub(add(sole, mul(flat, length * 0.75)), mul(toward, length)) : sub(sole, mul(flat, length * 0.25));
    const ankle = add(add(heel, mul(toward, length * 0.25)), mul(up, body.ankle)), leg = reachLeg(ankle);
    // A target out of the leg's reach moves the whole foot with the ankle, so the foot stays on the leg.
    const slip = sub(leg.end, ankle);
    return {
      shoulder, elbow: arm.middle, wrist: arm.end, fingertip: add(arm.end, hold),
      hip, knee: leg.middle, ankle: leg.end, heel: add(heel, slip), toe: add(add(heel, mul(toward, length)), slip),
    };
  };
  const right = limb(1, pose.rightHand, pose.rightFoot), left = limb(-1, pose.leftHand, pose.leftFoot);
  return {
    head: centre, nose: add(centre, head([0, r, 0])), neck,
    rightShoulder: right.shoulder, rightElbow: right.elbow, rightWrist: right.wrist, rightFingertip: right.fingertip,
    leftShoulder: left.shoulder, leftElbow: left.elbow, leftWrist: left.wrist, leftFingertip: left.fingertip,
    rightHip: right.hip, rightKnee: right.knee, rightAnkle: right.ankle, rightHeel: right.heel, rightToe: right.toe,
    leftHip: left.hip, leftKnee: left.knee, leftAnkle: left.ankle, leftHeel: left.heel, leftToe: left.toe,
  };
}

/**
 * 机位：`turn` 是角色面对的方向在地面上相对画面右方的角度（朝画面里为正），`tilt` 是镜头俯角，单位都是度。
 * 横版正侧面朝右；等距与俯视的正面朝画面右下、背面朝画面右上，镜头不动。
 * 规划技能的 views.md 把同一个俯角写进定稿帧的提示词：骨架和文字说的必须是同一个镜头。
 * 计划生成时把俯角记在自己身上（lib/sprite.ts spriteTilt），所以这里改动只影响之后的计划。
 */
export const RIG_CAMERAS: Readonly<Record<SpriteView, { tilt: number; turn: Readonly<Record<RigFacing, number>> }>> = {
  platformer: { tilt: 0, turn: { front: 0, back: 0 } },
  isometric: { tilt: 30, turn: { front: -45, back: 45 } },
  "top-down": { tilt: 55, turn: { front: -45, back: 45 } },
};

/** A joint on the picture plane: `x` to the right and `y` down from where the character stands, in % of its height; `depth` grows toward the viewer. */
export type RigPoint = { x: number; y: number; depth: number };
/** One pose as it is drawn: every joint on the picture plane, the head's radius, and the box the stick figure fills. */
export type RigFigure = {
  joints: Record<RigJoint, RigPoint>; headRadius: number;
  box: { left: number; right: number; top: number; bottom: number };
};

/**
 * Draw one pose of a character `heads` tall as the view's camera sees it, orthographically. The origin is the ground
 * point the character stands on, so every frame of a sheet shares it. `degrees` is the camera's tilt, the view's own
 * unless a plan froze another. `detail` gives the character's hand and foot sizes, and its body lengths when it has them; with
 * it every end must carry its direction, without it directions are ignored. Throws (status 400) for a back facing on 横版,
 * 镜头俯角无效 for a tilt outside 0–90, 手脚尺寸无效 for sizes outside RIG_LIMITS, 身体比例无效 for lengths half-written, out
 * of range or leaving no neck, and 骨架缺少手脚方向 for a sized figure with an end unaimed.
 */
export function rigFigure(pose: SpritePose, heads: number, view: SpriteView, facing: RigFacing = "front", degrees: number = RIG_CAMERAS[view].tilt, detail?: RigDetail): RigFigure {
  if (facing === "back" && view === "platformer") throw fail("横版不提供背面朝向");
  if (typeof degrees !== "number" || !(degrees >= 0 && degrees <= 90)) throw fail("镜头俯角无效");
  const sizes = detail === undefined ? undefined : readDetail(detail);
  const body = rigBody(heads, sizes);
  const tilt = radians(degrees), turn = radians(RIG_CAMERAS[view].turn[facing]);
  const project = ([right, forward, up]: Vec): RigPoint => {
    // The ground plane as the camera has it: `across` to screen right, `away` into the picture.
    const across = forward * Math.cos(turn) + right * Math.sin(turn), away = forward * Math.sin(turn) - right * Math.cos(turn);
    return { x: across, y: -(up * Math.cos(tilt) + away * Math.sin(tilt)), depth: up * Math.sin(tilt) - away * Math.cos(tilt) };
  };
  const skeleton = solve(pose, body, sizes);
  const joints = Object.fromEntries(Object.entries(skeleton).map(([name, point]) => [name, project(point)])) as RigFigure["joints"];
  const points = Object.values(joints), { head } = joints;
  return {
    joints, headRadius: body.headRadius,
    box: {
      left: Math.min(head.x - body.headRadius, ...points.map(point => point.x)), right: Math.max(head.x + body.headRadius, ...points.map(point => point.x)),
      top: Math.min(head.y - body.headRadius, ...points.map(point => point.y)), bottom: Math.max(...points.map(point => point.y)),
    },
  };
}
