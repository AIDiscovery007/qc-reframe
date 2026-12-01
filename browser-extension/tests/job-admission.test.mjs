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
import { createJobAdmission } from "../bridge/job-admission.mjs";
import { createServiceGate } from "../bridge/service-gate.mjs";
import { decodeImage } from "../bridge/http.mjs";

const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
const otherImage = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 1]).toString("base64")}`;
const codexImages = { model: "image-test", provider: "fixture", codexGeneration: true };

// Real project, image and settings stores on a temporary folder; only the Agent registry, the CLI state and sessions are stubbed.
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "reframe-job-admission-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const skillPath = join(dir, "SKILL.md");
  await writeFile(skillPath, "Synthetic test skill");
  const service = { cliBusy: false, model: "test" };
  const agents = { busy: false, selection: () => ({ agent: "codex", model: service.model, reasoningEffort: "low" }) };
  const gate = createServiceGate({ cliChanging: () => service.cliBusy, verifying: () => agents.busy, working: () => false });
  const images = await createImageStore(dir);
  const jobs = new Map();
  const projects = await createProjectStore({ dataDir: dir, jobs, images });
  const pluginInstructions = await createPluginInstructionsStore({ dataDir: dir });
  const generation = createGenerationPreparation({ imageSettings: await createImageSettingsStore({ dataDir: dir }), generationContext: async () => codexImages,
    gate, magpieInspector: async () => ({ models: [] }), requireFeature: async () => {} });
  const admission = createJobAdmission({ projects, jobs, images, agents, generation, pluginInstructions, sessions: { metadata: async () => [] },
    gate, skillPath, batchGenerationSettings: new Map() });
  const files = async () => (await readdir(dir, { recursive: true })).sort();
  return { admission, agents, images, jobs, projects, pluginInstructions, service, files };
}

// The batch record as acceptance writes it: the project's inputs, Agent, plugin instruction and generation settings of that moment.
function acceptBatch({ projects, pluginInstructions }, projectId, instruction) {
  const project = projects.summary(projectId);
  return {
    id: randomUUID(), createdAt: new Date().toISOString(), language: "zh",
    modelSettings: { agent: "codex", model: "test", reasoningEffort: "low" }, pluginInstructions: pluginInstructions.snapshot(), generationModelSettings: codexImages,
    items: [{ projectId, title: project.title, status: "running", stage: "正在准备完整复刻…", jobId: randomUUID(), snapshot: {
      imageAsset: project.imageAsset, instruction, referenceIndex: 0, sourceUrl: project.sourceUrl, capture: project.capture, inputRevision: project.inputRevision,
    } }],
  };
}

test("user starts a reverse on a saved project: admission freezes the stored reference and writes nothing", async t => {
  // Given a saved project.
  const context = await setup(t);
  const project = await context.projects.register(decodeImage(image));
  const before = await context.files();
  // When the user starts a whole recreate from it with an automatic generation.
  const record = await context.admission.fromRequest({ projectId: project.id, inputRevision: 0, mode: "recreate", image, instruction: "  keep the light  ",
    generation: { language: "en" } });
  // Then the record reuses the stored reference, the selected Agent and the current plugin instruction, and becomes the current version.
  assert.equal(record.projectId, project.id);
  assert.deepEqual(record.reference, { asset: project.imageAsset });
  assert.equal(record.instruction, "keep the light");
  assert.equal(record.agent.model, "test");
  assert.equal(record.pluginInstructions, context.pluginInstructions.snapshot());
  assert.equal(record.autoGeneration.options.language, "en");
  assert.equal(record.autoGeneration.modelSettings.model, "image-test");
  assert.equal(record.becomesCurrent, true);
  assert.equal(record.jobId, undefined);
  // And nothing was written yet.
  assert.deepEqual(await context.files(), before);
  assert.equal(context.jobs.size, 0);
});

test("user starts a reverse without a project: admission carries the new reference without storing it", async t => {
  // Given no project for this image.
  const context = await setup(t);
  const before = await context.files();
  // When the user starts a reverse from a web page image.
  const record = await context.admission.fromRequest({ mode: "recreate", image, sourceUrl: "https://example.com/page?q=1#top" });
  // Then the record carries the image, the cleaned page address and becomes the new project's current version, and nothing is stored yet.
  assert.equal(record.projectId, undefined);
  assert.deepEqual(record.reference, decodeImage(image));
  assert.equal(record.sourceUrl, "https://example.com/page");
  assert.equal(record.becomesCurrent, true);
  assert.deepEqual(await context.files(), before);
  assert.equal(context.projects.list({ includeHidden: true }).length, 0);
});

test("user's start is refused when the project input changed in another window", async t => {
  // Given a project whose input another window saved after this one opened it.
  const context = await setup(t);
  const project = await context.projects.register(decodeImage(image));
  await context.projects.saveInput(project.id, { mode: "recreate", input: { instruction: "newer" }, expectedRevision: 0 });
  // When the user starts from the revision they saw, Then the start is refused.
  await assert.rejects(context.admission.fromRequest({ projectId: project.id, inputRevision: 0, mode: "recreate", image }),
    { status: 409, message: "项目输入已在其他窗口更新，请重新打开项目" });
});

test("user's start is refused when the image no longer matches the project", async t => {
  // Given a project saved from one image.
  const context = await setup(t);
  const project = await context.projects.register(decodeImage(image));
  // When the user starts on that project with a different image, Then the start is refused.
  await assert.rejects(context.admission.fromRequest({ projectId: project.id, mode: "recreate", image: otherImage }),
    { status: 400, message: "参考图与项目不一致，请重新选择项目" });
});

test("user's start from a history version of another project is refused", async t => {
  // Given two projects and a finished job in the second one.
  const context = await setup(t);
  const project = await context.projects.register(decodeImage(image));
  const other = await context.projects.register(decodeImage(otherImage));
  const job = { id: randomUUID(), projectId: other.id, imageAsset: other.imageAsset, mode: "recreate", status: "completed", createdAt: new Date().toISOString() };
  context.jobs.set(job.id, job);
  context.projects.updateJob(job);
  // When the user starts on the first project from the second project's version, Then the start is refused.
  await assert.rejects(context.admission.fromRequest({ projectId: project.id, referenceJobId: job.id, mode: "recreate", image: otherImage }),
    { status: 400, message: "历史参考图不属于当前项目" });
});

test("user's start waits while the Agent CLI installs", async t => {
  // Given the Agent CLI is being installed.
  const context = await setup(t);
  context.service.cliBusy = true;
  // When the user starts a reverse, Then it is refused until the install finishes.
  await assert.rejects(context.admission.fromRequest({ mode: "recreate", image }),
    { status: 409, message: "Agent CLI 正在安装或更新，请等待完成。" });
});

test("user's start waits while a model is verified", async t => {
  // Given a model is being verified.
  const context = await setup(t);
  context.agents.busy = true;
  // When the user starts a reverse, Then it is refused with the same wording as every other start.
  await assert.rejects(context.admission.fromRequest({ mode: "recreate", image }),
    { status: 409, message: "正在验证模型，请稍候。" });
});

test("user's queued batch item starts from what was accepted after the project and settings change", async t => {
  // Given a project with a saved recreate instruction and a batch accepted with the plugin instruction and model of that moment.
  const context = await setup(t);
  const project = await context.projects.register(decodeImage(image));
  await context.projects.saveInput(project.id, { mode: "recreate", input: { instruction: "  accepted text  " }, expectedRevision: 0 });
  const saved = await context.pluginInstructions.save({ text: "accepted instruction", revision: context.pluginInstructions.view().revision });
  assert.equal(saved.text, "accepted instruction");
  const batch = acceptBatch(context, project.id, "  accepted text  ");
  const [item] = batch.items;
  // When the user replaces the project's reference, edits the plugin instruction and selects another model before the item starts.
  await context.projects.saveInput(project.id, { image: decodeImage(otherImage), mode: "recreate", input: { instruction: "later text" }, expectedRevision: 1 });
  await context.pluginInstructions.save({ text: "later instruction", revision: context.pluginInstructions.view().revision });
  context.service.model = "later";
  const record = await context.admission.fromBatchItem(batch, item);
  // Then the item uses the accepted reference, instruction, plugin instruction, Agent, generation settings and job id.
  assert.equal(record.projectId, project.id);
  assert.deepEqual(record.reference, { asset: item.snapshot.imageAsset });
  assert.notEqual(context.projects.summary(project.id).imageAsset, item.snapshot.imageAsset);
  assert.equal(record.mode, "recreate");
  assert.equal(record.instruction, "accepted text");
  assert.equal(record.pluginInstructions, "accepted instruction");
  assert.equal(record.agent.model, "test");
  assert.equal(record.autoGeneration.options.language, "zh");
  assert.deepEqual(record.autoGeneration.modelSettings, codexImages);
  assert.equal(record.jobId, item.jobId);
  // And it does not become the current version of the changed project.
  assert.equal(record.becomesCurrent, false);
});

test("user's reverse is admitted with the one prompt language it will be generated in", async t => {
  // Given a saved project
  const context = await setup(t);
  const project = await context.projects.register(decodeImage(image));
  const start = body => context.admission.fromRequest({ projectId: project.id, mode: "recreate", image, ...body });
  // When the user starts a reverse for Chinese generation, or with an automatic English generation
  // Then the record freezes that language
  assert.equal((await start({ language: "zh" })).language, "zh");
  assert.equal((await start({ generation: { language: "en" } })).language, "en");
  assert.equal((await start({ language: "en", generation: { language: "en" } })).language, "en");
  // And an older client that names no language keeps the bilingual reverse
  assert.equal((await start({})).language, undefined);
  // When the language is unknown or differs from the automatic generation's, the start is refused before anything is written
  const before = await context.files();
  await assert.rejects(start({ language: "fr" }), { status: 400, message: "无效提示词语言" });
  await assert.rejects(start({ language: "zh", generation: { language: "en" } }), { status: 400, message: "逆向与自动生图的提示词语言不一致" });
  assert.deepEqual(await context.files(), before);
});

test("user's batch item reverses in the language its batch generates in", async t => {
  // Given a batch accepted for English generation
  const context = await setup(t);
  const project = await context.projects.register(decodeImage(image));
  const batch = { ...acceptBatch(context, project.id, "keep"), language: "en" };
  // When its item starts
  const record = await context.admission.fromBatchItem(batch, batch.items[0]);
  // Then the reverse writes the English prompt only
  assert.equal(record.language, "en");
  assert.equal(record.autoGeneration.options.language, "en");
});

test("user's batch item becomes the current version only while the project input is unchanged", async t => {
  // Given a batch accepted from a project's current input.
  const context = await setup(t);
  const project = await context.projects.register(decodeImage(image));
  const batch = acceptBatch(context, project.id, undefined);
  // When the item starts with the input unchanged, Then it becomes the current version.
  assert.equal((await context.admission.fromBatchItem(batch, batch.items[0])).becomesCurrent, true);
  // When the user edits only the instruction before it starts, Then it no longer does.
  await context.projects.saveInput(project.id, { mode: "recreate", input: { instruction: "edited" }, expectedRevision: 0 });
  assert.equal((await context.admission.fromBatchItem(batch, batch.items[0])).becomesCurrent, false);
});

test("user's batch item is refused when its saved reference image is gone", async t => {
  // Given an accepted batch whose saved reference file was removed.
  const context = await setup(t);
  const project = await context.projects.register(decodeImage(image));
  const batch = acceptBatch(context, project.id, undefined);
  await rm(context.images.path(project.imageAsset));
  // When the item starts, Then it is refused with the missing-image message.
  await assert.rejects(context.admission.fromBatchItem(batch, batch.items[0]),
    { status: 404, message: "这条历史记录的原图已不存在，请回到网页重新选择图片。" });
});
