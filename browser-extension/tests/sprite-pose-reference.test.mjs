// 规划技能的骨架范例（.agents/skills/sprite/references/pose.md）必须是受理得了的姿态：规划器照着写，范例错了计划就会被拒收。
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MANNEQUIN, RIG_LIMITS, STANCE, parseSpritePose, poseAirborne, rigBody, rigFigure } from "../lib/sprite-rig.ts";

const text = await readFile(new URL("../.agents/skills/sprite/references/pose.md", import.meta.url), "utf8");
const numbers = cell => cell.split(",").map(Number);
/** Every example row of the reference: its section, label, contact and pose. */
const rows = [];
let section = "";
for (const line of text.split("\n")) {
  if (line.startsWith("### ")) section = line.slice(4);
  const cells = line.split("|").slice(1, -1).map(cell => cell.trim());
  if (cells.length !== 9 || !["ground", "air"].includes(cells[1])) continue;
  const [label, contact, hips, torso, head, leftHand, rightHand, leftFoot, rightFoot] = cells;
  // Every hand and foot is written as where it is and which way it points: out, forward, up, turn, pitch.
  const reach = cell => { const values = numbers(cell); assert.equal(values.length, 5, `${section} · ${label}: ${cell}`); const [out, forward, up, turn, pitch] = values; return { out, forward, up, turn, pitch }; };
  rows.push({ section, label, contact, pose: {
    hips: { forward: numbers(hips)[0], up: numbers(hips)[1] }, torso: { lean: numbers(torso)[0], turn: numbers(torso)[1] }, head: { nod: numbers(head)[0], turn: numbers(head)[1] },
    leftHand: reach(leftHand), rightHand: reach(rightHand), leftFoot: reach(leftFoot), rightFoot: reach(rightFoot),
  } });
}

/** A table of the reference by its first header cell: its rows as cells, header and rule left out. */
const table = head => {
  const start = text.indexOf(`| ${head} |`);
  assert.ok(start >= 0, `the reference has its ${head} table`);
  return text.slice(start, text.indexOf("\n\n", start)).split("\n").slice(2).map(line => line.split("|").slice(1, -1).map(cell => cell.trim()));
};
/** The quadruped bodies the reference offers: their head count and the sizes and lengths a plan carries. */
const QUADRUPEDS = table("四足体型").map(([name, heads, leg, trunk, arm, foot, hand]) => ({ name, heads: Number(heads), detail: { foot: Number(foot), hand: Number(hand), leg: Number(leg), trunk: Number(trunk), arm: Number(arm) } }));
/** The quadruped stance the reference offers. */
const QUADRUPED_STANCE = (rows.find(row => row.section.startsWith("角色自己的站姿") && row.label.startsWith("四足")) ?? assert.fail("the reference has a quadruped stance")).pose;
/** The realistic dog, wolf or fox the reference sizes its quadruped rows for. */
const DOG = QUADRUPEDS.find(body => body.name.startsWith("写实")) ?? assert.fail("the reference has a realistic quadruped");
/** A quadruped's rows are drawn on a quadruped's body, every other row on the adult mannequin's. */
const fourLegged = row => row.section.startsWith("四足") || row.label.startsWith("四足");

test("user: Given the planner's pose examples, When each row is read as a pose, Then every one is admitted and its contact agrees with its feet", () => {
  assert.ok(rows.length >= 20, `found ${rows.length} example rows`);
  for (const { section, label, contact, pose } of rows) {
    const name = `${section} · ${label}`;
    assert.deepEqual(parseSpritePose(pose, name), pose, name);
    assert.equal(poseAirborne(pose), contact === "air", `${name}: contact ${contact}`);
  }
});

test("user: Given the planner's pose examples, When an action is played, Then no two neighbouring frames are the same pose and the standing rows are the stance the reference states", () => {
  for (const [index, row] of rows.entries()) {
    const previous = rows[index - 1];
    if (previous?.section === row.section) assert.notDeepEqual(row.pose, previous.pose, `${row.section} · ${row.label} repeats the frame before it`);
    if (row.label.endsWith("站立")) assert.deepEqual(row.pose, STANCE, `${row.section} · ${row.label}`);
  }
  // 人台的关节高度写在参考文档里，改了人台就得改文档。
  for (const [name, height] of [["头顶", MANNEQUIN.top], ["肩", MANNEQUIN.shoulder], ["髋（骨盆中心）", MANNEQUIN.hip], ["膝", MANNEQUIN.knee], ["踝", MANNEQUIN.ankle]])
    assert.match(text, new RegExp(`\\| ${name.replace(/[()（）]/g, "\\$&")} \\| ${height} \\|`), `${name} ${height}`);
});

// 朝向不抖、着地的脚不滑（v8 系鞋带的轴线偏移）：单次动作与循环待机里，规划器照抄的范例本身不能转身、不能挪脚。
const steady = ["跳跃", "待机呼吸", "挥手", "下蹲够地"];

test("user: Given the planner's examples of actions done in place, When they are played, Then the body never turns and a foot on the ground never slides, so the character stays on its axis", () => {
  for (const name of steady) {
    const played = rows.filter(row => row.section.startsWith(name));
    assert.ok(played.length >= 4, `${name} has its example`);
    assert.equal(new Set(played.map(row => row.pose.torso.turn)).size, 1, `${name}: torso.turn stays one value`);
    assert.equal(new Set(played.map(row => row.pose.head.turn)).size, 1, `${name}: head.turn stays one value`);
    // An action done on the ground never lifts a foot: a foot raised for one frame and put back is a slide the rule above would miss.
    if (played.every(row => row.contact === "ground")) for (const row of played) for (const foot of ["leftFoot", "rightFoot"])
      assert.equal(row.pose[foot].up, 0, `${name} · ${row.label}: the ${foot} stays on the ground`);
    for (const [index, row] of played.entries()) {
      const previous = played[index - 1];
      if (!previous) continue;
      for (const foot of ["leftFoot", "rightFoot"]) if (previous.pose[foot].up === 0 && row.pose[foot].up === 0) {
        const at = ({ out, forward, turn }) => ({ out, forward, turn });
        assert.deepEqual(at(row.pose[foot]), at(previous.pose[foot]), `${name} · ${row.label}: the planted ${foot} stays where it was`);
      }
    }
  }
  // The rule itself is written where the planner reads the rules.
  const rules = text.slice(text.indexOf("## 写法规则"), text.indexOf("## 范例"));
  assert.match(rules, /朝向不抖[^\n]*`torso\.turn`[^\n]*`head\.turn`/);
  assert.match(rules, /踮[^\n]*`pitch`[^\n]*不改[^\n]*位置/);
  // The frame text says it too: the second 系鞋带 replicate's text turned to the right shoe and the model drew those cells side-on.
  assert.match(rules, /朝向不抖[^\n]*`poseZh`[^\n]*身体仍[^\n]*两脚[^\n]*不写「侧过身」/);
});

// 重心在支撑面上（规则 8）：原地完成的动作里，着地的每一帧重心都落在着地的脚（和撑地的手）围成的范围里，站得住，不靠在空气上。
// 分段质量与质心位置取 Winter《Biomechanics and Motor Control of Human Movement》表 4.1；手脚按尺寸表里写实成人的中值画。
const SEGMENTS = [
  ["head", "neck", 0.081, 0.5], ["neck", "hips", 0.497, 0.5],
  ...["left", "right"].flatMap(side => [
    [`${side}Shoulder`, `${side}Elbow`, 0.028, 0.436], [`${side}Elbow`, `${side}Wrist`, 0.016, 0.43], [`${side}Wrist`, `${side}Fingertip`, 0.006, 0.5],
    [`${side}Hip`, `${side}Knee`, 0.1, 0.433], [`${side}Knee`, `${side}Ankle`, 0.0465, 0.433], [`${side}Heel`, `${side}Toe`, 0.0145, 0.5],
  ]),
];
/**
 * What a pose stands on: only the part of each planted foot that touches the ground carries weight — the whole sole of a flat
 * foot, the ball and toes of one up on its toes (the ball is about 0.3 of the foot back from the toe tip), the heel of one
 * rocked back onto it — and a planted hand from wrist to fingertips.
 */
function support(pose, joints) {
  const down = point => -point.y <= 0.5, points = [];
  for (const side of ["left", "right"]) if (pose[`${side}Foot`].up === 0) {
    const heel = joints[`${side}Heel`], toe = joints[`${side}Toe`];
    if (down(heel) && down(toe)) points.push(heel, toe);
    else if (down(toe)) {
      const along = Math.hypot(toe.x - heel.x, toe.depth - heel.depth), length = Math.hypot(toe.x - heel.x, toe.y - heel.y, toe.depth - heel.depth);
      points.push(toe, { x: toe.x - (toe.x - heel.x) / along * length * 0.3, y: 0, depth: toe.depth - (toe.depth - heel.depth) / along * length * 0.3 });
    } else if (down(heel)) points.push(heel);
  }
  for (const side of ["left", "right"]) if (pose[`${side}Hand`].up === 0) points.push(...[joints[`${side}Wrist`], joints[`${side}Fingertip`]].filter(down));
  assert.ok(points.length > 0, "a pose on the ground touches it somewhere");
  return points;
}

/** Where a pose's weight is and what it stands on, seen from the side: `forward` along x, the character's right as depth. */
function balance(pose, heads = 7.5, detail = { foot: 1.05, hand: 0.75 }) {
  const { joints } = rigFigure(pose, heads, "platformer", "front", 0, detail);
  const at = name => name === "hips" ? { x: (joints.leftHip.x + joints.rightHip.x) / 2, depth: (joints.leftHip.depth + joints.rightHip.depth) / 2 } : joints[name];
  const mass = SEGMENTS.reduce((sum, [, , share]) => sum + share, 0);
  const centre = SEGMENTS.reduce((sum, [from, to, share, along]) => ({
    x: sum.x + share * (at(from).x + (at(to).x - at(from).x) * along) / mass, depth: sum.depth + share * (at(from).depth + (at(to).depth - at(from).depth) * along) / mass,
  }), { x: 0, depth: 0 });
  const touching = support(pose, joints);
  const span = key => [Math.min(...touching.map(point => point[key])), Math.max(...touching.map(point => point[key]))];
  return { centre, forward: span("x"), across: span("depth") };
}

test("user: Given the planner's examples of actions done in place, When each frame on the ground is weighed, Then its weight is over what it stands on, so the character neither tips over nor leans on air", () => {
  // A sole is a hand's width across, so the weight may sit that far to either side of the line a foot stands on.
  const sole = 4;
  const weighed = rows.filter(row => steady.some(name => row.section.startsWith(name)) && row.contact === "ground");
  assert.ok(weighed.length >= 12, `found ${weighed.length} frames on the ground`);
  for (const { section, label, pose } of weighed) {
    const { centre, forward, across } = balance(pose), at = `${section} · ${label}`;
    assert.ok(centre.x >= forward[0] - 1 && centre.x <= forward[1] + 1, `${at}: the weight at ${centre.x.toFixed(1)} is over the feet from ${forward[0].toFixed(1)} to ${forward[1].toFixed(1)}`);
    assert.ok(centre.depth >= across[0] - sole && centre.depth <= across[1] + sole, `${at}: the weight at ${centre.depth.toFixed(1)} sideways is over the feet from ${across[0].toFixed(1)} to ${across[1].toFixed(1)}`);
  }
});

// 走跑时肩与骨盆反向扭转（v9 等距跑步照抄了符号反了的范例）：向前摆的手臂那一侧的肩在前，跨出的腿那一侧的肩在后；头转回来，脸始终朝前。
test("user: Given the planner's walk and run examples, When they are played, Then the shoulder of the arm swinging forward is the one turned forward, against the leg stepping forward, and the face keeps looking ahead", () => {
  const sign = value => Math.sign(Math.round(value));
  for (const name of ["跑步", "走路", "大块头走路"]) {
    const played = rows.filter(row => row.section.startsWith(name));
    assert.ok(played.length >= 4, `${name} has its example`);
    assert.ok(played.some(row => row.pose.torso.turn !== 0), `${name}: the shoulders turn as the arms swing`);
    for (const { label, pose } of played) {
      const at = `${name} · ${label}`, arm = sign(pose.rightHand.forward - pose.leftHand.forward), leg = sign(pose.rightFoot.forward - pose.leftFoot.forward);
      // The rig turns the right shoulder forward for a positive torso.turn (to the character's own left).
      const shoulder = Math.sign(rigFigure({ ...STANCE, torso: { lean: 0, turn: pose.torso.turn } }, 7.5, "platformer").joints.rightShoulder.x);
      if (arm !== 0 && leg !== 0) assert.equal(arm, -leg, `${at}: the arm opposite the leading leg swings forward`);
      if (pose.torso.turn !== 0) assert.equal(shoulder, arm, `${at}: torso.turn ${pose.torso.turn} brings forward the shoulder of the arm swinging forward`);
      assert.ok(Math.abs(pose.head.turn + pose.torso.turn) <= 2, `${at}: head.turn ${pose.head.turn} turns the face back to the front against torso.turn ${pose.torso.turn}`);
    }
  }
  const rules = text.slice(text.indexOf("## 写法规则"), text.indexOf("## 范例"));
  assert.match(rules, /反向[^\n]*`torso\.turn`[^\n]*`head\.turn`/, "the rule is written where the planner reads the rules");
});

// 人像人，怪物像怪物：角色不是人时，规划器从它自己的站姿出发、照它自己的身体写动作，参考里给的每一种站姿与步态都受理得了、站得住、像那种身体。
const bodies = text.slice(text.indexOf("## 体型与动作性格"), text.indexOf("## 写法规则"));
const stances = rows.filter(row => row.section.startsWith("角色自己的站姿"));
/** Every frame's paws in the order a quadruped's legs are named: left hind, left fore, right hind, right fore. */
const PAWS = ["leftFoot", "leftHand", "rightFoot", "rightHand"];

test("user: Given a character that is not a human — a brute, a goblin, a quadruped, a hoofed biped, a floater — When the planner writes its own stance from the reference, Then every stance on offer is one a plan admits and stands over what it stands on, and the human one is the upright mannequin", () => {
  assert.match(text, /^## 体型与动作性格$/m, "the section the Agent's input names is there");
  assert.match(bodies, /`character\.stance`/);
  assert.ok(stances.length >= 5, `found ${stances.length} stances`);
  assert.deepEqual(stances.find(row => row.label === "人")?.pose, STANCE, "the human stance is the mannequin's");
  for (const row of stances) {
    const { label, contact, pose } = row;
    assert.equal(contact, "ground", `${label}: a stance stands on the ground`);
    assert.equal(poseAirborne(pose), false, `${label}: at least one foot is on the ground`);
    assert.equal(pose.torso.turn, 0, `${label}: a stance faces straight ahead`);
    const { centre, forward, across } = fourLegged(row) ? balance(pose, DOG.heads, DOG.detail) : balance(pose);
    assert.ok(centre.x >= forward[0] - 1 && centre.x <= forward[1] + 1, `${label}: the weight at ${centre.x.toFixed(1)} is over the feet from ${forward[0].toFixed(1)} to ${forward[1].toFixed(1)}`);
    assert.ok(centre.depth >= across[0] - 4 && centre.depth <= across[1] + 4, `${label}: the weight is over the feet sideways`);
  }
  // A quadruped stands on its hands as forelegs, with its trunk laid level and its face turned back to the front.
  const quadruped = stances.find(row => row.label.startsWith("四足")) ?? assert.fail("no quadruped stance");
  assert.ok(quadruped.pose.torso.lean >= 85 && quadruped.pose.torso.lean <= 100, "the trunk is level");
  for (const hand of ["leftHand", "rightHand"]) assert.equal(quadruped.pose[hand].up, 0, `the ${hand} is a foreleg on the ground`);
  assert.ok(Math.abs(quadruped.pose.torso.lean + quadruped.pose.head.nod) <= 25, "the head turns back up so the face looks ahead");
});

test("user: Given a big brute and a small goblin, When the reference says how size shows, Then size shows in timing, not in bigger poses: the brute walks slower than a human, wider and straighter-kneed, with its hands away from its body", () => {
  // Dynamic similarity: bodies of different size move alike at the same share of their height; a step takes longer as the square root of the size.
  assert.match(bodies, /大小[^\n]*节奏[^\n]*`durationMs`/);
  const pace = name => Number((rows.find(row => row.section.startsWith(name)) ?? assert.fail(name)).section.match(/每帧约 (\d+) ms/)?.[1] ?? assert.fail(`${name} gives its frame time`));
  assert.ok(pace("大块头走路") >= pace("走路") * 1.3, `the brute takes ${pace("大块头走路")} ms a frame, a human ${pace("走路")}`);
  const brute = rows.filter(row => row.section.startsWith("大块头走路")), human = rows.filter(row => row.section.startsWith("走路"));
  assert.ok(brute.length >= 4, "the brute has its example");
  for (const { label, pose } of brute) {
    for (const foot of ["leftFoot", "rightFoot"]) assert.ok(pose[foot].out >= 10, `大块头走路 · ${label}: the ${foot} stands wide`);
    for (const hand of ["leftHand", "rightHand"]) assert.ok(pose[hand].out >= 20, `大块头走路 · ${label}: the ${hand} hangs away from the body`);
  }
  const lowest = played => Math.min(...played.map(row => row.pose.hips.up));
  assert.ok(lowest(brute) >= lowest(human), `the brute's knees stay straighter: its hips go down to ${lowest(brute)}, a human's to ${lowest(human)}`);
  // A rigid body does not twist: the reference names the exception to counter-rotation where the archetypes are.
  assert.match(bodies, /机器人[^\n]*`torso\.turn`[^\n]*0/);
});

test("user: Given a quadruped walking, When its example is played, Then its paws land one at a time — left hind, left fore, right hind, right fore — with three on the ground in every frame, each planted paw sweeping back under it, and its weight always over them", () => {
  const walk = rows.filter(row => row.section.startsWith("四足行走"));
  assert.equal(walk.length, 8, "every frame of the walk is written out");
  const planted = (row, paw) => row.pose[paw].up === 0;
  for (const row of walk) assert.equal(PAWS.filter(paw => planted(row, paw)).length, 3, `四足行走 · ${row.label}: three paws on the ground`);
  // Each paw is down for most of the cycle (a walk, not a run) and lands once.
  const landings = PAWS.map(paw => {
    const down = walk.filter(row => planted(row, paw)).length;
    assert.ok(down > walk.length / 2, `${paw} is down ${down} of ${walk.length} frames`);
    const lands = walk.flatMap((row, index) => planted(row, paw) && !planted(walk.at(index - 1), paw) ? [index] : []);
    assert.equal(lands.length, 1, `${paw} lands once a cycle`);
    return lands[0];
  });
  // Lateral sequence: from the left hind on, the paws land in PAWS order, spread evenly over the cycle.
  const from = landings.map(frame => (frame - landings[0] + walk.length) % walk.length);
  assert.deepEqual(from, [0, 2, 4, 6].map(step => step * walk.length / 8), `landings ${landings}`);
  for (const paw of PAWS) for (const [index, row] of walk.entries()) {
    const next = walk[(index + 1) % walk.length];
    if (planted(row, paw) && planted(next, paw)) assert.ok(next.pose[paw].forward < row.pose[paw].forward, `四足行走 · ${next.label}: the planted ${paw} sweeps back`);
  }
  for (const { label, pose } of walk) {
    assert.equal(pose.torso.turn, 0, `四足行走 · ${label}: a level trunk does not roll`);
    const { centre, forward } = balance(pose, DOG.heads, DOG.detail);
    assert.ok(centre.x >= forward[0] - 1 && centre.x <= forward[1] + 1, `四足行走 · ${label}: the weight is over the paws`);
  }
});

// 身体比例（v8 系鞋带的脚长、狗画成一团）：规划器照参考写 leg、trunk、arm；人形的表就是只有头身比时程序推算的长短，四足的表画出来像那种动物。
test("user: Given a human-shaped character, When the planner takes its leg, trunk and arm from the reference's table for its head count, Then they are the lengths the rig already gives that head count, so writing them changes nothing about a person", () => {
  assert.match(text, /`heads` = 1 \+ 颈 \+ `trunk` \+ `leg`/, "the reference says how the lengths add up to the head count");
  const [head, ...lines] = [text.slice(text.indexOf("| 人形头身比 |"), text.indexOf("\n", text.indexOf("| 人形头身比 |"))).split("|").slice(1, -1).map(cell => cell.trim()), ...table("人形头身比")];
  const heads = head.slice(1).map(Number), row = name => (lines.find(cells => cells[0] === name) ?? assert.fail(`the table has ${name}`)).slice(1).map(Number);
  assert.ok(heads.length >= 10 && heads.includes(2) && heads.includes(7.5) && heads.includes(9), `the table covers chibi to heroic: ${heads}`);
  for (const [index, count] of heads.entries()) {
    const body = rigBody(count), unit = 100 / count, leg = body.hip / unit, trunk = (body.shoulder - body.hip) / unit;
    const expected = { "`leg`": leg, "`trunk`": trunk, "`arm`": (body.upperArm + body.forearm) / unit, 颈: count - 1 - leg - trunk };
    for (const [name, value] of Object.entries(expected)) assert.ok(Math.abs(row(name)[index] - value) <= 0.01, `${count} heads: ${name} ${row(name)[index]} is the rig's ${value.toFixed(3)}`);
    // Written back as lengths, the table draws the same person.
    const drawn = rigBody(count, { leg: row("`leg`")[index], trunk: row("`trunk`")[index], arm: row("`arm`")[index] });
    for (const joint of ["hip", "knee", "shoulder", "upperArm", "foot"]) assert.ok(Math.abs(drawn[joint] - body[joint]) <= 0.5, `${count} heads: the ${joint} is where it was`);
  }
});

test("user: Given a human-shaped character of any build in the reference's length table, When it crawls on all fours or holds a push-up with its hands written under the mannequin's shoulders, Then its hands stand on the ground under its own shoulders and stay on their spots while it rocks back and forth over them on all fours, a hand under its shoulder lifts straight up, and one lifting off ahead of it rises without a jump", () => {
  const [head, ...lines] = [text.slice(text.indexOf("| 人形头身比 |"), text.indexOf("\n", text.indexOf("| 人形头身比 |"))).split("|").slice(1, -1).map(cell => cell.trim()), ...table("人形头身比")];
  const row = name => (lines.find(cells => cells[0] === name) ?? assert.fail(`the table has ${name}`)).slice(1).map(Number);
  const [legs, trunks, arms] = [row("`leg`"), row("`trunk`"), row("`arm`")];
  /**
   * Hands under the mannequin's shoulders for this lean, the right one lifted to `up` and written `ahead` of that spot; the
   * hips rocked `rock` forward of where the hands were placed, the hands and feet staying where they are.
   */
  const down = (hips, lean, up, ahead, rock) => {
    const hand = { out: MANNEQUIN.shoulderHalf, forward: hips.forward + (MANNEQUIN.shoulder - MANNEQUIN.hip) * Math.sin(lean * Math.PI / 180), up: 0, turn: 0, pitch: 0 };
    return { ...STANCE, hips: { ...hips, forward: hips.forward + rock }, torso: { lean, turn: 0 }, head: { nod: -60, turn: 0 }, leftHand: hand, rightHand: { ...hand, forward: hand.forward + ahead, up } };
  };
  const moves = {
    crawl: (up = 0, ahead = 0, rock = 0) => ({ ...down({ forward: 0, up: 28 }, 90, up, ahead, rock), leftFoot: { out: 8, forward: -24, up: 2, turn: 0, pitch: 0 }, rightFoot: { out: 8, forward: -24, up: 2, turn: 0, pitch: 0 } }),
    // Arms straight, the body one line from the shoulders to the toes.
    "push-up": (up = 0, ahead = 0, rock = 0) => ({ ...down({ forward: 0, up: 22 }, 65, up, ahead, rock), leftFoot: { out: 8, forward: -46, up: 0, turn: 0, pitch: -40 }, rightFoot: { out: 8, forward: -46, up: 0, turn: 0, pitch: -40 } }),
  };
  for (const [index, heads] of head.slice(1).map(Number).entries()) {
    const sizes = { foot: 0.6, hand: 0.4, leg: legs[index], trunk: trunks[index], arm: arms[index] };
    for (const [name, move] of Object.entries(moves)) {
      const { joints } = rigFigure(move(0), heads, "platformer", "front", 0, sizes);
      for (const side of ["left", "right"]) {
        const wrist = joints[`${side}Wrist`], shoulder = joints[`${side}Shoulder`], at = `${heads} heads, ${name}: the ${side} hand`;
        assert.ok(Math.abs(wrist.y) <= 0.5, `${at} is ${(-wrist.y).toFixed(1)} off the ground`);
        assert.ok(Math.hypot(wrist.x - shoulder.x, wrist.depth - shoulder.depth) <= 0.5, `${at} is ${(wrist.x - shoulder.x).toFixed(1)} ahead of and ${(wrist.depth - shoulder.depth).toFixed(1)} beside its shoulder`);
      }
      // A crawl rocks over its bent arms; a push-up's arms are straight, so it has no room to.
      for (const rock of name === "crawl" ? [-6, 6] : []) {
        const rocked = rigFigure(move(0, 0, rock), heads, "platformer", "front", 0, sizes).joints;
        for (const side of ["left", "right"]) {
          const moved = Math.hypot(rocked[`${side}Wrist`].x - joints[`${side}Wrist`].x, rocked[`${side}Wrist`].y - joints[`${side}Wrist`].y, rocked[`${side}Wrist`].depth - joints[`${side}Wrist`].depth);
          assert.ok(moved <= 0.01, `${heads} heads, ${name} rocked ${rock}: the ${side} hand moves ${moved.toFixed(2)}`);
        }
      }
      for (const up of [7, 14, 21]) {
        const lifted = rigFigure(move(up), heads, "platformer", "front", 0, sizes).joints.rightWrist;
        const slid = Math.hypot(lifted.x - joints.rightWrist.x, lifted.depth - joints.rightWrist.depth);
        assert.ok(slid <= 0.5, `${heads} heads, ${name}: the right hand lifted to ${up} slides ${slid.toFixed(1)}`);
      }
      // A hand lifting off ahead of its shoulder goes from the legs' scale to the arm's as it rises: it may drift a little,
      // but never jumps between one height and the next.
      let last;
      for (let up = 0; up <= MANNEQUIN.knee + 2; up++) {
        const wrist = rigFigure(move(up, 10), heads, "platformer", "front", 0, sizes).joints.rightWrist;
        if (last) assert.ok(Math.hypot(wrist.x - last.x, wrist.depth - last.depth) <= 0.25, `${heads} heads, ${name}: a hand 10 ahead jumps ${Math.hypot(wrist.x - last.x, wrist.depth - last.depth).toFixed(2)} lifting to ${up}`);
        last = wrist;
      }
    }
  }
});

test("user: Given a dog or a cartoon puppy sized from the reference, When its stance and walk are drawn on its own body, Then it stands as that animal stands — its trunk level and as long as written, every planted leg nearly straight with its paw on the ground and each forepaw under its shoulder — and the crouched blob the heads-only rig drew is told apart", () => {
  assert.ok(QUADRUPEDS.length >= 2, "the reference sizes a realistic and a cartoon quadruped");
  assert.match(text, /FCI[^\n]*No\. 166/, "the realistic proportions name their source");
  const drawn = rows.filter(fourLegged);
  assert.ok(drawn.length >= 9, `found ${drawn.length} quadruped rows`);
  /** How straight each planted leg stands (hip to ankle, shoulder to wrist, over the leg's length) and where its paw is. */
  const stand = (pose, { heads, detail }) => {
    const body = rigBody(heads, detail), { joints } = rigFigure(pose, heads, "platformer", "front", 0, detail), arm = body.upperArm + body.forearm;
    const span = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.depth - b.depth), centre = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const hip = centre(joints.leftHip, joints.rightHip), shoulder = centre(joints.leftShoulder, joints.rightShoulder);
    return {
      trunk: Math.hypot(shoulder.x - hip.x, shoulder.y - hip.y) * heads / 100, tilt: Math.atan2(hip.y - shoulder.y, shoulder.x - hip.x) * 180 / Math.PI,
      legs: ["left", "right"].flatMap(side => [
        ...pose[`${side}Foot`].up === 0 ? [{ name: `${side} hind`, straight: span(joints[`${side}Hip`], joints[`${side}Ankle`]) / (body.hip - body.ankle), ground: -joints[`${side}Toe`].y }] : [],
        ...pose[`${side}Hand`].up === 0 ? [{ name: `${side} fore`, straight: span(joints[`${side}Shoulder`], joints[`${side}Wrist`]) / arm, ground: -joints[`${side}Wrist`].y, under: (joints[`${side}Wrist`].x - joints[`${side}Shoulder`].x) / arm }] : [],
      ]),
    };
  };
  for (const animal of QUADRUPEDS) for (const { section, label, pose } of drawn) {
    const at = `${animal.name} · ${section} · ${label}`, { trunk, tilt, legs } = stand(pose, animal);
    assert.ok(Math.abs(trunk - animal.detail.trunk) <= 0.02, `${at}: the trunk is ${trunk.toFixed(2)} heads, written ${animal.detail.trunk}`);
    assert.ok(Math.abs(tilt) <= 5, `${at}: the trunk tilts ${tilt.toFixed(0)}°`);
    assert.ok(legs.length >= 3, `${at}: it stands on at least three legs`);
    for (const leg of legs) {
      assert.ok(leg.straight >= (leg.under === undefined ? 0.8 : 0.9), `${at}: the ${leg.name} leg stands ${leg.straight.toFixed(2)} straight`);
      assert.ok(Math.abs(leg.ground) <= 0.5, `${at}: the ${leg.name} paw is ${leg.ground.toFixed(1)} off the ground`);
      if (leg.under !== undefined) assert.ok(Math.abs(leg.under) <= 0.3, `${at}: the ${leg.name} paw is ${leg.under.toFixed(2)} of a leg from under its shoulder`);
    }
  }
  // Failure path: the stance written for the heads-only rig folds a dog's legs to half their length, and the check says so.
  const blob = { ...STANCE, hips: { forward: -14, up: 36 }, torso: { lean: 95, turn: 0 }, head: { nod: -78, turn: 0 },
    leftHand: { out: 10, forward: 16, up: 0, turn: 0, pitch: 0 }, rightHand: { out: 10, forward: 16, up: 0, turn: 0, pitch: 0 },
    leftFoot: { out: 8, forward: -18, up: 0, turn: 0, pitch: -30 }, rightFoot: { out: 8, forward: -18, up: 0, turn: 0, pitch: -30 } };
  for (const leg of stand(blob, DOG).legs) assert.ok(leg.straight < 0.7, `the crouched ${leg.name} leg folds to ${leg.straight.toFixed(2)}`);
});

test("user: Given a quadruped whose forelegs are shorter than its hind legs, When its stance slopes its back as the reference says, Then each forepaw stands on the ground on a nearly straight leg; with its back level the forepaws hang in the air", () => {
  const rule = bodies.match(/`arm` < `leg`[^\n]*?短半成 `lean` 写约 (\d+)[^\n]*?短一成写约 (\d+)[^\n]*?短两成写约 (\d+)/) ?? assert.fail("the reference says how far a shorter foreleg slopes the back");
  const slope = { 0.95: Number(rule[1]), 0.9: Number(rule[2]), 0.8: Number(rule[3]) };
  /** How far the right forepaw is off the ground and how straight its leg stands, in the stance with this lean. */
  const fore = ({ heads, detail }, share, lean) => {
    const stance = { ...QUADRUPED_STANCE, torso: { ...QUADRUPED_STANCE.torso, lean } }, sized = { ...detail, arm: detail.arm * share };
    const { joints } = rigFigure(stance, heads, "platformer", "front", 0, sized), body = rigBody(heads, sized);
    const span = Math.hypot(joints.rightShoulder.x - joints.rightWrist.x, joints.rightShoulder.y - joints.rightWrist.y, joints.rightShoulder.depth - joints.rightWrist.depth);
    return { ground: -joints.rightWrist.y, straight: span / (body.upperArm + body.forearm) };
  };
  for (const animal of QUADRUPEDS) for (const [share, lean] of Object.entries(slope)) {
    const at = `${animal.name}, forelegs ${share} of the hind legs`, sloped = fore(animal, Number(share), lean), level = fore(animal, Number(share), 90);
    assert.ok(Math.abs(sloped.ground) <= 0.5, `${at}, lean ${lean}: the forepaw is ${sloped.ground.toFixed(1)} off the ground`);
    assert.ok(sloped.straight >= 0.9, `${at}, lean ${lean}: the foreleg stands ${sloped.straight.toFixed(2)} straight`);
    assert.ok(level.ground > 0.5, `${at}, lean 90: the forepaw hangs ${level.ground.toFixed(1)} in the air`);
  }
});

test("user: Given the planner writes a frame, When it starts from a pose, Then it starts from the character's own stance, and the skill tells it to write that stance first", async () => {
  const skill = await readFile(new URL("../.agents/skills/sprite/SKILL.md", import.meta.url), "utf8");
  const rules = text.slice(text.indexOf("## 写法规则"), text.indexOf("## 范例"));
  assert.match(rules, /^1\. \*\*从角色自己的站姿出发改。\*\*[^\n]*`character\.stance`/m);
  const step = skill.match(/^\d+\. \*\*写骨架。\*\*.*$/m)[0];
  assert.match(step, /`stance`[^。]*\(references\/pose\.md#体型与动作性格\)/);
  assert.doesNotMatch(step, /从中立站姿出发/);
  assert.doesNotMatch(skill, /中立站姿的全身角色|同一中立站姿/, "the 定稿帧 is drawn in the character's own stance");
});

test("user: Given the planner's size table, When it sizes a character's hands and feet, Then every size it offers is one the rig admits, for realistic, anime and chibi bodies alike", () => {
  assert.match(text, /`character\.foot`/);
  assert.match(text, /`character\.hand`/);
  const start = text.indexOf("| 体型 |"), table = text.slice(start, text.indexOf("\n\n", start));
  const sizes = table.split("\n").filter(line => /^\| [^-|]/.test(line) && !line.startsWith("| 体型")).map(line => line.split("|").slice(1, -1).map(cell => cell.trim()));
  assert.ok(sizes.length >= 3, "realistic, anime and chibi rows");
  const range = cell => cell.split("–").map(Number);
  for (const [kind, heads, foot, hand] of sizes) {
    for (const value of range(heads)) assert.ok(value >= RIG_LIMITS.heads.min && value <= RIG_LIMITS.heads.max, `${kind} heads ${heads}`);
    for (const value of range(foot)) assert.ok(value >= RIG_LIMITS.foot.min && value <= RIG_LIMITS.foot.max, `${kind} foot ${foot}`);
    for (const value of range(hand)) assert.ok(value >= RIG_LIMITS.hand.min && value <= RIG_LIMITS.hand.max, `${kind} hand ${hand}`);
  }
  // Fewer heads, smaller hands and feet against the head: a chibi's foot is shorter than an adult's.
  const smallest = rows => Math.min(...rows.map(row => range(row[2])[0]));
  assert.ok(smallest(sizes.filter(row => range(row[1])[0] < 4)) < smallest(sizes.filter(row => range(row[1])[0] >= 7)), "a chibi's foot is a smaller share of its head than an adult's");
  // Every head count the planner may write falls in a row: the rows run from the fewest heads the rig admits to the most, with no gap.
  const byHeads = [...sizes].sort((a, b) => range(a[1])[0] - range(b[1])[0]);
  assert.equal(range(byHeads[0][1])[0], RIG_LIMITS.heads.min, "the first row starts at the fewest heads");
  assert.equal(range(byHeads.at(-1)[1]).at(-1), RIG_LIMITS.heads.max, "the last row ends at the most heads");
  for (let index = 1; index < byHeads.length; index++) {
    const [before, after] = [byHeads[index - 1], byHeads[index]];
    assert.equal(range(after[1])[0], range(before[1]).at(-1), `${after[0]} starts where ${before[0]} ends`);
    for (const column of [2, 3]) assert.ok(range(after[column])[0] >= range(before[column])[0], `${after[0]}: more heads, no smaller hands or feet`);
  }
  // The head-count paragraph gives no range of its own that the table does not: one place says how many heads a body has.
  const headsParagraph = text.split("\n").find(line => line.startsWith("`character.heads`")) ?? assert.fail("no head-count paragraph");
  for (const [found] of headsParagraph.matchAll(/\d+(?:\.\d+)?–\d+(?:\.\d+)?/g)) {
    if (found !== `${RIG_LIMITS.heads.min}–${RIG_LIMITS.heads.max}`) assert.ok(sizes.some(row => row[1] === found), `the head count ${found} is a row of the table`);
  }
});

test("user: Given a 俯视 task, When the planner sizes the hands and feet, Then it takes them from the table as in any other view, because the camera's foreshortening is drawn by the program and shrinking the foot as well would draw it short twice", async () => {
  const views = await readFile(new URL("../.agents/skills/sprite/references/views.md", import.meta.url), "utf8");
  const skill = await readFile(new URL("../.agents/skills/sprite/SKILL.md", import.meta.url), "utf8");
  for (const [name, body] of [["pose.md", text], ["views.md", views], ["SKILL.md", skill]]) assert.doesNotMatch(body, /小端/, `${name} no longer shrinks the foot for a camera`);
  const sizing = text.split("\n").find(line => line.startsWith("`character.foot`")) ?? assert.fail("no hand and foot paragraph");
  assert.match(sizing, /与视角无关/);
  assert.match(skill.match(/^\d+\. \*\*写骨架。\*\*.*$/m)[0], /`heads`[^。]*`foot`[^。]*`hand`[^。]*视角无关/);
});

test("user: Given an action that is itself a turn, When the planner writes an in-place action, Then every place that keeps the torso and head facing still lets a turn or a look back turn them", async () => {
  const views = await readFile(new URL("../.agents/skills/sprite/references/views.md", import.meta.url), "utf8");
  const skill = await readFile(new URL("../.agents/skills/sprite/SKILL.md", import.meta.url), "utf8");
  const places = [...[skill, views, text].join("\n").matchAll(/[^。\n]*原地[^。\n]*(?:转身|`torso\.turn`)[^。\n]*/g)].map(([sentence]) => sentence);
  assert.ok(places.length >= 3, "the skill, the views and the pose reference each keep the facing");
  for (const sentence of places) assert.match(sentence, /除非动作本身就是转身或回头/, sentence);
});

/** The angle at joint `b` between `a` and `c` of a drawn figure, in degrees: 180 is a straight limb. */
const angleAt = (joints, a, b, c) => {
  const u = ["x", "y", "depth"].map(key => joints[a][key] - joints[b][key]), w = ["x", "y", "depth"].map(key => joints[c][key] - joints[b][key]);
  return Math.acos(Math.min(1, u.reduce((sum, value, index) => sum + value * w[index], 0) / Math.hypot(...u) / Math.hypot(...w))) * 180 / Math.PI;
};

test("user: Given the planner's pose examples, When they are drawn on a character with hand and foot sizes, Then every elbow and knee bends as it does without sizes and every foot written on the ground stands on it, so sizing the hands and feet never changes the pose", () => {
  // The examples are written on the mannequin; an adult and an anime body both carry a foot about 14 long on it.
  const adult = { foot: 1.05, hand: 0.75 };
  for (const [heads, sizes] of [[7.5, adult], [6.5, { foot: 0.85, hand: 0.65 }]]) for (const { section, label, pose } of rows) {
    const plain = rigFigure(pose, heads, "platformer").joints, sized = rigFigure(pose, heads, "platformer", "front", undefined, sizes).joints;
    // A leg up on its toes has no drawing without sizes: the figure without them has no toes and lays every planted foot flat.
    // It is held instead to the bend it has on the adult body, so a smaller foot does not change it either.
    const grown = rigFigure(pose, heads, "platformer", "front", undefined, adult).joints;
    for (const side of ["left", "right"]) for (const [root, middle, end] of [["Shoulder", "Elbow", "Wrist"], ["Hip", "Knee", "Ankle"]]) {
      const toes = middle === "Knee" && pose[`${side}Foot`].up === 0 && pose[`${side}Foot`].pitch < 0;
      const was = angleAt(toes ? grown : plain, side + root, side + middle, side + end), is = angleAt(sized, side + root, side + middle, side + end);
      assert.ok(Math.abs(is - was) <= 15, `${heads} heads · ${section} · ${label}: the ${side} ${middle.toLowerCase()} bends to ${is.toFixed(0)}° with sizes, ${was.toFixed(0)}° ${toes ? "with an adult's foot" : "without"}`);
    }
    // A foot written on the ground is on it: a leg too short for where it was put would leave it hanging.
    for (const side of ["left", "right"]) if (pose[`${side}Foot`].up === 0) {
      const gap = -Math.max(sized[`${side}Heel`].y, sized[`${side}Toe`].y);
      assert.ok(gap <= 0.6, `${heads} heads · ${section} · ${label}: the ${side} foot is written on the ground but hangs ${gap.toFixed(1)} above it`);
    }
  }
});

test("user: Given the reference's tiptoe tables, When a planner works out where a foot on its toes puts its ankle, Then the numbers are the rig's own, for an adult and a chibi alike", () => {
  const table = heading => { const start = text.indexOf(`\n${heading}`) + 1; assert.ok(start > 0, heading); return text.slice(start, text.indexOf("\n\n", start)).split("\n").map(line => line.split("|").slice(1, -1).map(cell => cell.trim())); };
  // One head of the character's own, measured on the mannequin: what a foot written in head heights is long there.
  const [heads, lengths] = table("| 头身比 |").filter(row => !/^-+$/.test(row[0]));
  assert.equal(heads[0], "头身比");
  for (const [index, cell] of heads.slice(1).entries()) {
    const h = Number(cell), body = rigBody(h), exact = 100 / h / (body.hip / MANNEQUIN.hip), written = Number(lengths[index + 1]);
    assert.ok(Math.abs(written - exact) <= exact * 0.05, `${h} heads: one head is ${exact.toFixed(1)} on the mannequin, the reference says ${written}`);
  }
  // Rising onto the toes lifts the ankle and brings it forward, by these shares of the foot's length on the mannequin.
  const rise = table("| 踮起的 `pitch` |").filter(row => /^[−-]\d+$/.test(row[0]));
  assert.ok(rise.length >= 3, "a row per tiptoe pitch");
  const tiptoe = { hips: { forward: 0, up: 40 }, torso: { lean: 0, turn: 0 }, head: { nod: 0, turn: 0 }, leftHand: STANCE.leftHand, rightHand: STANCE.rightHand, leftFoot: STANCE.leftFoot };
  for (const [h, foot] of [[7.5, 1.05], [3, 0.5]]) {
    const leg = rigBody(h).hip / MANNEQUIN.hip, length = foot * 100 / h / leg;
    const ankle = pitch => rigFigure({ ...tiptoe, rightFoot: { out: 8, forward: 0, up: 0, turn: 0, pitch } }, h, "platformer", "front", undefined, { foot, hand: 0.5 }).joints.rightAnkle;
    for (const [cell, up, forward] of rise) {
      const pitch = Number(cell.replace("−", "-")), flat = ankle(0), raised = ankle(pitch);
      assert.ok(Math.abs((flat.y - raised.y) / leg / length - Number(up)) <= 0.1, `${h} heads, pitch ${pitch}: the ankle rises ${((flat.y - raised.y) / leg / length).toFixed(2)} of the foot, the reference says ${up}`);
      assert.ok(Math.abs((raised.x - flat.x) / leg / length - Number(forward)) <= 0.1, `${h} heads, pitch ${pitch}: the ankle comes forward ${((raised.x - flat.x) / leg / length).toFixed(2)} of the foot, the reference says ${forward}`);
    }
  }
  // The reach rule tells the planner to raise the hips for a leg kept straight on its toes.
  const rules = text.slice(text.indexOf("## 写法规则"), text.indexOf("## 范例"));
  assert.match(rules, /够得着[^\n]*踮[^\n]*骨盆[^\n]*抬高/);
});

// 动作自然（人像人）：范例是规划器照抄的样子，走跑的节奏、步长与起伏照真人测得的数，四肢不被拉过全长，脚不在地上打滑。
const SIZES = { foot: 1.05, hand: 0.75 };
/** Swap the two sides of a pose (rule 7): hands and feet trade places whole, the twists change sign. */
const mirror = pose => ({ ...pose, torso: { ...pose.torso, turn: -pose.torso.turn }, head: { ...pose.head, turn: -pose.head.turn },
  leftHand: pose.rightHand, rightHand: pose.leftHand, leftFoot: pose.rightFoot, rightFoot: pose.leftFoot });
/** Every frame of an example as played: a left–right cycle written as its first half is completed by its mirror. */
const cycle = name => {
  const written = rows.filter(row => row.section.startsWith(name)), count = Number(written[0]?.section.match(/(\d+) 帧/)?.[1] ?? assert.fail(`${name} gives its frame count`));
  const poses = written.length === count ? written.map(row => row.pose) : [...written.map(row => row.pose), ...written.map(row => mirror(row.pose))];
  assert.equal(poses.length, count, `${name}: every frame is written or mirrored`);
  return { poses, ms: Number(written[0].section.match(/每帧约 (\d+) ms/)?.[1]) };
};
const MOVES = { 跑步: ["leftFoot", "rightFoot"], 走路: ["leftFoot", "rightFoot"], 大块头走路: ["leftFoot", "rightFoot"], 四足行走: PAWS };
/** How far the ground slides back under a planted end between two frames, over the whole cycle. */
const travel = name => {
  const { poses } = cycle(name), steps = [];
  for (const end of MOVES[name]) for (const [index, pose] of poses.entries()) {
    const next = poses[(index + 1) % poses.length];
    if (pose[end].up === 0 && next[end].up === 0) steps.push({ at: `${name} · frame ${index + 1}→${(index + 1) % poses.length + 1} · ${end}`, by: next[end].forward - pose[end].forward });
  }
  return steps;
};

test("user: Given a walk or run played in place, When a foot (or a quadruped's paw) stays on the ground from one frame to the next, Then it slides back by the same amount every frame — the ground passing under at one speed — so no foot skates", () => {
  for (const name of Object.keys(MOVES)) {
    const steps = travel(name), speed = steps.reduce((sum, step) => sum + step.by, 0) / steps.length;
    assert.ok(steps.length >= 4 && speed < 0, `${name}: the planted feet move back`);
    for (const { at, by } of steps) assert.ok(Math.abs(by - speed) <= 1, `${at}: moves ${by}, the ground moves ${speed.toFixed(1)} a frame`);
  }
  const rules = text.slice(text.indexOf("## 写法规则"), text.indexOf("## 范例"));
  assert.match(rules, /^5\. [^\n]*循环移动[^\n]*每帧[^\n]*同样/m, "the rule says the ground passes at one speed");
});

test("user: Given a walk and a run with their frame times, When they are played, Then a person steps and bounces as a person does at that pace — a walk about 0.4 of the height with the hips rising 2–3, a jog about 0.6 rising 4–5, the runner's elbows bent — and the face keeps looking ahead", () => {
  const gait = name => {
    const { poses, ms } = cycle(name), speed = -travel(name).reduce((sum, step) => sum + step.by, 0) / travel(name).length;
    const heights = poses.map(pose => pose.hips.up);
    return { poses, ms, step: speed * poses.length / 2, bob: Math.max(...heights) - Math.min(...heights) };
  };
  // Walk: about 0.41 of the height a step at about 115 steps a minute, the pelvis rising 2–3 % (Perry & Burnfield, Gait Analysis; Kerrigan 2000).
  const walk = gait("走路");
  assert.ok(walk.ms >= 110 && walk.ms <= 145, `a walk frame is ${walk.ms} ms`);
  assert.ok(walk.step >= 38 && walk.step <= 48, `a walk steps ${walk.step.toFixed(0)}`);
  assert.ok(walk.bob >= 1.5 && walk.bob <= 3.5, `the walking hips rise ${walk.bob}`);
  // Jog: about 0.6 of the height a step at 160–175 steps a minute, the pelvis rising 4–5 % (Cavanagh & Kram 1989; Heiderscheit 2011).
  const run = gait("跑步");
  assert.ok(run.ms >= 75 && run.ms <= 100, `a jog frame is ${run.ms} ms`);
  assert.ok(run.step >= 50 && run.step <= 70, `a jog steps ${run.step.toFixed(0)}`);
  assert.ok(run.bob >= 3 && run.bob <= 5.5, `the running hips rise ${run.bob}`);
  for (const [index, pose] of run.poses.entries()) {
    const joints = rigFigure(pose, 7.5, "platformer", "front", 0, SIZES).joints;
    for (const side of ["left", "right"]) {
      const bent = 180 - angleAt(joints, `${side}Shoulder`, `${side}Elbow`, `${side}Wrist`);
      assert.ok(bent >= 45 && bent <= 135, `跑步 · frame ${index + 1}: the ${side} elbow bends ${bent.toFixed(0)}°`);
    }
  }
  for (const [name, { poses }] of [["走路", walk], ["跑步", run]]) for (const [index, pose] of poses.entries())
    assert.ok(Math.abs(pose.torso.lean + pose.head.nod) <= 4, `${name} · frame ${index + 1}: the face looks ${pose.torso.lean + pose.head.nod}° down`);
  const rules = text.slice(text.indexOf("## 写法规则"), text.indexOf("## 范例"));
  assert.match(rules, /步长[^\n]*0\.4[^\n]*0\.6/, "the step lengths are written where the planner reads the rules");
});

test("user: Given every example and stance in the reference, When the rig draws it, Then each hand and foot ends where the planner wrote it, so no limb is stretched past its length and the drawn pose is the written one", () => {
  for (const row of rows) {
    const { section, label, pose } = row, at = `${section} · ${label}`;
    // A quadruped's rows are drawn on its own body: its legs and feet are in its own leg's scale, and its forepaws are written
    // from the mannequin's shoulder and drawn as far from its own: on the ground in its legs' scale, like a foot; from the
    // mannequin's knee up in its own foreleg's lengths; in between going from the one to the other with the height.
    const { heads, detail } = fourLegged(row) ? DOG : { heads: 7.5, detail: SIZES }, body = rigBody(heads, detail);
    const { joints } = rigFigure(pose, heads, "platformer", "front", 0, detail), mannequin = rigFigure(pose, 7.5, "platformer", "front", 0, SIZES).joints;
    const legs = body.hip / MANNEQUIN.hip, arms = (body.upperArm + body.forearm) / (MANNEQUIN.upperArm + MANNEQUIN.forearm), length = detail.foot * 100 / heads;
    for (const side of ["left", "right"]) {
      const hand = pose[`${side}Hand`], wrist = joints[`${side}Wrist`], sign = side === "right" ? 1 : -1, shoulder = joints[`${side}Shoulder`], from = mannequin[`${side}Shoulder`];
      const scale = legs + (arms - legs) * Math.min(1, Math.max(0, hand.up / MANNEQUIN.knee));
      const aim = fourLegged(row) ? { x: shoulder.x + (hand.forward - from.x) * scale, depth: shoulder.depth + (sign * hand.out - from.depth) * scale } : { x: hand.forward, depth: sign * hand.out };
      const off = Math.hypot(wrist.x - aim.x, -wrist.y - hand.up * legs, wrist.depth - aim.depth);
      assert.ok(off <= 0.5, `${at}: the ${side} hand falls ${off.toFixed(1)} short of where it is written`);
      const written = pose[`${side}Foot`], foot = { ...written, out: written.out * legs, forward: written.forward * legs, up: written.up * legs };
      const heel = joints[`${side}Heel`], toe = joints[`${side}Toe`], ankle = joints[`${side}Ankle`];
      const along = length * Math.cos(foot.turn * Math.PI / 180), across = length * Math.sin(foot.turn * Math.PI / 180);
      // A lifted foot's ankle is over the point written, at its height unless the foot is raised to keep its toe out of the
      // ground; a planted foot stays down at its toe (on its toes, flat) or its heel (toes up). Each is checked out to the side too.
      const raised = -ankle.y - (foot.up + MANNEQUIN.ankle * legs);
      const slip = foot.up > 0
        ? Math.max(Math.abs(ankle.x - foot.forward), Math.abs(ankle.depth - sign * foot.out), raised > 0.5 && Math.abs(toe.y) <= 0.5 ? 0 : Math.abs(raised))
        : foot.pitch > 0 ? Math.hypot(heel.x - (foot.forward - along * 0.25), heel.y, heel.depth - sign * (foot.out - across * 0.25))
          : Math.hypot(toe.x - (foot.forward + along * 0.75), toe.y, toe.depth - sign * (foot.out + across * 0.75));
      assert.ok(slip <= 0.5, `${at}: the ${side} foot is drawn ${slip.toFixed(1)} away from where it is written`);
    }
  }
});

test("user: Given the idle breathing example, When it loops, Then it breathes slowly with straight knees and the weight on one leg — a cycle of 2.5–5 s, the breath in the chest, shoulders and hands — not a squat bounce", () => {
  const { poses, ms } = cycle("待机呼吸");
  assert.ok(poses.length * ms >= 2500 && poses.length * ms <= 5000, `one breath takes ${poses.length * ms} ms`);
  for (const [index, pose] of poses.entries()) {
    const joints = rigFigure(pose, 7.5, "platformer", "front", 0, SIZES).joints;
    for (const side of ["left", "right"]) {
      const bent = 180 - angleAt(joints, `${side}Hip`, `${side}Knee`, `${side}Ankle`);
      assert.ok(bent <= 12, `待机呼吸 · frame ${index + 1}: the ${side} knee bends ${bent.toFixed(0)}°`);
    }
  }
  assert.notDeepEqual(poses[0].leftFoot, poses[0].rightFoot, "a person at rest stands on one leg more than the other");
  // The face lifts as the chest fills (rule 6: the torso leans back 1, the head lifts 1–2): nod is measured down from the torso.
  const faces = poses.map(pose => pose.torso.lean + pose.head.nod);
  assert.ok(faces.every(face => face <= 0) && Math.min(...faces) <= -1 && Math.min(...faces) >= -2, `the face looks ${faces.join(", ")}° down as it breathes`);
  const rules = text.slice(text.indexOf("## 写法规则"), text.indexOf("## 范例"));
  assert.match(rules, /^6\. [^\n]*呼吸/m, "the rule on amplitude names breathing as the small motion it is");
});

test("user: Given the wave and the jump, When they are played, Then the waving hand swings so it reads from the front and from the side, and the jump comes down on its toes before it sinks", () => {
  const raised = rows.filter(row => row.section.startsWith("挥手") && row.pose.rightHand.up >= 90).map(row => row.pose.rightHand);
  assert.ok(raised.length >= 3, "the hand is up for most of the wave");
  for (const key of ["out", "forward"]) {
    const values = raised.map(hand => hand[key]);
    assert.ok(Math.max(...values) - Math.min(...values) >= 6, `the waving hand swings ${Math.max(...values) - Math.min(...values)} along ${key}`);
  }
  const jump = rows.filter(row => row.section.startsWith("跳跃")), landing = jump.findIndex((row, index) => index > 0 && jump[index - 1].contact === "air" && row.contact === "ground");
  assert.ok(landing > 0, "the jump lands");
  for (const foot of ["leftFoot", "rightFoot"]) {
    assert.ok(jump[landing].pose[foot].pitch < 0, `the ${foot} touches down toes first`);
    assert.equal(jump[landing + 1]?.pose[foot].pitch, 0, `then the ${foot} sinks flat`);
  }
  assert.match(text.slice(text.indexOf("### 跳跃"), text.indexOf("### 待机呼吸")), /`durationMs`/, "the jump says how long its phases hold");
});

test("user: Given a planner following the reference for any body and any frame count, When two of its passages speak to the same thing, Then they agree", () => {
  const rules = text.slice(text.indexOf("## 写法规则"), text.indexOf("## 范例"));
  // The frame count is the user's setting (精灵计划帧数与设置不符 otherwise).
  assert.doesNotMatch(bodies, /\d+–\d+ 帧/, "a body's row never names its own frame count");
  // The squat's hands reach in front of both feet, as its numbers put them, not to one foot.
  assert.doesNotMatch(text.slice(text.indexOf("### 下蹲够地"), text.indexOf("|", text.indexOf("### 下蹲够地"))), /左脚/);
  assert.doesNotMatch(text, /双手到左脚/);
  // A planted foot keeps its place in an action done in place (rule 5).
  assert.doesNotMatch(text, /往后写同样多/);
  // An air frame keeps the hips near the character's own standing height, not the mannequin's.
  assert.match(rules, /^4\. [^\n]*站姿/m);
  // A level trunk turns its head about the body's long axis, which rolls the head instead of turning the face.
  assert.match(bodies, /四足[^\n]*`head\.turn`[^\n]*0/);
  // A hoofed or bird-footed body's feet are long for its own head count, not an adult's.
  assert.doesNotMatch(bodies, /`foot` 1\.0–1\.5/);
  assert.match(bodies, /兽足[^|]*\|[^|\n]*尺寸表[^|\n]*倍/);
  // A size past the rig's limit refuses the whole plan (手脚尺寸无效), so the multiplier names the cap.
  assert.match(bodies, new RegExp(`兽足[^|]*\\|[^|\\n]*最多写到 ${RIG_LIMITS.foot.max}`));
});
