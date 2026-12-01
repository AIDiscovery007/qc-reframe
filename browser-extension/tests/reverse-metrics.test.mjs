import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendReverseMetrics, createReverseMetrics, NO_METRICS, timedTool, toolDetail } from "../bridge/reverse-metrics.mjs";

test("maintainer reads one reverse as marks, timed tool calls and model calls relative to acceptance", async () => {
  // Given a fake clock, When an adapter reports a reverse, Then each mark keeps its first time and each tool call its own span.
  let clock = 1000;
  const metrics = createReverseMetrics({ mode: "recreate" }, { now: () => clock });
  clock = 1010; metrics.mark("started"); clock = 1020; metrics.mark("started");
  const tool = timedTool({ spec: { name: "alchemy_inspect_image" }, call: async () => { clock = 1500; return { success: true }; } }, metrics);
  clock = 1100; await tool.call({ image: 2, bbox: { x: 3, y: 4, width: 5, height: 6 }, scale: 2 });
  const failing = timedTool({ spec: { name: "alchemy_read_reference" }, call: async () => { clock = 1700; throw new Error("missing"); } }, metrics);
  clock = 1600; await assert.rejects(failing.call({ path: "references/workflow.md" }), /missing/);
  clock = 2000; metrics.call({ input: 100, cached: 80, output: 20 }); metrics.usage({ input: 100 });
  const record = metrics.record("completed");
  assert.equal(record.mode, "recreate"); assert.equal(record.status, "completed"); assert.equal(record.totalMs, 1000);
  assert.deepEqual(record.marks, { started: 10 });
  assert.deepEqual(record.tools, [
    { name: "alchemy_inspect_image", start: 100, end: 500, image: 2, regions: 1 },
    { name: "alchemy_read_reference", start: 600, end: 700, ok: false, path: "references/workflow.md" },
  ]);
  assert.deepEqual(record.calls, [{ at: 1000, input: 100, cached: 80, output: 20 }]);
  assert.deepEqual(record.usage, { input: 100 });
});

test("maintainer's record holds region counts, not coordinates or image data", () => {
  assert.deepEqual(toolDetail("alchemy_inspect_image", { image: 1 }), { image: 1, regions: 0, whole: true });
  assert.deepEqual(toolDetail("alchemy_inspect_image", { image: 1, regions: [{ bbox: {} }, { bbox: {}, sample: true }] }), { image: 1, regions: 2, sample: true });
  assert.deepEqual(toolDetail("alchemy_inspect_image", "image 1"), {});
  assert.equal(timedTool.length, 2);
  const tool = { spec: { name: "x" }, call: async () => ({}) };
  assert.equal(timedTool(tool, NO_METRICS), tool, "no collector leaves the tool untouched");
});

test("maintainer's metrics file rolls over instead of growing without bound", async t => {
  const dir = await mkdtemp(join(tmpdir(), "reframe-reverse-metrics-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "reverse-metrics.jsonl");
  await writeFile(file, "x".repeat(200));
  await appendReverseMetrics(file, { jobId: "a" }, { maxBytes: 100 });
  assert.equal(await readFile(`${file}.1`, "utf8"), "x".repeat(200));
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { jobId: "a" });
  await appendReverseMetrics(file, { jobId: "b" }, { maxBytes: 100 });
  assert.equal((await readFile(file, "utf8")).trim().split("\n").length, 2);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});
