import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import sharp from "sharp";
import { createBridge } from "../bridge/server.mjs";

const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
const result = { title: "测试", observations: ["观察"], promptZh: "主体站在窗边", promptEn: "the subject stands by the window", negativePrompt: "blur", uncertainties: [] };
const submit = { method: "POST", body: JSON.stringify({ image, mode: "reenact", reenact: { subjectImage: image, basePrompt: "融合" } }) };
const output = async background => ({ bytes: await sharp({ create: { width: 2, height: 3, channels: 3, background } }).png().toBuffer(), extension: "png" });

// A real bridge on a temporary folder whose image calls each wait until the test settles them.
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "reframe-generation-groups-"));
  const skillPath = join(dir, "SKILL.md");
  await writeFile(join(dir, "model-settings.json"), JSON.stringify({ model: "test-model", accountKey: "test" }));
  await writeFile(skillPath, "---\nname: alchemy\n---\nTest skill");
  const calls = [];
  const generator = args => {
    const held = Promise.withResolvers();
    args.signal.addEventListener("abort", () => held.reject(new Error("aborted")));
    calls.push({ args, ...held });
    return held.promise;
  };
  // Codex's gate (batches.test.mjs covers it) is opened wide so the service's generation queue alone limits these images.
  const app = await createBridge({ dataDir: dir, skillPath, agent: async () => result, generator, agentOverrides: { codex: { cli: { close() {} } } }, agentGate: { limit: Infinity, spacingMs: 0 },
    generationContext: async () => ({ model: "test-model", provider: "fixture", reasoningEffort: "low", codexGeneration: true }) });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const request = (path, options = {}) => fetch(url + path, { ...options, headers: { Authorization: `Bearer ${app.token}`, "Content-Type": "application/json" } });
  t.after(async () => {
    // Let every held call finish and save before the folder goes away.
    for (const call of calls) call.resolve(await output("#000000"));
    for (let i = 0; i < 300 && (await (await request("/health")).json()).active; i++) await new Promise(resolve => setTimeout(resolve, 10));
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const until = async (check, what) => {
    for (let i = 0; i < 300; i++) {
      const value = await check();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(`did not reach: ${what}`);
  };
  const read = async id => (await request(`/jobs/${id}`)).json();
  const reversed = async () => {
    const { id } = await (await request("/jobs", submit)).json();
    return until(async () => { const job = await read(id); return job.status === "completed" && !(await (await request("/health")).json()).active && job; }, "reverse completed");
  };
  const generate = (id, body) => request(`/jobs/${id}/generations`, { method: "POST", body: JSON.stringify({ language: "zh", ...body }) });
  const settled = async id => until(async () => !(await (await request("/health")).json()).active && read(id), "nothing running");
  return { dir, calls, request, until, read, reversed, generate, settled };
}

test("user generates 3 images at once: one accepted group of independent calls that fill in one by one", async t => {
  const s = await setup(t);
  const job = await s.reversed();
  // Given a completed prompt, When the user asks for 3 images, Then all 3 are accepted together as one group.
  const response = await s.generate(job.id, { count: 3 });
  assert.equal(response.status, 202);
  const accepted = (await response.json()).generations;
  assert.equal(accepted.length, 3);
  const [first] = accepted;
  assert.ok(first.group?.id && first.group.id !== first.id);
  assert.deepEqual(accepted.map(item => [item.status, item.group]), [0, 1, 2].map(index => ["running", { id: first.group.id, size: 3, index }]));
  // Each image keeps the same frozen intent and shares the one stored subject.
  for (const item of accepted) for (const key of ["prompt", "negativePrompt", "language", "referenceIndex", "subjectAsset", "createdAt", "model"])
    assert.deepEqual(item[key], first[key], key);
  assert.ok(first.subjectAsset);
  // Then each image is its own call with the same prompt and images.
  await s.until(() => s.calls.length === 3, "3 calls");
  assert.ok(s.calls.every(({ args }) => args.prompt === first.prompt && args.subjectImagePath === s.calls[0].args.subjectImagePath));
  // While any image of the group runs, the prompt cannot generate again.
  const again = await s.generate(job.id, {});
  assert.deepEqual([again.status, (await again.json()).error], [409, "这条提示词仍在生图，请等待完成或取消"]);
  // When the second call returns first, Then it is completed on its own while the others still run.
  s.calls[1].resolve(await output("#ff0000"));
  const partial = await s.until(async () => { const value = await s.read(job.id); return value.generations[1].status === "completed" && value; }, "second image done");
  assert.deepEqual(partial.generations.map(item => item.status), ["running", "completed", "running"]);
  assert.equal((await s.request(`/jobs/${job.id}/generations/${partial.generations[1].id}/image`)).status, 200);
  s.calls[0].resolve(await output("#00ff00"));
  s.calls[2].resolve(await output("#0000ff"));
  const done = await s.settled(job.id);
  assert.deepEqual(done.generations.map(item => item.status), ["completed", "completed", "completed"]);
  assert.equal(new Set(done.generations.map(item => item.imageAsset)).size, 3, "each image keeps its own result");
  const stored = JSON.parse(await readFile(join(s.dir, "records", `${job.id}.json`), "utf8"));
  assert.deepEqual(stored.generations.map(item => item.group.index), [0, 1, 2]);
  assert.equal(s.calls.length, 3);
});

test("user's single generation stays a plain record and an invalid count is refused before anything runs", async t => {
  const s = await setup(t);
  const job = await s.reversed();
  // Given a count outside 1–8, When generating, Then the shared rule refuses it and nothing is stored or called.
  for (const count of [0, 9, 1.5, "2", null]) {
    const refused = await s.generate(job.id, { count });
    assert.deepEqual([refused.status, (await refused.json()).error], [400, "生图数量须为 1–8 的整数"], JSON.stringify(count));
  }
  assert.equal((await s.read(job.id)).generations, undefined);
  // Given no count, Then one image is generated without any group, the same as records from before groups.
  assert.equal((await s.generate(job.id, {})).status, 202);
  const [single] = (await s.read(job.id)).generations;
  assert.equal(single.group, undefined);
  await s.until(() => s.calls.length === 1, "one call");
  s.calls[0].resolve(await output("#123456"));
  assert.equal((await s.settled(job.id)).generations[0].status, "completed");
});

test("user cancels the rest of a group: every running image stops at once and finished ones stay", async t => {
  const s = await setup(t);
  const job = await s.reversed();
  const accepted = (await (await s.generate(job.id, { count: 3 })).json()).generations;
  await s.until(() => s.calls.length === 3, "3 calls");
  s.calls[0].resolve(await output("#ff0000"));
  await s.until(async () => (await s.read(job.id)).generations[0].status === "completed", "first image done");
  // When the user cancels through any image of the group, Then all running images of that group are cancelled together.
  const cancelled = await s.request(`/jobs/${job.id}/generations/${accepted[2].id}/cancel`, { method: "POST", body: "{}" });
  assert.equal(cancelled.status, 200);
  assert.deepEqual((await cancelled.json()).generations.map(item => item.status), ["completed", "cancelled", "cancelled"]);
  const done = await s.settled(job.id);
  assert.deepEqual(done.generations.map(item => item.status), ["completed", "cancelled", "cancelled"]);
  assert.ok(s.calls.slice(1).every(({ args }) => args.signal.aborted));
  assert.equal((await s.request(`/jobs/${job.id}/generations/${accepted[1].id}/image`)).status, 409);
  // Then the prompt can generate again.
  assert.equal((await s.generate(job.id, {})).status, 202);
});

test("user's images beyond the service's 8 running calls wait in order, shown as queued, and start as others finish", async t => {
  const s = await setup(t);
  const [a, b, c] = [await s.reversed(), await s.reversed(), await s.reversed()];
  assert.equal((await s.generate(a.id, { count: 5 })).status, 202);
  await s.until(() => s.calls.length === 5, "5 calls");
  // Given 5 images running, When another prompt asks for 4, Then all 4 are accepted: 3 run and the fourth waits as queued.
  const accepted = await s.generate(b.id, { count: 4 });
  assert.equal(accepted.status, 202);
  assert.deepEqual((await accepted.json()).generations.map(item => [item.status, item.stage]),
    [...Array(3).fill(["running", "正在连接 Codex 生图…"]), ["running", "排队中"]]);
  await s.until(() => s.calls.length === 8, "8 calls");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(s.calls.length, 8);
  // When one image finishes, Then the waiting image starts and is no longer shown as queued.
  s.calls[0].resolve(await output("#ff0000"));
  await s.until(() => s.calls.length === 9, "the waiting image starts");
  const started = await s.until(async () => { const job = await s.read(b.id); return job.generations[3].stage !== "排队中" && job; }, "no longer queued");
  assert.equal(started.generations[3].status, "running");
  // Given every slot taken, When a third prompt asks for 2 and the user cancels them while they wait, Then neither is ever called.
  const waiting = await (await s.generate(c.id, { count: 2 })).json();
  assert.deepEqual(waiting.generations.map(item => item.stage), ["排队中", "排队中"]);
  const cancelled = await s.request(`/jobs/${c.id}/generations/${waiting.generations[0].id}/cancel`, { method: "POST", body: "{}" });
  assert.deepEqual((await cancelled.json()).generations.map(item => item.status), ["cancelled", "cancelled"]);
  s.calls[1].resolve(await output("#00ff00"));
  await s.until(async () => (await s.read(a.id)).generations[1].status === "completed", "a slot frees");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(s.calls.length, 9);
});
test("user's group whose record cannot be saved is not accepted at all", async t => {
  const { default: fs } = await import("node:fs");
  const { syncBuiltinESMExports } = await import("node:module");
  const s = await setup(t);
  const job = await s.reversed();
  const rename = fs.promises.rename;
  fs.promises.rename = async (source, target) => {
    if (target === join(s.dir, "records", `${job.id}.json`)) throw new Error("private storage error");
    return rename(source, target);
  };
  syncBuiltinESMExports();
  try {
    // Given the task record cannot be written, When the user asks for 4 images, Then none is accepted, held or called.
    assert.equal((await s.generate(job.id, { count: 4 })).ok, false);
  } finally { fs.promises.rename = rename; syncBuiltinESMExports(); }
  const after = await s.settled(job.id);
  assert.equal(after.generations?.length || 0, 0);
  assert.equal(s.calls.length, 0);
  // Then the user can ask again once saving works.
  assert.equal((await s.generate(job.id, { count: 2 })).status, 202);
});
