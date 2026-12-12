import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MANNEQUIN, RIG_CAMERAS, RIG_LIMITS, STANCE, parseSpritePose, poseAirborne, rigBody, rigFigure } from "../lib/sprite-rig.ts";

const near = (actual, expected, tolerance, label) => assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} is not within ${tolerance} of ${expected}`);
// The picture plane and depth are an orthonormal frame, so distances between joints are the body's own.
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.depth - b.depth);
const pose = changes => ({ ...structuredClone(STANCE), ...changes });
const badRequest = pattern => error => error.status === 400 && pattern.test(error.message);

test("user's neutral stance on a 横版 sheet stands one body height tall on its ground point and faces screen right", () => {
  // Given the mannequin's neutral stance, When it is drawn for 横版, Then the head top is 100 above the ground point, the feet are on it, the face looks right and the character's own right side is nearer the viewer.
  const figure = rigFigure(STANCE, MANNEQUIN.heads, "platformer");
  near(figure.box.top, -100, 0.01, "head top");
  near(figure.joints.leftAnkle.y, -MANNEQUIN.ankle, 0.01, "left ankle height");
  near(figure.box.bottom, 0, 3, "feet on the ground");
  assert.ok(figure.joints.nose.x > figure.joints.head.x + 1, "faces screen right");
  assert.ok(figure.joints.leftToe.x > figure.joints.leftAnkle.x, "toes point where the character faces");
  assert.ok(figure.joints.rightShoulder.depth > figure.joints.leftShoulder.depth, "the character's own right side is the near side");
});

test("user's 等距 and 俯视 sheets face screen bottom-right from the front and top-right from the back, under one camera", () => {
  // Given the neutral stance, When it is drawn front and back for the tilted views, Then the front looks down-right with the character's right on screen left, and the back looks up-right with its right on screen right; both stand on the same ground point.
  for (const view of ["isometric", "top-down"]) {
    const front = rigFigure(STANCE, 6, view), back = rigFigure(STANCE, 6, view, "back");
    assert.ok(front.joints.nose.x > front.joints.head.x && front.joints.nose.y > front.joints.head.y, `${view} front faces bottom-right`);
    assert.ok(back.joints.nose.x > back.joints.head.x && back.joints.nose.y < back.joints.head.y, `${view} back faces top-right`);
    assert.ok(front.joints.rightShoulder.x < front.joints.leftShoulder.x, `${view} front: own right on screen left`);
    assert.ok(back.joints.rightShoulder.x > back.joints.leftShoulder.x, `${view} back: own right on screen right`);
    for (const figure of [front, back]) assert.ok(figure.joints.rightShoulder.depth > figure.joints.leftShoulder.depth, `${view}: own right is the near side`);
    near((front.joints.leftAnkle.x + front.joints.rightAnkle.x) / 2, 0, 0.01, `${view} stands on the ground point`);
  }
  assert.ok(rigFigure(STANCE, 6, "top-down").box.top > rigFigure(STANCE, 6, "isometric").box.top, "the steeper camera sees a shorter figure");
});

test("user's pose keeps every limb its own length, bending elbows back and knees forward", () => {
  // Given a pose with one hand reaching far beyond arm's length and one foot lifted in front, When it is solved, Then the arm is pulled in to its full length, bones keep their lengths, the knee is ahead of the hip and the elbow of a bent arm is behind the shoulder.
  const body = rigBody(MANNEQUIN.heads);
  const figure = rigFigure(pose({ rightHand: { out: 13, forward: 120, up: 82 }, leftHand: { out: 14, forward: 14, up: 62 }, rightFoot: { out: 8, forward: 18, up: 24 } }), MANNEQUIN.heads, "platformer");
  const { joints } = figure;
  near(distance(joints.rightShoulder, joints.rightWrist), body.upperArm + body.forearm, 0.05, "reach is clamped to the arm");
  near(distance(joints.leftShoulder, joints.leftElbow), body.upperArm, 0.01, "upper arm");
  near(distance(joints.leftElbow, joints.leftWrist), body.forearm, 0.01, "forearm");
  near(distance(joints.rightHip, joints.rightKnee), body.thigh, 0.01, "thigh");
  near(distance(joints.rightKnee, joints.rightAnkle), body.shank, 0.01, "shank");
  assert.ok(joints.rightKnee.x > joints.rightHip.x && joints.rightKnee.x > joints.rightAnkle.x - 1, "a lifted leg's knee leads");
  assert.ok(joints.leftElbow.x < joints.leftShoulder.x, "a bent arm's elbow falls behind the shoulder");
  near(joints.rightAnkle.y, -(24 + MANNEQUIN.ankle), 0.5, "the lifted sole is 24 above the ground");
});

test("user's hand held back and down, straight along the way its elbow bends, still has an arm of its own lengths", () => {
  // Given a hand placed exactly where the elbow would point (behind and below the shoulder), and hands swept over the reach of both arms, When each pose is solved, Then the upper arm and the forearm keep their lengths in every one.
  const body = rigBody(MANNEQUIN.heads);
  const arms = figure => {
    for (const side of ["left", "right"]) {
      near(distance(figure.joints[`${side}Shoulder`], figure.joints[`${side}Elbow`]), body.upperArm, 0.01, `${side} upper arm`);
      near(distance(figure.joints[`${side}Elbow`], figure.joints[`${side}Wrist`]), body.forearm, 0.01, `${side} forearm`);
    }
  };
  const behind = { out: 23, forward: -14, up: 72 };
  arms(rigFigure(pose({ rightHand: behind, leftHand: behind }), MANNEQUIN.heads, "platformer"));
  for (let out = -10; out <= 40; out += 10) for (let forward = -40; forward <= 40; forward += 10) for (let up = 20; up <= 110; up += 10)
    arms(rigFigure(pose({ rightHand: { out, forward, up }, leftHand: { out, forward, up } }), MANNEQUIN.heads, "isometric"));
});

test("user's chibi character reads the same pose on its own proportions", () => {
  // Given a 2.5-head character, When a hand is written at the mannequin's head-centre height and the hips at standing height, Then the head is 40 tall, the hand lands at the chibi's own head centre and the legs still reach the ground.
  const body = rigBody(2.5);
  near(body.headRadius, 20, 1e-9, "head radius");
  assert.ok(body.hip < MANNEQUIN.hip * 0.6, "legs shorten faster than the trunk");
  const figure = rigFigure(pose({ rightHand: { out: 20, forward: 0, up: MANNEQUIN.headCentre } }), 2.5, "platformer");
  near(figure.joints.rightWrist.y, -body.headCentre, 0.6, "hand at head-centre height");
  near(figure.box.top, -100, 0.01, "still one body height tall");
  near(figure.joints.leftAnkle.y, -body.ankle, 0.1, "feet reach the ground");
});

test("user's pose is read as written, and a broken one names its frame", () => {
  // Given a planner's pose, When it is parsed, Then known fields come back as numbers; When a part is missing, not a number, out of range or a foot is under the ground, Then it fails with status 400 naming the frame.
  const raw = { ...structuredClone(STANCE), note: "ignored" };
  assert.deepEqual(parseSpritePose(raw, "第 2 帧"), structuredClone(STANCE));
  const broken = [
    { ...raw, leftHand: undefined }, { ...raw, hips: { forward: 0 } }, { ...raw, torso: { lean: "12", turn: 0 } },
    { ...raw, head: { nod: Number.NaN, turn: 0 } }, { ...raw, rightFoot: { out: 8, forward: 0, up: -3 } }, { ...raw, leftHand: { out: 0, forward: 900, up: 40 } }, null, "stand",
  ];
  for (const value of broken) assert.throws(() => parseSpritePose(value, "第 2 帧"), badRequest(/^第 2 帧骨架姿态无效$/));
});

test("user's frame counts as airborne only with both feet off the ground", () => {
  assert.equal(poseAirborne(STANCE), false);
  assert.equal(poseAirborne(pose({ leftFoot: { out: 8, forward: 0, up: 12 } })), false);
  assert.equal(poseAirborne(pose({ leftFoot: { out: 8, forward: -20, up: 12 }, rightFoot: { out: 8, forward: 20, up: 6 } })), true);
});

test("user's 横版 sheet has no back facing and a head count outside the range is refused", () => {
  assert.throws(() => rigFigure(STANCE, 6, "platformer", "back"), badRequest(/横版不提供背面朝向/));
  for (const heads of [1.9, 9.1, Number.NaN, "6"]) assert.throws(() => rigFigure(STANCE, heads, "isometric"), badRequest(/头身比无效/));
});

test("user: Given the camera sentence the planner copies into a 定稿帧 prompt, When the skeleton is drawn for that view, Then it is drawn from the same angle", async () => {
  const text = await readFile(new URL("../.agents/skills/sprite/references/views.md", import.meta.url), "utf8");
  const section = title => text.split(/^## /m).find(part => part.startsWith(title)) ?? "";
  const angles = part => [...part.matchAll(/约 (\d+)° 俯|about (\d+)° looking down/g)].map(match => Number(match[1] ?? match[2]));
  for (const [view, title] of [["isometric", "等距"], ["top-down", "俯视"]]) {
    const named = angles(section(title));
    // 机位句、正面写法与背面写法的中英文各写一次角度。
    assert.equal(named.length, 5, `${title}: found ${named.length} camera angles`);
    for (const angle of named) assert.equal(angle, RIG_CAMERAS[view].tilt, `${title}: the reference says ${angle}°`);
  }
  assert.equal(RIG_CAMERAS.platformer.tilt, 0);
  assert.deepEqual(angles(section("横版")), [], "a side view names no downward angle");
});

test("user: Given the tilt frozen on a plan, When its skeleton is drawn, Then it is seen from that tilt whatever the view's camera is today, and a tilt no camera has is refused", () => {
  const today = rigFigure(STANCE, 6, "top-down"), then = rigFigure(STANCE, 6, "top-down", "front", 62);
  assert.deepEqual(rigFigure(STANCE, 6, "top-down", "front", RIG_CAMERAS["top-down"].tilt), today);
  assert.ok(then.box.top > today.box.top, "the steeper camera of the earlier plans sees a shorter figure");
  for (const tilt of [-1, 91, Number.NaN, "55"]) assert.throws(() => rigFigure(STANCE, 6, "top-down", "front", tilt), badRequest(/镜头俯角无效/));
});

// 手脚的尺寸与方向（docs/plans/sprite-pose-sheet.md §3.4）：规划器按角色整体给出手、脚的长度（头长的倍数），每一帧给出每个末端的指向。
const SIZES = { foot: 1, hand: 0.75 };
const HEADS = 6.5, HEAD = 100 / HEADS;
const dot = (a, b, c, d) => (b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y) + (b.depth - a.depth) * (d.depth - c.depth);
const aimed = (reach, turn, pitch) => ({ ...reach, turn, pitch });

test("user: Given a character's foot and hand sizes, When a pose is drawn, Then each foot runs heel to toe at its size with the ankle over its back quarter, and each hand runs wrist to fingertips at its size", () => {
  const figure = rigFigure(pose({
    leftHand: aimed({ out: 16, forward: 0, up: 47 }, 0, -90), rightHand: aimed({ out: 14, forward: 20, up: 70 }, 0, 0),
    leftFoot: aimed({ out: 8, forward: 0, up: 0 }, 0, 0), rightFoot: aimed({ out: 8, forward: 12, up: 0 }, 10, -40),
  }), HEADS, "isometric", "front", undefined, SIZES);
  const { joints } = figure;
  for (const side of ["left", "right"]) {
    const heel = joints[`${side}Heel`], toe = joints[`${side}Toe`], ankle = joints[`${side}Ankle`];
    near(distance(heel, toe), SIZES.foot * HEAD, 0.01, `${side} foot heel to toe`);
    near(dot(heel, ankle, heel, toe) / distance(heel, toe), SIZES.foot * HEAD / 4, 0.01, `${side} ankle over the back quarter of the foot`);
    near(distance(joints[`${side}Wrist`], joints[`${side}Fingertip`]), SIZES.hand * HEAD, 0.01, `${side} hand wrist to fingertips`);
  }
  // The box holds every point of the figure, fingertips, heels and toes included.
  for (const [name, point] of Object.entries(joints))
    assert.ok(point.x >= figure.box.left - 1e-9 && point.x <= figure.box.right + 1e-9 && point.y >= figure.box.top - 1e-9 && point.y <= figure.box.bottom + 1e-9, `${name} inside the box`);
  // A foot written beyond the leg's reach goes where the leg can take it, whole: it never comes off the ankle.
  const stretched = rigFigure(pose({ rightFoot: aimed({ out: 8, forward: 60, up: 0 }, 0, 0) }), HEADS, "isometric", "front", undefined, SIZES).joints;
  near(dot(stretched.rightHeel, stretched.rightAnkle, stretched.rightHeel, stretched.rightToe) / distance(stretched.rightHeel, stretched.rightToe), SIZES.foot * HEAD / 4, 0.01, "an out-of-reach foot keeps its ankle");
  near(distance(stretched.rightHeel, stretched.rightToe), SIZES.foot * HEAD, 0.01, "…and its length");
  // A bigger foot is drawn bigger: the sizes are the character's own, not the mannequin's.
  const big = rigFigure(STANCE, HEADS, "isometric", "front", undefined, { foot: 1.4, hand: 0.75 }).joints;
  near(distance(big.leftHeel, big.leftToe), 1.4 * HEAD, 0.01, "a 1.4-head foot");
});

test("user: Given each hand's and foot's direction, When the pose is drawn side on, Then fingertips and toes point the way written and the foot's lowest point is the height written", () => {
  // 横版正面：x 是角色的前方，y 朝下，depth 朝角色自己的右侧。
  const body = rigBody(HEADS), arms = (body.upperArm + body.forearm) / (MANNEQUIN.upperArm + MANNEQUIN.forearm), foot = SIZES.foot * HEAD, hand = SIZES.hand * HEAD;
  const { joints } = rigFigure(pose({
    leftHand: aimed({ out: 16, forward: 0, up: MANNEQUIN.hip }, 0, -90), rightHand: aimed({ out: 14, forward: 20, up: MANNEQUIN.shoulder }, 90, 0),
    leftFoot: aimed({ out: 8, forward: 10, up: 0 }, 0, -40), rightFoot: aimed({ out: 8, forward: 0, up: 0 }, 30, 0),
  }), HEADS, "platformer", "front", undefined, SIZES);
  const along = (from, to) => ({ x: joints[to].x - joints[from].x, y: joints[to].y - joints[from].y, depth: joints[to].depth - joints[from].depth });
  // The left hand hangs straight down from its wrist, which is where the hand was written; the right hand points out to the character's right.
  const left = along("leftWrist", "leftFingertip");
  near(left.y, hand, 0.01, "a hanging hand points down"); near(left.x, 0, 0.01, "…not forward");
  near(joints.leftWrist.x, 0, 0.01, "the wrist is where the hand was written, across");
  near(joints.leftWrist.y, -body.hip, 0.01, "the wrist is where the hand was written, in height");
  near(joints.leftWrist.depth, -16 * arms, 0.01, "the wrist is where the hand was written, out to the side");
  const right = along("rightWrist", "rightFingertip");
  near(right.depth, hand, 0.01, "turned 90° outward, the right hand points to the character's right"); near(right.y, 0, 0.01, "…level");
  // The left foot stands on its ball: toes down, heel up, the toes on the ground. The right foot is flat, turned out 30°.
  const ball = along("leftHeel", "leftToe");
  near(ball.y, foot * Math.sin(40 * Math.PI / 180), 0.01, "toes below the heel");
  near(Math.max(joints.leftHeel.y, joints.leftToe.y), 0, 0.01, "the toes are on the ground");
  const flat = along("rightHeel", "rightToe");
  near(flat.x, foot * Math.cos(30 * Math.PI / 180), 0.01, "a turned-out foot still points forward"); near(flat.depth, foot * Math.sin(30 * Math.PI / 180), 0.01, "…and out to its own side");
  near(joints.rightHeel.y, 0, 0.01, "a flat foot's heel is on the ground"); near(joints.rightToe.y, 0, 0.01, "…and so are its toes");
  // A planted foot rolls about the end that stays down: onto its ball the toes stay put, onto its heel the heel does.
  // (Knees a little bent, so the leg reaches every one of these feet.)
  const planted = pitch => rigFigure(pose({ hips: { forward: 0, up: 49 }, rightFoot: aimed({ out: 8, forward: 4, up: 0 }, 0, pitch) }), HEADS, "platformer", "front", undefined, SIZES).joints;
  for (const key of ["x", "y", "depth"]) {
    near(planted(-35).rightToe[key], planted(0).rightToe[key], 0.01, `rising onto the ball keeps the toes in place (${key})`);
    near(planted(20).rightHeel[key], planted(0).rightHeel[key], 0.01, `rocking onto the heel keeps the heel in place (${key})`);
  }
  // A lifted foot turns about its ankle, which stays over the point written: the leg is the one written whichever way the foot points.
  const lifted = (pitch, up = 20) => rigFigure(pose({ rightFoot: aimed({ out: 8, forward: -10, up }, 0, pitch) }), HEADS, "platformer", "front", undefined, SIZES).joints;
  const down = lifted(-50), level = lifted(0), raised = lifted(40), bare = rigFigure(pose({ rightFoot: { out: 8, forward: -10, up: 20 } }), HEADS, "platformer").joints;
  for (const key of ["x", "y", "depth"]) for (const [name, aimedFoot] of [["down", down], ["up", raised]]) {
    near(aimedFoot.rightAnkle[key], level.rightAnkle[key], 0.01, `a lifted foot pointing ${name} keeps its ankle (${key})`);
    near(aimedFoot.rightKnee[key], bare.rightKnee[key], 0.01, `…and its knee is the one drawn without sizes (${key})`);
  }
  assert.ok(down.rightToe.y > down.rightHeel.y + foot * 0.7, "its toes hang down");
  // Written too low for the way it points, a lifted foot rests its toes on the ground instead of going through it.
  const low = lifted(-50, 1);
  near(Math.max(low.rightHeel.y, low.rightToe.y), 0, 0.01, "a low foot pointing down rests its toes on the ground");
  near(low.rightToe.y - low.rightHeel.y, foot * Math.sin(50 * Math.PI / 180), 0.01, "…still pointing the way written");
});

test("user: Given the neutral stance on a character with sizes, When it is drawn, Then the arms hang straight at its sides and the feet lie flat pointing forward, on an adult and a chibi alike", () => {
  assert.deepEqual([STANCE.leftHand, STANCE.rightHand], Array(2).fill({ out: 16, forward: 0, up: 47, turn: 0, pitch: -90 }));
  assert.deepEqual([STANCE.leftFoot, STANCE.rightFoot], Array(2).fill({ out: 8, forward: 0, up: 0, turn: 0, pitch: 0 }));
  // The stance's hands are calibrated as wrists: an arm reaching them hangs straight whatever size its hand is.
  for (const [heads, sizes] of [[7.5, { foot: 1.05, hand: 0.8 }], [6.5, { foot: 0.9, hand: 0.7 }], [3, { foot: 0.5, hand: 0.45 }]]) {
    const { joints: at } = rigFigure(STANCE, heads, "platformer", "front", undefined, sizes);
    for (const side of ["left", "right"]) {
      const bend = Math.abs(distance(at[`${side}Shoulder`], at[`${side}Wrist`]) - distance(at[`${side}Shoulder`], at[`${side}Elbow`]) - distance(at[`${side}Elbow`], at[`${side}Wrist`]));
      assert.ok(bend < 0.05, `${heads} heads: the ${side} arm hangs straight (shortfall ${bend.toFixed(2)})`);
    }
  }
  const { joints } = rigFigure(STANCE, HEADS, "platformer", "front", undefined, SIZES);
  for (const side of ["left", "right"]) {
    near(joints[`${side}Fingertip`].y - joints[`${side}Wrist`].y, SIZES.hand * HEAD, 0.01, `${side} hand hangs`);
    near(joints[`${side}Toe`].x - joints[`${side}Heel`].x, SIZES.foot * HEAD, 0.01, `${side} foot points forward`);
    near(joints[`${side}Toe`].y, 0, 0.01, `${side} foot is flat on the ground`);
  }
});

// 踮脚表（pose.md）按角色自己的脚长折成人台单位：踝抬高多少，骨盆就写高多少。人台的骨盆高度在 Q 版、少年身上也必须按腿长折算，
// 否则骨盆比腿伸得更高，脚被拖离地面（3 头身踮脚时脚尖悬空约 5.7）。
test("user: Given a chibi or a youth up on its toes, its hips raised as far as its ankles per the tiptoe table, When it is drawn, Then its toes stay on the ground and its legs straight, as on an adult", () => {
  for (const [heads, sizes] of [[3, { foot: 0.5, hand: 0.35 }], [5, { foot: 0.8, hand: 0.65 }], [7.5, { foot: 1.05, hand: 0.75 }]]) {
    const body = rigBody(heads), length = sizes.foot * (100 / heads) * MANNEQUIN.hip / body.hip;
    const toes = { out: 8, forward: 0, up: 0, turn: 0, pitch: -40 };
    const tiptoe = pose({ hips: { forward: 0.31 * length, up: MANNEQUIN.hip + 0.43 * length }, leftFoot: toes, rightFoot: toes });
    const { joints } = rigFigure(tiptoe, heads, "platformer", "front", 0, sizes);
    for (const side of ["left", "right"]) {
      near(joints[`${side}Toe`].y, 0, 0.6, `${heads} heads: the ${side} toe`);
      const reach = distance(joints[`${side}Hip`], joints[`${side}Ankle`]), leg = distance(joints[`${side}Hip`], joints[`${side}Knee`]) + distance(joints[`${side}Knee`], joints[`${side}Ankle`]);
      assert.ok(leg - reach < 0.5, `${heads} heads: the ${side} leg is straight (shortfall ${(leg - reach).toFixed(2)})`);
    }
  }
});

// 骨盆被腿抬起时，上身连同手一起被抬起：手写得和骨盆抬高同样多，就还在身上原来的地方（叉腰、手到肩），不会在 Q 版、少年身上与身体错开。
test("user: Given a chibi or a youth up on its toes with its hips and hands raised the same, When it is drawn, Then each hand stays where it was on its body when it stood flat", () => {
  for (const [heads, sizes] of [[3, { foot: 0.5, hand: 0.35 }], [5, { foot: 0.8, hand: 0.65 }]]) {
    const body = rigBody(heads), length = sizes.foot * (100 / heads) * MANNEQUIN.hip / body.hip, lift = 0.43 * length;
    const toes = { out: 8, forward: 0, up: 0, turn: 0, pitch: -40 };
    for (const [at, up] of [["on its hips", MANNEQUIN.hip + 3], ["at its chest", 70], ["at its shoulders", MANNEQUIN.shoulder]]) {
      const hand = { out: 14, forward: 4, up, turn: 0, pitch: -90 };
      const flat = rigFigure(pose({ leftHand: hand, rightHand: hand }), heads, "platformer", "front", 0, sizes).joints;
      const raised = { ...hand, up: up + lift };
      const tiptoe = rigFigure(pose({ hips: { forward: 0, up: MANNEQUIN.hip + lift }, leftHand: raised, rightHand: raised, leftFoot: toes, rightFoot: toes }), heads, "platformer", "front", 0, sizes).joints;
      for (const side of ["left", "right"]) {
        const before = flat[`${side}Wrist`].y - flat[`${side}Hip`].y, after = tiptoe[`${side}Wrist`].y - tiptoe[`${side}Hip`].y;
        near(after, before, 0.3, `${heads} heads, the ${side} hand ${at}: height above its hip`);
      }
    }
  }
});

test("user: Given a plan made before hand and foot sizes, When its poses are drawn, Then the figure is the one it always was and any direction on the pose is ignored", () => {
  const plain = pose({ rightHand: { out: 14, forward: 20, up: 70 }, leftFoot: { out: 8, forward: 10, up: 6 } });
  const withDirections = pose({ rightHand: aimed(plain.rightHand, 40, 30), leftFoot: aimed(plain.leftFoot, 20, -40) });
  for (const view of ["platformer", "isometric", "top-down"]) {
    const figure = rigFigure(plain, HEADS, view);
    assert.deepEqual(rigFigure(withDirections, HEADS, view), figure, view);
    for (const side of ["left", "right"]) {
      assert.deepEqual(figure.joints[`${side}Heel`], figure.joints[`${side}Ankle`], `${view}: no heel of its own`);
      assert.deepEqual(figure.joints[`${side}Fingertip`], figure.joints[`${side}Wrist`], `${view}: no fingertips of their own`);
    }
  }
});

test("user: Given a plan made before hand and foot sizes, When its poses are drawn today, Then every joint is where it was drawn before sizes existed", () => {
  // Measured on the rig as it was before hands and feet had sizes (b130225): a hop on a 3-head character.
  const hop = pose({ hips: { forward: 2, up: 60 }, rightHand: { out: 14, forward: 20, up: 98 }, leftFoot: { out: 9, forward: 6, up: 20 }, rightFoot: { out: 9, forward: -4, up: 12 } });
  const before = {
    platformer: { rightWrist: [14.7608, -93.9572, 10.7354], leftToe: [6.4378, -8.3997, -4.8126], leftKnee: [9.7207, -26.9606, -6.7931] },
    isometric: { rightWrist: [2.8464, -72.3550, 62.5918], leftToe: [7.9552, -6.6998, 5.1951], leftKnee: [11.6771, -22.3135, 15.2731] },
  };
  for (const [view, joints] of Object.entries(before)) {
    const drawn = rigFigure(hop, 3, view).joints;
    for (const [joint, [x, y, depth]] of Object.entries(joints)) for (const [key, value] of Object.entries({ x, y, depth }))
      near(drawn[joint][key], value, 1e-3, `${view} ${joint}.${key}`);
  }
});

test("user: Given the left hand and foot turned outward, When the pose is drawn, Then they point to the character's own left, as the right ones point to its right", () => {
  const foot = SIZES.foot * HEAD, hand = SIZES.hand * HEAD;
  const turned = side => rigFigure(pose({ [`${side}Hand`]: aimed({ out: 14, forward: 20, up: MANNEQUIN.shoulder }, 90, 0), [`${side}Foot`]: aimed({ out: 8, forward: 0, up: 0 }, 30, 0) }), HEADS, "platformer", "front", undefined, SIZES).joints;
  for (const [side, sign] of [["left", -1], ["right", 1]]) {
    const joints = turned(side), along = (from, to) => ({ x: joints[to].x - joints[from].x, y: joints[to].y - joints[from].y, depth: joints[to].depth - joints[from].depth });
    near(along(`${side}Wrist`, `${side}Fingertip`).depth, sign * hand, 0.01, `the ${side} hand turned 90° points out to its own side`);
    const toes = along(`${side}Heel`, `${side}Toe`);
    near(toes.x, foot * Math.cos(30 * Math.PI / 180), 0.01, `the ${side} foot turned out 30° still points forward`);
    near(toes.depth, sign * foot * Math.sin(30 * Math.PI / 180), 0.01, `…and out to its own side`);
  }
});

test("user: Given hand and foot sizes outside what a character can have, When a figure is drawn with them, Then it fails with status 400 instead of drawing a broken figure", () => {
  for (const sizes of [{ foot: 0.2, hand: 0.7 }, { foot: 1.6, hand: 0.7 }, { foot: 1, hand: 0.1 }, { foot: 1, hand: 1.3 }, { foot: 1 }, { foot: "1", hand: 0.7 }, { foot: Number.NaN, hand: 0.7 }])
    assert.throws(() => rigFigure(STANCE, HEADS, "isometric", "front", undefined, sizes), badRequest(/^手脚尺寸无效$/), JSON.stringify(sizes));
  // A figure with sizes needs every hand's and foot's direction: a missing one is refused, never guessed.
  assert.throws(() => rigFigure(pose({ leftHand: { out: 16, forward: 0, up: 47 } }), HEADS, "isometric", "front", undefined, SIZES), badRequest(/^骨架缺少手脚方向$/));
  assert.deepEqual(RIG_LIMITS.foot, { min: 0.3, max: 1.5 });
  assert.deepEqual(RIG_LIMITS.hand, { min: 0.2, max: 1.2 });
});

test("user: Given a pose whose hands and feet carry directions, When it is read, Then turn and pitch come back with them; a half-written, out-of-range or non-number direction names the frame", () => {
  const written = pose({ leftHand: aimed(STANCE.leftHand, 0, -90), rightHand: aimed(STANCE.rightHand, 10, -80), leftFoot: aimed(STANCE.leftFoot, 8, 0), rightFoot: aimed(STANCE.rightFoot, 8, -35) });
  assert.deepEqual(parseSpritePose({ ...written, rightFoot: { ...written.rightFoot, roll: 3 } }, "第 4 帧"), written);
  const positions = { ...structuredClone(STANCE), leftHand: { out: 16, forward: 0, up: 47 }, rightFoot: { out: 8, forward: 0, up: 0 } };
  assert.deepEqual(parseSpritePose(positions, "第 4 帧"), positions, "an end without a direction is still read: plans made before directions keep their poses");
  const at = ({ out, forward, up }) => ({ out, forward, up });
  for (const rightFoot of [{ ...at(STANCE.rightFoot), turn: 8 }, { ...at(STANCE.rightFoot), pitch: -20 }, aimed(STANCE.rightFoot, 0, 91), aimed(STANCE.rightFoot, 0, -91), aimed(STANCE.rightFoot, 181, 0), aimed(STANCE.rightFoot, "8", 0), aimed(STANCE.rightFoot, 0, Number.NaN)])
    assert.throws(() => parseSpritePose({ ...written, rightFoot }, "第 4 帧"), badRequest(/^第 4 帧骨架姿态无效$/), JSON.stringify(rightFoot));
});
