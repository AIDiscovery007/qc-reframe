import test from "node:test";
import assert from "node:assert/strict";
import { expectedRatio } from "../lib/generation-grid.ts";
import { generationGroups, groupMembers, groupProgress } from "../lib/generation-groups.ts";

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
