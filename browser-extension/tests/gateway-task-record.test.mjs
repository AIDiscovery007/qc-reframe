import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBridge } from "../bridge/server.ts";
import { decodeImage } from "../bridge/http.ts";

const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
const result = { title: "gateway task", promptZh: "一只猫", promptEn: "A cat", negativePrompt: "", observations: [], uncertainties: [] };

async function waitFor(read) {
  for (let attempt = 0; attempt < 300; attempt++) {
    const value = await read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("did not settle");
}

/** Every job record on disk under the service's data directory, by job ID. */
async function storedJobs(dir) {
  const found = new Map();
  const walk = async path => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if (/^[\da-f-]{36}\.json$/.test(entry.name)) {
        const record = JSON.parse(await readFile(child, "utf8"));
        if (record?.generations) found.set(record.id, record);
      }
    }
  };
  await walk(dir);
  return found;
}

test("user: Given a Seedream image whose gateway task was submitted, When it is still generating, Then the task ID is already saved on the image's record", { timeout: 15_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "reframe-gateway-task-"));
  await writeFile(join(dir, "SKILL.md"), "Synthetic test skill");
  const release = Promise.withResolvers(), submitted = Promise.withResolvers();
  const models = { busy: false, selectedModel: "test", selection: () => ({ model: "test" }), invalidate: async () => {}, close() {} };
  const manager = () => ({ busy: false, status: async () => ({}), close() {} });
  const app = await createBridge({
    dataDir: dir, skillPath: join(dir, "SKILL.md"),
    agentOverrides: { codex: { models, cli: manager() }, pi: { models, cli: manager() } }, sessions: { busy: false, close() {} },
    compatibility: { getCompatibility: async () => ({}), snapshot: () => ({}) },
    agent: async () => result,
    imageCatalog: async () => ["seedream-5-5"],
    // Synthetic gateway: reports a submitted task, then holds until the test has read the record.
    apiGenerator: async ({ onTask }) => { await onTask("imgtask_saved"); submitted.resolve(); await release.promise; return decodeImage(image); },
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const request = async (path, body) => {
    const response = await fetch(url + path, { method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${app.token}`, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  t.after(async () => {
    release.resolve();
    await waitFor(async () => !(await request("/health")).body.active).catch(() => {});
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  const added = await request("/image-settings/keys", { action: "add", provider: "openai", label: "synthetic", baseUrl: "https://api.apikey.fan/v1", apiKey: "sk-synthetic" });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const selected = await request("/image-settings", { provider: "openai", keyId: added.body.configs.openai.keys[0].id, model: "seedream-5-5" });
  assert.equal(selected.status, 200, JSON.stringify(selected.body));
  const accepted = await request("/jobs", { image, mode: "recreate" });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  const id = accepted.body.id;
  await waitFor(async () => (await request(`/jobs/${id}`)).body.status === "completed" && !(await request("/health")).body.active);
  const started = await request(`/jobs/${id}/generations`, { language: "en", count: 1 });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await submitted.promise;

  const generation = await waitFor(async () => (await storedJobs(dir)).get(id)?.generations.find(item => item.gatewayTaskId));
  assert.equal(generation.status, "running");
  assert.equal(generation.gatewayTaskId, "imgtask_saved");
});
