import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spriteProgress, spriteRetry, spriteSheetCrop } from "../lib/sprite.ts";
import { STANCE } from "../lib/sprite-rig.ts";

// The canvas of a posed 互动精灵 (docs/plans/sprite-pose-sheet.md §8): the frames are one sheet, so each tile is the sheet's
// cell of that frame, and the one thing to redraw is the sheet. Where a frame lies and what a redraw sends are rules of
// lib/sprite.ts; the component and the synthetic preview only adapt them.
const source = path => readFile(new URL(path, import.meta.url), "utf8");
const frame = name => ({ name, poseZh: `${name}姿态`, poseEn: `${name} pose`, durationMs: 120, contact: "ground", pose: structuredClone(STANCE) });
const plan = { title: "雨天小猫", character: { heads: 3 }, frames: ["预备", "收伞", "甩水", "落地", "站定"].map(frame) };
const generation = (id, spriteFrame, status = "completed", extra = {}) => ({ id, spriteFrame, status, createdAt: `2026-12-11T00:00:${id.padStart(2, "0")}Z`, ...extra });
const job = generations => ({ id: "job", mode: "sprite", status: "completed", result: { sprite: plan }, spriteAnchor: "1", generations: [generation("1", "anchor"), ...generations] });

test("user: Given a finished sheet and its cells, When the canvas shows frame N, Then it shows the Nth cell in reading order and nothing of its neighbours", () => {
  // Five frames on three columns by two rows: the fifth frame is the middle cell of the second row.
  const cells = { columns: 3, rows: 2 };
  assert.deepEqual(spriteSheetCrop(cells, 0), { top: 0, right: 2 / 3, bottom: 1 / 2, left: 0 });
  assert.deepEqual(spriteSheetCrop(cells, 2), { top: 0, right: 0, bottom: 1 / 2, left: 2 / 3 });
  assert.deepEqual(spriteSheetCrop(cells, 4), { top: 1 / 2, right: 1 / 3, bottom: 0, left: 1 / 3 });
  // Every cell is one column wide and one row tall, and no two frames share a cell.
  const crops = Array.from({ length: 6 }, (_, index) => spriteSheetCrop(cells, index));
  for (const crop of crops) {
    assert.ok(Math.abs(1 - crop.left - crop.right - 1 / 3) < 1e-9 && Math.abs(1 - crop.top - crop.bottom - 1 / 2) < 1e-9);
  }
  assert.equal(new Set(crops.map(crop => `${crop.left}:${crop.top}`)).size, 6);
  // A one-cell sheet is shown whole.
  assert.deepEqual(spriteSheetCrop({ columns: 1, rows: 1 }, 0), { top: 0, right: 0, bottom: 0, left: 0 });
  // Failure path: a frame the sheet has no cell for, or cells that are no grid, show nothing rather than another frame.
  for (const index of [6, -1, 1.5, Number.NaN]) assert.equal(spriteSheetCrop(cells, index), undefined, String(index));
  for (const broken of [{ columns: 0, rows: 2 }, { columns: 3 }, { columns: 2.5, rows: 2 }, undefined]) assert.equal(spriteSheetCrop(broken, 0), undefined);
});

test("user: Given a posed sprite's sheet in each state, When they redraw it, Then the whole sheet is asked for again, or the unsaved image saved, never a single frame", () => {
  // A finished sheet they do not like: every frame shows it, and a redraw asks for the sheet.
  const done = spriteProgress(job([generation("2", "sheet")]));
  assert.deepEqual(done.frames.map(item => item.completedId), Array(5).fill("2"));
  assert.deepEqual(spriteRetry("job", "sheet", {}, "zh"), { type: "alchemy:generate", id: "job", spriteFrame: "sheet", language: "zh" });
  // A redraw that failed keeps the finished sheet in view and carries the failure for the strip to show.
  const failed = spriteProgress(job([generation("2", "sheet"), generation("3", "sheet", "failed", { error: "第 3 帧没有画出来，可重画" })]));
  assert.deepEqual(failed.sheet, { status: "failed", generationId: "3", completedId: "2", error: "第 3 帧没有画出来，可重画" });
  assert.deepEqual(failed.frames.map(item => [item.status, item.completedId]), Array(5).fill(["failed", "2"]));
  assert.deepEqual(spriteRetry("job", "sheet", failed.sheet, "en"), { type: "alchemy:generate", id: "job", spriteFrame: "sheet", language: "en" });
  // The back's sheet is redrawn as the back's.
  assert.deepEqual(spriteRetry("job", "sheet", {}, "zh", "back"), { type: "alchemy:generate", id: "job", spriteFrame: "sheet", spriteFacing: "back", language: "zh" });
  // A sheet that was drawn but not saved is saved, not drawn again.
  const unsaved = spriteProgress(job([generation("2", "sheet", "failed", { error: "图片已生成但保存失败，请检查数据目录后重试保存", resultSavePending: true })]));
  assert.deepEqual(spriteRetry("job", "sheet", unsaved.sheet, "zh"), { type: "alchemy:save-generation", jobId: "job", generationId: "2" });
});

test("user: Given the sprite canvas and its synthetic preview, When a posed sprite is shown or redrawn, Then both go through the sprite rules and refuse in the service's words", async () => {
  const nodes = await source("../entrypoints/workspace/SpriteNodes.tsx");
  assert.match(nodes, /spriteSheetCrop\(/, "where a frame lies in the sheet comes from the rule");
  assert.doesNotMatch(nodes, /%\s*cells\.columns|Math\.floor\([^)]*columns/, "and is not worked out in the component");
  assert.match(nodes, /retry\(facing, "sheet"/, "the redraw is the sheet's");
  const preview = await source("../../agent-tool/sprite-preview.mjs");
  for (const refusal of ["整表生成的精灵没有单帧，请重画整表", "这个精灵逐帧生成，没有整表", "整表正在生成"]) assert.ok(preview.includes(refusal), `the preview refuses with「${refusal}」`);
});
