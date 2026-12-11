import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spriteSummary } from "../lib/sprite.ts";

// The canvas and the popup only adapt the back facing's rules (docs/plans/sprite-facing.md §3.2, §3.4, §3.8): what the
// summary says and which generations follow a confirmation are decided in lib/sprite.ts.
const source = path => readFile(new URL(path, import.meta.url), "utf8");

test("user: Given sprite settings, When the toolbar summarises them, Then it gives the frame count and says when a back facing is included", () => {
  assert.equal(spriteSummary({ view: "platformer", action: "收伞甩水", frameCount: 6, style: "" }), "6 帧");
  assert.equal(spriteSummary({ view: "top-down", action: "", frameCount: 8, style: "像素风" }), "8 帧");
  assert.equal(spriteSummary({ view: "isometric", action: "跑步", frameCount: 4, style: "", back: true }), "4 帧 · 含背面");
  assert.equal(spriteSummary({ view: "top-down", action: "跑步", frameCount: 5, style: "", back: true }), "5 帧 · 含背面");
  // 横版 has no back facing, so a stale flag is not announced.
  assert.equal(spriteSummary({ view: "platformer", action: "跑步", frameCount: 6, style: "", back: true }), "6 帧");
  // Anything but `true` is not a back facing.
  for (const back of [false, "true", 1, null]) assert.equal(spriteSummary({ view: "isometric", action: "跑步", frameCount: 6, style: "", back }), "6 帧");
});

test("user: Given the sprite canvas and the toolbar, When they show or start anything of the back facing, Then they go through the sprite rules instead of deciding it themselves", async () => {
  const app = await source("../entrypoints/popup/App.tsx");
  assert.match(app, /spriteSummary\(/, "the summary comes from the rule");
  assert.doesNotMatch(app, /frameCount\} 帧/, "and is not built in the component");
  const nodes = await source("../entrypoints/workspace/SpriteNodes.tsx");
  assert.match(nodes, /spriteAfterConfirm\(/, "what follows a confirmation comes from the rule");
  assert.doesNotMatch(nodes, /spriteFrame:\s*"all"/, "the component does not build that request itself");
  assert.match(nodes, /spriteOffersBack\(/, "which views offer a back facing comes from the rule");
  // The synthetic preview refuses what the service refuses, in the service's words.
  const preview = await source("../../agent-tool/sprite-preview.mjs");
  for (const refusal of ["这个精灵没有背面朝向", "请先确认定稿帧", "请先确认背面定稿帧"]) assert.ok(preview.includes(refusal), `the preview refuses with「${refusal}」`);
});
