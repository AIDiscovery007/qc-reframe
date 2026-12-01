import test from "node:test";
import assert from "node:assert/strict";
import { partialPrompt } from "../bridge/partial-prompt.mjs";

test("user sees the prompt as the Agent writes it, decoded, and nothing before it starts", () => {
  // Given an Agent answer streamed as raw JSON in schema order
  const head = '{"title":"暖纸底","observations":["图中写着 \\"promptZh\\": \\"不是提示词\\""],';
  // When the answer has not reached the prompt yet, even though an observation quotes the key, Then there is nothing to show
  assert.equal(partialPrompt(head, "promptZh"), undefined);
  assert.equal(partialPrompt(`${head}"promptZh"`, "promptZh"), undefined);
  // When the prompt has just opened, Then it is empty rather than missing
  assert.equal(partialPrompt(`${head}"promptZh": "`, "promptZh"), "");
  // When it is half written, Then its escapes are decoded
  assert.equal(partialPrompt(`${head}"promptZh":"红色\\u673a甲\\n站在\\"圆\\"前`, "promptZh"), "红色机甲\n站在\"圆\"前");
  // When a chunk ends inside an escape, Then the unfinished escape is left out until the rest arrives
  assert.equal(partialPrompt(`${head}"promptZh":"红色\\`, "promptZh"), "红色");
  assert.equal(partialPrompt(`${head}"promptZh":"红色\\u67`, "promptZh"), "红色");
  // When the prompt is finished and later fields follow, Then only the prompt is shown
  assert.equal(partialPrompt(`${head}"promptZh":"红色机甲","negativePrompt":"模糊"`, "promptZh"), "红色机甲");
  // And an English reverse shows its own field
  assert.equal(partialPrompt('{"title":"t","observations":[],"promptEn":"A red mecha', "promptEn"), "A red mecha");
  assert.equal(partialPrompt('{"title":"t","observations":[],"promptEn":"A red mecha', "promptZh"), undefined);
});
