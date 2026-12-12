import test from "node:test";
import assert from "node:assert/strict";
import { CREATION_MODES, LIMITS, MODE_LABELS, SPRITE_VIEW_LABELS, admitInput, admitSpriteSettings, isCreationMode, reverseIntent, subjectShape, takesSubject } from "../lib/creation-modes.ts";
import { readFile } from "node:fs/promises";
import { SPRITE_ACTION_PRESETS, SPRITE_PLAYBACKS, SPRITE_PLAYBACK_LABELS, parseSpritePlan, spriteAttachedPaths, spritePrompt, spriteAttachment, spriteFrameOf, spritePlannedFrames, spritePlayback, spritePlaybackHint } from "../lib/sprite.ts";
import { STANCE } from "../lib/sprite-rig.ts";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const settings = { view: "platformer", action: "收伞甩水", frameCount: 4 };
// 每帧带骨架姿态：着地帧用中立站姿，腾空帧双脚离地（docs/plans/sprite-pose-sheet.md §5）。
const LIFTED = { leftFoot: { out: 8, forward: 6, up: 14, turn: 0, pitch: -20 }, rightFoot: { out: 8, forward: -10, up: 20, turn: 0, pitch: -50 } };
const frame = (name, contact = "ground") =>
  ({ name, poseZh: `${name} 姿态`, poseEn: `${name} pose`, durationMs: 100, contact, pose: { ...structuredClone(STANCE), ...(contact === "air" ? LIFTED : {}) } });
const plan = (overrides = {}) => ({
  title: "撑伞的邮差",
  character: { anchorsZh: ["红色雨伞", "邮差帽"], anchorsEn: ["red umbrella", "mail cap"], palette: ["#1f3a5f", "#c0392b"], proportion: "约 3 头身", heads: 3, foot: 0.55, hand: 0.4, leg: 0.94, trunk: 0.95, arm: 0.81, stance: structuredClone(STANCE) },
  style: { zh: "厚涂 Q 版", en: "chunky painted chibi" },
  anchorPrompt: { zh: "中立站姿全身", en: "neutral standing full body" },
  playback: "once",
  frames: [frame("ready"), frame("shake"), frame("spin", "air"), frame("settle")],
  negativePrompt: "地面, 投影",
  uncertainties: [],
  ...overrides,
});

test("user sees 互动精灵 as its own path that takes no subject image", () => {
  assert.ok(isCreationMode("sprite"));
  assert.ok(CREATION_MODES.includes("sprite"));
  assert.equal(MODE_LABELS.sprite, "互动精灵");
  assert.equal(takesSubject("sprite"), false);
  assert.equal(subjectShape("sprite", true), "none");
  assert.equal(reverseIntent("sprite"), "sprite");
  assert.deepEqual(SPRITE_VIEW_LABELS, { platformer: "横版", isometric: "等距", "top-down": "俯视" });
  assert.deepEqual(LIMITS.sprite.frames, { min: 4, max: 8 });
});

test("user starts a sprite reverse with a view, an action and a frame count; the snapshot keeps trimmed settings", () => {
  // Given a photo and sprite settings with stray spaces, When the reverse request is admitted, Then the admitted snapshot carries the trimmed settings and no instruction is required.
  const admitted = admitInput("sprite", { sprite: { view: "isometric", action: "  滑板急停 ", frameCount: 6, style: " 像素风 " } }, { stage: "reverse" });
  assert.equal(admitted.shape, "none");
  assert.deepEqual(admitted.sprite, { view: "isometric", action: "滑板急停", frameCount: 6, style: "像素风" });
  assert.equal(admitted.instruction, undefined);
  // An empty style is dropped rather than kept as "".
  assert.deepEqual(admitInput("sprite", { sprite: { ...settings, style: "  " } }, { stage: "reverse" }).sprite, settings);
});

test("user cannot start a sprite reverse with missing or invalid settings", () => {
  // Given each broken setting, When the reverse request is admitted, Then it is refused with the rule in the user's words and status 400.
  const refuse = (body, message) => assert.throws(() => admitInput("sprite", body, { stage: "reverse" }), error => error.status === 400 && message.test(error.message));
  refuse({}, /互动精灵需要精灵设置/);
  refuse({ sprite: "jump" }, /精灵设置无效/);
  refuse({ sprite: { ...settings, view: "side" } }, /精灵视角无效/);
  refuse({ sprite: { ...settings, action: "   " } }, /互动精灵需要动作/);
  refuse({ sprite: { ...settings, action: "跳".repeat(LIMITS.sprite.action + 1) } }, /动作最多 200 字符/);
  for (const frameCount of [3, 9, 4.5, "6", undefined]) refuse({ sprite: { ...settings, frameCount } }, /帧数须为 4–8 的整数/);
  refuse({ sprite: { ...settings, style: 7 } }, /画风倾向必须是文本/);
  refuse({ sprite: { ...settings, style: "风".repeat(LIMITS.sprite.style + 1) } }, /画风倾向最多 500 字符/);
  refuse({ sprite: settings, subjectImage: PNG }, /互动精灵不接受主体图/);
});

test("user's sprite draft saves partial settings as typed, but never a wrong value", () => {
  // Given a half-filled sprite draft, When it is saved, Then the filled fields are kept as typed; When a field holds a wrong value, Then the draft is refused.
  assert.deepEqual(admitSpriteSettings({ view: "top-down", action: " 打喷嚏 " }, { draft: true }), { view: "top-down", action: " 打喷嚏 " });
  assert.deepEqual(admitInput("sprite", { instruction: "", sprite: { frameCount: 5 } }, { stage: "input" }).sprite, { frameCount: 5 });
  assert.throws(() => admitSpriteSettings({ view: "side" }, { draft: true }), /精灵视角无效/);
  assert.throws(() => admitSpriteSettings({ frameCount: 12 }, { draft: true }), /帧数须为 4–8 的整数/);
});

test("user of another path cannot send sprite settings", () => {
  // Given a style reverse request carrying sprite settings, When it is admitted, Then it is refused instead of silently dropping them.
  assert.throws(() => admitInput("recreate", { sprite: settings }, { stage: "reverse" }), error => error.status === 400 && /完整复刻不接受精灵设置/.test(error.message));
  assert.equal(admitInput("recreate", {}, { stage: "reverse" }).sprite, undefined);
});

test("user's sprite plan from the Agent is read into the frames the settings asked for", () => {
  // Given an Agent plan with padded text and extra fields, When it is parsed against the settings, Then only known fields remain, trimmed.
  const parsed = parseSpritePlan({ ...plan({ title: "  撑伞的邮差 " }), extra: true }, settings);
  assert.equal(parsed.title, "撑伞的邮差");
  assert.equal(parsed.extra, undefined);
  assert.deepEqual(parsed.frames.map(item => [item.name, item.contact, item.durationMs]), [["ready", "ground", 100], ["shake", "ground", 100], ["spin", "air", 100], ["settle", "ground", 100]]);
  assert.deepEqual(parsed.character.palette, ["#1f3a5f", "#c0392b"]);
});

test("user gets an explicit failure when the Agent's sprite plan breaks a rule", () => {
  // Given each broken plan, When it is parsed, Then parsing fails with the broken rule named, never a partly usable plan.
  const refuse = (value, message) => assert.throws(() => parseSpritePlan(value, settings), message);
  refuse("not a plan", /精灵计划无效/);
  refuse(plan({ title: " " }), /精灵计划缺少标题/);
  refuse(plan({ character: { ...plan().character, anchorsEn: [] } }), /精灵计划缺少角色锚点/);
  refuse(plan({ character: { ...plan().character, palette: ["red"] } }), /精灵计划配色无效/);
  refuse(plan({ style: { zh: "厚涂", en: "" } }), /精灵计划缺少画风/);
  refuse(plan({ anchorPrompt: { zh: "", en: "x" } }), /精灵计划缺少定稿帧提示词/);
  refuse(plan({ frames: plan().frames.slice(0, 3) }), /精灵计划帧数与设置不符（应为 4 帧）/);
  refuse(plan({ frames: [frame("ready"), frame("ready"), frame("spin"), frame("settle")] }), /帧名称无效或重复/);
  refuse(plan({ frames: [frame("Ready Pose"), frame("b"), frame("c"), frame("d")] }), /帧名称无效或重复/);
  refuse(plan({ frames: [frame("a"), { ...frame("b"), poseEn: " " }, frame("c"), frame("d")] }), /第 2 帧缺少姿态/);
  refuse(plan({ frames: [frame("a"), frame("b"), { ...frame("c"), durationMs: 20 }, frame("d")] }), /第 3 帧时长无效/);
  refuse(plan({ frames: [frame("a"), frame("b"), frame("c"), { ...frame("d"), contact: "wall" }] }), /第 4 帧接地状态无效/);
  refuse(plan({ anchorPrompt: { zh: "中立站姿", en: "a [subject] standing" } }), /精灵计划含未替换的 \[SUBJECT\]/);
  refuse(plan({ uncertainties: "none" }), /精灵计划无效/);
});

test("user: Given Agent plans for a run, a breathing loop and a one-off wave, When each is read, Then it keeps how the sprite plays, and a missing or unknown playback is refused", () => {
  assert.deepEqual(SPRITE_PLAYBACKS, ["once", "move", "loop"]);
  assert.deepEqual(SPRITE_PLAYBACK_LABELS, { once: "单次", move: "移动循环", loop: "持续循环" });
  for (const playback of SPRITE_PLAYBACKS) assert.equal(parseSpritePlan(plan({ playback }), settings).playback, playback);
  // Failure path: the Agent must say how the frames play; a guess would make a run play as a jump.
  const withoutPlayback = plan();
  delete withoutPlayback.playback;
  assert.throws(() => parseSpritePlan(withoutPlayback, settings), error => error.status === 400 && /精灵计划播放方式无效/.test(error.message));
  assert.throws(() => parseSpritePlan(plan({ playback: "run" }), settings), error => error.status === 400 && /精灵计划播放方式无效/.test(error.message));
});

test("user: Given a sprite planned before playback modes existed, When its playback is read, Then it still plays once on space; a planned playback is kept", () => {
  assert.equal(spritePlayback(undefined), "once");
  assert.equal(spritePlayback({ frames: [] }), "once");
  for (const playback of SPRITE_PLAYBACKS) assert.equal(spritePlayback({ playback }), playback);
});

test("user's old generations without a sprite frame keep their meaning", () => {
  // Given generations written before sprites and sprite frames, When their sprite frame is read, Then old and malformed ones have none and sprite ones keep theirs.
  assert.equal(spriteFrameOf({ id: "old" }), undefined);
  assert.equal(spriteFrameOf({ spriteFrame: "anchor" }), "anchor");
  assert.equal(spriteFrameOf({ spriteFrame: 3 }), 3);
  for (const spriteFrame of [-1, 1.5, "3", null, "idle"]) assert.equal(spriteFrameOf({ spriteFrame }), undefined);
});

test("user: Given a run planned to play while moving, When the user hovers the three playback buttons, Then each says how to play it and only 移动循环 is marked as the Agent's choice; an unknown playback is refused", () => {
  const hints = Object.fromEntries(SPRITE_PLAYBACKS.map(value => [value, spritePlaybackHint(value, "move")]));
  // Each hint says what the user does in that mode.
  assert.match(hints.once, /空格/);
  assert.match(hints.move, /方向键/);
  assert.match(hints.loop, /循环/);
  assert.equal(new Set(Object.values(hints)).size, 3);
  // Only the planned playback says the Agent chose it for this action, on top of the same instructions.
  assert.match(hints.move, /Agent/);
  assert.doesNotMatch(hints.once, /Agent/);
  assert.doesNotMatch(hints.loop, /Agent/);
  assert.ok(hints.move.includes(spritePlaybackHint("move", "loop")), "the planned hint keeps the instructions");
  // A sprite planned before playback modes has no Agent choice to mark.
  for (const value of SPRITE_PLAYBACKS) assert.doesNotMatch(spritePlaybackHint(value), /Agent/);
  // Failure path: an unknown playback gets no hint at all, on either side.
  assert.throws(() => spritePlaybackHint("bounce", "move"), /精灵播放方式无效/);
  assert.throws(() => spritePlaybackHint("move", "bounce"), /精灵播放方式无效/);
});

test("user: Given the preset actions under the action field, When the settings node shows them, Then it reads the same list the skill is checked against", async () => {
  assert.deepEqual([...SPRITE_ACTION_PRESETS], ["待机呼吸", "跑步", "跳跃", "挥手"]);
  const source = await readFile(new URL("../entrypoints/workspace/SpriteNodes.tsx", import.meta.url), "utf8");
  assert.match(source, /SPRITE_ACTION_PRESETS\.map\(/);
  assert.doesNotMatch(source, /待机呼吸/, "the component keeps no list of its own");
});

test("user: Given a plan with a skeleton and one planned before skeletons, When a request names what to draw, Then the posed plan draws one sheet and the other its frames one by one; what a plan does not have is refused", () => {
  const posed = parseSpritePlan(plan(), settings);
  const legacy = structuredClone(posed);
  delete legacy.character.heads;
  for (const item of legacy.frames) delete item.pose;
  // The 定稿帧 is one image on either plan.
  for (const target of [posed, legacy]) assert.deepEqual(spritePlannedFrames(target, "anchor"), ["anchor"]);
  // A posed plan's frames are one sheet, whether asked for as every frame or by name.
  for (const request of ["all", "sheet"]) assert.deepEqual(spritePlannedFrames(posed, request), ["sheet"]);
  // A plan drawn frame by frame draws every frame, or the one named.
  assert.deepEqual(spritePlannedFrames(legacy, "all"), [0, 1, 2, 3]);
  assert.deepEqual(spritePlannedFrames(legacy, 2), [2]);
  // Failure paths: a posed plan has no single frame, an unposed one no sheet, and no plan a frame past its last.
  assert.throws(() => spritePlannedFrames(posed, 2), { status: 400, message: "整表生成的精灵没有单帧，请重画整表" });
  assert.throws(() => spritePlannedFrames(legacy, "sheet"), { status: 400, message: "这个精灵逐帧生成，没有整表" });
  assert.throws(() => spritePlannedFrames(legacy, 4), { status: 400, message: "精灵帧序号无效" });
});

test("user: Given the images a sprite generation attaches, When a channel orders its files, Then they follow the attachment's order; a template outside 互动精灵 is refused", () => {
  const paths = { photo: "/p.png", anchor: "/a.png", template: "/t.png" };
  assert.deepEqual(spriteAttachedPaths(spriteAttachment("sprite", { spriteFrame: "anchor", anchor: false, template: true }), paths), ["/p.png", "/t.png"]);
  assert.deepEqual(spriteAttachedPaths(spriteAttachment("sprite", { spriteFrame: "sheet", anchor: true, template: true }), paths), ["/a.png", "/t.png"]);
  assert.deepEqual(spriteAttachedPaths(spriteAttachment("sprite", { spriteFrame: "anchor", spriteFacing: "back", anchor: true, template: true }), paths), ["/a.png", "/t.png", "/p.png"]);
  assert.deepEqual(spriteAttachedPaths(spriteAttachment("sprite", { anchor: true }), paths), ["/a.png", "/p.png"]);
  assert.deepEqual(spriteAttachedPaths(spriteAttachment("recreate", { anchor: false }), paths), []);
  // Failure path: only a sprite is drawn over a template.
  assert.equal(spriteAttachment("recreate", { anchor: false, template: true }).problem, "只有互动精灵的生成带姿态模板");
});

test("user: Given a posed plan, When its sheet prompt is written, Then whatever the 定稿帧 holds stays in the same hand in every cell", () => {
  // A channel drew a knight's sword in four cells of six: the skeleton has no prop, so the prompt has to keep it in every cell.
  const posed = parseSpritePlan(plan(), settings);
  assert.match(spritePrompt(posed, "sheet", "zh").prompt, /定稿帧里手上拿着的东西，每一格都仍在同一只手里，一格也不漏画/);
  assert.match(spritePrompt(posed, "sheet", "en").prompt, /Whatever the anchor frame holds stays in the same hand in every cell, missing from none/);
});

test("user: Given a posed plan, When its sheet prompt is written, Then each side's limbs keep that side's own look and shade in every cell while the skeleton's red and blue say which is in front, so a cycle's second half is not a copy of its first", () => {
  // A channel drew a dog's walk with frames 5–8 the same as 1–4: the lighter near legs led in both halves, although the
  // template swaps which side is in front, so the two-tone legs never swapped.
  const posed = parseSpritePlan(plan(), settings);
  const zh = spritePrompt(posed, "sheet", "zh").prompt, en = spritePrompt(posed, "sheet", "en").prompt;
  assert.match(zh, /左右两侧各是各的样子：角色右侧的肢体（连同手脚、鞋袜与颜色深浅）每一格都照定稿帧里右侧的画，左侧同理；哪一侧在前、在后，只看图 2 这一格的红蓝与深浅/);
  // The template draws the far side's limbs a deeper red or blue; the prompt says what that shade means.
  assert.match(zh, /同一种颜色越深，那一侧离镜头越远（在身体后面）/);
  assert.match(en, /the deeper a red or blue, the further that side is from the camera \(behind the body\)/);
  assert.match(zh, /骨架左右前后互换的格子（如走路的后半个循环），画出来的两侧也跟着互换，不照抄别的格子/);
  assert.match(en, /Each side keeps its own look: the character's right limbs \(with their hands or feet, footwear and shade\) are drawn in every cell as the right ones on the anchor frame, and the left likewise; which side is in front or behind follows only the red and blue of that cell in image 2, and their shade/);
  assert.match(en, /Where the skeleton swaps its sides front to back \(a walk's second half, say\), the drawn sides swap too: never copy another cell/);
  // It follows how to read a skeleton, where red and blue are named.
  assert.ok(zh.indexOf("左右两侧各是各的样子") > zh.indexOf("骨架的读法"));
  // Failure path: the 定稿帧 is one still frame and is not told about cells; its template's role still says what a shade means.
  assert.doesNotMatch(spritePrompt(posed, "anchor", "zh").prompt, /左右两侧各是各的样子/);
  for (const facing of [undefined, "back"]) {
    const { role } = spriteAttachment("sprite", { spriteFrame: "anchor", spriteFacing: facing, anchor: facing === "back", template: true });
    assert.match(role, /同一种颜色越深，那一侧离镜头越远（在身体后面）/, `${facing ?? "front"} 定稿帧`);
  }
});

test("user: Given a posed plan, When its sheet prompt is written, Then every cell is held to one head size and body proportion inside its own cell, and the body's ends to the skeleton's", () => {
  const posed = parseSpritePlan(plan(), settings);
  const zh = spritePrompt(posed, "sheet", "zh").prompt, en = spritePrompt(posed, "sheet", "en").prompt;
  // The layout line: what keeps the frames one character at one scale.
  assert.match(zh, /精灵表：.*各格角色的头一样大、身体比例一样，不越出自己的格子/);
  assert.match(en, /sprite sheet in the layout of image 2.*every cell's character has the same head size and body proportions and stays inside its own cell/);
  // The skeleton line: where the body's ends land.
  assert.match(zh, /同一格的骨架摆姿态.*头顶、脚底和四肢末端都落在骨架对应的位置/);
  assert.match(en, /skeleton in the same cell.*the top of the head, the soles and the ends of the limbs land where the skeleton has them/);
});
