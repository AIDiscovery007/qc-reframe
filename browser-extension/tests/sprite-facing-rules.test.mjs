import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { admitInput, admitSpriteSettings, sameSpriteSettings, spriteOffersBack } from "../lib/creation-modes.ts";
import { SPRITE_FACING_LABELS, SPRITE_IMAGE_ROLES, admitSpriteFacing, parseSpritePlan, spriteAfterConfirm, spriteDraft, spriteFacingOf, spriteGenerationBody, spriteImageRole, spritePrompt,
  spriteProgress, spriteRetry, spriteSettingsPatch } from "../lib/sprite.ts";
import { removalProblem } from "../lib/generation-groups.ts";
import { STANCE } from "../lib/sprite-rig.ts";

// 背面朝向的规则（docs/plans/sprite-facing.md §3）：是否要背面在设置里选定；选了，计划、生成记录和进度才有背面。
// 没选背面的精灵，受理后的设置、计划、消息与进度不多出任何键。
const settings = { view: "isometric", action: "跑步", frameCount: 4 };
const withBack = { ...settings, back: true };
// 每帧带骨架姿态：着地帧用中立站姿，腾空帧双脚离地（docs/plans/sprite-pose-sheet.md §5）。
const LIFTED = { leftFoot: { out: 8, forward: 6, up: 14, turn: 0, pitch: -20 }, rightFoot: { out: 8, forward: -10, up: 20, turn: 0, pitch: -50 } };
const frame = (name, contact = "ground") =>
  ({ name, poseZh: `${name} 正面姿态`, poseEn: `${name} front pose`, durationMs: 100, contact, pose: { ...structuredClone(STANCE), ...(contact === "air" ? LIFTED : {}) } });
const backFrame = (name, contact) => ({ ...frame(name, contact), backPoseZh: ` ${name} 背面姿态 `, backPoseEn: `${name} back pose` });
const raw = (overrides = {}) => ({
  title: "背包旅人",
  character: { anchorsZh: ["红色背包", "草帽"], anchorsEn: ["red backpack", "straw hat"], palette: ["#c0392b"], proportion: "约 3 头身", heads: 3, foot: 0.55, hand: 0.4, leg: 0.94, trunk: 0.95, arm: 0.81, stance: structuredClone(STANCE) },
  style: { zh: "像素风", en: "pixel art" },
  anchorPrompt: { zh: "中立站姿，朝画面右下", en: "neutral stance facing lower right" },
  backAnchorPrompt: { zh: " 同一角色转身，朝画面右上，看得到背包 ", en: "the same character turned to face upper right, backpack visible" },
  playback: "move",
  frames: [backFrame("contact-1"), backFrame("pass-1", "air"), backFrame("contact-2"), backFrame("pass-2", "air")],
  negativePrompt: "地面, 投影",
  uncertainties: [],
  ...overrides,
});
/** The same plan as stored before skeletons: no head count, no poses, so it is drawn frame by frame (the sheet's rules are in sprite-pose-rules.test.mjs). */
const legacy = (settings) => {
  const plan = parseSpritePlan(raw(), settings);
  delete plan.character.heads;
  for (const item of plan.frames) delete item.pose;
  return plan;
};
const generation = (id, spriteFrame, status = "completed", extra = {}) => ({ id, spriteFrame, status, ...extra });
const back = (id, spriteFrame, status = "completed", extra = {}) => generation(id, spriteFrame, status, { spriteFacing: "back", ...extra });
const job = (generations = [], extra = {}) => ({ id: "job", mode: "sprite", status: "completed", sprite: withBack, result: { sprite: legacy(withBack) }, generations, ...extra });

test("user: Given an isometric or top-down sprite, When they ask for a back facing in the settings, Then the admitted settings keep it; a side-view sprite or a wrong value is refused", () => {
  assert.deepEqual([spriteOffersBack("platformer"), spriteOffersBack("isometric"), spriteOffersBack("top-down"), spriteOffersBack(undefined)], [false, true, true, false]);
  assert.deepEqual(admitSpriteSettings(withBack), withBack);
  assert.deepEqual(admitSpriteSettings({ ...withBack, view: "top-down" }), { ...withBack, view: "top-down" });
  assert.deepEqual(admitInput("sprite", { sprite: withBack }, { stage: "reverse" }).sprite, withBack);
  // Not asking is the default: `false` is the same as leaving it out, and the settings carry no extra key.
  assert.deepEqual(admitSpriteSettings({ ...settings, back: false }), settings);
  assert.deepEqual(admitSpriteSettings(settings), settings);
  // The draft follows the same rule.
  assert.deepEqual(admitSpriteSettings({ view: "isometric", back: true }, { draft: true }), { view: "isometric", back: true });
  assert.deepEqual(admitSpriteSettings({ view: "isometric", back: false }, { draft: true }), { view: "isometric" });
  // Failure paths: 横版 has no back facing, in a reverse or a draft; anything but a boolean is refused.
  for (const options of [undefined, { draft: true }]) {
    assert.throws(() => admitSpriteSettings({ ...withBack, view: "platformer" }, options), { status: 400, message: /横版不提供背面朝向/ });
    for (const wrong of ["yes", 1, null]) assert.throws(() => admitSpriteSettings({ ...settings, back: wrong }, options), { status: 400, message: /背面朝向设置无效/ });
  }
});

test("user: Given a saved sprite draft, When only the back facing differs, Then the settings count as changed, so the next start is a new version", () => {
  assert.equal(sameSpriteSettings(settings, withBack), false);
  assert.equal(sameSpriteSettings(withBack, { back: true, frameCount: 4, action: "跑步", view: "isometric" }), true);
  assert.equal(sameSpriteSettings(settings, { ...settings }), true);
  assert.equal(sameSpriteSettings(settings, { ...settings, back: undefined }), true);
});

test("user: Given the settings form, When it shows a draft or the user changes the view, Then the back facing shows only where the view offers it and switching to 横版 clears it", () => {
  // The form shows a saved back facing; a form without one has no such key, as before.
  assert.equal(spriteDraft(withBack).back, true);
  assert.deepEqual(spriteDraft(settings), { ...settings, style: "" });
  assert.equal("back" in spriteDraft({ ...withBack, view: "platformer" }), false);
  // Switching between views that offer it keeps it; switching to 横版 clears it so the draft can still be saved.
  const form = spriteDraft(withBack);
  assert.equal(spriteSettingsPatch(form, { view: "top-down" }).back, true);
  const side = spriteSettingsPatch(form, { view: "platformer" });
  assert.equal(side.view, "platformer");
  assert.equal(side.back, undefined);
  assert.deepEqual(admitSpriteSettings(side, { draft: true }), { view: "platformer", action: "跑步", frameCount: 4, style: "" });
  // Turning it on and off is an ordinary edit.
  assert.equal(spriteSettingsPatch(spriteDraft(settings), { back: true }).back, true);
  assert.equal(spriteSettingsPatch(form, { back: undefined }).back, undefined);
  assert.equal(spriteSettingsPatch(form, { action: "走路" }).action, "走路");
  // Failure path: a back facing asked for on 横版 is refused, not dropped.
  assert.throws(() => spriteSettingsPatch(spriteDraft({ ...settings, view: "platformer" }), { back: true }), /横版不提供背面朝向/);
});

test("user: Given a sprite with a back facing, When the Agent's plan is read, Then it carries the back anchor prompt and every frame's back pose; a plan missing any of them is refused whole", () => {
  const plan = parseSpritePlan(raw(), withBack);
  assert.deepEqual(plan.backAnchorPrompt, { zh: "同一角色转身，朝画面右上，看得到背包", en: "the same character turned to face upper right, backpack visible" });
  assert.deepEqual(plan.frames.map(item => item.back), ["contact-1", "pass-1", "contact-2", "pass-2"].map(name => ({ poseZh: `${name} 背面姿态`, poseEn: `${name} back pose` })));
  // Names, durations and contact are shared by both facings, so the two cycles stay in step.
  assert.deepEqual(plan.frames.map(item => [item.name, item.durationMs, item.contact]), [["contact-1", 100, "ground"], ["pass-1", 100, "air"], ["contact-2", 100, "ground"], ["pass-2", 100, "air"]]);
  // Failure paths: no back anchor prompt, one language missing, or one frame without a back pose.
  const noAnchor = raw();
  delete noAnchor.backAnchorPrompt;
  assert.throws(() => parseSpritePlan(noAnchor, withBack), { status: 400, message: /精灵计划缺少背面/ });
  assert.throws(() => parseSpritePlan(raw({ backAnchorPrompt: { zh: "转身", en: " " } }), withBack), { status: 400, message: /精灵计划缺少背面/ });
  assert.throws(() => parseSpritePlan(raw({ frames: [backFrame("a"), frame("b"), backFrame("c"), backFrame("d")] }), withBack), { status: 400, message: /精灵计划缺少背面/ });
  assert.throws(() => parseSpritePlan(raw({ frames: [backFrame("a"), { ...backFrame("b"), backPoseEn: "" }, backFrame("c"), backFrame("d")] }), withBack), { status: 400, message: /精灵计划缺少背面/ });
  assert.throws(() => parseSpritePlan(raw({ backAnchorPrompt: { zh: "[SUBJECT] 转身", en: "[SUBJECT] turned" } }), withBack), /精灵计划含未替换的 \[SUBJECT\]/);
  // A sprite that did not ask for a back facing never gets one, whatever the Agent wrote.
  const frontOnly = parseSpritePlan(raw(), settings);
  assert.equal("backAnchorPrompt" in frontOnly, false);
  assert.deepEqual(Object.keys(frontOnly.frames[0]), ["name", "poseZh", "poseEn", "durationMs", "contact", "pose"]);
});

test("user: Given a planned back facing, When each image's prompt is written, Then the back anchor and back frames use the back texts, and the front prompts read as they always did; asking a front-only sprite for its back is refused", () => {
  const plan = legacy(withBack), frontOnly = legacy(settings);
  for (const language of ["zh", "en"]) {
    // The front of a sprite with a back facing is written exactly like a front-only sprite.
    for (const item of ["anchor", 0, 3]) {
      assert.deepEqual(spritePrompt(plan, item, language), spritePrompt(frontOnly, item, language));
      assert.deepEqual(spritePrompt(plan, item, language, "front"), spritePrompt(frontOnly, item, language));
    }
    const anchor = spritePrompt(plan, "anchor", language, "back"), second = spritePrompt(plan, 1, language, "back");
    assert.ok(anchor.prompt.includes(plan.backAnchorPrompt[language]) && !anchor.prompt.includes(plan.anchorPrompt[language]));
    const pose = language === "zh" ? ["poseZh", "pass-1 背面姿态", "pass-1 正面姿态"] : ["poseEn", "pass-1 back pose", "pass-1 front pose"];
    assert.equal(plan.frames[1].back[pose[0]], pose[1]);
    assert.ok(second.prompt.includes(pose[1]) && !second.prompt.includes(pose[2]));
    // Both facings carry the same identity anchors, style and transparent-background rule, and the plan's negative prompt.
    for (const { prompt, negativePrompt } of [anchor, second]) {
      assert.ok(prompt.includes(language === "zh" ? "红色背包" : "red backpack") && prompt.includes(language === "zh" ? "像素风" : "pixel art") && /透明背景|Transparent background/.test(prompt));
      assert.equal(negativePrompt, "地面, 投影");
    }
  }
  assert.throws(() => spritePrompt(frontOnly, "anchor", "zh", "back"), { status: 400, message: /这个精灵没有背面朝向/ });
  assert.throws(() => spritePrompt(frontOnly, 0, "zh", "back"), { status: 400, message: /这个精灵没有背面朝向/ });
  assert.throws(() => spritePrompt(plan, 4, "zh", "back"), { status: 400, message: /精灵帧序号无效/ });
});

test("user: Given a generation record or request, When its facing is read, Then a missing facing is the front, as on every record made before back facings; an unknown facing is refused", () => {
  assert.deepEqual(SPRITE_FACING_LABELS, { front: "正面", back: "背面" });
  assert.equal(spriteFacingOf({ spriteFrame: 0 }), "front");
  assert.equal(spriteFacingOf(undefined), "front");
  assert.equal(spriteFacingOf({ spriteFrame: 0, spriteFacing: "back" }), "back");
  assert.equal(admitSpriteFacing(undefined), "front");
  assert.equal(admitSpriteFacing("back"), "back");
  for (const wrong of ["front", "left", "", null, 1]) assert.throws(() => admitSpriteFacing(wrong), { status: 400, message: /精灵朝向无效/ });
});

test("user: Given the images a sprite generation attaches, When a channel names their roles, Then the back anchor follows the front anchor and the back frames follow the back anchor, each with the photo second", () => {
  // The front roles are unchanged.
  assert.equal(SPRITE_IMAGE_ROLES.anchor, "图 1 为用户的照片，角色身份以它为准。");
  assert.equal(SPRITE_IMAGE_ROLES.frame, "图 1 为已确认的定稿帧，角色外形、比例、画风与配色以它为准；图 2 为用户的照片，仅用于核对角色身份。");
  assert.equal(spriteImageRole("anchor", "front"), SPRITE_IMAGE_ROLES.anchor);
  assert.equal(spriteImageRole(2, "front"), SPRITE_IMAGE_ROLES.frame);
  assert.equal(spriteImageRole("anchor", "back"), SPRITE_IMAGE_ROLES.backAnchor);
  assert.equal(spriteImageRole(2, "back"), SPRITE_IMAGE_ROLES.backFrame);
  // 背面定稿帧：图 1 是已确认的正面定稿帧，画的是同一角色的背面；背面各帧：图 1 是已确认的背面定稿帧。两者的图 2 都是照片。
  assert.match(SPRITE_IMAGE_ROLES.backAnchor, /图 1[^；。]*正面[^；。]*定稿帧.*图 2[^；。]*照片/);
  assert.match(SPRITE_IMAGE_ROLES.backFrame, /图 1[^；。]*背面[^；。]*定稿帧.*图 2[^；。]*照片/);
  assert.equal(new Set(Object.values(SPRITE_IMAGE_ROLES)).size, 4);
});

test("user: Given a sprite with a back facing, When the canvas reads its progress, Then each facing has its own anchor and frames and the sheet is ready only when both are complete", () => {
  // Before any image: both facings wait, and what is missing is counted over both.
  const empty = spriteProgress(job());
  assert.deepEqual(empty.back.anchor, { status: "none" });
  assert.deepEqual(empty.back.frames.map(item => [item.index, item.name, item.durationMs, item.contact, item.status]),
    [[0, "contact-1", 100, "ground", "waiting"], [1, "pass-1", 100, "air", "waiting"], [2, "contact-2", 100, "ground", "waiting"], [3, "pass-2", 100, "air", "waiting"]]);
  assert.deepEqual([empty.missing, empty.back.missing, empty.ready], [8, 4, false]);
  // A back record is never read as a front frame, and a front record never as a back one.
  const front = [generation("1", "anchor"), generation("2", 0), generation("3", 1), generation("4", 2), generation("5", 3)];
  const half = spriteProgress(job([...front, back("6", "anchor"), back("7", 0, "failed", { error: "通道未返回透明图" }), back("8", 1, "running")], { spriteAnchor: "1" }));
  assert.deepEqual(half.anchor, { status: "confirmed", generationId: "1" });
  assert.deepEqual(half.frames.map(item => item.completedId), ["2", "3", "4", "5"]);
  assert.deepEqual(half.back.anchor, { status: "completed", generationId: "6" });
  assert.deepEqual(half.back.frames.map(item => [item.status, item.generationId, item.completedId, item.error]),
    [["failed", "7", undefined, "通道未返回透明图"], ["running", "8", undefined, undefined], ["waiting", undefined, undefined, undefined], ["waiting", undefined, undefined, undefined]]);
  // Failure path: the front is complete, but the sheet is not ready while the back is not.
  assert.deepEqual([half.missing, half.back.missing, half.ready], [4, 4, false]);
  const backDone = [back("6", "anchor"), back("9", 0), back("10", 1), back("11", 2), back("12", 3)];
  const unconfirmed = spriteProgress(job([...front, ...backDone], { spriteAnchor: "1" }));
  assert.deepEqual([unconfirmed.missing, unconfirmed.ready], [0, false], "an unconfirmed back anchor keeps the sheet waiting");
  const done = spriteProgress(job([...front, ...backDone], { spriteAnchor: "1", spriteBackAnchor: "6" }));
  assert.deepEqual(done.back.anchor, { status: "confirmed", generationId: "6" });
  assert.deepEqual([done.missing, done.back.missing, done.ready], [0, 0, true]);
  // A deleted back frame counts as never made.
  const deleted = spriteProgress(job([...front, ...backDone.slice(0, 4), back("12", 3, "completed", { deletedAt: "2026-12-11T00:00:00Z" })], { spriteAnchor: "1", spriteBackAnchor: "6" }));
  assert.deepEqual([deleted.missing, deleted.back.missing, deleted.ready], [1, 1, false]);
});

test("user: Given a sprite without a back facing, When the canvas reads its progress, Then there is no back at all and stray back records change nothing", () => {
  const frontOnly = { sprite: settings, result: { sprite: legacy(settings) } };
  const records = [generation("1", "anchor"), generation("2", 0), generation("3", 1), generation("4", 2), generation("5", 3)];
  const progress = spriteProgress(job(records, { ...frontOnly, spriteAnchor: "1" }));
  assert.deepEqual(Object.keys(progress).sort(), ["anchor", "frames", "missing", "ready"]);
  assert.deepEqual([progress.missing, progress.ready], [0, true]);
  // Back records on a front-only sprite are not this sprite's frames: they neither fill a front frame nor add a back.
  const stray = spriteProgress(job([generation("1", "anchor"), back("2", 0), back("6", "anchor")], { ...frontOnly, spriteAnchor: "1", spriteBackAnchor: "6" }));
  assert.equal("back" in stray, false);
  assert.deepEqual([stray.frames[0].status, stray.missing, stray.ready], ["waiting", 4, false]);
  // A sprite made before back facings has no frozen `back` and reads as before.
  const old = job(records, { ...frontOnly, spriteAnchor: "1" });
  delete old.sprite;
  assert.deepEqual(spriteProgress(old), progress);
});

test("user: Given an anchor they confirm, When the canvas asks what to generate next, Then the front anchor starts every front frame and, with a back facing, the back anchor too; the back anchor starts every back frame", () => {
  const all = { type: "alchemy:generate", id: "job", spriteFrame: "all", language: "zh" };
  // Without a back facing: exactly what the canvas has always sent.
  assert.deepEqual(spriteAfterConfirm({ id: "job", sprite: settings }, "front", "zh"), [all]);
  assert.deepEqual(spriteAfterConfirm({ id: "job" }, "front", "zh"), [all]);
  // With one: the front frames and the back anchor start together; the back frames wait for the back anchor's own confirmation.
  assert.deepEqual(spriteAfterConfirm({ id: "job", sprite: withBack }, "front", "zh"), [all, { type: "alchemy:generate", id: "job", spriteFrame: "anchor", spriteFacing: "back", language: "zh" }]);
  assert.deepEqual(spriteAfterConfirm({ id: "job", sprite: withBack }, "back", "en"), [{ type: "alchemy:generate", id: "job", spriteFrame: "all", spriteFacing: "back", language: "en" }]);
  // Failure path: a front-only sprite has no back anchor to confirm.
  assert.throws(() => spriteAfterConfirm({ id: "job", sprite: settings }, "back", "zh"), /这个精灵没有背面朝向/);
});

test("user: Given a back image that failed or could not be saved, When they retry it, Then only that back image is drawn again, or its made image is saved; front retries are unchanged", () => {
  assert.deepEqual(spriteRetry("job", 1, { generationId: "7" }, "zh", "back"), { type: "alchemy:generate", id: "job", spriteFrame: 1, spriteFacing: "back", language: "zh" });
  assert.deepEqual(spriteRetry("job", "anchor", { generationId: "6" }, "en", "back"), { type: "alchemy:generate", id: "job", spriteFrame: "anchor", spriteFacing: "back", language: "en" });
  assert.deepEqual(spriteRetry("job", 1, { generationId: "7", savePending: true }, "zh", "back"), { type: "alchemy:save-generation", jobId: "job", generationId: "7" });
  assert.deepEqual(spriteRetry("job", 1, { generationId: "7" }, "zh"), { type: "alchemy:generate", id: "job", spriteFrame: 1, language: "zh" });
  assert.deepEqual(spriteRetry("job", 1, { generationId: "7" }, "zh", "front"), { type: "alchemy:generate", id: "job", spriteFrame: 1, language: "zh" });
});

test("user: Given both anchors confirmed, When they try to delete either, Then it is refused, because every frame of that facing is drawn from it", () => {
  const items = id => [{ id, status: "completed" }];
  assert.equal(removalProblem(items("1"), { spriteAnchor: "1", spriteBackAnchor: "6" }), "定稿帧已确认，不能删除");
  assert.equal(removalProblem(items("6"), { spriteAnchor: "1", spriteBackAnchor: "6" }), "定稿帧已确认，不能删除");
  assert.equal(removalProblem(items("6"), { spriteBackAnchor: "6" }), "定稿帧已确认，不能删除");
  // An unconfirmed back anchor, or any other image, can still be deleted.
  assert.equal(removalProblem(items("7"), { spriteAnchor: "1", spriteBackAnchor: "6" }), undefined);
  assert.equal(removalProblem(items("6"), { spriteAnchor: "1" }), undefined);
});

test("user: Given a sprite generation message from the canvas, When the extension forwards it to the service, Then the frame and a back facing travel with it, and a bad frame or facing is refused there", async () => {
  // The front is the absent field, so a front request is forwarded exactly as before back facings.
  assert.deepEqual(spriteGenerationBody({ type: "alchemy:generate", id: "job", spriteFrame: "all", language: "zh" }), { spriteFrame: "all" });
  assert.deepEqual(spriteGenerationBody({ spriteFrame: "anchor" }), { spriteFrame: "anchor" });
  assert.deepEqual(spriteGenerationBody({ spriteFrame: 2, spriteFacing: "back", language: "en" }), { spriteFrame: 2, spriteFacing: "back" });
  assert.deepEqual(spriteGenerationBody({ spriteFrame: "anchor", spriteFacing: "back" }), { spriteFrame: "anchor", spriteFacing: "back" });
  // What spriteAfterConfirm and spriteRetry build is what gets forwarded.
  const backJob = { id: "job", sprite: { view: "isometric", action: "跑步", frameCount: 4, back: true } };
  assert.deepEqual(spriteAfterConfirm(backJob, "front", "zh").map(spriteGenerationBody), [{ spriteFrame: "all" }, { spriteFrame: "anchor", spriteFacing: "back" }]);
  assert.deepEqual(spriteGenerationBody(spriteRetry("job", 1, {}, "zh", "back")), { spriteFrame: 1, spriteFacing: "back" });
  // Failure paths.
  for (const spriteFacing of ["front", "left", true, null]) assert.throws(() => spriteGenerationBody({ spriteFrame: "all", spriteFacing }), { status: 400, message: /精灵朝向无效/ });
  for (const spriteFrame of [undefined, "2", 1.5, -1]) assert.throws(() => spriteGenerationBody({ spriteFrame, spriteFacing: "back" }), { status: 400, message: /精灵帧序号无效/ });
  // The background worker forwards through this rule instead of picking fields itself.
  const background = await readFile(new URL("../entrypoints/background.ts", import.meta.url), "utf8");
  assert.match(background, /spriteGenerationBody\(message\)/);
});
