import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { createBridge } from "../bridge/server.ts";
import { decodeImage } from "../bridge/http.ts";
import { spritePrompt } from "../lib/sprite.ts";
import { readSpriteAtlas } from "../lib/sprite-atlas.ts";
import { STANCE } from "../lib/sprite-rig.ts";
import { SPRITE_ANCHOR_LAYOUT, spriteTemplate } from "../lib/sprite-template.ts";

// Synthetic Agent, channel and images only: no model is called.
const dataUrl = buffer => `data:image/png;base64,${buffer.toString("base64")}`;
const photo = dataUrl(await sharp({ create: { width: 40, height: 30, channels: 3, background: "#808080" } }).png().toBuffer());
/** A transparent canvas with one opaque figure standing inside it, as a channel answers a sprite frame. */
const figure = async (width, height, body) => dataUrl(await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite([{ input: { create: { width: body.width, height: body.height, channels: 4, background: { r: 192, g: 57, b: 43, alpha: 1 } } },
    left: Math.round((width - body.width) / 2), top: height - body.height - 8 }]).png().toBuffer());
const anchorImage = await figure(80, 120, { width: 30, height: 80 });
const frameImage = await figure(64, 96, { width: 24, height: 60 });
const opaqueImage = dataUrl(await sharp({ create: { width: 64, height: 96, channels: 3, background: "#ffffff" } }).png().toBuffer());

const settings = { view: "platformer", action: "收伞甩水", frameCount: 6 };
const step = (name, contact = "ground") => ({ name, poseZh: `${name} 姿态`, poseEn: `${name} pose`, durationMs: 120, contact });
const plan = {
  title: "撑伞的邮差",
  character: { anchorsZh: ["红色雨伞", "邮差帽"], anchorsEn: ["red umbrella", "mail cap"], palette: ["#c0392b"], proportion: "约 3 头身" },
  style: { zh: "厚涂 Q 版", en: "chunky painted chibi" },
  anchorPrompt: { zh: "邮差中立站姿全身", en: "the mail carrier in a neutral full-body stance" },
  frames: [step("ready"), step("close"), step("shake"), step("hop", "air"), step("land"), step("settle")],
  negativePrompt: "地面, 投影", uncertainties: [],
};
const planned = { title: plan.title, promptZh: plan.anchorPrompt.zh, promptEn: plan.anchorPrompt.en, negativePrompt: plan.negativePrompt,
  observations: [], uncertainties: [], sprite: plan };
const generic = { title: "一只猫", promptZh: "一只猫", promptEn: "A cat", negativePrompt: "", observations: [], uncertainties: [] };
const prompt = (frame, language = "zh") => spritePrompt(plan, frame, language);

async function waitFor(read, attempts = 500) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("did not settle");
}

/**
 * A synthetic image channel. `answer(call)` picks each output (a transparent figure by default); while `held` is set,
 * every call waits until the test releases it, so the test can see how many run at once.
 */
function channel() {
  const calls = [];
  const state = { calls, held: false, running: 0, peak: 0, answer: () => frameImage };
  state.generate = async args => {
    const call = { args, release: Promise.withResolvers() };
    calls.push(call);
    state.running++; state.peak = Math.max(state.peak, state.running);
    try {
      if (state.held) await call.release.promise;
      return decodeImage(state.answer(call));
    } finally { state.running--; }
  };
  state.releaseAll = () => { state.held = false; for (const call of calls) call.release.resolve(); };
  return state;
}

/** A service on `dir` with an OpenAI-compatible image channel selected, so only the service-wide queue sits in front of the channel. */
async function service(dir, closers, image = channel(), agent = async ({ mode }) => structuredClone(mode === "sprite" ? planned : generic)) {
  const models = { busy: false, selectedModel: "test", selection: () => ({ model: "test" }), invalidate: async () => {}, close() {} };
  const manager = () => ({ busy: false, status: async () => ({}), close() {} });
  const app = await createBridge({
    dataDir: dir, skillPath: join(dir, "SKILL.md"), spriteSkillPath: join(dir, "sprite/SKILL.md"),
    agentOverrides: { codex: { models, cli: manager() }, pi: { models, cli: manager() } }, sessions: { busy: false, close() {} },
    compatibility: { getCompatibility: async () => ({}), snapshot: () => ({}) },
    agent, imageCatalog: async () => ["gpt-image-2"], apiGenerator: image.generate,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const request = async (path, body) => {
    const response = await fetch(url + path, { method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${app.token}`, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    image.releaseAll();
    await waitFor(async () => !(await request("/health")).body.active).catch(() => {});
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
  };
  closers.push(close);
  const job = async id => (await request(`/jobs/${id}`)).body;
  const settled = async id => waitFor(async () => {
    const current = await job(id);
    return current.status !== "running" && !current.generations?.some(item => item.status === "running") && !(await request("/health")).body.active && current;
  });
  return { app, image, request, job, settled, close };
}

/** A service with the image channel set up; `open()` starts another service on the same data, as after a restart. */
async function fixture(t, agent) {
  const dir = await mkdtemp(join(tmpdir(), "reframe-sprite-generation-"));
  const closers = [];
  t.after(async () => {
    for (const close of closers) await close();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, "SKILL.md"), "Synthetic test skill");
  await mkdir(join(dir, "sprite"));
  await writeFile(join(dir, "sprite/SKILL.md"), "---\nname: sprite\n---\nSynthetic sprite skill");
  const open = () => service(dir, closers, channel(), agent);
  const first = await open();
  const added = await first.request("/image-settings/keys", { action: "add", provider: "openai", label: "synthetic", baseUrl: "https://api.example.test/v1", apiKey: "sk-synthetic" });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const selected = await first.request("/image-settings", { provider: "openai", keyId: added.body.configs.openai.keys[0].id, model: "gpt-image-2" });
  assert.equal(selected.status, 200, JSON.stringify(selected.body));
  return { dir, open, ...first };
}

/** A completed 互动精灵 reverse of the photo. */
async function spriteJob(context, extra = {}) {
  const accepted = await context.request("/jobs", { image: photo, mode: "sprite", sprite: settings, ...extra });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  const job = await context.settled(accepted.body.id);
  assert.equal(job.status, "completed", JSON.stringify(job.error));
  return job;
}
const generate = (context, id, body) => context.request(`/jobs/${id}/generations`, { language: "zh", ...body });
const finished = job => job.generations.filter(item => item.status === "completed");
/** The anchor, generated and confirmed. */
async function confirmedAnchor(context, id) {
  assert.equal((await generate(context, id, { spriteFrame: "anchor" })).status, 202);
  const anchor = finished(await context.settled(id)).find(item => item.spriteFrame === "anchor");
  const confirmed = await context.request(`/jobs/${id}/sprite/anchor`, { generationId: anchor.id });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  return anchor;
}

test("user: Given a completed 互动精灵 reverse, When they generate the anchor, Then the photo alone goes out with the plan's anchor prompt and frames wait for a confirmed anchor", { timeout: 30_000 }, async t => {
  const context = await fixture(t);
  const job = await spriteJob(context);
  context.image.answer = () => anchorImage;
  const started = await generate(context, job.id, { spriteFrame: "anchor" });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const done = await context.settled(job.id);
  assert.deepEqual(done.generations.map(item => [item.spriteFrame, item.status]), [["anchor", "completed"]]);
  const [call] = context.image.calls;
  assert.equal(call.args.mode, "sprite");
  assert.equal(call.args.anchorPath, undefined, "the anchor is drawn from the photo alone");
  assert.equal(call.args.prompt, prompt("anchor").prompt);
  assert.equal(call.args.negativePrompt, prompt("anchor").negativePrompt);
  const reference = await sharp(call.args.imagePath).metadata();
  assert.deepEqual([reference.width, reference.height], [40, 30], "the user's photo is the image sent");
  // The language chosen for the image picks the plan's language.
  assert.equal((await generate(context, job.id, { language: "en", spriteFrame: "anchor" })).status, 202);
  await context.settled(job.id);
  assert.equal(context.image.calls[1].args.prompt, prompt("anchor", "en").prompt);
  // Before an anchor is confirmed, no frame starts and there is no sheet.
  for (const spriteFrame of ["all", 0]) {
    const refused = await generate(context, job.id, { spriteFrame });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /请先确认定稿帧/);
  }
  const sheet = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(sheet.status, 409);
  assert.match(sheet.body.error, /请先确认定稿帧/);
  assert.equal(context.image.calls.length, 2);
});

test("user: Given a finished anchor, When they confirm it, Then it stays the anchor across a restart and every frame starts from it, at most four at a time", { timeout: 30_000 }, async t => {
  const context = await fixture(t);
  const job = await spriteJob(context);
  // An anchor the channel returned without transparency fails, and cannot be confirmed.
  context.image.answer = () => opaqueImage;
  await generate(context, job.id, { spriteFrame: "anchor" });
  const failed = (await context.settled(job.id)).generations[0];
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /通道未返回透明图，可单帧重试/);
  for (const generationId of [failed.id, "00000000-0000-4000-8000-000000000000", undefined]) {
    const refused = await context.request(`/jobs/${job.id}/sprite/anchor`, { generationId });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.match(refused.body.error, /只能确认已完成的定稿帧/);
  }
  context.image.answer = () => anchorImage;
  const anchor = await confirmedAnchor(context, job.id);
  assert.equal((await context.job(job.id)).spriteAnchor, anchor.id);
  // The confirmed anchor is frozen: no second confirmation and no new anchor.
  const again = await context.request(`/jobs/${job.id}/sprite/anchor`, { generationId: anchor.id });
  assert.equal(again.status, 409);
  assert.match(again.body.error, /定稿帧已确认/);
  const another = await generate(context, job.id, { spriteFrame: "anchor" });
  assert.equal(another.status, 409);
  assert.match(another.body.error, /定稿帧已确认/);
  // Nor can it be deleted: every frame and the sheet are drawn from it.
  const removed = await context.request(`/jobs/${job.id}/generations/${anchor.id}/delete`, {});
  assert.equal(removed.status, 409, JSON.stringify(removed.body));
  assert.match(removed.body.error, /定稿帧已确认/);
  assert.equal((await context.job(job.id)).generations.find(item => item.id === anchor.id).deletedAt, undefined);

  // When every frame is asked for, six records appear at once but at most four reach the channel together.
  context.image.answer = () => frameImage;
  context.image.held = true;
  const before = context.image.calls.length;
  const all = await generate(context, job.id, { spriteFrame: "all" });
  assert.equal(all.status, 202, JSON.stringify(all.body));
  assert.deepEqual(all.body.generations.filter(item => typeof item.spriteFrame === "number").map(item => item.spriteFrame), [0, 1, 2, 3, 4, 5]);
  await waitFor(() => context.image.calls.length - before === 4);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(context.image.calls.length - before, 4, "a fifth frame waits while four are drawing");
  context.image.calls[before].release.resolve();
  await waitFor(() => context.image.calls.length - before === 5);
  context.image.releaseAll();
  const done = await context.settled(job.id);
  assert.ok(context.image.peak <= 4, `peak ${context.image.peak}`);
  assert.deepEqual(done.generations.filter(item => typeof item.spriteFrame === "number").map(item => item.status), Array(6).fill("completed"));
  // Each frame sends the confirmed anchor first and the photo second, with that frame's own prompt.
  const frameCalls = context.image.calls.slice(before);
  assert.deepEqual(frameCalls.map(call => call.args.prompt).sort(), plan.frames.map((_, index) => prompt(index).prompt).sort());
  for (const { args } of frameCalls) {
    assert.equal(args.mode, "sprite");
    const sent = await sharp(args.anchorPath).metadata(), reference = await sharp(args.imagePath).metadata();
    assert.deepEqual([sent.width, sent.height], [80, 120], "the confirmed anchor goes with every frame");
    assert.deepEqual([reference.width, reference.height], [40, 30]);
  }

  // After a restart the anchor is still the confirmed one, and the sheet still packs.
  await context.close();
  const restarted = await context.open();
  assert.equal((await restarted.job(job.id)).spriteAnchor, anchor.id);
  const sheet = await restarted.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(sheet.status, 200, JSON.stringify(sheet.body));
  assert.equal(sheet.body.sources.anchor, anchor.id);
});

test("user: Given a frame the channel returned opaque, When they retry that frame alone, Then the sheet packs every frame in plan order from the latest finished images", { timeout: 30_000 }, async t => {
  const context = await fixture(t);
  const job = await spriteJob(context);
  context.image.answer = () => anchorImage;
  const anchor = await confirmedAnchor(context, job.id);
  // The third frame comes back without transparency.
  context.image.answer = call => call.args.prompt === prompt(2).prompt ? opaqueImage : frameImage;
  await generate(context, job.id, { spriteFrame: "all" });
  const first = await context.settled(job.id);
  const third = first.generations.find(item => item.spriteFrame === 2);
  assert.equal(third.status, "failed");
  assert.match(third.error, /通道未返回透明图，可单帧重试/);
  const incomplete = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(incomplete.status, 409);
  assert.match(incomplete.body.error, /还有 1 帧未完成/);

  // While the retry draws, the same frame and the whole set are refused, and frames outside the plan never are frames.
  context.image.answer = () => frameImage;
  context.image.held = true;
  const before = context.image.calls.length;
  const retry = await generate(context, job.id, { spriteFrame: 2 });
  assert.equal(retry.status, 202, JSON.stringify(retry.body));
  await waitFor(() => context.image.calls.length === before + 1);
  assert.equal(context.image.calls[before].args.prompt, prompt(2).prompt);
  const twice = await generate(context, job.id, { spriteFrame: 2 });
  assert.equal(twice.status, 409);
  assert.match(twice.body.error, /第 3 帧正在生成/);
  const whole = await generate(context, job.id, { spriteFrame: "all" });
  assert.equal(whole.status, 409);
  assert.match(whole.body.error, /还有帧正在生成/);
  for (const spriteFrame of [6, -1, 1.5, "2", null]) {
    const refused = await generate(context, job.id, { spriteFrame });
    assert.equal(refused.status, 400, `${JSON.stringify(spriteFrame)}: ${JSON.stringify(refused.body)}`);
    assert.match(refused.body.error, /精灵帧序号无效/);
  }
  context.image.releaseAll();
  const done = await context.settled(job.id);
  const retried = done.generations.filter(item => item.spriteFrame === 2).at(-1);
  assert.equal(retried.status, "completed");

  // Then the sheet packs the confirmed anchor and, per frame, its latest finished image.
  const sheet = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(sheet.status, 200, JSON.stringify(sheet.body));
  const atlas = readSpriteAtlas(sheet.body.atlas);
  assert.deepEqual(atlas.frames.map(frame => [frame.name, frame.durationMs, frame.contact]), plan.frames.map(frame => [frame.name, frame.durationMs, frame.contact]));
  assert.equal(sheet.body.sources.anchor, anchor.id);
  assert.equal(sheet.body.sources.frames.length, 6);
  assert.equal(sheet.body.sources.frames[2], retried.id);
  const latest = index => done.generations.filter(item => item.spriteFrame === index && item.status === "completed").at(-1).id;
  assert.deepEqual(sheet.body.sources.frames, plan.frames.map((_, index) => latest(index)));
  const png = await sharp(decodeImage(sheet.body.sheet).bytes).metadata();
  assert.equal(png.format, "png");
  assert.ok(png.hasAlpha, "the sheet keeps its transparency");
  assert.deepEqual([png.width, png.height], [atlas.size.w, atlas.size.h]);
});

test("user gets an explicit refusal when a generation request does not fit the task's path", { timeout: 30_000 }, async t => {
  const context = await fixture(t);
  const sprite = await spriteJob(context);
  // Given a 互动精灵 task, Then each image names its frame, one at a time, at the plan's own framing.
  const missing = await generate(context, sprite.id, {});
  assert.equal(missing.status, 400);
  assert.match(missing.body.error, /互动精灵需要指定生成的帧/);
  for (const extra of [{ count: 2 }, { aspectRatio: { width: 16, height: 9 } }, { imageSize: { width: 1536, height: 1024 } }, { edit: { prompt: "改成蓝伞" } }, { subjectImage: photo }]) {
    const refused = await generate(context, sprite.id, { spriteFrame: "anchor", ...extra });
    assert.equal(refused.status, 400, `${Object.keys(extra)}: ${JSON.stringify(refused.body)}`);
    assert.match(refused.body.error, /互动精灵不接受/);
  }
  // Given another path's task, Then sprite frames and sprite routes are refused.
  const recreate = await context.request("/jobs", { image: photo, mode: "recreate" });
  await context.settled(recreate.body.id);
  const frame = await generate(context, recreate.body.id, { spriteFrame: "anchor" });
  assert.equal(frame.status, 400);
  assert.match(frame.body.error, /完整复刻不接受精灵帧/);
  for (const [path, body] of [["sprite/anchor", { generationId: "00000000-0000-4000-8000-000000000000" }], ["sprite/sheet", undefined]]) {
    const refused = await context.request(`/jobs/${recreate.body.id}/${path}`, body);
    assert.equal(refused.status, 400, `${path}: ${JSON.stringify(refused.body)}`);
    assert.match(refused.body.error, /不是互动精灵任务/);
  }
  assert.equal(context.image.calls.length, 0, "nothing refused reaches the channel");
});

test("user: Given a 互动精灵 task whose reverse kept no sprite plan, When they generate, Then it fails explicitly instead of drawing from the generic prompt", { timeout: 30_000 }, async t => {
  const context = await fixture(t, async () => structuredClone(generic));
  const job = await spriteJob(context);
  const refused = await generate(context, job.id, { spriteFrame: "anchor" });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /缺少精灵计划，请重新逆向/);
  assert.equal(context.image.calls.length, 0);
});

test("user: Given 逆向后自动生图 on a 互动精灵 task, When the reverse completes, Then only the anchor is generated, and a framing option is refused up front", { timeout: 30_000 }, async t => {
  const context = await fixture(t);
  context.image.answer = () => anchorImage;
  const job = await spriteJob(context, { generation: { language: "en" } });
  const done = await waitFor(async () => {
    const current = await context.settled(job.id);
    return current.generations.length && current;
  });
  assert.deepEqual(done.generations.map(item => [item.spriteFrame, item.status]), [["anchor", "completed"]]);
  assert.equal(context.image.calls[0].args.prompt, prompt("anchor", "en").prompt);
  const refused = await context.request("/jobs", { image: photo, mode: "sprite", sprite: settings, generation: { language: "zh", aspectRatio: { width: 16, height: 9 } } });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /互动精灵不接受/);
});

// A sprite with a back facing (docs/plans/sprite-facing.md §3.4): one reverse, then 2 + 2N images.
const backSettings = { view: "isometric", action: "跑步", frameCount: 6, back: true };
const backStep = (name, contact = "ground") => ({ ...step(name, contact), back: { poseZh: `${name} 背面姿态`, poseEn: `${name} pose from behind` } });
const backPlan = { ...plan, playback: "move",
  backAnchorPrompt: { zh: "邮差转身，身体朝向画面右上", en: "the mail carrier turned away, body facing screen top-right" },
  frames: [backStep("ready"), backStep("close"), backStep("shake"), backStep("hop", "air"), backStep("land"), backStep("settle")] };
const backPlanned = { ...planned, sprite: backPlan };
const backAgent = async () => structuredClone(backPlanned);
const frontPrompt = (frame, language = "zh") => spritePrompt(backPlan, frame, language);
const backPrompt = (frame, language = "zh") => spritePrompt(backPlan, frame, language, "back");
// Each kind of image has its own canvas size, so an attachment can be told apart by its dimensions.
const backAnchorImage = await figure(72, 110, { width: 28, height: 76 });
const backFrameImage = await figure(60, 90, { width: 22, height: 56 });
const backImages = new Map([[backPrompt("anchor").prompt, backAnchorImage], [frontPrompt("anchor").prompt, anchorImage], ...backPlan.frames.map((_, index) => [backPrompt(index).prompt, backFrameImage])]);
/** The synthetic channel's answer for a sprite with a back facing: the image that prompt asks for. */
const drawn = call => backImages.get(call.args.prompt) ?? frameImage;
const sizeOf = async path => { const { width, height } = await sharp(path).metadata(); return [width, height]; };
const isBack = item => item.spriteFacing === "back";
const indexes = backPlan.frames.map((_, index) => index);
/** Both anchors of a sprite with a back facing, generated and confirmed. */
async function bothAnchors(context, id) {
  const anchor = await confirmedAnchor(context, id);
  assert.equal((await generate(context, id, { spriteFrame: "anchor", spriteFacing: "back" })).status, 202);
  const backAnchor = finished(await context.settled(id)).find(item => item.spriteFrame === "anchor" && isBack(item));
  const confirmed = await context.request(`/jobs/${id}/sprite/anchor`, { generationId: backAnchor.id });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  return { anchor, backAnchor };
}

test("user: Given a sprite with a back facing, When each anchor is confirmed, Then the back anchor is drawn from the front one, every back frame from the back anchor, and the sheet packs both facings", { timeout: 60_000 }, async t => {
  const context = await fixture(t, backAgent);
  context.image.answer = drawn;
  const job = await spriteJob(context, { sprite: backSettings });
  assert.deepEqual(job.sprite, backSettings, "the back facing is frozen with the task");
  // Before the front anchor is confirmed, nothing of the back starts.
  for (const spriteFrame of ["anchor", "all", 0]) {
    const refused = await generate(context, job.id, { spriteFrame, spriteFacing: "back" });
    assert.equal(refused.status, 409, `${spriteFrame}: ${JSON.stringify(refused.body)}`);
    assert.match(refused.body.error, /请先确认定稿帧/);
  }
  const anchor = await confirmedAnchor(context, job.id);
  // With the front confirmed, back frames still wait for their own anchor.
  for (const spriteFrame of ["all", 0]) {
    const refused = await generate(context, job.id, { spriteFrame, spriteFacing: "back" });
    assert.equal(refused.status, 409, `${spriteFrame}: ${JSON.stringify(refused.body)}`);
    assert.match(refused.body.error, /请先确认背面定稿帧/);
  }

  // The back anchor goes out with the confirmed front anchor first and the photo second, on the plan's back anchor prompt.
  context.image.held = true;
  const before = context.image.calls.length;
  const started = await generate(context, job.id, { spriteFrame: "anchor", spriteFacing: "back" });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitFor(() => context.image.calls.length === before + 1);
  const first = context.image.calls[before].args;
  assert.equal(first.prompt, backPrompt("anchor").prompt);
  assert.equal(first.negativePrompt, backPrompt("anchor").negativePrompt);
  assert.deepEqual(await sizeOf(first.anchorPath), [80, 120], "the confirmed front anchor is image 1");
  assert.deepEqual(await sizeOf(first.imagePath), [40, 30], "the photo is image 2");
  assert.deepEqual([first.mode, first.spriteFrame, first.spriteFacing], ["sprite", "anchor", "back"]);
  // While it draws, a second back anchor is refused; the front's frames are not blocked by it.
  const twice = await generate(context, job.id, { spriteFrame: "anchor", spriteFacing: "back" });
  assert.equal(twice.status, 409);
  assert.match(twice.body.error, /背面定稿帧正在生成/);
  const front = await generate(context, job.id, { spriteFrame: "all" });
  assert.equal(front.status, 202, JSON.stringify(front.body));
  // The four slots of a task are shared by both facings: one back anchor and six front frames, four at the channel.
  await waitFor(() => context.image.calls.length - before === 4);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(context.image.calls.length - before, 4, "a fifth image of the task waits, whichever facing it is");
  context.image.releaseAll();
  let done = await context.settled(job.id);
  assert.ok(context.image.peak <= 4, `peak ${context.image.peak}`);
  const backAnchor = finished(done).find(item => item.spriteFrame === "anchor" && isBack(item));
  assert.ok(backAnchor, "the back anchor finished");
  // Only back records carry a facing; the front's are written as they always were.
  assert.deepEqual(done.generations.filter(item => "spriteFacing" in item).map(item => item.id), [backAnchor.id]);
  for (const { args } of context.image.calls.slice(before + 1)) {
    assert.equal(args.spriteFacing, undefined, "a front frame names no facing");
    assert.deepEqual(await sizeOf(args.anchorPath), [80, 120]);
  }
  assert.deepEqual(context.image.calls.slice(before + 1).map(call => call.args.prompt).sort(), indexes.map(index => frontPrompt(index).prompt).sort());
  // The front is complete, but there is no sheet until the back is: never a front-only sheet for this sprite.
  const early = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(early.status, 409);
  assert.match(early.body.error, /请先确认背面定稿帧/);

  // Confirming goes through the same route; the record's facing decides which anchor it becomes.
  const confirmed = await context.request(`/jobs/${job.id}/sprite/anchor`, { generationId: backAnchor.id });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  const stored = await context.job(job.id);
  assert.deepEqual([stored.spriteAnchor, stored.spriteBackAnchor], [anchor.id, backAnchor.id]);
  // The confirmed back anchor is frozen like the front one.
  const again = await context.request(`/jobs/${job.id}/sprite/anchor`, { generationId: backAnchor.id });
  assert.equal(again.status, 409);
  assert.match(again.body.error, /背面定稿帧已确认/);
  const another = await generate(context, job.id, { spriteFrame: "anchor", spriteFacing: "back" });
  assert.equal(another.status, 409);
  assert.match(another.body.error, /背面定稿帧已确认/);
  const removed = await context.request(`/jobs/${job.id}/generations/${backAnchor.id}/delete`, {});
  assert.equal(removed.status, 409, JSON.stringify(removed.body));
  assert.match(removed.body.error, /定稿帧已确认/);
  const waiting = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(waiting.status, 409);
  assert.match(waiting.body.error, /还有 6 帧未完成/);

  // Every back frame starts from the confirmed back anchor and the photo, on its own back pose.
  const beforeBack = context.image.calls.length;
  const all = await generate(context, job.id, { spriteFrame: "all", spriteFacing: "back" });
  assert.equal(all.status, 202, JSON.stringify(all.body));
  assert.deepEqual(all.body.generations.filter(item => isBack(item) && typeof item.spriteFrame === "number").map(item => item.spriteFrame), indexes);
  done = await context.settled(job.id);
  const backCalls = context.image.calls.slice(beforeBack);
  assert.deepEqual(backCalls.map(call => call.args.prompt).sort(), indexes.map(index => backPrompt(index).prompt).sort());
  for (const { args } of backCalls) {
    assert.deepEqual(await sizeOf(args.anchorPath), [72, 110], "the confirmed back anchor goes with every back frame");
    assert.deepEqual(await sizeOf(args.imagePath), [40, 30]);
    assert.equal(args.spriteFacing, "back");
    assert.equal(typeof args.spriteFrame, "number");
  }

  // Then the sheet packs both facings in plan order, and says which images it used.
  const sheet = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(sheet.status, 200, JSON.stringify(sheet.body));
  const atlas = readSpriteAtlas(sheet.body.atlas);
  assert.deepEqual(atlas.frames.map(frame => [frame.name, frame.durationMs, frame.contact]), backPlan.frames.map(frame => [frame.name, frame.durationMs, frame.contact]));
  assert.deepEqual(atlas.back.map(frame => [frame.name, frame.durationMs, frame.contact]), backPlan.frames.map(frame => [`back/${frame.name}`, frame.durationMs, frame.contact]));
  const latest = (index, back) => done.generations.filter(item => item.spriteFrame === index && isBack(item) === back && item.status === "completed").at(-1).id;
  assert.deepEqual(sheet.body.sources, { anchor: anchor.id, frames: indexes.map(index => latest(index, false)),
    back: { anchor: backAnchor.id, frames: indexes.map(index => latest(index, true)) } });

  // After a restart both anchors are still the confirmed ones, and the sheet still packs.
  await context.close();
  const restarted = await context.open();
  const reread = await restarted.job(job.id);
  assert.deepEqual([reread.spriteAnchor, reread.spriteBackAnchor], [anchor.id, backAnchor.id]);
  assert.equal((await restarted.request(`/jobs/${job.id}/sprite/sheet`)).status, 200);
});

test("user: Given a back frame the channel returned opaque, When they retry that back frame alone, Then only it is redrawn, the front is not blocked, and the sheet waits for it", { timeout: 60_000 }, async t => {
  const context = await fixture(t, backAgent);
  context.image.answer = drawn;
  const job = await spriteJob(context, { sprite: backSettings });
  await bothAnchors(context, job.id);
  // Both facings draw side by side; the third back frame comes back without transparency.
  context.image.answer = call => call.args.prompt === backPrompt(2).prompt ? opaqueImage : drawn(call);
  assert.equal((await generate(context, job.id, { spriteFrame: "all" })).status, 202);
  assert.equal((await generate(context, job.id, { spriteFrame: "all", spriteFacing: "back" })).status, 202);
  const first = await context.settled(job.id);
  const third = first.generations.filter(item => item.spriteFrame === 2);
  assert.deepEqual(third.map(item => [isBack(item), item.status]), [[false, "completed"], [true, "failed"]]);
  assert.match(third[1].error, /通道未返回透明图，可单帧重试/);
  const incomplete = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(incomplete.status, 409);
  assert.match(incomplete.body.error, /还有 1 帧未完成/);

  // While the back retry draws, the same back frame and the whole back are refused; the front's own frame 3 is not.
  context.image.answer = drawn;
  context.image.held = true;
  const before = context.image.calls.length;
  const retry = await generate(context, job.id, { spriteFrame: 2, spriteFacing: "back" });
  assert.equal(retry.status, 202, JSON.stringify(retry.body));
  await waitFor(() => context.image.calls.length === before + 1);
  assert.equal(context.image.calls[before].args.prompt, backPrompt(2).prompt);
  const twice = await generate(context, job.id, { spriteFrame: 2, spriteFacing: "back" });
  assert.equal(twice.status, 409);
  assert.match(twice.body.error, /背面第 3 帧正在生成/);
  const whole = await generate(context, job.id, { spriteFrame: "all", spriteFacing: "back" });
  assert.equal(whole.status, 409);
  assert.match(whole.body.error, /背面还有帧正在生成/);
  const frontRetry = await generate(context, job.id, { spriteFrame: 2 });
  assert.equal(frontRetry.status, 202, JSON.stringify(frontRetry.body));
  await waitFor(() => context.image.calls.length === before + 2);
  assert.equal(context.image.calls[before + 1].args.prompt, frontPrompt(2).prompt);
  const frontTwice = await generate(context, job.id, { spriteFrame: 2 });
  assert.equal(frontTwice.status, 409);
  assert.match(frontTwice.body.error, /^第 3 帧正在生成/);
  context.image.releaseAll();
  const done = await context.settled(job.id);
  const retried = done.generations.filter(item => item.spriteFrame === 2 && isBack(item)).at(-1);
  assert.equal(retried.status, "completed");
  const sheet = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(sheet.status, 200, JSON.stringify(sheet.body));
  assert.equal(sheet.body.sources.back.frames[2], retried.id);
  assert.equal(sheet.body.sources.frames[2], done.generations.filter(item => item.spriteFrame === 2 && !isBack(item)).at(-1).id);
});

test("user gets an explicit refusal when a back image is asked of a sprite without a back facing, and that sprite is generated exactly as before", { timeout: 60_000 }, async t => {
  const context = await fixture(t);
  const job = await spriteJob(context);
  // The task's frozen settings have no back facing: every back request is refused, before and after the anchor.
  const refuseBack = async () => {
    for (const spriteFrame of ["anchor", "all", 0]) {
      const refused = await generate(context, job.id, { spriteFrame, spriteFacing: "back" });
      assert.equal(refused.status, 400, `${spriteFrame}: ${JSON.stringify(refused.body)}`);
      assert.match(refused.body.error, /这个精灵没有背面朝向/);
    }
  };
  await refuseBack();
  // On the wire the front is the absent field; anything but "back" is not a facing.
  for (const spriteFacing of ["front", "left", true, null, 1]) {
    const refused = await generate(context, job.id, { spriteFrame: "anchor", spriteFacing });
    assert.equal(refused.status, 400, `${JSON.stringify(spriteFacing)}: ${JSON.stringify(refused.body)}`);
    assert.match(refused.body.error, /精灵朝向无效/);
  }
  // Another path's task takes no facing at all.
  const recreate = await context.request("/jobs", { image: photo, mode: "recreate" });
  await context.settled(recreate.body.id);
  const other = await generate(context, recreate.body.id, { spriteFacing: "back" });
  assert.equal(other.status, 400);
  assert.match(other.body.error, /完整复刻不接受精灵/);
  assert.equal(context.image.calls.length, 0, "nothing refused reaches the channel");

  // The sprite itself runs as it always did: no record, channel call or sheet source knows about facings.
  context.image.answer = () => anchorImage;
  const anchor = await confirmedAnchor(context, job.id);
  await refuseBack();
  context.image.answer = () => frameImage;
  assert.equal((await generate(context, job.id, { spriteFrame: "all" })).status, 202);
  const done = await context.settled(job.id);
  assert.deepEqual(done.generations.filter(item => "spriteFacing" in item), []);
  assert.equal(done.spriteBackAnchor, undefined);
  assert.deepEqual(context.image.calls.filter(call => call.args.spriteFacing !== undefined), []);
  const sheet = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(sheet.status, 200, JSON.stringify(sheet.body));
  assert.deepEqual(Object.keys(sheet.body.sources).sort(), ["anchor", "frames"]);
  assert.equal(sheet.body.sources.anchor, anchor.id);
  assert.deepEqual(Object.keys(sheet.body.atlas.animations), ["action"]);
});

test("user: Given 逆向后自动生图 on a sprite with a back facing, When the reverse completes, Then only the front anchor is generated", { timeout: 30_000 }, async t => {
  const context = await fixture(t, backAgent);
  context.image.answer = drawn;
  const job = await spriteJob(context, { sprite: backSettings, generation: { language: "zh" } });
  const done = await waitFor(async () => {
    const current = await context.settled(job.id);
    return current.generations.length && current;
  });
  assert.deepEqual(done.generations.map(item => [item.spriteFrame, item.spriteFacing, item.status]), [["anchor", undefined, "completed"]]);
  assert.equal(context.image.calls[0].args.prompt, frontPrompt("anchor").prompt);
  // The automatic generation cannot be pointed at the back.
  const refused = await context.request("/jobs", { image: photo, mode: "sprite", sprite: backSettings, generation: { language: "zh", spriteFacing: "back" } });
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.match(refused.body.error, /无效自动生图参数/);
});

// A plan with a skeleton (docs/plans/sprite-pose-sheet.md §6–§9): the 定稿帧 is drawn over a stance template, then every
// frame of a facing as ONE sheet over the pose template, cut and placed by the cells frozen on that generation.
const LIFTED = { leftFoot: { out: 8, forward: 6, up: 14 }, rightFoot: { out: 8, forward: -10, up: 20 } };
const posed = item => ({ ...item, pose: { ...structuredClone(STANCE), ...(item.contact === "air" ? LIFTED : {}) } });
const posedPlan = { ...plan, character: { ...plan.character, heads: 3 }, frames: plan.frames.map(posed) };
const posedAgent = async () => structuredClone({ ...planned, sprite: posedPlan });
const posedBackPlan = { ...backPlan, character: posedPlan.character, frames: backPlan.frames.map(posed) };
const posedBackAgent = async () => structuredClone({ ...planned, sprite: posedBackPlan });
const rendered = svg => sharp(Buffer.from(svg)).png().toBuffer();
const cellsOf = ({ columns, rows, pivot, standing, heights }) => ({ columns, rows, pivot, standing, heights });
const stanceOf = (view, facing = "front") => spriteTemplate({ poses: [STANCE], heads: 3, view, facing, layout: SPRITE_ANCHOR_LAYOUT });
const posesOf = (sprite, view, facing = "front", back = facing === "back") => spriteTemplate({ poses: sprite.frames.map(item => item.pose), heads: 3, view, facing, back });
/**
 * A sheet as a channel draws it over a pose template: in each cell one figure as tall as the template stands the
 * character, its feet on the cell's pivot. `lift` raises a frame by that many pixels; `skip` leaves cells empty.
 */
async function drawnSheet({ width, height, columns, rows, pivot, standing }, count, { skip = [], lift = {} } = {}) {
  const cellWidth = width / columns, cellHeight = height / rows, bodyHeight = Math.round(standing * cellHeight), bodyWidth = Math.round(bodyHeight / 3);
  const bodies = Array.from({ length: count }, (_, index) => index).filter(index => !skip.includes(index)).map(index => ({
    input: { create: { width: bodyWidth, height: bodyHeight, channels: 4, background: { r: 192, g: 57, b: 43, alpha: 1 } } },
    left: Math.round((index % columns + pivot.x) * cellWidth - bodyWidth / 2), top: Math.round((Math.floor(index / columns) + pivot.y) * cellHeight) - bodyHeight - (lift[index] ?? 0),
  }));
  return dataUrl(await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(bodies).png().toBuffer());
}
/** The solid rows of one atlas frame in the packed sheet: where its ink starts and ends, relative to the frame. */
async function inkRows(sheet, { x, y, w, h }) {
  const { data, info } = await sharp(decodeImage(sheet).bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const rows = Array.from({ length: h }, (_, row) => row).filter(row => Array.from({ length: w }, (_, column) => data[((y + row) * info.width + x + column) * 4 + 3]).some(alpha => alpha >= 128));
  return { top: rows[0], bottom: rows.at(-1) + 1 };
}
const near = (actual, expected, tolerance, label) => assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} is not within ${tolerance} of ${expected}`);

test("user: Given a plan with a skeleton, When they generate the 定稿帧, Then the photo goes out with a one-cell stance template at 3:4 and the template is kept on the record", { timeout: 30_000 }, async t => {
  const context = await fixture(t, posedAgent);
  const job = await spriteJob(context);
  context.image.answer = () => anchorImage;
  assert.equal((await generate(context, job.id, { spriteFrame: "anchor" })).status, 202);
  const [record] = (await context.settled(job.id)).generations;
  assert.deepEqual([record.spriteFrame, record.status], ["anchor", "completed"]);
  const { args } = context.image.calls[0];
  // The prompt is the plan's 定稿帧 prompt; the images are the photo and the stance template, which the request names so the channel orders them.
  assert.equal(args.prompt, spritePrompt(posedPlan, "anchor", "zh").prompt);
  assert.deepEqual([args.mode, args.spriteFrame, args.spriteFacing, args.anchorPath], ["sprite", "anchor", undefined, undefined]);
  assert.deepEqual(await sizeOf(args.imagePath), [40, 30]);
  const stance = stanceOf("platformer");
  assert.deepEqual(await readFile(args.templatePath), await rendered(stance.svg), "the neutral stance, one cell");
  assert.deepEqual(await sizeOf(args.templatePath), [768, 1024]);
  assert.deepEqual(args.templateSize, { width: 768, height: 1024 });
  assert.deepEqual(args.aspectRatio, { width: 3, height: 4 }, "the template's ratio, not the user's");
  // The record freezes the template it was drawn over; only a sheet has cells.
  assert.match(record.spriteTemplateAsset, /^[a-f0-9]{64}\.png$/);
  assert.ok(args.templatePath.endsWith(record.spriteTemplateAsset));
  assert.equal(record.spriteCells, undefined);
  assert.deepEqual(record.aspectRatio, { width: 3, height: 4 });
  // Failure path: before the 定稿帧 is confirmed there is no sheet to draw, and a posed plan never has a single frame.
  for (const spriteFrame of ["all", "sheet"]) {
    const refused = await generate(context, job.id, { spriteFrame });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.match(refused.body.error, /请先确认定稿帧/);
  }
  const single = await generate(context, job.id, { spriteFrame: 0 });
  assert.equal(single.status, 400);
  assert.match(single.body.error, /整表生成的精灵没有单帧，请重画整表/);
  assert.equal(context.image.calls.length, 1);
});

test("user: Given a confirmed 定稿帧 on a plan with a skeleton, When they generate every frame, Then one sheet is drawn from the 定稿帧 and the pose template, its cells are frozen, and it packs where the template stood each frame, also after a restart", { timeout: 60_000 }, async t => {
  const context = await fixture(t, posedAgent);
  const job = await spriteJob(context);
  context.image.answer = () => anchorImage;
  const anchor = await confirmedAnchor(context, job.id);
  const template = posesOf(posedPlan, "platformer"), cells = cellsOf(template);
  assert.deepEqual([template.columns, template.rows, template.width, template.height], [3, 2, 1536, 1024], "six frames: three columns by two rows, 3:2");
  // The fourth frame is the hop: the channel draws it 40 px above where the template stands it.
  const lifted = await drawnSheet(template, 6, { lift: { 3: 40 } });
  context.image.answer = () => lifted;
  context.image.held = true;
  const before = context.image.calls.length;
  const all = await generate(context, job.id, { spriteFrame: "all" });
  assert.equal(all.status, 202, JSON.stringify(all.body));
  assert.deepEqual(all.body.generations.slice(1).map(item => item.spriteFrame), ["sheet"], "every frame is one generation");
  await waitFor(() => context.image.calls.length === before + 1);
  // While the sheet draws, a second one is refused, and a single frame is never drawn.
  for (const spriteFrame of ["all", "sheet"]) {
    const twice = await generate(context, job.id, { spriteFrame });
    assert.equal(twice.status, 409, JSON.stringify(twice.body));
    assert.match(twice.body.error, /整表正在生成/);
  }
  const single = await generate(context, job.id, { spriteFrame: 2 });
  assert.equal(single.status, 400);
  assert.match(single.body.error, /整表生成的精灵没有单帧，请重画整表/);
  context.image.releaseAll();
  const done = await context.settled(job.id);
  assert.equal(context.image.calls.length, before + 1, "one call for the whole sheet");

  // The call: the confirmed 定稿帧 and the pose template, the sheet prompt, the template's canvas.
  const { args } = context.image.calls[before];
  assert.deepEqual(args.prompt, spritePrompt(posedPlan, "sheet", "zh").prompt);
  assert.deepEqual(args.negativePrompt, spritePrompt(posedPlan, "sheet", "zh").negativePrompt);
  assert.deepEqual([args.mode, args.spriteFrame, args.spriteFacing], ["sprite", "sheet", undefined]);
  assert.deepEqual(await sizeOf(args.anchorPath), [80, 120], "the confirmed 定稿帧 is image 1");
  assert.deepEqual(await readFile(args.templatePath), await rendered(template.svg), "the plan's poses, one per cell, is image 2");
  assert.deepEqual(args.templateSize, { width: 1536, height: 1024 });
  assert.deepEqual(args.aspectRatio, { width: 3, height: 2 });
  // The record freezes the cells and the template.
  const sheetRecord = done.generations.find(item => item.spriteFrame === "sheet");
  assert.equal(sheetRecord.status, "completed", sheetRecord.error);
  assert.deepEqual(sheetRecord.spriteCells, cells);
  assert.ok(args.templatePath.endsWith(sheetRecord.spriteTemplateAsset));

  // The packed sheet: every frame in plan order, cut from the one sheet, at the size and place the template gives.
  const packed = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(packed.status, 200, JSON.stringify(packed.body));
  const atlas = readSpriteAtlas(packed.body.atlas);
  assert.deepEqual(atlas.frames.map(frame => [frame.name, frame.durationMs, frame.contact]), posedPlan.frames.map(frame => [frame.name, frame.durationMs, frame.contact]));
  assert.deepEqual(packed.body.sources, { anchor: anchor.id, frames: Array(6).fill(sheetRecord.id) });
  const ink = await Promise.all(atlas.frames.map(frame => inkRows(packed.body.sheet, frame.frame)));
  const scale = 192 / (cells.standing * 512);
  for (const [index, frame] of atlas.frames.entries()) {
    const baseline = frame.pivot.y * frame.frame.h, lift = index === 3 ? 40 * scale : 0;
    near(ink[index].bottom - ink[index].top, 192, 2, `frame ${index + 1} is as tall as the template stands the character`);
    near(ink[index].bottom, baseline - lift, 2, `frame ${index + 1} stands where the template put it`);
  }

  // After a restart the template is still stored and the sheet packs to the same atlas from the record's own cells.
  await context.close();
  const restarted = await context.open();
  assert.deepEqual(await readFile(args.templatePath), await rendered(template.svg));
  const again = await restarted.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.deepEqual(again.body.atlas, packed.body.atlas);
});

test("user: Given a sheet the channel drew with one frame missing, When it arrives, Then that generation fails naming the frame, nothing is retried or packed, and redrawing the whole sheet recovers", { timeout: 60_000 }, async t => {
  const context = await fixture(t, posedAgent);
  const job = await spriteJob(context);
  context.image.answer = () => anchorImage;
  await confirmedAnchor(context, job.id);
  const template = posesOf(posedPlan, "platformer");
  const whole = await drawnSheet(template, 6), holed = await drawnSheet(template, 6, { skip: [2] });
  context.image.answer = () => holed;
  const before = context.image.calls.length;
  assert.equal((await generate(context, job.id, { spriteFrame: "all" })).status, 202);
  const failed = (await context.settled(job.id)).generations.find(item => item.spriteFrame === "sheet");
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /第 3 帧没有画出来，可重画/);
  assert.equal(failed.imageAsset, undefined, "a sheet that cannot be cut is not kept");
  assert.equal(context.image.calls.length, before + 1, "no automatic retry");
  const incomplete = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(incomplete.status, 409);
  assert.match(incomplete.body.error, /还有 6 帧未完成/);
  // An opaque sheet fails the same way, with the channel's fault named.
  context.image.answer = () => opaqueImage;
  assert.equal((await generate(context, job.id, { spriteFrame: "sheet" })).status, 202);
  const opaque = (await context.settled(job.id)).generations.filter(item => item.spriteFrame === "sheet").at(-1);
  assert.equal(opaque.status, "failed");
  assert.match(opaque.error, /通道未返回透明图/);
  // Redrawing the whole sheet is the retry.
  context.image.answer = () => whole;
  assert.equal((await generate(context, job.id, { spriteFrame: "sheet" })).status, 202);
  const redrawn = (await context.settled(job.id)).generations.filter(item => item.spriteFrame === "sheet").at(-1);
  assert.equal(redrawn.status, "completed", redrawn.error);
  const packed = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(packed.status, 200, JSON.stringify(packed.body));
  assert.deepEqual(packed.body.sources.frames, Array(6).fill(redrawn.id));
});

test("user: Given a plan with a skeleton and a back facing, When each 定稿帧 is confirmed, Then the back 定稿帧 goes out as front 定稿帧, back stance template, photo, each facing draws its own sheet side by side, and both pack", { timeout: 60_000 }, async t => {
  const context = await fixture(t, posedBackAgent);
  const job = await spriteJob(context, { sprite: backSettings });
  const backPrompts = new Set([spritePrompt(posedBackPlan, "anchor", "zh", "back").prompt]);
  context.image.answer = call => backPrompts.has(call.args.prompt) ? backAnchorImage : anchorImage;
  const { backAnchor } = await bothAnchors(context, job.id);
  // The back 定稿帧: the confirmed front one, the stance template seen from behind, then the photo.
  const first = context.image.calls.find(call => call.args.spriteFacing === "back").args;
  assert.deepEqual([first.spriteFrame, first.spriteFacing], ["anchor", "back"]);
  assert.deepEqual(await sizeOf(first.anchorPath), [80, 120]);
  assert.deepEqual(await readFile(first.templatePath), await rendered(stanceOf("isometric", "back").svg));
  assert.notDeepEqual(await readFile(first.templatePath), await rendered(stanceOf("isometric").svg), "the back's own template");
  assert.deepEqual(await sizeOf(first.imagePath), [40, 30]);
  assert.deepEqual(first.aspectRatio, { width: 3, height: 4 });

  // Both sheets draw at once: one facing never blocks the other, and each is drawn from its own 定稿帧 and template.
  const templates = { front: posesOf(posedBackPlan, "isometric", "front", true), back: posesOf(posedBackPlan, "isometric", "back") };
  const sheetImages = { front: await drawnSheet(templates.front, 6), back: await drawnSheet(templates.back, 6) };
  context.image.answer = call => sheetImages[call.args.spriteFacing ?? "front"];
  context.image.held = true;
  const before = context.image.calls.length;
  assert.equal((await generate(context, job.id, { spriteFrame: "all" })).status, 202);
  assert.equal((await generate(context, job.id, { spriteFrame: "all", spriteFacing: "back" })).status, 202);
  await waitFor(() => context.image.calls.length === before + 2);
  const twice = await generate(context, job.id, { spriteFrame: "sheet", spriteFacing: "back" });
  assert.equal(twice.status, 409);
  assert.match(twice.body.error, /背面整表正在生成/);
  context.image.releaseAll();
  const done = await context.settled(job.id);
  const back = context.image.calls.slice(before).find(call => call.args.spriteFacing === "back").args;
  assert.deepEqual([back.spriteFrame, back.prompt], ["sheet", spritePrompt(posedBackPlan, "sheet", "zh", "back").prompt]);
  assert.deepEqual(await sizeOf(back.anchorPath), [72, 110], "the confirmed back 定稿帧 is image 1");
  assert.deepEqual(await readFile(back.templatePath), await rendered(templates.back.svg));
  const sheets = done.generations.filter(item => item.spriteFrame === "sheet");
  assert.deepEqual(sheets.map(item => [item.spriteFacing, item.status]).sort(), [["back", "completed"], [undefined, "completed"]].sort());
  for (const item of sheets) assert.deepEqual(item.spriteCells, cellsOf(templates[item.spriteFacing ?? "front"]));

  const packed = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(packed.status, 200, JSON.stringify(packed.body));
  const atlas = readSpriteAtlas(packed.body.atlas);
  assert.equal(atlas.back.length, 6);
  assert.deepEqual(packed.body.sources.back, { anchor: backAnchor.id, frames: Array(6).fill(sheets.find(isBack).id) });
  // Failure path: with the back sheet deleted, a front-only sheet is never packed.
  const removed = await context.request(`/jobs/${job.id}/generations/${sheets.find(isBack).id}/delete`, {});
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  const partial = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(partial.status, 409);
  assert.match(partial.body.error, /还有 6 帧未完成/);
});

test("user: Given a sprite planned before skeletons, When its frames are generated and packed, Then every frame is still its own image without a template, and a sheet is refused", { timeout: 30_000 }, async t => {
  const context = await fixture(t);
  const job = await spriteJob(context);
  context.image.answer = () => anchorImage;
  await confirmedAnchor(context, job.id);
  context.image.answer = () => frameImage;
  const refused = await generate(context, job.id, { spriteFrame: "sheet" });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /这个精灵逐帧生成，没有整表/);
  assert.equal((await generate(context, job.id, { spriteFrame: "all" })).status, 202);
  const done = await context.settled(job.id);
  assert.deepEqual(done.generations.map(item => item.spriteFrame), ["anchor", 0, 1, 2, 3, 4, 5]);
  for (const item of done.generations) assert.deepEqual([item.spriteTemplateAsset, item.spriteCells, item.aspectRatio], [undefined, undefined, undefined]);
  for (const { args } of context.image.calls) assert.deepEqual([args.templatePath, args.templateSize, args.aspectRatio, args.spriteFrame], [undefined, undefined, undefined, undefined]);
  const packed = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(packed.status, 200, JSON.stringify(packed.body));
  assert.equal(new Set(packed.body.sources.frames).size, 6, "one image per frame");
});

test("user: Given a 俯视 task planned before plans kept their camera and one planned today, When each 定稿帧 is generated, Then each skeleton is drawn from its own plan's camera", { timeout: 60_000 }, async t => {
  const drawn = async tilt => {
    const context = await fixture(t, async () => structuredClone({ ...planned, sprite: { ...posedPlan, ...(tilt === undefined ? {} : { tilt }) } }));
    const job = await spriteJob(context, { sprite: { ...settings, view: "top-down" } });
    context.image.answer = () => anchorImage;
    const accepted = await generate(context, job.id, { spriteFrame: "anchor" });
    if (accepted.status !== 202) return accepted;
    await context.settled(job.id);
    return readFile(context.image.calls[0].args.templatePath);
  };
  const stance = tilt => rendered(spriteTemplate({ poses: [STANCE], heads: 3, view: "top-down", layout: SPRITE_ANCHOR_LAYOUT, tilt }).svg);
  // The stored task's 定稿帧 prompt was written for the camera of its time; its skeleton stays on that camera after the upgrade.
  assert.deepEqual(await drawn(undefined), await stance(62));
  assert.deepEqual(await drawn(55), await stance(55));
  assert.notDeepEqual(await stance(62), await stance(55));
  // Failure path: a record whose tilt is not a camera angle is refused, not drawn under today's camera.
  const refused = await drawn(120);
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.match(refused.body.error, /镜头俯角无效/);
});

/** One frame reaches out to the character's right only, so the set reaches further across the screen from one facing than the other. */
const reaching = sprite => ({ ...sprite, frames: sprite.frames.map((item, index) => index === 1 ? { ...item, pose: { ...item.pose, rightHand: { ...item.pose.rightHand, out: 34, up: 60 } } } : item) });

test("user: Given a tilted task with and one without a back facing, When the front sheet is drawn, Then only the one with a back shares its scale and point with the back, and the other keeps what its own front poses give, as before back facings", { timeout: 60_000 }, async t => {
  for (const [label, sprite, settingsOf, view, back] of [
    ["without a back", reaching(posedPlan), { ...settings, view: "top-down" }, "top-down", false],
    ["with a back", reaching(posedBackPlan), backSettings, "isometric", true],
  ]) {
    const context = await fixture(t, async () => structuredClone({ ...planned, sprite: { ...sprite, tilt: view === "top-down" ? 55 : 30 } }));
    const job = await spriteJob(context, { sprite: settingsOf });
    context.image.answer = () => anchorImage;
    if (back) await bothAnchors(context, job.id); else await confirmedAnchor(context, job.id);
    const own = posesOf(sprite, view, "front", back), other = posesOf(sprite, view, "front", !back);
    assert.notDeepEqual(cellsOf(own), cellsOf(other), `${label}: the reach differs from behind`);
    const image = await drawnSheet(own, 6);
    context.image.answer = () => image;
    assert.equal((await generate(context, job.id, { spriteFrame: "all" })).status, 202);
    const done = await context.settled(job.id);
    assert.deepEqual(await readFile(context.image.calls.at(-1).args.templatePath), await rendered(own.svg), `${label}: the template`);
    assert.deepEqual(done.generations.at(-1).spriteCells, cellsOf(own), `${label}: the frozen cells`);
  }
});

// 手脚的尺寸与方向（docs/plans/sprite-pose-sheet.md §3.4）：计划带手脚尺寸时，站姿模板与姿态模板都把手脚按尺寸与指向画出来。
test("user: Given a plan with the character's hand and foot sizes, When the 定稿帧 and the sheet are generated, Then both templates draw hands and feet at those sizes; a plan stored before sizes keeps the templates it had (the tests above)", { timeout: 60_000 }, async t => {
  const detail = { foot: 0.55, hand: 0.4 };
  const aimed = { leftHand: STANCE.leftHand, rightHand: STANCE.rightHand, leftFoot: { ...LIFTED.leftFoot, turn: 0, pitch: -20 }, rightFoot: { ...LIFTED.rightFoot, turn: 0, pitch: -50 } };
  const sized = { ...posedPlan, character: { ...posedPlan.character, ...detail }, frames: posedPlan.frames.map(item => item.contact === "air" ? { ...item, pose: { ...item.pose, ...aimed } } : item) };
  const context = await fixture(t, async () => structuredClone({ ...planned, sprite: sized }));
  const job = await spriteJob(context);
  context.image.answer = () => anchorImage;
  await confirmedAnchor(context, job.id);
  const stance = spriteTemplate({ poses: [STANCE], heads: 3, view: "platformer", layout: SPRITE_ANCHOR_LAYOUT, detail });
  assert.deepEqual(await readFile(context.image.calls[0].args.templatePath), await rendered(stance.svg), "the stance template draws the sized hands and feet");
  assert.notDeepEqual(await rendered(stance.svg), await rendered(stanceOf("platformer").svg));
  const template = spriteTemplate({ poses: sized.frames.map(item => item.pose), heads: 3, view: "platformer", detail });
  const drawnImage = await drawnSheet(template, 6);
  context.image.answer = () => drawnImage;
  const before = context.image.calls.length;
  assert.equal((await generate(context, job.id, { spriteFrame: "sheet" })).status, 202);
  const done = await context.settled(job.id);
  assert.deepEqual(await readFile(context.image.calls[before].args.templatePath), await rendered(template.svg), "the pose template draws them too");
  assert.equal(done.generations.at(-1).status, "completed", done.generations.at(-1).error);
  assert.deepEqual(done.generations.at(-1).spriteCells, cellsOf(template));
});

// 角色自己的站姿（docs/plans/sprite-pose-sheet.md §3.5）：四足的角色以四足站姿画定稿帧，整表按它站着的高度拼；没写站姿的旧计划照旧站直。
test("user: Given a plan for a character that stands on all fours, When the 定稿帧 and the sheet are generated, Then the stance template draws it on all fours and the sheet is sized by that stance; a plan stored before stances stands upright (the tests above)", { timeout: 60_000 }, async t => {
  const detail = { foot: 0.8, hand: 0.6 }, aim = { turn: 0, pitch: 0 };
  const stance = {
    hips: { forward: -14, up: 33 }, torso: { lean: 90, turn: 0 }, head: { nod: -75, turn: 0 },
    leftHand: { out: 9, forward: 15, up: 0, ...aim }, rightHand: { out: 9, forward: 15, up: 0, ...aim },
    leftFoot: { out: 8, forward: -22, up: 0, turn: 0, pitch: -55 }, rightFoot: { out: 8, forward: -22, up: 0, turn: 0, pitch: -55 },
  };
  const leap = { ...stance, leftFoot: { ...stance.leftFoot, up: 10 }, rightFoot: { ...stance.rightFoot, up: 12 } };
  const beast = { ...posedPlan, character: { ...posedPlan.character, ...detail, stance }, frames: posedPlan.frames.map(item => ({ ...item, pose: item.contact === "air" ? leap : stance })) };
  const context = await fixture(t, async () => structuredClone({ ...planned, sprite: beast }));
  const job = await spriteJob(context);
  context.image.answer = () => anchorImage;
  await confirmedAnchor(context, job.id);
  const own = spriteTemplate({ poses: [stance], heads: 3, view: "platformer", layout: SPRITE_ANCHOR_LAYOUT, detail, stance });
  assert.deepEqual(await readFile(context.image.calls[0].args.templatePath), await rendered(own.svg), "the 定稿帧 stands on all fours");
  assert.notDeepEqual(await rendered(own.svg), await rendered(spriteTemplate({ poses: [STANCE], heads: 3, view: "platformer", layout: SPRITE_ANCHOR_LAYOUT, detail }).svg));
  const template = spriteTemplate({ poses: beast.frames.map(item => item.pose), heads: 3, view: "platformer", detail, stance });
  const drawnImage = await drawnSheet(template, 6);
  context.image.answer = () => drawnImage;
  const before = context.image.calls.length;
  assert.equal((await generate(context, job.id, { spriteFrame: "sheet" })).status, 202);
  const done = await context.settled(job.id);
  assert.deepEqual(await readFile(context.image.calls[before].args.templatePath), await rendered(template.svg));
  assert.equal(done.generations.at(-1).status, "completed", done.generations.at(-1).error);
  const cells = done.generations.at(-1).spriteCells;
  assert.deepEqual(cells, cellsOf(template));
  assert.ok(cells.standing < spriteTemplate({ poses: beast.frames.map(item => item.pose), heads: 3, view: "platformer", detail }).standing, "the sheet is sized by the low stance, not the upright mannequin");
});

test("user: Given a plan whose feet stay planted where the first frame put them, When its sheet is generated, Then the cells frozen with it say so and the sheet packs; a plan whose feet move freezes cells without it (the tests above)", { timeout: 60_000 }, async t => {
  // An in-place action: every frame on the ground, both feet where frame 1 has them, only the body above them moving.
  const bent = { ...structuredClone(STANCE), torso: { lean: 40, turn: 0 }, hips: { forward: -6, up: 22 } };
  const still = { ...posedPlan, frames: posedPlan.frames.map((item, index) => ({ ...item, contact: "ground", pose: index % 2 ? bent : structuredClone(STANCE) })) };
  const context = await fixture(t, async () => structuredClone({ ...planned, sprite: still }));
  const job = await spriteJob(context);
  context.image.answer = () => anchorImage;
  await confirmedAnchor(context, job.id);
  const template = spriteTemplate({ poses: still.frames.map(item => item.pose), heads: 3, view: "platformer" });
  const drawnImage = await drawnSheet(template, 6);
  context.image.answer = () => drawnImage;
  assert.equal((await generate(context, job.id, { spriteFrame: "sheet" })).status, 202);
  const done = await context.settled(job.id);
  assert.equal(done.generations.at(-1).status, "completed", done.generations.at(-1).error);
  assert.deepEqual(done.generations.at(-1).spriteCells, { ...cellsOf(template), planted: true, soles: template.soles });
  const sheet = await context.request(`/jobs/${job.id}/sprite/sheet`);
  assert.equal(sheet.status, 200, JSON.stringify(sheet.body));
  assert.equal(Object.keys(sheet.body.atlas.frames).length, still.frames.length);
});

test("user: Given a sized crouch with a back facing whose rear foot rolls onto its toes, When both sheets are generated, Then the front cells, whose lowest point is the still toe, are frozen planted and the back cells, whose lowest heel rises, keep the template's placement", { timeout: 60_000 }, async t => {
  const reach = (out, forward, up, turn, pitch) => ({ out, forward, up, turn, pitch });
  const crouch = (hips, lean, hand, rightPitch) => ({ hips: { forward: hips[0], up: hips[1] }, torso: { lean, turn: 0 }, head: { nod: 16, turn: 0 },
    leftHand: reach(...hand), rightHand: reach(...hand), leftFoot: reach(9, 3, 0, 0, 0), rightFoot: reach(9, -3, 0, 0, rightPitch) });
  const poses = [crouch([0, 51], 8, [17, 2, 47, 0, -90], 0), crouch([-8, 38], 34, [13, 20, 30, 0, -60], -15), crouch([-11, 24], 42, [10, 14, 30, 0, -80], -35),
    crouch([-11, 24], 42, [10, 14, 30, 0, -80], -35), crouch([-6, 40], 26, [14, 14, 36, 0, -60], -15), crouch([0, 51], 8, [17, 2, 47, 0, -90], 0)];
  const detail = { foot: 0.55, hand: 0.4 };
  const squat = { ...posedBackPlan, character: { ...posedBackPlan.character, ...detail }, frames: posedBackPlan.frames.map((item, index) => ({ ...item, contact: "ground", pose: poses[index] })) };
  const context = await fixture(t, async () => structuredClone({ ...planned, sprite: squat }));
  const job = await spriteJob(context, { sprite: backSettings });
  const backAnchorPrompt = spritePrompt(squat, "anchor", "zh", "back").prompt;
  context.image.answer = call => call.args.prompt === backAnchorPrompt ? backAnchorImage : anchorImage;
  await bothAnchors(context, job.id);
  for (const [facing, planted] of [["front", true], ["back", false]]) {
    const template = spriteTemplate({ poses, heads: 3, view: "isometric", facing, back: true, detail });
    const image = await drawnSheet(template, 6);
    context.image.answer = () => image;
    const accepted = await generate(context, job.id, { spriteFrame: "sheet", ...(facing === "back" ? { spriteFacing: "back" } : {}) });
    assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
    const done = await context.settled(job.id);
    assert.equal(done.generations.at(-1).status, "completed", done.generations.at(-1).error);
    assert.deepEqual(done.generations.at(-1).spriteCells, { ...cellsOf(template), ...planted ? { planted: true, soles: template.soles } : {} }, facing);
    assert.equal(Array.isArray(template.soles), planted, `${facing}: the template says where the feet stand only when they are planted`);
  }
});

test("user: Given a sized plan with a back facing, When the back 定稿帧 and the back sheet are generated, Then both draw the hands and feet at the character's sizes and both prompts say how long they are", { timeout: 60_000 }, async t => {
  const detail = { foot: 0.55, hand: 0.4 };
  const aimed = { leftFoot: { ...LIFTED.leftFoot, turn: 0, pitch: -20 }, rightFoot: { ...LIFTED.rightFoot, turn: 0, pitch: -50 } };
  const sized = { ...posedBackPlan, character: { ...posedBackPlan.character, ...detail }, frames: posedBackPlan.frames.map(item => item.contact === "air" ? { ...item, pose: { ...item.pose, ...aimed } } : item) };
  const context = await fixture(t, async () => structuredClone({ ...planned, sprite: sized }));
  const job = await spriteJob(context, { sprite: backSettings });
  const backAnchorPrompt = spritePrompt(sized, "anchor", "zh", "back").prompt;
  context.image.answer = call => call.args.prompt === backAnchorPrompt ? backAnchorImage : anchorImage;
  await bothAnchors(context, job.id);
  const length = /手从手腕到指尖约 0\.4 个头长[^\n]*脚从脚跟到脚尖约 0\.55 个头长/;
  const [front, back] = ["front", "back"].map(facing => context.image.calls.find(call => (call.args.spriteFacing ?? "front") === facing).args);
  for (const [facing, call] of [["front", front], ["back", back]]) {
    assert.match(call.prompt, length, `${facing} 定稿帧: the prompt says how long the hands and feet are`);
    assert.deepEqual(await readFile(call.templatePath), await rendered(spriteTemplate({ poses: [STANCE], heads: 3, view: "isometric", facing, back: true, layout: SPRITE_ANCHOR_LAYOUT, detail }).svg), `${facing} 定稿帧: the stance is drawn at those sizes`);
  }
  const template = spriteTemplate({ poses: sized.frames.map(item => item.pose), heads: 3, view: "isometric", facing: "back", detail });
  const image = await drawnSheet(template, 6);
  context.image.answer = () => image;
  const before = context.image.calls.length;
  assert.equal((await generate(context, job.id, { spriteFrame: "sheet", spriteFacing: "back" })).status, 202);
  const done = await context.settled(job.id);
  const sheet = context.image.calls[before].args;
  assert.deepEqual(await readFile(sheet.templatePath), await rendered(template.svg), "the back sheet's template draws them too");
  assert.notDeepEqual(await readFile(sheet.templatePath), await rendered(posesOf(posedBackPlan, "isometric", "back").svg));
  assert.match(sheet.prompt, /手是从手腕伸出的粗短线[^\n]*手从手腕到指尖约 0\.4 个头长/, "the back sheet's prompt says how to read them");
  assert.deepEqual(done.generations.at(-1).spriteCells, cellsOf(template));
});
