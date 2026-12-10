import test from "node:test";
import assert from "node:assert/strict";
import { spriteProgress, spriteRetry, spriteExportNames, spritePixelArt, SPRITE_EXAMPLES } from "../lib/sprite.ts";
import { creationContext, emptyCreationState, resolveCreation } from "../lib/creation-context.ts";
import { admitSpriteSettings, referenceLabel } from "../lib/creation-modes.ts";

// The canvas reads a sprite task's progress from one place: which anchor is shown or confirmed, what each planned frame
// shows, and whether the sheet can be played and exported. The service packs the sheet from the same reading.
const frame = (name, contact = "ground") => ({ name, poseZh: `${name}姿态`, poseEn: `${name} pose`, durationMs: 120, contact });
const plan = {
  title: "雨天小猫", characterZh: "橘猫", characterEn: "orange cat", palette: ["#F2A03D"], proportion: "2 头身",
  styleZh: "像素", styleEn: "pixel art", anchorPromptZh: "中立站姿", anchorPromptEn: "neutral stance",
  frames: [frame("收伞"), frame("甩水", "air"), frame("落地")],
};
const generation = (id, spriteFrame, status = "completed", extra = {}) => ({ id, spriteFrame, status, createdAt: `2026-12-10T00:00:${id.padStart(2, "0")}Z`, ...extra });
const job = (generations = [], extra = {}) => ({ id: "job", mode: "sprite", status: "completed", result: { sprite: plan }, generations, ...extra });

test("user: Given a sprite task before any image, When the canvas reads it, Then no anchor is shown and every planned frame waits", () => {
  const progress = spriteProgress(job());
  assert.deepEqual(progress.anchor, { status: "none" });
  assert.deepEqual(progress.frames.map(item => [item.index, item.name, item.durationMs, item.contact, item.status]),
    [[0, "收伞", 120, "ground", "waiting"], [1, "甩水", 120, "air", "waiting"], [2, "落地", 120, "ground", "waiting"]]);
  assert.equal(progress.ready, false);
  assert.equal(progress.missing, 3);
});

test("user: Given anchors generated twice and not yet confirmed, When the canvas reads them, Then it shows the latest anchor and its state", () => {
  assert.deepEqual(spriteProgress(job([generation("1", "anchor"), generation("2", "anchor", "running")])).anchor, { status: "running", generationId: "2" });
  assert.deepEqual(spriteProgress(job([generation("1", "anchor"), generation("2", "anchor", "failed", { error: "通道未返回透明图，可单帧重试" })])).anchor,
    { status: "failed", generationId: "2", error: "通道未返回透明图，可单帧重试" });
  assert.deepEqual(spriteProgress(job([generation("1", "anchor", "failed"), generation("2", "anchor")])).anchor, { status: "completed", generationId: "2" });
});

test("user: Given a confirmed anchor, When later anchors exist or the anchor is read again, Then the confirmed one is what frames follow", () => {
  const progress = spriteProgress(job([generation("1", "anchor"), generation("2", "anchor")], { spriteAnchor: "1" }));
  assert.deepEqual(progress.anchor, { status: "confirmed", generationId: "1" });
});

test("user: Given frames that ran, failed and were retried, When the canvas reads them, Then each frame shows its latest run and keeps its latest finished image", () => {
  const progress = spriteProgress(job([
    generation("1", "anchor"),
    generation("2", 0), generation("3", 1, "failed", { error: "通道未返回透明图，可单帧重试" }), generation("4", 2),
    generation("5", 2, "running"),
  ], { spriteAnchor: "1" }));
  assert.deepEqual(progress.frames.map(({ index, status, generationId, completedId, error }) => ({ index, status, generationId, completedId, error })), [
    { index: 0, status: "completed", generationId: "2", completedId: "2", error: undefined },
    { index: 1, status: "failed", generationId: "3", completedId: undefined, error: "通道未返回透明图，可单帧重试" },
    { index: 2, status: "running", generationId: "5", completedId: "4", error: undefined },
  ]);
  assert.equal(progress.missing, 1);
  assert.equal(progress.ready, false, "a frame without a finished image keeps the sheet from being played or exported");
});

test("user: Given every frame finished after a confirmed anchor, When the canvas reads it, Then the sheet is ready to play and export", () => {
  const generations = [generation("1", "anchor"), generation("2", 0), generation("3", 1), generation("4", 2)];
  assert.equal(spriteProgress(job(generations, { spriteAnchor: "1" })).ready, true);
  assert.equal(spriteProgress(job(generations)).ready, false, "frames without a confirmed anchor are not a sheet");
});

test("user: Given images they deleted, When the canvas reads the task, Then a deleted run counts as never made, so the sheet waits for that frame", () => {
  const deleted = { deletedAt: "2026-12-10T01:00:00Z" };
  assert.deepEqual(spriteProgress(job([generation("1", "anchor"), generation("2", "anchor", "completed", deleted)])).anchor, { status: "completed", generationId: "1" });
  assert.deepEqual(spriteProgress(job([generation("1", "anchor", "completed", deleted)])).anchor, { status: "none" });
  const generations = [generation("1", "anchor"), generation("3", 0), generation("4", 1, "completed", deleted), generation("5", 2), generation("6", 2, "completed", deleted)];
  const progress = spriteProgress(job(generations, { spriteAnchor: "1" }));
  assert.deepEqual(progress.frames.map(({ status, generationId, completedId }) => ({ status, generationId, completedId })), [
    { status: "completed", generationId: "3", completedId: "3" },
    { status: "waiting", generationId: undefined, completedId: undefined },
    { status: "completed", generationId: "5", completedId: "5" },
  ]);
  assert.equal(progress.missing, 1);
  assert.equal(progress.ready, false, "the service will not pack a deleted image, so the canvas must not offer the sheet");
  const restored = generations.map(item => ({ ...item, deletedAt: undefined }));
  assert.equal(spriteProgress(job(restored, { spriteAnchor: "1" })).ready, true, "restoring the image makes the sheet ready again");
});

test("user: Given records the sprite path does not own, When the canvas reads them, Then they are ignored and a task without a plan has no progress", () => {
  const progress = spriteProgress(job([generation("1", undefined), generation("2", 7), generation("3", "2"), generation("4", 1.5)]));
  assert.deepEqual(progress.anchor, { status: "none" });
  assert.ok(progress.frames.every(item => item.status === "waiting" && item.generationId === undefined));
  assert.equal(spriteProgress({ id: "job", mode: "sprite", status: "running", generations: [] }), undefined);
  assert.equal(spriteProgress({ id: "job", mode: "recreate", status: "completed", result: { promptZh: "x" }, generations: [] }), undefined);
});

test("user: Given a project title, When the sprite is exported, Then the sheet and atlas are named after it and stay valid file names", () => {
  assert.deepEqual(spriteExportNames("收伞甩水"), { sheet: "收伞甩水-sheet.png", atlas: "收伞甩水-atlas.json" });
  for (const title of ['雨天 / 小猫: "收伞"?', "a\\b*c<d>e|f", "  ..隐藏\u0000名  "]) {
    const { sheet, atlas } = spriteExportNames(title);
    const base = sheet.slice(0, -"-sheet.png".length);
    assert.ok(sheet.endsWith("-sheet.png") && atlas === `${base}-atlas.json`, title);
    assert.ok(![...base].some(char => char < " " || '\\/:*?"<>|'.includes(char)), title);
    assert.doesNotMatch(base, /^[.\s]|\s$/, title);
  }
  assert.match(spriteExportNames('雨天 / 小猫: "收伞"?').sheet, /雨天.*小猫.*收伞/);
  assert.ok([...spriteExportNames("长".repeat(200)).sheet.slice(0, -"-sheet.png".length)].length <= 60);
  for (const title of ["", "   ", "///", undefined]) assert.deepEqual(spriteExportNames(title), { sheet: "sprite-sheet.png", atlas: "sprite-atlas.json" });
});

test("user: Given the examples drawer, When it lists actions, Then each is a fresh, specific action the sprite path accepts as is", () => {
  const actions = SPRITE_EXAMPLES.map(item => item.action);
  for (const action of ["收伞甩水", "滑板急停", "打喷嚏后揉鼻子", "被风吹掉帽子回头抓"]) assert.ok(actions.includes(action), action);
  assert.equal(new Set(actions).size, actions.length);
  for (const example of SPRITE_EXAMPLES) {
    assert.deepEqual(admitSpriteSettings(example), example);
    assert.doesNotMatch(example.action, /^(跳跃|跳|奔跑|跑步|行走|走路|待机|攻击|jump|run|walk|idle|attack)$/i);
  }
  assert.ok(Object.isFrozen(SPRITE_EXAMPLES));
});

test("user: Given a sprite style, When the playground draws it, Then only a pixel-art style turns smoothing off", () => {
  for (const style of ["像素风", "16 位像素", "Pixel art", "8-bit PIXEL"]) assert.equal(spritePixelArt({ view: "platformer", action: "收伞甩水", frameCount: 4, style }), true, style);
  for (const style of [undefined, "", "水彩", "赛璐璐", "low-poly 3D"]) assert.equal(spritePixelArt({ view: "platformer", action: "收伞甩水", frameCount: 4, style }), false, String(style));
  assert.equal(spritePixelArt(undefined), false);
});

test("user: Given the sprite path, When the canvas names its input image, Then it is the photo, and the other paths keep their names", () => {
  assert.equal(referenceLabel("sprite"), "照片");
  assert.equal(referenceLabel("recreate"), "参考图");
});

test("user: Given a sprite run they cancelled, When the canvas reads it, Then it is cancelled rather than still drawing, so the anchor can be redrawn and the frame retried", () => {
  assert.deepEqual(spriteProgress(job([generation("1", "anchor", "cancelled")])).anchor, { status: "cancelled", generationId: "1" });
  const progress = spriteProgress(job([
    generation("1", "anchor"), generation("2", 0), generation("3", 1, "cancelled"), generation("4", 0, "cancelled"),
  ], { spriteAnchor: "1" }));
  assert.deepEqual(progress.frames.map(({ status, generationId, completedId }) => [status, generationId, completedId]),
    [["cancelled", "4", "2"], ["cancelled", "3", undefined], ["waiting", undefined, undefined]]);
  assert.equal(progress.missing, 2, "a cancelled run makes no image; an earlier finished one still counts");
  assert.equal(progress.ready, false);
  assert.deepEqual(spriteRetry("job", 1, progress.frames[1], "zh"), { type: "alchemy:generate", id: "job", spriteFrame: 1, language: "zh" });
});

test("user: Given an image that was made but could not be saved, When they retry it, Then the canvas saves that image instead of asking the model again", () => {
  const unsaved = { error: "图片已生成但保存失败，请检查数据目录后重试保存", resultSavePending: true };
  const anchorOnly = spriteProgress(job([generation("1", "anchor", "failed", unsaved)]));
  assert.deepEqual(anchorOnly.anchor, { status: "failed", generationId: "1", error: unsaved.error, savePending: true });
  assert.deepEqual(spriteRetry("job", "anchor", anchorOnly.anchor, "zh"), { type: "alchemy:save-generation", jobId: "job", generationId: "1" });
  const progress = spriteProgress(job([
    generation("1", "anchor"), generation("2", 0, "failed", unsaved), generation("3", 1, "failed", { error: "通道超时" }),
  ], { spriteAnchor: "1" }));
  assert.equal(progress.frames[0].savePending, true);
  assert.deepEqual(spriteRetry("job", 0, progress.frames[0], "en"), { type: "alchemy:save-generation", jobId: "job", generationId: "2" });
  // A run that failed before any image existed is drawn again.
  assert.equal(progress.frames[1].savePending, undefined);
  assert.deepEqual(spriteRetry("job", 1, progress.frames[1], "en"), { type: "alchemy:generate", id: "job", spriteFrame: 1, language: "en" });
  assert.deepEqual(spriteRetry("job", "anchor", { status: "failed", generationId: "9" }, "en"), { type: "alchemy:generate", id: "job", spriteFrame: "anchor", language: "en" });
});

test("user: Given they edit sprite settings while the previous edit is still saving, When that save turns the settings into a new version, Then the newer edit stays on the form and is the draft saved next", () => {
  const saved = { view: "platformer", action: "收伞后甩水", frameCount: 6, style: "" };
  const project = { id: "p1", jobs: [{ id: "job1", mode: "sprite", sprite: saved, result: { sprite: plan } }] };
  const before = { id: "img", projectId: "p1", inputRevision: 1, inputVersions: { sprite: "job1" }, inputs: { sprite: { sprite: saved } } };
  let state = creationContext(emptyCreationState, { type: "views", views: { p1: { versions: { sprite: "job1" }, inputRevision: 1 } } });
  assert.equal(resolveCreation(state, before, project, {}, "sprite", "").draftKey, "p1:sprite:job1");
  const first = { ...saved, action: "原地跳跃" }, second = { ...first, style: "16 位像素" };
  state = creationContext(state, { type: "sprite", key: "p1:sprite", version: "job1", sprite: first });
  // The first edit is saving when the second one is typed.
  state = creationContext(state, { type: "sprite", key: "p1:sprite", version: "job1", sprite: second });
  const after = { ...before, inputRevision: 2, inputVersions: { sprite: "new" }, inputs: { sprite: { sprite: first } } };
  const adopted = creationContext(state, { type: "adopt", selection: after, savedMode: "sprite" });
  const shown = resolveCreation(adopted, after, project, {}, "sprite", "");
  assert.equal(shown.draftKey, "p1:sprite:new");
  assert.deepEqual(shown.sprite, second);
  assert.deepEqual(adopted.sprites[shown.draftKey], second, "the save that follows finds the newer edit under the shown version");
  // Settings saved from elsewhere still replace the local draft.
  const elsewhere = { ...after, inputRevision: 3, inputs: { sprite: { sprite: { ...first, frameCount: 8 } } } };
  const refreshed = creationContext(adopted, { type: "adopt", selection: elsewhere });
  assert.deepEqual(resolveCreation(refreshed, elsewhere, project, {}, "sprite", "").sprite, { ...first, frameCount: 8 });
});
