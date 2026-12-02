import test from "node:test";
import assert from "node:assert/strict";
import { PROMPT_LANGUAGES, validAspectRatio, admitGenerationRequest, admitAutoGeneration, admitGenerationCount, MAX_GENERATION_COUNT } from "../lib/generation-request.mjs";

const refuses = (admit, value, message) => assert.throws(() => admit(value), error => {
  assert.equal(error.message, message, JSON.stringify(value));
  assert.equal(error.status, 400);
  return true;
});

test("user asks for a generation in either prompt language and gets only its language and size back", () => {
  // Given a request carrying other fields, When it is admitted, Then only language and size requirement come back, as copies.
  assert.deepEqual(PROMPT_LANGUAGES, ["zh", "en"]);
  const aspectRatio = { width: 16, height: 9 }, imageSize = { width: 1536, height: 1024 };
  const ratio = admitGenerationRequest({ language: "zh", aspectRatio, subjectImage: "data:", edit: {} });
  assert.deepEqual(ratio, { language: "zh", aspectRatio });
  assert.notEqual(ratio.aspectRatio, aspectRatio);
  const pixels = admitGenerationRequest({ language: "en", imageSize });
  assert.deepEqual(pixels, { language: "en", imageSize });
  assert.notEqual(pixels.imageSize, imageSize);
  // An automatic pixel size (null) and an oversized pixel intent stay requests for the local service to settle.
  assert.deepEqual(admitGenerationRequest({ language: "zh", imageSize: null }), { language: "zh" });
  assert.deepEqual(admitGenerationRequest({ language: "zh", imageSize: { width: 100000, height: null } }), { language: "zh", imageSize: { width: 100000, height: null } });
  for (const edge of [{ width: 1, height: 20 }, { width: 20, height: 1 }, { width: 10000, height: 1000 }])
    assert.deepEqual(admitGenerationRequest({ language: "zh", aspectRatio: edge }).aspectRatio, edge);
});

test("user's generation request is refused rule by rule in the local service's words", () => {
  // Given a malformed request, When it is admitted, Then the first broken rule names itself with status 400.
  for (const language of [undefined, "other", "ZH", 1]) refuses(admitGenerationRequest, { language }, "无效提示词语言");
  for (const imageSize of [{ width: "1536", height: 1024 }, { width: 1 }, {}, [], "auto", { width: 1, height: 1, extra: 1 }])
    refuses(admitGenerationRequest, { language: "zh", imageSize }, "像素尺寸须为宽高数字或自动");
  for (const aspectRatio of [null, "16:9", [], {}, { width: 16 }, { width: "16", height: 9 }, { width: 0, height: 9 }, { width: 1.5, height: 1 },
    { width: 10001, height: 1000 }, { width: 1, height: 21 }, { width: 21, height: 1 }, { width: 16, height: 9, prompt: "override" }])
    refuses(admitGenerationRequest, { language: "zh", aspectRatio }, "宽高须为 1–10000 的整数，比例须在 1:20 至 20:1 之间");
  for (const imageSize of [{ width: 1536, height: 1024 }, null])
    refuses(admitGenerationRequest, { language: "zh", aspectRatio: { width: 3, height: 2 }, imageSize }, "不能同时填写比例和像素尺寸");
});

test("user's size fields accept exactly the ratios the request rule accepts", () => {
  // Given the UI's ratio check, When it meets the request's edges, Then it agrees with admission.
  for (const ratio of [undefined, { width: 1, height: 20 }, { width: 10000, height: 10000 }]) assert.equal(validAspectRatio(ratio), true);
  for (const ratio of [null, { width: 0, height: 1 }, { width: 21, height: 1 }, { width: 3, height: 2, extra: 1 }, { width: Infinity, height: 9 }]) assert.equal(validAspectRatio(ratio), false);
});

test("user's automatic generation carries only a language and size requirement", () => {
  // Given the generation that follows a reverse, When it is admitted, Then other shapes and fields are refused before the rules run.
  assert.deepEqual(admitAutoGeneration({ language: "en", aspectRatio: { width: 4, height: 5 } }), { language: "en", aspectRatio: { width: 4, height: 5 } });
  for (const generation of [undefined, null, [], true, { language: "zh", subjectImage: "data:" }]) refuses(admitAutoGeneration, generation, "无效自动生图参数");
  refuses(admitAutoGeneration, {}, "无效提示词语言");
  refuses(admitAutoGeneration, { language: "en", aspectRatio: { width: 0, height: 1 } }, "宽高须为 1–10000 的整数，比例须在 1:20 至 20:1 之间");
});

test("user asks for 1 to 8 images in one generation and anything else is refused in one message", () => {
  // Given no count, When admitted, Then one image is meant.
  assert.equal(admitGenerationCount(undefined), 1);
  // Given each whole count up to the limit, Then it comes back unchanged.
  assert.equal(MAX_GENERATION_COUNT, 8);
  for (let count = 1; count <= 8; count++) assert.equal(admitGenerationCount(count), count);
  // Given a count outside 1–8 or not a whole number, Then the same rule refuses it with status 400.
  for (const count of [0, 9, -1, 1.5, "2", null, NaN, Infinity, [2]]) refuses(admitGenerationCount, count, "生图数量须为 1–8 的整数");
  // Given an automatic generation after a reverse, Then a count is not one of its fields: it always makes one image.
  refuses(admitAutoGeneration, { language: "zh", count: 2 }, "无效自动生图参数");
  // Given a batch or generation request, Then the shared request rule never passes a count along.
  assert.deepEqual(admitGenerationRequest({ language: "zh", count: 3 }), { language: "zh" });
});
