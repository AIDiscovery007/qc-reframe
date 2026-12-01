import test from "node:test";
import assert from "node:assert/strict";
import { applyTranslation, planTranslation, translatePrompt } from "../bridge/prompt-translation.mjs";

const profile = { styleZh: "赛璐璐平涂", elements: [{ id: "e1", label: "机甲", currentZh: "红色机甲" }, { id: "e2", label: "背景", currentZh: "红色圆形" }] };
const job = (result, extra = {}) => ({ id: "11111111-1111-4111-8111-111111111111", status: "completed",
  result: { title: "t", observations: [], promptZh: "红色机甲站在圆形前\n\n整体情绪", promptEn: "", negativePrompt: "blur", uncertainties: [], ...result }, ...extra });

test("user fills in the English prompt of a Chinese-only recreate, with its edit profile, from one text-only Agent call", async () => {
  // Given a recreate reversed in Chinese only
  const source = job({ editProfile: profile });
  const plan = planTranslation(source, { language: "en" });
  let call;
  const run = async options => { call = options; return { text: JSON.stringify({ prompt: "A red mecha before a circle\n\nOverall mood", style: "flat cel shading",
    elements: [{ id: "e1", current: "red mecha" }, { id: "e2", current: "red circle" }] }) }; };
  // When the user asks for the English prompt
  const translated = await translatePrompt({ run, plan, modelSettings: { agent: "codex", model: "m" }, signal: AbortSignal.timeout(1000) });
  const result = applyTranslation(source, plan, translated);
  // Then the Agent got text only, without tools, images or skill, under a schema that asks for the profile too
  assert.equal(call.probe, true);
  assert.deepEqual(call.input.map(item => item.type), ["text"]);
  assert.ok(call.input[0].text.includes(JSON.stringify(plan.text)));
  assert.deepEqual(call.schema.required, ["prompt", "style", "elements"]);
  assert.equal(call.modelSettings.model, "m");
  // And the same version now holds both languages, the Chinese text untouched
  assert.equal(result.promptEn, "A red mecha before a circle\n\nOverall mood");
  assert.equal(result.promptZh, source.result.promptZh);
  assert.equal(result.negativePrompt, "blur");
  assert.deepEqual(result.editProfile, { ...profile, styleEn: "flat cel shading",
    elements: [{ ...profile.elements[0], currentEn: "red mecha" }, { ...profile.elements[1], currentEn: "red circle" }] });
});

test("user fills in a Chinese prompt without an edit profile from the prompt alone", async () => {
  // Given a style version reversed in English only
  const source = job({ promptZh: "", promptEn: "watercolor portrait" });
  const plan = planTranslation(source, { language: "zh" });
  let call;
  // When the user asks for the Chinese prompt
  const translated = await translatePrompt({ run: async options => { call = options; return { text: '{"prompt":"水彩肖像"}' }; }, plan, modelSettings: {} });
  // Then only the prompt is asked for and filled
  assert.deepEqual(call.schema.required, ["prompt"]);
  assert.deepEqual(applyTranslation(source, plan, translated), { ...source.result, promptZh: "水彩肖像" });
});

test("user's translation is refused when there is nothing to translate or the version is not finished", () => {
  // Given versions that cannot be translated
  assert.throws(() => planTranslation(job({}), { language: "zh" }), { status: 409, message: "此版本已有中文提示词" });
  assert.throws(() => planTranslation(job({ promptEn: "cat" }), { language: "en" }), { status: 409, message: "此版本已有英文提示词" });
  assert.throws(() => planTranslation(job({ promptZh: " " }), { language: "en" }), { status: 409, message: "此版本没有可补译的提示词，请重新逆向" });
  assert.throws(() => planTranslation(job({}, { status: "running" }), { language: "en" }), { status: 409, message: "请先完成提示词逆向" });
  assert.throws(() => planTranslation(job({}), { language: "fr" }), { status: 400, message: "无效提示词语言" });
  assert.throws(() => planTranslation(job({}), { language: "en", extra: 1 }), { status: 400, message: "无效补译参数" });
});

test("user's translation fails without writing when the Agent returns too little, or when the version changed meanwhile", async () => {
  const source = job({ editProfile: profile });
  const plan = planTranslation(source, { language: "en" });
  const answer = value => ({ run: async () => ({ text: JSON.stringify(value) }), plan, modelSettings: {} });
  // When the Agent leaves out the prompt, an element, or renames one, Then nothing is applied
  await assert.rejects(translatePrompt(answer({ prompt: " ", style: "s", elements: [] })), { status: 502, message: "补译未返回提示词，请重试" });
  await assert.rejects(translatePrompt(answer({ prompt: "p", style: "s", elements: [{ id: "e1", current: "a" }] })), { status: 502, message: "补译结果不完整，请重试" });
  await assert.rejects(translatePrompt(answer({ prompt: "p", style: "s", elements: [{ id: "e2", current: "a" }, { id: "e1", current: "b" }] })),
    { status: 502, message: "补译结果不完整，请重试" });
  // When the user edited the prompt in another window while the translation ran, Then the translation is not applied over it
  const translated = { prompt: "p", style: "s", elements: ["a", "b"] };
  const edited = { ...source, result: { ...source.result, promptZh: "改过的提示词" } };
  assert.throws(() => applyTranslation(edited, plan, translated), { status: 409, message: "提示词已在其他窗口更新，请重新补译" });
  assert.throws(() => applyTranslation(undefined, plan, translated), { status: 404 });
});
