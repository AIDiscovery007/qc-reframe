import test from "node:test";
import assert from "node:assert/strict";
import { createGenerationQueue, MAX_GENERATION_CALLS } from "../bridge/generation-queue.mjs";

const tick = () => new Promise(resolve => setImmediate(resolve));
// Ask for a slot and record when it is granted, in order.
const ask = (queue, priority, granted, name, signal) => queue.acquire(priority, signal).then(release => { granted.push(name); return release; });

test("the service runs at most 8 image calls and grants the rest in order as calls finish", async () => {
  const queue = createGenerationQueue();
  const granted = [];
  const releases = await Promise.all(Array.from({ length: MAX_GENERATION_CALLS }, (_, index) => ask(queue, "interactive", granted, index)));
  assert.equal(queue.running, 8);
  assert.equal(queue.free("interactive"), 0);
  const ninth = ask(queue, "batch", granted, "ninth");
  const tenth = ask(queue, "batch", granted, "tenth");
  await tick();
  assert.deepEqual(granted.slice(8), []);
  releases[0]();
  releases[0]();
  await ninth;
  await tick();
  // A release counts once; the tenth still waits.
  assert.deepEqual(granted.slice(8), ["ninth"]);
  assert.equal(queue.running, 8);
  releases[1]();
  await tenth;
  assert.deepEqual(granted.slice(8), ["ninth", "tenth"]);
});

test("a manual image waits ahead of batch images but never stops a call already running", async () => {
  const queue = createGenerationQueue(2);
  const granted = [];
  const [first, second] = await Promise.all([ask(queue, "batch", granted, "batch running"), ask(queue, "batch", granted, "batch running 2")]);
  const batch = ask(queue, "batch", granted, "batch waiting");
  const manual = ask(queue, "interactive", granted, "manual");
  assert.equal(queue.free("interactive"), 0);
  await tick();
  assert.equal(queue.running, 2);
  first();
  await manual;
  await tick();
  assert.deepEqual(granted.slice(2), ["manual"]);
  second();
  await batch;
  assert.deepEqual(granted.slice(2), ["manual", "batch waiting"]);
});

test("free slots count only what waits ahead of the given priority", async () => {
  const queue = createGenerationQueue(3);
  const granted = [];
  await ask(queue, "batch", granted, "running");
  assert.equal(queue.free("interactive"), 2);
  await Promise.all([ask(queue, "batch", granted, "a"), ask(queue, "batch", granted, "b")]);
  const waiting = ask(queue, "batch", granted, "waiting");
  // A waiting batch image does not stand ahead of a manual one, but it does ahead of another batch image.
  assert.equal(queue.free("interactive"), 0);
  assert.equal(queue.waiting, 1);
  await tick();
  assert.equal(granted.includes("waiting"), false);
  void waiting;
});

test("an image cancelled while waiting leaves the queue and never runs", async () => {
  const queue = createGenerationQueue(1);
  const granted = [];
  const release = await ask(queue, "interactive", granted, "running");
  const controller = new AbortController();
  const cancelled = ask(queue, "interactive", granted, "cancelled", controller.signal);
  const next = ask(queue, "interactive", granted, "next");
  controller.abort(new Error("已取消"));
  await assert.rejects(cancelled, { message: "已取消" });
  assert.equal(queue.waiting, 1);
  release();
  await next;
  assert.deepEqual(granted, ["running", "next"]);
  // An image already cancelled never waits or runs.
  await assert.rejects(queue.acquire("batch", controller.signal), { message: "已取消" });
  assert.equal(queue.waiting, 0);
});

test("an unknown priority is refused", () => {
  assert.throws(() => createGenerationQueue().acquire("urgent"), /未知的生图优先级/);
});
