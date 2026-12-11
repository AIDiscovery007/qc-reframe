import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MANNEQUIN, RIG_CAMERAS, STANCE, parseSpritePose, poseAirborne, rigBody, rigFigure } from "../lib/sprite-rig.ts";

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
