import test from "node:test";
import assert from "node:assert/strict";
import { expectedRatio, gridLayout as layout } from "../lib/generation-grid.ts";
import { generationGroups, groupMembers, groupProgress } from "../lib/generation-groups.mjs";

const gridLayout = options => { const { columns, rows } = layout(options); return { columns, rows }; };

test("user's grid gives each image the most room its canvas allows and changes with the canvas", () => {
  // Given one image, Then it fills the canvas.
  assert.deepEqual(gridLayout({ count: 1, width: 600, height: 400 }), { columns: 1, rows: 1 });
  // Given 4 or 3 square images in a square canvas, Then they sit 2 × 2.
  assert.deepEqual(gridLayout({ count: 4, width: 600, height: 600 }), { columns: 2, rows: 2 });
  assert.deepEqual(gridLayout({ count: 3, width: 600, height: 600 }), { columns: 2, rows: 2 });
  // Given 4 portrait images in a wide, low canvas, Then they sit in one row.
  assert.deepEqual(gridLayout({ count: 4, width: 1000, height: 400, ratio: 2 / 3 }), { columns: 4, rows: 1 });
  // When the same 8 wide images go from a wide canvas to a tall narrow one, Then the grid turns from rows to a column.
  assert.deepEqual(gridLayout({ count: 8, width: 1200, height: 500, ratio: 16 / 9 }), { columns: 4, rows: 2 });
  assert.deepEqual(gridLayout({ count: 8, width: 360, height: 900, ratio: 16 / 9 }), { columns: 1, rows: 8 });
  // Then each cell holds one image of the expected ratio.
  assert.deepEqual(layout({ count: 4, width: 1000, height: 400, ratio: 2 / 3 }), { columns: 4, rows: 1, cellWidth: 244, cellHeight: 366 });
  // Given a canvas not measured yet, Then the grid is as square as the count allows, with no cell size yet.
  assert.deepEqual(layout({ count: 5, width: 0, height: 0 }), { columns: 3, rows: 2, cellWidth: 0, cellHeight: 0 });
});

test("user's grid expects the requested ratio, else the first returned image, else square", () => {
  assert.equal(expectedRatio({ aspectRatio: { width: 16, height: 9 } }, { width: 1, height: 1 }), 16 / 9);
  assert.equal(expectedRatio({ referenceAspectRatio: { width: 3, height: 4 } }), 3 / 4);
  assert.equal(expectedRatio({ imageSize: { width: 1536, height: 1024 } }), 1.5);
  // An automatic pixel side is no ratio.
  assert.equal(expectedRatio({ imageSize: { width: 1536, height: null } }, { width: 2, height: 3 }), 2 / 3);
  assert.equal(expectedRatio({}), 1);
  assert.equal(expectedRatio(undefined), 1);
});

test("user's generations group by the submission they came from, and old records stand alone", () => {
  const group = id => index => ({ id: `${id}${index}`, status: "running", group: { id, size: 3, index } });
  const generations = [{ id: "old", status: "completed" }, group("g")(2), group("g")(0), { id: "single", status: "failed" }, group("g")(1)];
  assert.deepEqual(generationGroups(generations).map(item => [item.id, item.size, item.items.map(value => value.id)]),
    [["old", 1, ["old"]], ["g", 3, ["g0", "g1", "g2"]], ["single", 1, ["single"]]]);
  assert.deepEqual(groupMembers(generations, generations[1]).map(item => item.id), ["g0", "g1", "g2"]);
  assert.deepEqual(groupMembers(generations, generations[0]).map(item => item.id), ["old"]);
});

test("user's group ends as one result: made, partly failed, not made, or cancelled", () => {
  const of = (...statuses) => groupProgress(statuses.map(status => ({ status })));
  assert.equal(of("completed", "running").status, "running");
  assert.deepEqual(of("completed", "completed", "completed"), { status: "completed", size: 3, running: 0, completed: 3, failed: 0 });
  assert.deepEqual(of("completed", "failed", "cancelled"), { status: "completed", size: 3, running: 0, completed: 1, failed: 1 });
  assert.equal(of("failed", "cancelled").status, "failed");
  assert.equal(of("cancelled", "cancelled").status, "cancelled");
});
