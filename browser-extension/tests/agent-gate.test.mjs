import test from "node:test";
import assert from "node:assert/strict";
import { createAgentGate, MAX_AGENT_SESSIONS } from "../bridge/agent-gate.mjs";

const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async (fn, label) => { for (let i = 0; i < 300; i++) { if (fn()) return; await tick(10); } assert.fail(`timed out: ${label}`); };

/** Asks the gate for one session per name at `priority`, recording each start and wait reason under its name. */
function ask(gate, names, priority, log, options = {}) {
  return names.map(name => {
    const waits = [];
    const granted = gate.acquire(priority, { ...options, onWait: reason => waits.push(reason) }).then(session => {
      log.push({ name, at: Date.now() });
      return session;
    });
    return { name, waits, granted };
  });
}

test("user starts more reverses than an Agent has places: 4 run, their starts are spaced, and the user's own reverse goes before waiting batch items", async () => {
  // Given an Agent gate with the service's limit and a short spacing, and 6 batch sessions asked for at once.
  const gate = createAgentGate({ label: "Codex", spacingMs: 40, silenceMs: 10_000 });
  const log = [];
  const batch = ask(gate, ["b1", "b2", "b3", "b4", "b5", "b6"], "batch", log);
  // Then only the limit starts, each start at least the spacing after the previous one, and the rest wait for a full gate.
  await waitFor(() => log.length === MAX_AGENT_SESSIONS, "4 starts");
  await tick(100);
  assert.equal(MAX_AGENT_SESSIONS, 4);
  assert.deepEqual(log.map(entry => entry.name), ["b1", "b2", "b3", "b4"]);
  for (let i = 1; i < log.length; i++) assert.ok(log[i].at - log[i - 1].at >= 35, `start ${i} came ${log[i].at - log[i - 1].at} ms after the previous`);
  assert.deepEqual(batch[4].waits, ["full"]);
  // When the user asks for their own reverse and a place frees, Then theirs starts before the waiting batch items.
  const manual = ask(gate, ["manual"], "interactive", log);
  assert.deepEqual(manual[0].waits, ["full"]);
  (await batch[0].granted).release();
  await waitFor(() => log.length === 5, "fifth start");
  assert.equal(log[4].name, "manual");
  (await batch[1].granted).release();
  await waitFor(() => log.length === 6, "sixth start");
  assert.equal(log[5].name, "b5");
  for (const { granted } of [...batch.slice(2, 5), manual[0]]) (await granted).release();
  await waitFor(() => log.length === 7, "last start");
  (await batch[5].granted).release();
});

test("user cancels a reverse waiting for an Agent place: it leaves the queue and never starts", async () => {
  const gate = createAgentGate({ label: "Codex", limit: 1, spacingMs: 0 });
  const log = [];
  const [running] = ask(gate, ["running"], "batch", log);
  const controller = new AbortController();
  const [cancelled] = ask(gate, ["cancelled"], "batch", log, { signal: controller.signal });
  const [next] = ask(gate, ["next"], "batch", log);
  controller.abort(new Error("任务已取消"));
  await assert.rejects(cancelled.granted, /任务已取消/);
  (await running.granted).release();
  await waitFor(() => log.length === 2, "next start");
  assert.deepEqual(log.map(entry => entry.name), ["running", "next"]);
  (await next.granted).release();
});

test("user's Agent goes silent after the input was sent (as Codex does while it waits out a 429): no new session starts until it answers again", async () => {
  // Given two places, two running sessions and a third waiting.
  const gate = createAgentGate({ label: "Codex", limit: 2, spacingMs: 0, silenceMs: 50 });
  const log = [], stalls = [];
  const [quiet, other] = ask(gate, ["quiet", "other"], "batch", log, { onStall: () => stalls.push("stall"), onResume: () => stalls.push("resume") });
  const [waiting] = ask(gate, ["waiting"], "batch", log);
  const session = await quiet.granted;
  session.heard();
  // When the first session says nothing for longer than the silence limit, Then it is stalled and the waiting one says why.
  await waitFor(() => stalls.length === 1, "stall");
  assert.deepEqual(waiting.waits, ["full", "stalled"]);
  // When the other session ends, Then the free place stays unused while the stall lasts.
  (await other.granted).release();
  await tick(80);
  assert.deepEqual(log.map(entry => entry.name), ["quiet", "other"]);
  // When the silent session answers again, Then it resumes and the waiting session starts.
  session.heard();
  await waitFor(() => log.length === 3, "waiting start");
  assert.deepEqual(stalls, ["stall", "resume"]);
  session.release();
  (await waiting.granted).release();
});

test("user's silent Agent session ends: its stall ends with it and waiting sessions start", async () => {
  const gate = createAgentGate({ label: "Codex", limit: 1, spacingMs: 0, silenceMs: 20 });
  const log = [];
  const [quiet] = ask(gate, ["quiet"], "batch", log);
  const [waiting] = ask(gate, ["waiting"], "interactive", log);
  const session = await quiet.granted;
  session.heard();
  await waitFor(() => waiting.waits.includes("stalled"), "stalled wait");
  session.release();
  await waitFor(() => log.length === 2, "waiting start");
  (await waiting.granted).release();
});
