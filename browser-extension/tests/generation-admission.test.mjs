import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createImageStore } from "../bridge/images.ts";
import { createProjectStore } from "../bridge/projects.ts";
import { createImageSettingsStore } from "../bridge/image-settings.ts";
import { createPluginInstructionsStore } from "../bridge/plugin-instructions.ts";
import { createGenerationPreparation } from "../bridge/generation-preparation.ts";
import { createGenerationAdmission } from "../bridge/generation-admission.ts";
import { createJobAdmission } from "../bridge/job-admission.ts";
import { createServiceGate } from "../bridge/service-gate.ts";
import { decodeImage } from "../bridge/http.ts";
import sharp from "sharp";
import { STANCE } from "../lib/sprite-rig.ts";
import { SPRITE_ANCHOR_LAYOUT, spriteTemplate } from "../lib/sprite-template.ts";

const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
const jpeg = bytes => `data:image/jpeg;base64,${Buffer.from([255, 216, 255, ...bytes]).toString("base64")}`;
const codexImages = { model: "image-test", provider: "fixture", codexGeneration: true };
const result = { promptZh: "主体走进画面", promptEn: "the subject walks into the scene", negativePrompt: "blur" };

// Real image and settings stores on a temporary folder; the task runtime only answers whether a generation is still held.
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "reframe-generation-admission-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const gate = createServiceGate({ cliChanging: () => false, verifying: () => false, working: () => false });
  const images = await createImageStore(dir);
  const generation = createGenerationPreparation({ imageSettings: await createImageSettingsStore({ dataDir: dir }), generationContext: async () => codexImages,
    gate, magpieInspector: async () => ({ models: [] }), requireFeature: async () => {} });
  const held = new Set();
  const runtime = { has: id => held.has(id) };
  const admission = createGenerationAdmission({ images, runtime, generation, gate });
  const files = async () => (await readdir(dir, { recursive: true })).sort();
  const put = async dataUrl => images.put(decodeImage(dataUrl));
  const job = async (mode, extra = {}) => ({ id: randomUUID(), projectId: "a".repeat(64), mode, status: "completed", result: structuredClone(result),
    imageAsset: await put(image), createdAt: new Date().toISOString(), ...extra });
  return { dir, admission, images, generation, gate, held, runtime, files, put, job };
}

test("user generates again from a multi-image prompt: the stored subjects are kept by reference and nothing is written", async t => {
  // Given a completed 多图重演 whose subjects were stored when it was reversed.
  const context = await setup(t);
  const subjects = [{ id: "a", role: "人物", detail: "保留发型", subjectAsset: await context.put(jpeg([1])) }, { id: "b", role: "服饰", detail: "", subjectAsset: await context.put(jpeg([2])) }];
  const job = await context.job("multi-reenact", { referenceIndex: 0, reenact: { basePrompt: "融合", subjects } });
  const before = await context.files();
  // When the user generates without sending the subjects again.
  const record = await context.admission.admit(job, { language: "en" });
  // Then the generation attaches the stored subjects themselves, in their stored order, without decoding or storing them again.
  assert.deepEqual(record.subjects, subjects);
  assert.equal(record.referenceIndex, 0);
  assert.equal(record.imagePath, context.images.path(job.imageAsset));
  assert.equal(record.prompt, result.promptEn);
  assert.equal(record.negativePrompt, "blur");
  assert.deepEqual(record.modelSettings, codexImages);
  assert.deepEqual(await context.files(), before);
  // Failure branch: a record that kept no subject list cannot stand in for one.
  await assert.rejects(context.admission.admit({ ...job, reenact: { basePrompt: "融合" } }, { language: "en" }), { status: 404, message: "此记录没有保存多图主体快照" });
});

test("user generates again from a subject prompt: the stored subject stands in by reference, a new one is decoded once", async t => {
  // Given a completed 主体重演 with its stored subject.
  const context = await setup(t);
  const subjectAsset = await context.put(jpeg([3]));
  const job = await context.job("reenact", { subjectAsset, referenceIndex: 0, reenact: { basePrompt: "走进画面" } });
  // When the user generates without a new subject, Then the stored one is attached as it is.
  assert.deepEqual((await context.admission.admit(job, { language: "zh" })).subject, { asset: subjectAsset, extension: "jpeg" });
  // When the user sends a new subject, Then its bytes are carried for launch to store.
  const sent = await context.admission.admit(job, { language: "zh", subjectImage: jpeg([4]) });
  assert.deepEqual(sent.subject, decodeImage(jpeg([4])));
  assert.equal(sent.prompt, result.promptZh);
  // Failure branch: a stored subject that is gone is reported so the user can upload it again.
  const missing = await context.job("reenact", { subjectAsset: `${"0".repeat(64)}.png`, reenact: { basePrompt: "走进画面" } });
  await assert.rejects(context.admission.admit(missing, { language: "zh" }), { status: 404, message: "这条记录的主体图已不存在，请重新上传主体图。" });
});

test("user sends subjects in another order than the prompt was made with: generation is refused before any check of the channel", async t => {
  // Given a completed 多图重演 with subjects a then b.
  const context = await setup(t);
  const subjects = [{ id: "a", role: "自动", detail: "", subjectAsset: await context.put(jpeg([5])) }, { id: "b", role: "自动", detail: "", subjectAsset: await context.put(jpeg([6])) }];
  const job = await context.job("multi-reenact", { referenceIndex: 0, reenact: { basePrompt: "融合", subjects } });
  let checked = false;
  context.generation.check = async () => { checked = true; };
  // When the user sends b then a.
  const swapped = [{ id: "b", role: "自动", detail: "", subjectImage: jpeg([6]) }, { id: "a", role: "自动", detail: "", subjectImage: jpeg([5]) }];
  await assert.rejects(context.admission.admit(job, { language: "en", subjects: swapped }), { status: 400, message: "主体图片顺序已变化，请重新生成提示词" });
  assert.equal(checked, false);
  // When the user sends them in the prompt's order, Then their decoded bytes are carried for launch to store.
  const record = await context.admission.admit(job, { language: "en", subjects: swapped.reverse() });
  assert.deepEqual(record.subjects.map(({ id, bytes }) => [id, bytes.length]), [["a", 4], ["b", 4]]);
  assert.equal(checked, true);
});

test("user's generic style prompt cannot generate, in one message for a manual and an automatic generation", async t => {
  // Given a 提取风格 prompt made without a subject.
  const context = await setup(t);
  const job = await context.job("style", { referenceIndex: 0 });
  const message = "通用风格需要先补充主体图并重新逆向，才能生成图片";
  // When the user generates from it, Then generation is refused.
  await assert.rejects(context.admission.admit(job, { language: "zh" }), { status: 400, message });
  // When a reverse without a subject asks for an automatic generation, Then admission refuses in the same words.
  const skillPath = join(context.dir, "SKILL.md");
  await writeFile(skillPath, "Synthetic test skill");
  const jobs = new Map();
  const jobAdmission = createJobAdmission({ projects: await createProjectStore({ dataDir: context.dir, jobs, images: context.images }), jobs, images: context.images,
    agents: { selection: () => ({ agent: "codex", model: "test" }) }, generation: context.generation, pluginInstructions: await createPluginInstructionsStore({ dataDir: context.dir }),
    sessions: {}, gate: context.gate, skillPath, batchGenerationSettings: new Map() });
  await assert.rejects(jobAdmission.fromRequest({ mode: "style", image, instruction: "风格", generation: { language: "zh" } }), { status: 400, message });
  // Then a 提取风格 prompt made with a subject generates.
  const subjectAsset = await context.put(jpeg([7]));
  assert.equal((await context.admission.admit({ ...job, subjectAsset, reenact: { basePrompt: "风格" } }, { language: "zh" })).subject.asset, subjectAsset);
});

test("user generates while a previous result is unsaved, running or being prepared: each is refused before anything is read", async t => {
  // Given a completed 完整复刻.
  const context = await setup(t);
  const job = await context.job("recreate", { referenceIndex: 0 });
  // Then a plain 完整复刻 attaches no image, and its prompt names the reference's aspect ratio.
  const plain = await context.admission.admit(job, { language: "en" });
  assert.equal(plain.imagePath, undefined);
  assert.deepEqual(plain.referenceAspectRatio, { width: 1, height: 1 });
  assert.match(plain.prompt, /Match the aspect ratio of the reference: 1:1/);
  // When a result is still unsaved, the generation is running, or an automatic generation is pending, Then each is refused.
  await assert.rejects(context.admission.admit({ ...job, generations: [{ id: "g", resultSavePending: true }] }, { language: "en" }), { status: 409 });
  context.held.add("g");
  await assert.rejects(context.admission.admit({ ...job, generations: [{ id: "g", status: "failed" }] }, { language: "en" }), { status: 409, message: "这条提示词仍在生图，请等待完成或取消" });
  await assert.rejects(context.admission.admit({ ...job, autoGeneration: { status: "pending" } }, { language: "en" }), { status: 409, message: "这条提示词正在准备自动生图，请等待完成或取消" });
  // Failure branch: a 完整复刻 does not take a subject at generation either.
  await assert.rejects(context.admission.admit(job, { language: "en", subjectImage: jpeg([8]) }), { status: 400, message: "完整复刻不接受主体图" });
});

test("user's manual group is admitted however many images run, while an automatic generation is always one image", async t => {
  // Given a completed 完整复刻. How many images run at once is the generation queue's concern, not admission's.
  const context = await setup(t);
  const job = await context.job("recreate", { referenceIndex: 0 });
  // When the user asks for 8 images, Then all 8 are admitted as one record.
  assert.equal((await context.admission.admit(job, { language: "zh", count: 8 })).count, 8);
  // When a reverse's automatic generation starts, Then it is admitted as one image and ignores any count.
  assert.equal((await context.admission.admit(job, { language: "zh", count: 5 }, { automatic: true })).count, 1);
});

// 互动精灵 with a skeleton (docs/plans/sprite-pose-sheet.md §6): the 定稿帧 and the sheet are drawn over a template, on its canvas.
const LIFTED = { leftFoot: { out: 8, forward: 6, up: 14 }, rightFoot: { out: 8, forward: -10, up: 20 } };
const spriteFrame = (name, contact = "ground") =>
  ({ name, poseZh: `${name} 姿态`, poseEn: `${name} pose`, durationMs: 100, contact, pose: { ...structuredClone(STANCE), ...(contact === "air" ? LIFTED : {}) } });
const posedPlan = {
  title: "撑伞的邮差", character: { anchorsZh: ["红色雨伞"], anchorsEn: ["red umbrella"], palette: ["#c0392b"], proportion: "约 3 头身", heads: 3 },
  style: { zh: "厚涂 Q 版", en: "chunky painted chibi" }, anchorPrompt: { zh: "邮差中立站姿全身", en: "the mail carrier in a neutral full-body stance" },
  frames: [spriteFrame("ready"), spriteFrame("shake"), spriteFrame("spin", "air"), spriteFrame("settle")], negativePrompt: "地面", uncertainties: [],
};
const png = svg => sharp(Buffer.from(svg)).png().toBuffer();

test("user: Given a 互动精灵 plan with a skeleton, When its 定稿帧 or its sheet is admitted, Then the record carries the template to attach and the canvas the channel is asked for, and nothing is written", async t => {
  const context = await setup(t);
  const anchorId = randomUUID();
  const job = await context.job("sprite", { sprite: { view: "platformer", action: "收伞甩水", frameCount: 4 }, result: { ...result, sprite: posedPlan } });
  const confirmed = { ...job, spriteAnchor: anchorId, generations: [{ id: anchorId, spriteFrame: "anchor", status: "completed", imageAsset: await context.put(jpeg([9])) }] };
  const before = await context.files();
  const stance = spriteTemplate({ poses: [STANCE], heads: 3, view: "platformer", layout: SPRITE_ANCHOR_LAYOUT });
  const poses = spriteTemplate({ poses: posedPlan.frames.map(item => item.pose), heads: 3, view: "platformer" });

  // The 定稿帧: a one-cell stance template, drawn 3:4.
  const anchor = await context.admission.admit(job, { language: "zh", spriteFrame: "anchor" });
  assert.deepEqual(anchor.sprite.images.map(item => item.spriteFrame), ["anchor"]);
  assert.deepEqual(anchor.sprite.template.bytes, await png(stance.svg));
  assert.deepEqual([anchor.sprite.template.extension, anchor.sprite.template.width, anchor.sprite.template.height], ["png", 768, 1024]);
  assert.equal(anchor.sprite.template.sheet, undefined, "only a sheet is cut by cells");
  assert.deepEqual(anchor.aspectRatio, { width: 3, height: 4 });
  assert.equal(anchor.imageSize, undefined);
  // The sheet: every frame at once, over the pose template, with the cells it will be cut by.
  for (const request of ["all", "sheet"]) {
    const sheet = await context.admission.admit(confirmed, { language: "zh", spriteFrame: request });
    assert.equal(sheet.count, 1);
    assert.deepEqual(sheet.sprite.images.map(item => item.spriteFrame), ["sheet"]);
    assert.equal(sheet.sprite.anchorPath, context.images.path(confirmed.generations[0].imageAsset));
    assert.deepEqual(sheet.sprite.template.bytes, await png(poses.svg));
    assert.deepEqual(sheet.sprite.template.sheet, { cells: { columns: 2, rows: 2, pivot: poses.pivot, standing: poses.standing, heights: poses.heights }, frames: 4 });
    assert.deepEqual(sheet.aspectRatio, { width: 1, height: 1 });
  }
  assert.deepEqual(await context.files(), before, "admission writes nothing: launch stores the template");

  // Failure paths: a posed plan has no single frame; the ratio is the template's, never the user's.
  await assert.rejects(context.admission.admit(confirmed, { language: "zh", spriteFrame: 1 }), { status: 400, message: "整表生成的精灵没有单帧，请重画整表" });
  await assert.rejects(context.admission.admit(confirmed, { language: "zh", spriteFrame: "sheet", aspectRatio: { width: 16, height: 9 } }), { status: 400, message: "互动精灵不接受画面比例" });
  // A second sheet of the same facing waits for the one drawing.
  context.held.add("s");
  await assert.rejects(context.admission.admit({ ...confirmed, generations: [...confirmed.generations, { id: "s", spriteFrame: "sheet", status: "running" }] }, { language: "zh", spriteFrame: "all" }),
    { status: 409, message: "整表正在生成" });

  // A plan from before skeletons is admitted as it always was: no template, no canvas, and no sheet.
  const legacyPlan = structuredClone(posedPlan);
  delete legacyPlan.character.heads;
  for (const item of legacyPlan.frames) delete item.pose;
  const legacy = { ...confirmed, result: { ...result, sprite: legacyPlan } };
  const frames = await context.admission.admit(legacy, { language: "zh", spriteFrame: "all" });
  assert.deepEqual(frames.sprite.images.map(item => item.spriteFrame), [0, 1, 2, 3]);
  assert.deepEqual([frames.sprite.template, frames.aspectRatio, frames.imageSize], [undefined, undefined, undefined]);
  await assert.rejects(context.admission.admit(legacy, { language: "zh", spriteFrame: "sheet" }), { status: 400, message: "这个精灵逐帧生成，没有整表" });
});

test("user: Given a posed 互动精灵 sheet on Magpie, When it is admitted, Then the template's canvas is submitted as the pixel size the model takes, and a model that cannot keep the ratio is refused", async t => {
  const context = await setup(t);
  const job = await context.job("sprite", { sprite: { view: "platformer", action: "收伞甩水", frameCount: 4 }, result: { ...result, sprite: posedPlan } });
  const admit = model => {
    const generation = createGenerationPreparation({ imageSettings: { selection: () => ({ provider: "magpie", baseUrl: "http://magpie.example.test", model }) }, generationContext: async () => codexImages,
      gate: context.gate, magpieInspector: async () => ({ models: [{ id: model }] }), requireFeature: async () => {} });
    return createGenerationAdmission({ images: context.images, runtime: context.runtime, generation, gate: context.gate }).admit(job, { language: "zh", spriteFrame: "anchor" });
  };
  // A GPT image model takes the template's own pixels.
  const gpt = await admit("gpt-image-2");
  assert.deepEqual(gpt.imageSize, { width: 768, height: 1024 });
  assert.deepEqual(gpt.sizeSnapshot.submittedImageSize, { width: 768, height: 1024 });
  assert.equal(gpt.aspectRatio, undefined, "Magpie takes a pixel size, not a ratio");
  // A Gemini image model takes the pixel carrier of the same ratio.
  assert.deepEqual((await admit("gemini-3-pro-image")).imageSize, { width: 960, height: 1280 });
  // Failure path: a model whose sizes the service does not know leaves the size to the gateway, so the ratio cannot be promised.
  await assert.rejects(admit("mystery-image-1"), { status: 409, message: "当前生图模型给不出姿态模板的画面比例 3:4，请换一个生图模型后重试" });
});
