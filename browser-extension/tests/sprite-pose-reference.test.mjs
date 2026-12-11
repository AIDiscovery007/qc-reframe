// 规划技能的骨架范例（.agents/skills/sprite/references/pose.md）必须是受理得了的姿态：规划器照着写，范例错了计划就会被拒收。
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MANNEQUIN, STANCE, parseSpritePose, poseAirborne } from "../lib/sprite-rig.ts";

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
  const reach = cell => { const [out, forward, up] = numbers(cell); return { out, forward, up }; };
  rows.push({ section, label, contact, pose: {
    hips: { forward: numbers(hips)[0], up: numbers(hips)[1] }, torso: { lean: numbers(torso)[0], turn: numbers(torso)[1] }, head: { nod: numbers(head)[0], turn: numbers(head)[1] },
    leftHand: reach(leftHand), rightHand: reach(rightHand), leftFoot: reach(leftFoot), rightFoot: reach(rightFoot),
  } });
}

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
