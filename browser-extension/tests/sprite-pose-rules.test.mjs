// 互动精灵的骨架姿态与整表生成规则（docs/plans/sprite-pose-sheet.md §5–§8）：计划怎样带姿态、整表的提示词与随附图片、进度与重画。
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { SPRITE_IMAGE_ROLES, admitSpriteFrameRequest, parseSpritePlan, spriteAttachment, spriteFrameOf, spritePosed, spriteProgress, spritePrompt, spriteRetry, spriteTilt } from "../lib/sprite.ts";
import { STANCE, RIG_CAMERAS } from "../lib/sprite-rig.ts";

const pose = (overrides = {}) => ({ ...structuredClone(STANCE), ...overrides });
const lifted = { leftFoot: { out: 8, forward: 6, up: 14, turn: 0, pitch: -20 }, rightFoot: { out: 8, forward: -10, up: 20, turn: 0, pitch: -50 } };
const frame = (name, contact = "ground", extra = {}) =>
  ({ name, poseZh: `${name} 姿态`, poseEn: `${name} pose`, durationMs: 90, contact, pose: pose(contact === "air" ? lifted : {}), ...extra });
const NAMES = ["contact", "down", "push", "flight", "contact-b", "down-b", "push-b", "flight-b"];
const raw = (count = 4, overrides = {}) => ({
  title: "高髻少女·跑步",
  character: { anchorsZh: ["黑色高发髻", "白色短上衣"], anchorsEn: ["black top knot", "white cropped top"], palette: ["#111111", "#f4f4f4"], proportion: "约 3 头身", heads: 3, foot: 0.55, hand: 0.4, stance: structuredClone(STANCE) },
  style: { zh: "像素 Q 版", en: "pixel chibi" },
  anchorPrompt: { zh: "等距视角中立站姿全身", en: "isometric neutral standing full body" },
  playback: "move",
  frames: NAMES.slice(0, count).map(name => frame(name, name.startsWith("flight") ? "air" : "ground")),
  negativePrompt: "地面, 投影",
  uncertainties: [],
  ...overrides,
});
const settings = (frameCount = 4, back = false) => ({ view: "isometric", action: "跑步", frameCount, ...(back ? { back: true } : {}) });
const posed = (count = 4) => parseSpritePlan(raw(count), settings(count));
const withBack = (count = 4) => parseSpritePlan(raw(count, {
  backAnchorPrompt: { zh: "等距视角背面中立站姿全身", en: "isometric neutral standing full body from behind" },
  frames: raw(count).frames.map(item => ({ ...item, backPoseZh: `${item.name} 背面姿态`, backPoseEn: `${item.name} back pose` })),
}), settings(count, true));
/** A plan stored before hand and foot sizes: a head count and poses, no sizes, no directions. */
const unsized = () => {
  const plan = structuredClone(posed());
  delete plan.character.foot;
  delete plan.character.hand;
  // Stored before sizes, so before the character's own stance too.
  delete plan.character.stance;
  for (const item of plan.frames) for (const end of ["leftHand", "rightHand", "leftFoot", "rightFoot"]) { delete item.pose[end].turn; delete item.pose[end].pitch; }
  return plan;
};
/** A plan stored before skeletons: no head count, no poses. */
const legacy = () => {
  const plan = unsized();
  delete plan.character.heads;
  for (const item of plan.frames) delete item.pose;
  return plan;
};
const refused = (run, message) => assert.throws(run, error => error.status === 400 && message.test(error.message), `expected ${message}`);

test("user: Given the Agent's plan with a head count and a pose for every frame, When it is read, Then the plan keeps them and is drawn as one sheet", () => {
  const plan = parseSpritePlan(raw(4, { frames: raw().frames.map((item, index) => index ? item : { ...item, pose: { ...item.pose, tail: 3 } }) }), settings());
  assert.equal(plan.character.heads, 3);
  assert.deepEqual(plan.frames.map(item => item.pose), raw().frames.map(item => item.pose));
  assert.equal(plan.frames[3].contact, "air");
  assert.equal(spritePosed(plan), true);
});

test("user: Given a plan that lacks or breaks its skeleton, When it is read, Then the whole plan is refused and the message names what is wrong", () => {
  const character = raw().character;
  delete character.heads;
  refused(() => parseSpritePlan(raw(4, { character }), settings()), /精灵计划头身比无效/);
  refused(() => parseSpritePlan(raw(4, { character: { ...character, heads: 12 } }), settings()), /精灵计划头身比无效/);
  refused(() => parseSpritePlan(raw(4, { character: { ...character, heads: "3" } }), settings()), /精灵计划头身比无效/);
  const frames = change => raw().frames.map((item, index) => change(item, index));
  refused(() => parseSpritePlan(raw(4, { frames: frames((item, index) => index === 1 ? { ...item, pose: undefined } : item) }), settings()), /第 2 帧骨架姿态无效/);
  refused(() => parseSpritePlan(raw(4, { frames: frames((item, index) => index === 2 ? { ...item, pose: { ...item.pose, leftHand: { out: 16, forward: 0 } } } : item) }), settings()), /第 3 帧骨架姿态无效/);
  // 腾空帧的双脚都要离地；着地帧至少一只脚踩在地上。计划自相矛盾时拒收，不替它改。
  refused(() => parseSpritePlan(raw(4, { frames: frames((item, index) => index === 2 ? { ...item, contact: "air" } : item) }), settings()), /第 3 帧接地状态与骨架不符/);
  refused(() => parseSpritePlan(raw(4, { frames: frames((item, index) => index === 0 ? { ...item, pose: pose(lifted) } : item) }), settings()), /第 1 帧接地状态与骨架不符/);
});

test("user: Given a sprite planned before skeletons, When its stored plan is read, Then it is still drawn frame by frame and has no sheet", () => {
  const plan = legacy();
  assert.equal(spritePosed(plan), false);
  assert.equal(spritePosed(undefined), false);
  const partial = structuredClone(posed());
  delete partial.frames[2].pose;
  assert.equal(spritePosed(partial), false);
  assert.match(spritePrompt(plan, 1, "zh").prompt, /第 2 帧.*down 姿态/);
  refused(() => spritePrompt(plan, "sheet", "zh"), /没有整表/);
});

test("user: Given a posed plan, When the sheet prompt is written, Then it names the grid, every frame's pose in order, how to read the template and the transparent rule", () => {
  const plan = posed(6);
  const zh = spritePrompt(plan, "sheet", "zh");
  assert.match(zh.prompt, /3 列 × 2 行/);
  assert.match(zh.prompt, /共 6 格/);
  const order = plan.frames.map((item, index) => zh.prompt.indexOf(`第 ${index + 1} 帧：${item.poseZh}`));
  assert.ok(order.every((at, index) => at >= 0 && (index === 0 || at > order[index - 1])), "every frame's pose, in order");
  for (const expected of [/图 1/, /图 2/, /红色.*右/, /蓝色.*左/, /黑色高发髻/, /像素 Q 版/, /透明/, /原地/]) assert.match(zh.prompt, expected);
  assert.ok(zh.negativePrompt.startsWith(plan.negativePrompt));
  assert.match(zh.negativePrompt, /骨架/);
  assert.match(zh.negativePrompt, /网格线/);

  const en = spritePrompt(plan, "sheet", "en");
  assert.match(en.prompt, /3 columns × 2 rows/);
  for (const [index, item] of plan.frames.entries()) assert.ok(en.prompt.includes(`Frame ${index + 1}: ${item.poseEn}`));
  for (const expected of [/image 2/i, /red/i, /blue/i, /black top knot/, /pixel chibi/, /transparent/i]) assert.match(en.prompt, expected);

  assert.match(spritePrompt(posed(4), "sheet", "zh").prompt, /2 列 × 2 行/);
  assert.match(spritePrompt(posed(8), "sheet", "zh").prompt, /4 列 × 2 行/);
});

test("user: Given a posed plan with a back facing, When the back sheet prompt is written, Then it carries each frame's back pose; a plan without a back refuses", () => {
  const plan = withBack();
  const back = spritePrompt(plan, "sheet", "zh", "back").prompt;
  for (const [index, item] of plan.frames.entries()) assert.ok(back.includes(`第 ${index + 1} 帧：${item.back.poseZh}`));
  assert.ok(!back.includes(`第 1 帧：${plan.frames[0].poseZh}`));
  refused(() => spritePrompt(posed(), "sheet", "zh", "back"), /这个精灵没有背面朝向/);
});

test("user: Given a posed plan, When one frame's own prompt is asked for, Then it is refused: a sheet has no single frame; the anchor prompt reads as before", () => {
  refused(() => spritePrompt(posed(), 0, "zh"), /整表/);
  assert.deepEqual(spritePrompt(unsized(), "anchor", "zh"), spritePrompt(legacy(), "anchor", "zh"));
});

test("user: Given a sprite image drawn with a template, When a channel asks what its images are, Then their order and the role text say which is which", () => {
  const anchor = spriteAttachment("sprite", { spriteFrame: "anchor", anchor: false, template: true });
  assert.deepEqual(anchor.images, ["photo", "template"]);
  assert.match(anchor.role, /图 1.*照片/);
  assert.match(anchor.role, /图 2.*站姿模板/);
  // 模板只管站姿、朝向、大小与落点，画风不跟它走，成品里也不画它。
  assert.match(anchor.role, /画风/);

  const sheet = spriteAttachment("sprite", { spriteFrame: "sheet", anchor: true, template: true });
  assert.deepEqual(sheet.images, ["anchor", "template"]);
  assert.match(sheet.role, /图 1.*定稿帧/);
  assert.match(sheet.role, /图 2.*姿态模板/);

  const backAnchor = spriteAttachment("sprite", { spriteFrame: "anchor", spriteFacing: "back", anchor: true, template: true });
  assert.deepEqual(backAnchor.images, ["anchor", "template", "photo"]);
  assert.match(backAnchor.role, /图 1.*正面定稿帧/);
  assert.match(backAnchor.role, /图 2.*站姿模板/);
  assert.match(backAnchor.role, /图 3.*照片/);

  const backSheet = spriteAttachment("sprite", { spriteFrame: "sheet", spriteFacing: "back", anchor: true, template: true });
  assert.deepEqual(backSheet.images, ["anchor", "template"]);
  assert.match(backSheet.role, /图 1.*背面定稿帧/);
});

test("user: Given a sprite drawn frame by frame, When a channel asks what its images are, Then the photo and the anchor go as they always did", () => {
  assert.deepEqual(spriteAttachment("sprite", { anchor: false }), { role: SPRITE_IMAGE_ROLES.anchor, images: ["photo"] });
  assert.deepEqual(spriteAttachment("sprite", { anchor: true }), { role: SPRITE_IMAGE_ROLES.frame, images: ["anchor", "photo"] });
  assert.deepEqual(spriteAttachment("sprite", { spriteFrame: 2, spriteFacing: "back", anchor: true }), { role: SPRITE_IMAGE_ROLES.backFrame, images: ["anchor", "photo"] });
});

test("user: Given a sheet or template that came without what it is drawn from, When a channel asks what its images are, Then it gets a problem, never a guess", () => {
  const problem = input => spriteAttachment("sprite", input).problem;
  assert.match(problem({ spriteFrame: "sheet", anchor: true, template: false }), /姿态模板/);
  assert.match(problem({ spriteFrame: "sheet", anchor: false, template: true }), /定稿帧/);
  assert.match(problem({ spriteFrame: "sheet", spriteFacing: "back", anchor: false, template: true }), /定稿帧/);
  assert.match(problem({ spriteFrame: 2, anchor: true, template: true }), /整表/);
  assert.match(problem({ anchor: false, template: true }), /精灵帧序号无效/);
  assert.equal(spriteAttachment("sprite", { spriteFrame: "sheet", anchor: true, template: false }).role, undefined);
});

const job = (plan, generations, extra = {}) => ({ mode: "sprite", sprite: {}, spriteAnchor: "a1", result: { sprite: plan }, generations: [{ id: "a1", status: "completed", spriteFrame: "anchor" }, ...generations], ...extra });

test("user: Given a posed sprite whose sheet is not drawn, drawing or finished, When the canvas reads its progress, Then every frame follows the sheet", () => {
  const waiting = spriteProgress(job(posed(), []));
  assert.deepEqual(waiting.sheet, { status: "waiting" });
  assert.deepEqual(waiting.frames.map(item => item.status), ["waiting", "waiting", "waiting", "waiting"]);
  assert.equal(waiting.missing, 4);
  assert.equal(waiting.ready, false);

  const running = spriteProgress(job(posed(), [{ id: "s1", status: "running", spriteFrame: "sheet" }]));
  assert.deepEqual(running.sheet, { status: "running", generationId: "s1" });
  assert.ok(running.frames.every(item => item.status === "running" && item.generationId === "s1" && item.completedId === undefined));
  assert.equal(running.missing, 4);

  const done = spriteProgress(job(posed(), [{ id: "s1", status: "completed", spriteFrame: "sheet" }]));
  assert.deepEqual(done.sheet, { status: "completed", generationId: "s1", completedId: "s1" });
  assert.deepEqual(done.frames.map(({ index, name, status, completedId }) => ({ index, name, status, completedId })),
    posed().frames.map(({ name }, index) => ({ index, name, status: "completed", completedId: "s1" })));
  assert.equal(done.missing, 0);
  assert.equal(done.ready, true);
});

test("user: Given a finished sheet and a redraw that failed, When the canvas reads progress, Then it shows the failure and keeps the finished sheet", () => {
  const progress = spriteProgress(job(posed(), [
    { id: "s1", status: "completed", spriteFrame: "sheet" },
    { id: "s2", status: "failed", spriteFrame: "sheet", error: "第 2 帧没有画出来，可重画" },
  ]));
  assert.deepEqual(progress.sheet, { status: "failed", generationId: "s2", completedId: "s1", error: "第 2 帧没有画出来，可重画" });
  assert.ok(progress.frames.every(item => item.status === "failed" && item.completedId === "s1" && item.error === "第 2 帧没有画出来，可重画"));
  assert.equal(progress.ready, true);
  // 图已生成但没存下：重试只保存，不重画。
  const unsaved = spriteProgress(job(posed(), [{ id: "s3", status: "failed", spriteFrame: "sheet", error: "保存失败", resultSavePending: true }]));
  assert.deepEqual(unsaved.sheet, { status: "failed", generationId: "s3", error: "保存失败", savePending: true });
  // 删掉的整表等于没画过。
  assert.deepEqual(spriteProgress(job(posed(), [{ id: "s1", status: "completed", spriteFrame: "sheet", deletedAt: "2026-12-11T00:00:00.000Z" }])).sheet, { status: "waiting" });
});

test("user: Given records of the other way of drawing, When progress is read, Then a posed sprite ignores single frames and a frame-by-frame sprite ignores sheets", () => {
  const frames = [0, 1, 2, 3].map(index => ({ id: `f${index}`, status: "completed", spriteFrame: index }));
  const posedProgress = spriteProgress(job(posed(), frames));
  assert.deepEqual(posedProgress.sheet, { status: "waiting" });
  assert.equal(posedProgress.missing, 4);

  const old = spriteProgress(job(legacy(), [...frames, { id: "s1", status: "running", spriteFrame: "sheet" }]));
  assert.equal(old.sheet, undefined);
  assert.deepEqual(old.frames.map(item => item.completedId), ["f0", "f1", "f2", "f3"]);
  assert.equal(old.ready, true);
});

test("user: Given a posed sprite with a back facing, When progress is read, Then each facing follows its own sheet and the sprite is ready only with both", () => {
  const plan = withBack();
  const extra = { sprite: { back: true }, spriteBackAnchor: "b1" };
  const backAnchor = { id: "b1", status: "completed", spriteFrame: "anchor", spriteFacing: "back" };
  const half = spriteProgress(job(plan, [backAnchor, { id: "s1", status: "completed", spriteFrame: "sheet" }, { id: "s2", status: "running", spriteFrame: "sheet", spriteFacing: "back" }], extra));
  assert.deepEqual(half.sheet, { status: "completed", generationId: "s1", completedId: "s1" });
  assert.deepEqual(half.back.sheet, { status: "running", generationId: "s2" });
  assert.equal(half.missing, 4);
  assert.equal(half.ready, false);
  const both = spriteProgress(job(plan, [backAnchor, { id: "s1", status: "completed", spriteFrame: "sheet" }, { id: "s2", status: "completed", spriteFrame: "sheet", spriteFacing: "back" }], extra));
  assert.equal(both.ready, true);
});

test("user: Given a sheet to draw again, When the canvas builds the request, Then it names the sheet, and an unsaved sheet is saved instead of redrawn", () => {
  assert.equal(spriteFrameOf({ spriteFrame: "sheet" }), "sheet");
  assert.equal(admitSpriteFrameRequest("sheet"), "sheet");
  refused(() => admitSpriteFrameRequest("sheets"), /精灵帧序号无效/);
  assert.deepEqual(spriteRetry("job-1", "sheet", { generationId: "s2" }, "zh"), { type: "alchemy:generate", id: "job-1", spriteFrame: "sheet", language: "zh" });
  assert.deepEqual(spriteRetry("job-1", "sheet", { generationId: "s3", savePending: true }, "zh", "back"), { type: "alchemy:save-generation", jobId: "job-1", generationId: "s3" });
});

test("user: Given a 俯视 plan made today and one stored before plans kept their camera, When each skeleton is drawn, Then today's uses the camera its prompt names and the stored one keeps the camera it was planned under", () => {
  const today = parseSpritePlan(raw(), { ...settings(), view: "top-down" });
  assert.equal(today.tilt, RIG_CAMERAS["top-down"].tilt, "the plan freezes the camera it was made for");
  assert.equal(spriteTilt(today, "top-down"), 55);
  // A plan stored before this field existed was written, and its 定稿帧 drawn, under the 俯视 camera of that time.
  const stored = structuredClone(today);
  delete stored.tilt;
  assert.equal(spriteTilt(stored, "top-down"), 62);
  // The other views' cameras have not moved, so a stored plan there reads the same as one made today.
  for (const view of ["platformer", "isometric"]) {
    assert.equal(parseSpritePlan(raw(), { ...settings(), view }).tilt, RIG_CAMERAS[view].tilt);
    assert.equal(spriteTilt(stored, view), RIG_CAMERAS[view].tilt);
  }
  // Whatever the camera becomes later, a plan keeps the tilt frozen on it.
  assert.equal(spriteTilt({ tilt: 48 }, "top-down"), 48);
});

// 手脚的尺寸与方向（docs/plans/sprite-pose-sheet.md §3.4）：规划器按角色整体给出手长与脚长，每帧给出每只手、每只脚的指向。
test("user: Given the Agent's plan with the character's hand and foot sizes and every hand and foot aimed, When it is read, Then the plan keeps them", () => {
  const plan = posed();
  assert.equal(plan.character.foot, 0.55);
  assert.equal(plan.character.hand, 0.4);
  assert.deepEqual(plan.frames[3].pose.rightFoot, lifted.rightFoot);
  assert.deepEqual(plan.frames[0].pose.leftHand, STANCE.leftHand);
});

test("user: Given a plan whose hand and foot sizes are missing, half-written or impossible, or a frame with a hand or foot unaimed, When it is read, Then the whole plan is refused and the message names what is wrong", () => {
  const { foot, hand, ...character } = raw().character;
  assert.ok(foot && hand);
  for (const sizes of [{}, { foot: 0.55 }, { hand: 0.4 }, { foot: 0.1, hand: 0.4 }, { foot: 0.55, hand: 2 }, { foot: "0.55", hand: 0.4 }])
    refused(() => parseSpritePlan(raw(4, { character: { ...character, ...sizes } }), settings()), /^精灵计划手脚尺寸无效$/);
  const unaimed = raw();
  delete unaimed.frames[1].pose.rightHand.turn;
  delete unaimed.frames[1].pose.rightHand.pitch;
  refused(() => parseSpritePlan(unaimed, settings()), /^第 2 帧缺少手脚方向$/);
  const half = raw();
  delete half.frames[2].pose.leftFoot.pitch;
  refused(() => parseSpritePlan(half, settings()), /^第 3 帧骨架姿态无效$/);
});

test("user: Given a plan with hand and foot sizes, When the anchor and sheet prompts are written, Then they say how long the hands and feet are and how the template draws them; a plan stored before sizes reads as before", () => {
  const anchor = spritePrompt(posed(), "anchor", "zh").prompt, before = spritePrompt(unsized(), "anchor", "zh").prompt;
  assert.match(anchor, /手[^。]*手腕到指尖约 0\.4 个头长/);
  assert.match(anchor, /脚[^。]*脚跟到脚尖约 0\.55 个头长/);
  // The sized anchor prompt is the old one plus exactly that line.
  assert.deepEqual(anchor.split("\n").filter(line => !/个头长/.test(line)), before.split("\n"));
  assert.match(spritePrompt(posed(), "anchor", "en").prompt, /wrist to fingertips[^.]*0\.4 head/);
  const sheet = spritePrompt(posed(), "sheet", "zh").prompt;
  for (const expected of [/手是从手腕伸出的粗短线[^。]*指尖/, /脚是[^。]*脚跟[^。]*脚尖/, /约 0\.4 个头长/, /约 0\.55 个头长/, /踮/]) assert.match(sheet, expected);
  const en = spritePrompt(posed(), "sheet", "en").prompt;
  for (const expected of [/hand is the short thick stroke[^.]*fingertips/i, /foot is the wedge[^.]*heel[^.]*toe/i, /0\.4 head/, /0\.55 head/]) assert.match(en, expected);
  // Before sizes, hands were dots and feet lines: those prompts say nothing of them.
  for (const [frame, language] of [["sheet", "zh"], ["sheet", "en"], ["anchor", "en"]]) assert.doesNotMatch(spritePrompt(unsized(), frame, language).prompt, /指尖|fingertips|个头长|head lengths?/, `${frame} ${language}`);
});

// 角色自己的站姿（docs/plans/sprite-pose-sheet.md §3.5）：规划器按角色的体型写它站着的样子，四足、佝偻、无腿的角色不按直立的人画定稿帧。
const ON_ALL_FOURS = {
  hips: { forward: -14, up: 33 }, torso: { lean: 90, turn: 0 }, head: { nod: -75, turn: 0 },
  leftHand: { out: 9, forward: 15, up: 0, turn: 0, pitch: 0 }, rightHand: { out: 9, forward: 15, up: 0, turn: 0, pitch: 0 },
  leftFoot: { out: 8, forward: -22, up: 0, turn: 0, pitch: -55 }, rightFoot: { out: 8, forward: -22, up: 0, turn: 0, pitch: -55 },
};

test("user: Given the Agent's plan with the character's own stance, When it is read, Then the plan keeps it; a stance missing, unaimed, off the ground or impossible refuses the whole plan", () => {
  assert.deepEqual(parseSpritePlan(raw(4, { character: { ...raw().character, stance: ON_ALL_FOURS } }), settings()).character.stance, ON_ALL_FOURS);
  assert.deepEqual(posed().character.stance, STANCE, "a person stands as the mannequin does");
  const { stance, ...character } = raw().character;
  assert.ok(stance);
  const unaimed = structuredClone(ON_ALL_FOURS);
  delete unaimed.leftHand.turn;
  delete unaimed.leftHand.pitch;
  const floating = Object.fromEntries(Object.entries(ON_ALL_FOURS).map(([part, value]) => [part, "up" in value && part !== "hips" ? { ...value, up: 5 } : value]));
  for (const bad of [undefined, unaimed, floating, { ...ON_ALL_FOURS, hips: { forward: -14, up: 400 } }, "四足站立"])
    refused(() => parseSpritePlan(raw(4, { character: { ...character, ...bad === undefined ? {} : { stance: bad } } }), settings()), /^精灵计划站姿无效$/);
});

// 撑地的手和脚一样托住身体（四足的前腿、侧手翻撑地的手）：只要有一只手或脚着地，这一帧就不在空中。
test("user: Given a dog kicking up its hind legs on its planted forelegs, When the frame says it is on the ground, Then the plan is admitted, and saying it is in the air refuses it; with every paw off the ground it is in the air", async () => {
  const kick = { ...ON_ALL_FOURS, leftFoot: { ...ON_ALL_FOURS.leftFoot, up: 8 }, rightFoot: { ...ON_ALL_FOURS.rightFoot, up: 8 } };
  const leap = { ...kick, leftHand: { ...kick.leftHand, up: 10 }, rightHand: { ...kick.rightHand, up: 10 } };
  const dog = (pose, contact) => raw(4, { character: { ...raw().character, stance: ON_ALL_FOURS }, frames: raw().frames.map((item, index) => index === 1 ? { ...item, contact, pose } : { ...item, contact: "ground", pose: ON_ALL_FOURS }) });
  assert.equal(parseSpritePlan(dog(kick, "ground"), settings()).frames[1].contact, "ground");
  refused(() => parseSpritePlan(dog(kick, "air"), settings()), /^第 2 帧接地状态与骨架不符$/);
  assert.equal(parseSpritePlan(dog(leap, "air"), settings()).frames[1].contact, "air");
  refused(() => parseSpritePlan(dog(leap, "ground"), settings()), /^第 2 帧接地状态与骨架不符$/);
  // The stance is what the character stands in at rest: one standing on its forelegs alone with its hind legs up is refused.
  refused(() => parseSpritePlan(raw(4, { character: { ...raw().character, stance: kick } }), settings()), /^精灵计划站姿无效$/);
  const skill = await readFile(new URL("../.agents/skills/sprite/SKILL.md", import.meta.url), "utf8");
  assert.match(skill, /`air`[^\n]*撑地的手/, "the skill says a planted hand keeps a frame on the ground");
  assert.doesNotMatch(skill, /`air`（双脚离地）/);
});

test("user: Given a plan for a character not built like a person, When the stance and sheet prompts are written, Then the skeleton is read by side and the character keeps its own body, no limb added or taken away", () => {
  const zh = spritePrompt(posed(), "sheet", "zh").prompt, en = spritePrompt(posed(), "sheet", "en").prompt;
  assert.match(zh, /红色是角色自己右侧的肢体[^；]*从肩伸出[^；]*前腿[^；]*从髋伸出/);
  assert.match(zh, /保持自己的身体结构[^\n]*没有的肢体不画[^\n]*尾巴/);
  assert.match(en, /red is the character's own right side[^;]*shoulder[^;]*foreleg[^;]*hip/i);
  assert.match(en, /keeps its own body[^\n]*limbs? it does not have[^\n]*tail/i);
  for (const facing of [undefined, "back"]) {
    const { role } = spriteAttachment("sprite", { spriteFrame: "anchor", spriteFacing: facing, anchor: facing === "back", template: true });
    assert.match(role, /红色是角色自己右侧的肢体[^；]*从肩伸出[^；]*前腿/, `${facing ?? "front"} 定稿帧`);
    assert.match(role, /身体结构[^。]*不受它影响/, `${facing ?? "front"} 定稿帧`);
  }
});
