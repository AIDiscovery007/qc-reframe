import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { runImageApi } from "../bridge/image-api.ts";
import { generationInput } from "../bridge/generation.ts";
import { SPRITE_IMAGE_ROLES, SPRITE_TEMPLATE_ROLES, spritePrompt } from "../lib/sprite.ts";

// Synthetic channels and images only: no request leaves this process.
const gpt = { provider: "openai", baseUrl: "https://api.example.test/v1", apiKey: "sk-test-key", model: "gpt-image-2" };
// Seedream runs as a gateway task on apikey.fan.
const seedream = { ...gpt, baseUrl: "https://api.apikey.fan/v1", model: "seedream-5-5" };
const gemini = { provider: "gemini", baseUrl: "https://gemini.example.test/v1beta", apiKey: "sk-test-key", model: "gemini-nano-banana-3" };
const transparent = await sharp({ create: { width: 16, height: 16, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
// The photo and the confirmed anchor differ in size, so each attachment can be told apart by its bytes.
const photo = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#808080" } }).png().toBuffer();
const anchor = await sharp({ create: { width: 24, height: 36, channels: 4, background: { r: 192, g: 57, b: 43, alpha: 1 } } }).png().toBuffer();
// A pose template is a third distinct size.
const template = await sharp({ create: { width: 48, height: 32, channels: 3, background: "#ffffff" } }).png().toBuffer();
const frame = (name, contact = "ground") => ({ name, poseZh: `${name} 姿态`, poseEn: `${name} pose`, durationMs: 100, contact });
const plan = {
  title: "撑伞的邮差",
  character: { anchorsZh: ["红色雨伞", "邮差帽"], anchorsEn: ["red umbrella", "mail cap"], palette: ["#c0392b"], proportion: "约 3 头身" },
  style: { zh: "厚涂 Q 版", en: "chunky painted chibi" },
  anchorPrompt: { zh: "邮差中立站姿全身", en: "the mail carrier in a neutral full-body stance" },
  frames: [frame("ready"), frame("shake"), frame("spin", "air"), frame("settle")],
  negativePrompt: "地面, 投影", uncertainties: [],
};

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** A fake gateway answering each request from `routes` in order, recording what it was asked. */
function gateway(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), body: init.body });
    const route = routes.shift();
    if (!route) throw new Error(`unexpected request ${url}`);
    return route();
  };
  return { calls, fetchImpl };
}
const answer = () => json({ data: [{ b64_json: transparent.toString("base64") }] });
const noWait = async () => {};
const bytesOf = async blob => Buffer.from(await blob.arrayBuffer());

async function files(t) {
  const dir = await mkdtemp(join(tmpdir(), "reframe-sprite-channels-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = { photo: join(dir, "photo.png"), anchor: join(dir, "anchor.png"), template: join(dir, "template.png") };
  await writeFile(paths.template, template);
  await writeFile(paths.photo, photo);
  await writeFile(paths.anchor, anchor);
  return paths;
}

test("user: Given a sprite frame on an OpenAI-compatible channel, When it is generated, Then it asks for a transparent PNG with the anchor first and the photo second", async t => {
  const paths = await files(t);
  const { calls, fetchImpl } = gateway([answer]);
  await runImageApi({ settings: gpt, mode: "sprite", imagePath: paths.photo, anchorPath: paths.anchor, prompt: "第 2 帧", fetchImpl, wait: noWait });
  assert.equal(calls[0].url, `${gpt.baseUrl}/images/edits`);
  const form = calls[0].body;
  // The channel returns native alpha only when asked: both fields travel with the edit.
  assert.equal(form.get("background"), "transparent");
  assert.equal(form.get("output_format"), "png");
  // The confirmed anchor is image 1 and the user's photo image 2, and the prompt says which is which.
  const attached = form.getAll("image[]");
  assert.equal(attached.length, 2);
  assert.deepEqual(await bytesOf(attached[0]), anchor);
  assert.deepEqual(await bytesOf(attached[1]), photo);
  assert.match(form.get("prompt"), /图 1[^\n]*定稿帧/);
  assert.match(form.get("prompt"), /图 2[^\n]*照片/);
});

test("user: Given a sprite anchor, When it is generated on an OpenAI-compatible channel or a Seedream task, Then the photo alone goes with the transparent request", async t => {
  const paths = await files(t);
  const { calls, fetchImpl } = gateway([answer]);
  await runImageApi({ settings: gpt, mode: "sprite", imagePath: paths.photo, prompt: "中立站姿全身", fetchImpl, wait: noWait });
  const form = calls[0].body;
  assert.equal(form.get("background"), "transparent");
  assert.equal(form.get("output_format"), "png");
  const attached = form.getAll("image[]");
  assert.equal(attached.length, 1);
  assert.deepEqual(await bytesOf(attached[0]), photo);
  assert.match(form.get("prompt"), /图 1[^\n]*照片/);
  assert.doesNotMatch(form.get("prompt"), /定稿帧/);
  // A Seedream gateway task carries the same two fields in its submitted form.
  const task = gateway([() => json({ task_id: "imgtask_sprite" }, 202), () => json({ status: "completed", result: { data: [{ b64_json: transparent.toString("base64") }] } })]);
  await runImageApi({ settings: seedream, mode: "sprite", imagePath: paths.photo, prompt: "中立站姿全身", fetchImpl: task.fetchImpl, wait: noWait });
  assert.equal(task.calls[0].url, `${seedream.baseUrl}/images/edits/async`);
  assert.equal(task.calls[0].body.get("background"), "transparent");
  assert.equal(task.calls[0].body.get("output_format"), "png");
});

test("user: Given a sprite frame on Gemini, When it is generated, Then no transparency field is sent and the images keep their order", async t => {
  // Some Gemini gateways reject an output mime type, so transparency rides on the prompt alone.
  const paths = await files(t);
  const { calls, fetchImpl } = gateway([() => json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: transparent.toString("base64") } }] } }] })]);
  await runImageApi({ settings: gemini, mode: "sprite", imagePath: paths.photo, anchorPath: paths.anchor, prompt: "第 2 帧", fetchImpl, wait: noWait });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(Object.keys(body).sort(), ["contents", "generationConfig"]);
  assert.deepEqual(body.generationConfig, { responseModalities: ["TEXT", "IMAGE"] });
  const parts = body.contents[0].parts;
  assert.match(parts[0].text, /图 1[^\n]*定稿帧/);
  assert.deepEqual(parts.slice(1).map(part => Buffer.from(part.inlineData.data, "base64")), [anchor, photo]);
});

test("user's other paths keep their requests unchanged", async t => {
  // Given 完整复刻 with and without its photo, When it is generated, Then no transparency field is added.
  const paths = await files(t);
  const edit = gateway([answer]);
  await runImageApi({ settings: gpt, mode: "recreate", imagePath: paths.photo, prompt: "一只猫", fetchImpl: edit.fetchImpl, wait: noWait });
  assert.equal(edit.calls[0].body.get("background"), null);
  assert.equal(edit.calls[0].body.get("output_format"), null);
  const text = gateway([answer]);
  await runImageApi({ settings: gpt, mode: "recreate", prompt: "一只猫", fetchImpl: text.fetchImpl, wait: noWait });
  const body = JSON.parse(text.calls[0].body);
  assert.equal(body.background, undefined);
  assert.equal(body.output_format, undefined);
});

test("user gets an explicit failure, before any request, when a sprite generation lacks its photo or carries the wrong images", async t => {
  const paths = await files(t);
  const { calls, fetchImpl } = gateway([]);
  await assert.rejects(runImageApi({ settings: gpt, mode: "sprite", anchorPath: paths.anchor, prompt: "第 2 帧", fetchImpl, wait: noWait }), /互动精灵缺少照片/);
  await assert.rejects(runImageApi({ settings: gpt, mode: "sprite", imagePath: paths.photo, subjectImagePath: paths.anchor, prompt: "第 2 帧", fetchImpl, wait: noWait }), /互动精灵不接受主体图/);
  await assert.rejects(runImageApi({ settings: gpt, mode: "recreate", imagePath: paths.photo, anchorPath: paths.anchor, prompt: "一只猫", fetchImpl, wait: noWait }), /定稿帧/);
  assert.equal(calls.length, 0);
});

test("user: Given a sprite generation on Codex, When its input is built, Then Codex is told to draw a transparent background and sees the anchor before the photo", () => {
  const input = generationInput({ mode: "sprite", imagePath: "/photos/postman.png", anchorPath: "/frames/anchor.png", prompt: "第 2 帧", negativePrompt: "" });
  // Codex fills the image tool's arguments itself, so the transparent flag can only be asked for in words.
  assert.deepEqual(input.filter(item => item.type === "localImage").map(item => item.path), ["/frames/anchor.png", "/photos/postman.png"]);
  const text = input.filter(item => item.type === "text").map(item => item.text).join("\n");
  assert.match(text, /transparent_background[^\n]*true/);
  assert.match(text, /图 1[^。]*定稿帧/);
  assert.match(text, /图 2[^。]*照片/);
  assert.doesNotMatch(text, /唯一随附图片/);
  // The anchor itself is drawn from the photo alone.
  const first = generationInput({ mode: "sprite", imagePath: "/photos/postman.png", prompt: "中立站姿全身", negativePrompt: "" });
  assert.deepEqual(first.filter(item => item.type === "localImage").map(item => item.path), ["/photos/postman.png"]);
  assert.match(first.map(item => item.text ?? "").join("\n"), /transparent_background[^\n]*true/);
  // Other paths are not asked for transparency, and a sprite without its photo fails.
  const other = generationInput({ mode: "recreate", imagePath: "/photos/postman.png", prompt: "一只猫", negativePrompt: "" });
  assert.doesNotMatch(other.map(item => item.text ?? "").join("\n"), /transparent_background/);
  assert.throws(() => generationInput({ mode: "sprite", prompt: "中立站姿全身", negativePrompt: "" }), /互动精灵缺少照片/);
});

test("user: Given a sprite plan, When the anchor and each frame are prompted, Then every prompt carries the character, the style and a transparent background", () => {
  // The anchor is the neutral full body from the plan.
  const first = spritePrompt(plan, "anchor", "zh");
  for (const part of [plan.anchorPrompt.zh, plan.style.zh, ...plan.character.anchorsZh]) assert.ok(first.prompt.includes(part), `anchor prompt has ${part}`);
  assert.match(first.prompt, /透明背景/);
  assert.equal(first.negativePrompt, plan.negativePrompt);
  const english = spritePrompt(plan, "anchor", "en");
  for (const part of [plan.anchorPrompt.en, plan.style.en, ...plan.character.anchorsEn]) assert.ok(english.prompt.includes(part), `anchor prompt has ${part}`);
  assert.match(english.prompt, /transparent background/i);
  // A frame is its own pose, in place, without the neutral stance or another frame's pose.
  const second = spritePrompt(plan, 1, "zh");
  for (const part of [plan.frames[1].poseZh, plan.style.zh, ...plan.character.anchorsZh]) assert.ok(second.prompt.includes(part), `frame prompt has ${part}`);
  assert.match(second.prompt, /透明背景/);
  assert.match(second.prompt, /原地/);
  assert.ok(!second.prompt.includes(plan.anchorPrompt.zh) && !second.prompt.includes(plan.frames[2].poseZh), "only this frame's pose");
  const secondEnglish = spritePrompt(plan, 1, "en");
  assert.ok(secondEnglish.prompt.includes(plan.frames[1].poseEn));
  assert.match(secondEnglish.prompt, /in place/i);
  assert.match(secondEnglish.prompt, /transparent background/i);
  // A frame outside the plan has no prompt.
  for (const index of [4, -1, 1.5]) assert.throws(() => spritePrompt(plan, index, "zh"), /精灵帧序号无效/);
});

// A back facing (docs/plans/sprite-facing.md §3.4) keeps the attachment shape, one anchor then the photo, and only changes
// what the prompt says image 1 is: the confirmed front anchor for the back anchor, the confirmed back anchor for a back frame.
const backCases = [["anchor", SPRITE_IMAGE_ROLES.backAnchor], [1, SPRITE_IMAGE_ROLES.backFrame]];

test("user: Given a back anchor or back frame on an image API channel, When it is generated, Then the anchor it is drawn from goes first, the photo second, and the prompt says which anchor image 1 is", async t => {
  const paths = await files(t);
  for (const [spriteFrame, role] of backCases) {
    const { calls, fetchImpl } = gateway([answer]);
    await runImageApi({ settings: gpt, mode: "sprite", imagePath: paths.photo, anchorPath: paths.anchor, spriteFrame, spriteFacing: "back", prompt: "背面", fetchImpl, wait: noWait });
    const form = calls[0].body;
    assert.equal(form.get("background"), "transparent");
    assert.equal(form.get("output_format"), "png");
    const attached = form.getAll("image[]");
    assert.equal(attached.length, 2);
    assert.deepEqual(await bytesOf(attached[0]), anchor);
    assert.deepEqual(await bytesOf(attached[1]), photo);
    assert.ok(form.get("prompt").includes(role), `${spriteFrame}: the prompt carries the back role`);
    for (const other of Object.values(SPRITE_IMAGE_ROLES).filter(text => text !== role)) assert.ok(!form.get("prompt").includes(other), `${spriteFrame}: and no other role`);
    // Gemini carries the same role and order.
    const second = gateway([() => json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: transparent.toString("base64") } }] } }] })]);
    await runImageApi({ settings: gemini, mode: "sprite", imagePath: paths.photo, anchorPath: paths.anchor, spriteFrame, spriteFacing: "back", prompt: "背面", fetchImpl: second.fetchImpl, wait: noWait });
    const parts = JSON.parse(second.calls[0].body).contents[0].parts;
    assert.ok(parts[0].text.includes(role));
    assert.deepEqual(parts.slice(1).map(part => Buffer.from(part.inlineData.data, "base64")), [anchor, photo]);
  }
  // The front keeps its two roles, whether or not the request names its frame.
  for (const extra of [{}, { spriteFrame: 1 }]) {
    const { calls, fetchImpl } = gateway([answer]);
    await runImageApi({ settings: gpt, mode: "sprite", imagePath: paths.photo, anchorPath: paths.anchor, ...extra, prompt: "第 2 帧", fetchImpl, wait: noWait });
    assert.ok(calls[0].body.get("prompt").includes(SPRITE_IMAGE_ROLES.frame));
  }
});

test("user: Given a back anchor or back frame on Codex, When its input is built, Then Codex sees the anchor before the photo and is told which anchor it is", () => {
  for (const [spriteFrame, role] of backCases) {
    const input = generationInput({ mode: "sprite", imagePath: "/photos/postman.png", anchorPath: "/frames/anchor.png", spriteFrame, spriteFacing: "back", prompt: "背面", negativePrompt: "" });
    assert.deepEqual(input.filter(item => item.type === "localImage").map(item => item.path), ["/frames/anchor.png", "/photos/postman.png"]);
    const text = input.filter(item => item.type === "text").map(item => item.text).join("\n");
    assert.ok(text.includes(role), `${spriteFrame}: the input carries the back role`);
    for (const other of Object.values(SPRITE_IMAGE_ROLES).filter(item => item !== role)) assert.ok(!text.includes(other), `${spriteFrame}: and no other role`);
    assert.match(text, /transparent_background[^\n]*true/);
  }
});

test("user gets an explicit failure, before any request, when a back image lacks the anchor it is drawn from or is not a sprite's", async t => {
  const paths = await files(t);
  const { calls, fetchImpl } = gateway([]);
  // The back is always drawn from an anchor: the front one for the back anchor, the back one for a frame.
  for (const spriteFrame of ["anchor", 1]) {
    await assert.rejects(runImageApi({ settings: gpt, mode: "sprite", imagePath: paths.photo, spriteFrame, spriteFacing: "back", prompt: "背面", fetchImpl, wait: noWait }), /背面[^\n]*缺少定稿帧/);
    assert.throws(() => generationInput({ mode: "sprite", imagePath: "/photos/postman.png", spriteFrame, spriteFacing: "back", prompt: "背面", negativePrompt: "" }), /背面[^\n]*缺少定稿帧/);
  }
  // Which of the two back roles applies is the frame's to say; a back image that names no frame is refused, not guessed.
  await assert.rejects(runImageApi({ settings: gpt, mode: "sprite", imagePath: paths.photo, anchorPath: paths.anchor, spriteFacing: "back", prompt: "背面", fetchImpl, wait: noWait }), /精灵帧序号无效/);
  // Another path has no facing.
  await assert.rejects(runImageApi({ settings: gpt, mode: "recreate", imagePath: paths.photo, spriteFacing: "back", prompt: "一只猫", fetchImpl, wait: noWait }), /互动精灵/);
  assert.throws(() => generationInput({ mode: "recreate", imagePath: "/photos/postman.png", spriteFacing: "back", prompt: "一只猫", negativePrompt: "" }), /互动精灵/);
  assert.equal(calls.length, 0);
});

// A posed plan (docs/plans/sprite-pose-sheet.md §6): the 定稿帧 is drawn over a stance template and the frames as one
// sheet over a pose template. `request` is what the service sends; `images` the files the channel must attach, in order.
const geminiAnswer = () => json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: transparent.toString("base64") } }] } }] });
const templated = paths => [
  { name: "anchor", request: { spriteFrame: "anchor", templatePath: paths.template, aspectRatio: { width: 3, height: 4 } }, images: [photo, template], role: SPRITE_TEMPLATE_ROLES.anchor, size: "1024x1536", ratio: { aspectRatio: "3:4" } },
  { name: "back anchor", request: { spriteFrame: "anchor", spriteFacing: "back", anchorPath: paths.anchor, templatePath: paths.template, aspectRatio: { width: 3, height: 4 } },
    images: [anchor, template, photo], role: SPRITE_TEMPLATE_ROLES.backAnchor, size: "1024x1536", ratio: { aspectRatio: "3:4" } },
  { name: "sheet", request: { spriteFrame: "sheet", anchorPath: paths.anchor, templatePath: paths.template, aspectRatio: { width: 3, height: 2 } }, images: [anchor, template], role: SPRITE_TEMPLATE_ROLES.sheet, size: "1536x1024",
    ratio: { aspectRatio: "3:2", imageSize: "1K" } },
  { name: "square sheet", request: { spriteFrame: "sheet", anchorPath: paths.anchor, templatePath: paths.template, aspectRatio: { width: 1, height: 1 } }, images: [anchor, template], role: SPRITE_TEMPLATE_ROLES.sheet, size: "1024x1024",
    ratio: { aspectRatio: "1:1", imageSize: "1K" } },
  { name: "back sheet", request: { spriteFrame: "sheet", spriteFacing: "back", anchorPath: paths.anchor, templatePath: paths.template, aspectRatio: { width: 3, height: 2 } }, images: [anchor, template], role: SPRITE_TEMPLATE_ROLES.backSheet,
    size: "1536x1024", ratio: { aspectRatio: "3:2", imageSize: "1K" } },
];

test("user: Given a posed sprite's 定稿帧 or sheet on an image API channel, When it is generated, Then the images go in the template's order at the template's ratio, and the prompt says what each image is", async t => {
  const paths = await files(t);
  for (const { name, request, images, role, size, ratio } of templated(paths)) {
    // OpenAI-compatible: the size nearest the template's ratio, still a transparent PNG.
    const { calls, fetchImpl } = gateway([answer]);
    await runImageApi({ settings: gpt, mode: "sprite", imagePath: paths.photo, ...request, prompt: "整表", fetchImpl, wait: noWait });
    const form = calls[0].body;
    assert.equal(form.get("size"), size, name);
    assert.equal(form.get("background"), "transparent", name);
    assert.deepEqual(await Promise.all(form.getAll("image[]").map(bytesOf)), images, `${name}: image order`);
    assert.ok(form.get("prompt").includes(role), `${name}: the prompt carries its role`);
    for (const other of [...Object.values(SPRITE_IMAGE_ROLES), ...Object.values(SPRITE_TEMPLATE_ROLES)].filter(text => text !== role)) assert.ok(!form.get("prompt").includes(other), `${name}: and no other role`);
    // Gemini: the ratio by name; a sheet is packed down to a 192 px figure, so 1K is enough and it is asked for by name.
    const second = gateway([geminiAnswer]);
    await runImageApi({ settings: gemini, mode: "sprite", imagePath: paths.photo, ...request, prompt: "整表", fetchImpl: second.fetchImpl, wait: noWait });
    const body = JSON.parse(second.calls[0].body);
    assert.deepEqual(body.generationConfig, { responseModalities: ["TEXT", "IMAGE"], imageConfig: ratio }, name);
    assert.ok(body.contents[0].parts[0].text.includes(role), name);
    assert.deepEqual(body.contents[0].parts.slice(1).map(part => Buffer.from(part.inlineData.data, "base64")), images, `${name}: Gemini image order`);
  }
});

test("user: Given a posed sprite's 定稿帧 or sheet on Codex, When its input is built, Then Codex sees the images in the template's order and is told the canvas to draw on", () => {
  const paths = { photo: "/photos/postman.png", anchor: "/frames/anchor.png", template: "/templates/pose.png" };
  const files = { [photo]: paths.photo, [anchor]: paths.anchor, [template]: paths.template };
  for (const { name, request, images, role } of templated(paths)) {
    const templateSize = request.spriteFrame === "sheet" ? { width: 1536, height: 1024 } : { width: 768, height: 1024 };
    const input = generationInput({ mode: "sprite", imagePath: paths.photo, ...request, templateSize, prompt: "整表", negativePrompt: "" });
    assert.deepEqual(input.filter(item => item.type === "localImage").map(item => item.path), images.map(image => files[image]), `${name}: image order`);
    const text = input.filter(item => item.type === "text").map(item => item.text).join("\n");
    assert.ok(text.includes(role), `${name}: the input carries its role`);
    assert.match(text, /按原顺序把全部输入图传给内置 image_gen 工具/, name);
    assert.ok(text.includes(`${templateSize.width}×${templateSize.height}`), `${name}: the canvas size is asked for in words`);
    assert.match(text, /transparent_background[^\n]*true/, name);
  }
  // A sprite drawn without a template is told no canvas size.
  const plain = generationInput({ mode: "sprite", imagePath: paths.photo, anchorPath: paths.anchor, prompt: "第 2 帧", negativePrompt: "" });
  assert.doesNotMatch(plain.map(item => item.text ?? "").join("\n"), /×/);
});

test("user gets an explicit failure, before any request, when a templated sprite image lacks what it is drawn from or names a single frame", async t => {
  const paths = await files(t);
  const { calls, fetchImpl } = gateway([]);
  const run = request => runImageApi({ settings: gpt, mode: "sprite", imagePath: paths.photo, ...request, prompt: "整表", fetchImpl, wait: noWait });
  const input = request => () => generationInput({ mode: "sprite", imagePath: paths.photo, ...request, prompt: "整表", negativePrompt: "" });
  for (const [request, problem] of [
    [{ spriteFrame: "sheet", anchorPath: paths.anchor }, /互动精灵整表缺少姿态模板/],
    [{ spriteFrame: "sheet", templatePath: paths.template }, /互动精灵整表缺少定稿帧/],
    [{ spriteFrame: 2, anchorPath: paths.anchor, templatePath: paths.template }, /整表生成的精灵没有单帧，请重画整表/],
    [{ templatePath: paths.template }, /精灵帧序号无效/],
    [{ spriteFrame: "anchor", anchorPath: paths.anchor, templatePath: paths.template }, /正面定稿帧不依据别的定稿帧/],
  ]) {
    await assert.rejects(run(request), problem);
    assert.throws(input(request), problem);
  }
  // Another path has no template.
  await assert.rejects(runImageApi({ settings: gpt, mode: "recreate", imagePath: paths.photo, templatePath: paths.template, prompt: "一只猫", fetchImpl, wait: noWait }), /只有互动精灵的生成带姿态模板/);
  assert.equal(calls.length, 0);
});
