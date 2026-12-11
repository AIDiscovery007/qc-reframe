// 互动精灵的骨架姿态与整表生成规则（docs/plans/sprite-pose-sheet.md §5–§8）：计划怎样带姿态、整表的提示词与随附图片、进度与重画。
import test from "node:test";
import assert from "node:assert/strict";
import { SPRITE_IMAGE_ROLES, admitSpriteFrameRequest, parseSpritePlan, spriteAttachment, spriteFrameOf, spritePosed, spriteProgress, spritePrompt, spriteRetry, spriteTilt } from "../lib/sprite.ts";
import { STANCE, RIG_CAMERAS } from "../lib/sprite-rig.ts";

const pose = (overrides = {}) => ({ ...structuredClone(STANCE), ...overrides });
const lifted = { leftFoot: { out: 8, forward: 6, up: 14 }, rightFoot: { out: 8, forward: -10, up: 20 } };
const frame = (name, contact = "ground", extra = {}) =>
  ({ name, poseZh: `${name} 姿态`, poseEn: `${name} pose`, durationMs: 90, contact, pose: pose(contact === "air" ? lifted : {}), ...extra });
const NAMES = ["contact", "down", "push", "flight", "contact-b", "down-b", "push-b", "flight-b"];
const raw = (count = 4, overrides = {}) => ({
  title: "高髻少女·跑步",
  character: { anchorsZh: ["黑色高发髻", "白色短上衣"], anchorsEn: ["black top knot", "white cropped top"], palette: ["#111111", "#f4f4f4"], proportion: "约 3 头身", heads: 3 },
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
/** A plan stored before skeletons: no head count, no poses. */
const legacy = () => {
  const plan = structuredClone(posed());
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
  assert.deepEqual(spritePrompt(posed(), "anchor", "zh"), spritePrompt(legacy(), "anchor", "zh"));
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
