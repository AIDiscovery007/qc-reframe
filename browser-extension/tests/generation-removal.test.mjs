import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBridge } from "../bridge/server.ts";
import { decodeImage } from "../bridge/http.ts";
import { generationGroups, removalProblem, shownGroups } from "../lib/generation-groups.ts";

const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
const result = { title: "removal", promptZh: "一只猫", promptEn: "A cat", negativePrompt: "", observations: [], uncertainties: [] };

async function waitFor(read) {
  for (let attempt = 0; attempt < 300; attempt++) {
    const value = await read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("did not settle");
}

/** A synthetic service: the reverse and image models answer from fixtures, never a real model. */
async function start(t, dir, generator = async () => decodeImage(image)) {
  const models = { busy: false, selectedModel: "test", selection: () => ({ model: "test" }), invalidate: async () => {}, close() {} };
  const manager = () => ({ busy: false, status: async () => ({}), close() {} });
  const app = await createBridge({
    dataDir: dir, skillPath: join(dir, "SKILL.md"),
    agentOverrides: { codex: { models, cli: manager() }, pi: { models, cli: manager() } }, sessions: { busy: false, close() {} },
    compatibility: { getCompatibility: async () => ({}), snapshot: () => ({}) },
    generationContext: async () => ({ model: "image-test", provider: "fixture", codexGeneration: true }),
    agent: async () => result, generator,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const request = async (path, body) => {
    const response = await fetch(url + path, { method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${app.token}`, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  const stop = async () => { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); };
  t.after(stop);
  return { request, stop };
}

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), "reframe-removal-"));
  await writeFile(join(dir, "SKILL.md"), "Synthetic test skill");
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A completed reverse with two finished groups: one of two images, then a single image. */
async function projectWithResults(service) {
  const accepted = await service.request("/jobs", { image, mode: "recreate" });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  const id = accepted.body.id;
  await waitFor(async () => (await service.request(`/jobs/${id}`)).body.status === "completed" && !(await service.request("/health")).body.active);
  for (const count of [2, 1]) {
    const started = await service.request(`/jobs/${id}/generations`, { language: "en", count });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    await waitFor(async () => (await service.request(`/jobs/${id}`)).body.generations.every(item => item.status !== "running") && !(await service.request("/health")).body.active);
  }
  return (await service.request(`/jobs/${id}`)).body;
}

const galleryIds = async service => (await service.request("/gallery")).body.items.map(item => item.generationId).sort();
const feedGroups = async (service, jobId) => (await service.request("/task-feed")).body.tasks.filter(task => task.jobId === jobId && task.generationId).map(task => task.generationId).sort();

test("user: Given a finished result group on the board, When they delete it, Then the board, gallery and task feed no longer show it, also after a service restart, and its image files stay on disk", { timeout: 15_000 }, async t => {
  const dir = await directory(t);
  let service = await start(t, dir);
  const job = await projectWithResults(service);
  const [pair, single] = generationGroups(job.generations);
  const removed = await service.request(`/jobs/${job.id}/generations/${pair.items[1].id}/delete`, {});
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.deepEqual(shownGroups(removed.body.generations).map(({ group }) => group.id), [single.id]);
  assert.ok(pair.items.every(item => removed.body.generations.find(stored => stored.id === item.id).deletedAt), "every image of the group is marked deleted");
  assert.deepEqual(await galleryIds(service), single.items.map(item => item.id));
  assert.deepEqual(await feedGroups(service, job.id), [single.id]);
  const files = removed.body.generations.filter(item => item.deletedAt).map(item => item.imageAsset);
  // A restart reads the deletion back from the job record.
  await service.stop();
  service = await start(t, dir);
  const restarted = (await service.request(`/jobs/${job.id}`)).body;
  assert.deepEqual(shownGroups(restarted.generations).map(({ group }) => group.id), [single.id]);
  assert.deepEqual(await galleryIds(service), single.items.map(item => item.id));
  assert.deepEqual(await feedGroups(service, job.id), [single.id]);
  for (const asset of files) assert.ok(asset, "deleted images keep their stored asset");
  const kept = await service.request(`/jobs/${job.id}/generations/${pair.items[0].id}/image`);
  assert.equal(kept.status, 200, "the image file is still on disk");
});

test("user: Given the newest result is the project cover, When they delete it, Then the cover falls back to the newest image still shown, and comes back on undo", { timeout: 15_000 }, async t => {
  const service = await start(t, await directory(t));
  const job = await projectWithResults(service);
  const [pair, single] = generationGroups(job.generations);
  const cover = async () => (await service.request(`/projects/${job.projectId}`)).body.cover?.generationId;
  assert.equal(await cover(), single.items[0].id);
  assert.equal((await service.request(`/jobs/${job.id}/generations/${single.id}/delete`, {})).status, 200);
  assert.ok(pair.items.map(item => item.id).includes(await cover()), "the cover is an image still shown");
  assert.equal((await service.request(`/jobs/${job.id}/generations/${single.id}/restore`, {})).status, 200);
  assert.equal(await cover(), single.items[0].id);
});

test("user: Given a deleted result group, When they undo, Then it is back on the board, in the gallery and in the task feed at its old place", { timeout: 15_000 }, async t => {
  const service = await start(t, await directory(t));
  const job = await projectWithResults(service);
  const [pair, single] = generationGroups(job.generations);
  assert.equal((await service.request(`/jobs/${job.id}/generations/${pair.items[0].id}/delete`, {})).status, 200);
  const restored = await service.request(`/jobs/${job.id}/generations/${pair.items[0].id}/restore`, {});
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.deepEqual(shownGroups(restored.body.generations).map(({ group, index }) => [group.id, index]), [[pair.id, 0], [single.id, 1]]);
  assert.ok(restored.body.generations.every(item => item.deletedAt === undefined));
  assert.deepEqual(await galleryIds(service), job.generations.map(item => item.id).sort());
  assert.deepEqual(await feedGroups(service, job.id), [pair.id, single.id].sort());
});

test("user: Given a result group still generating, When they try to delete it, Then it is refused and the images keep running", { timeout: 15_000 }, async t => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const service = await start(t, await directory(t), async () => { await held; return decodeImage(image); });
  t.after(() => release());
  const accepted = await service.request("/jobs", { image, mode: "recreate" });
  await waitFor(async () => (await service.request(`/jobs/${accepted.body.id}`)).body.status === "completed" && !(await service.request("/health")).body.active);
  const started = await service.request(`/jobs/${accepted.body.id}/generations`, { language: "en", count: 1 });
  assert.equal(started.status, 202);
  const running = started.body.generations[0];
  const refused = await service.request(`/jobs/${accepted.body.id}/generations/${running.id}/delete`, {});
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /生成中.*不能删除/);
  const after = (await service.request(`/jobs/${accepted.body.id}`)).body.generations[0];
  assert.equal(after.deletedAt, undefined);
  assert.equal(after.status, "running");
  release();
  await waitFor(async () => !(await service.request("/health")).body.active);
});

test("user: Given a delete request naming no stored image, When it arrives, Then it is refused without changing anything", { timeout: 15_000 }, async t => {
  const service = await start(t, await directory(t));
  const job = await projectWithResults(service);
  const missing = await service.request(`/jobs/${job.id}/generations/00000000-0000-4000-8000-000000000000/delete`, {});
  assert.equal(missing.status, 404);
  const withBody = await service.request(`/jobs/${job.id}/generations/${job.generations[0].id}/delete`, { all: true });
  assert.equal(withBody.status, 400);
  assert.ok((await service.request(`/jobs/${job.id}`)).body.generations.every(item => item.deletedAt === undefined));
});

test("user: Given a job record saved before deletion existed, When the service reads it, Then every result group is still shown", async t => {
  const dir = await directory(t);
  const id = "10000000-0000-4000-8000-000000000001";
  await mkdir(join(dir, "records"), { recursive: true });
  await writeFile(join(dir, "records", `${id}.json`), JSON.stringify({ id, mode: "recreate", status: "completed", createdAt: "2026-01-01T00:00:00.000Z", result,
    generations: [{ id: "20000000-0000-4000-8000-000000000001", status: "completed", stage: "图片已生成", createdAt: "2026-01-01T00:00:01.000Z", language: "en" }] }));
  const service = await start(t, dir);
  const stored = (await service.request(`/jobs/${id}`)).body;
  assert.equal(shownGroups(stored.generations).length, 1);
  assert.equal(JSON.parse(await readFile(join(dir, "records", `${id}.json`), "utf8")).generations[0].deletedAt, undefined);
});

test("rule: a group is shown unless every image is deleted; a running, saving or unsaved group cannot be deleted", () => {
  const items = [
    { id: "a", group: { id: "g", size: 2, index: 0 }, status: "completed" },
    { id: "b", group: { id: "g", size: 2, index: 1 }, status: "running" },
    { id: "c", status: "completed", deletedAt: "2026-01-01T00:00:00.000Z" },
    { id: "d", status: "failed" },
  ];
  assert.deepEqual(shownGroups(items).map(({ group, index }) => [group.id, index]), [["g", 0], ["d", 2]]);
  assert.match(removalProblem(items.slice(0, 2)), /生成中/);
  assert.match(removalProblem([{ id: "e", status: "failed" }], { saving: true }), /保存/);
  assert.match(removalProblem([{ id: "f", status: "failed", resultSavePending: true }]), /重试保存/);
  assert.equal(removalProblem([items[3]]), undefined);
  assert.equal(removalProblem([]), "生图记录不存在");
});
