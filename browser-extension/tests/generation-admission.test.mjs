import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createImageStore } from "../bridge/images.mjs";
import { createProjectStore } from "../bridge/projects.mjs";
import { createImageSettingsStore } from "../bridge/image-settings.mjs";
import { createPluginInstructionsStore } from "../bridge/plugin-instructions.mjs";
import { createGenerationPreparation } from "../bridge/generation-preparation.mjs";
import { createGenerationAdmission } from "../bridge/generation-admission.mjs";
import { createJobAdmission } from "../bridge/job-admission.mjs";
import { createServiceGate } from "../bridge/service-gate.mjs";
import { decodeImage } from "../bridge/http.mjs";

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
  const admission = createGenerationAdmission({ images, runtime: { has: id => held.has(id) }, generation, gate });
  const files = async () => (await readdir(dir, { recursive: true })).sort();
  const put = async dataUrl => images.put(decodeImage(dataUrl));
  const job = async (mode, extra = {}) => ({ id: randomUUID(), projectId: "a".repeat(64), mode, status: "completed", result: structuredClone(result),
    imageAsset: await put(image), createdAt: new Date().toISOString(), ...extra });
  return { dir, admission, images, generation, gate, held, files, put, job };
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

test("user generates in a language the version has no prompt for: generation asks for a translation instead of falling back", async t => {
  // Given a recreate reversed in Chinese only, with a Chinese edit profile
  const context = await setup(t);
  const editProfile = { styleZh: "平涂", elements: [{ id: "e1", label: "机甲", currentZh: "红色机甲" }] };
  const job = await context.job("recreate", { result: { ...result, promptEn: "", editProfile } });
  // When the user generates in Chinese, Then the Chinese prompt is used
  assert.equal((await context.admission.admit(job, { language: "zh" })).prompt.startsWith(result.promptZh), true);
  // When the user generates or edits in English, Then both are refused with the same request to translate first
  await assert.rejects(context.admission.admit(job, { language: "en" }), { status: 409, message: "此版本还没有英文提示词，请先补译。" });
  await assert.rejects(context.admission.admit(job, { language: "en", edit: { changes: [{ id: "e1", value: "蓝色机甲" }] } }),
    { status: 409, message: "此版本还没有英文提示词，请先补译。" });
  // And a version reversed in English is refused in Chinese the same way
  const english = await context.job("recreate", { result: { ...result, promptZh: "" } });
  await assert.rejects(context.admission.admit(english, { language: "zh" }), { status: 409, message: "此版本还没有中文提示词，请先补译。" });
});
