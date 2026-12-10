import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { createBridge } from "../bridge/server.ts";
import { decodeImage } from "../bridge/http.ts";
import { spritePrompt } from "../lib/sprite.ts";
import { readSpriteAtlas } from "../lib/sprite-atlas.ts";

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
