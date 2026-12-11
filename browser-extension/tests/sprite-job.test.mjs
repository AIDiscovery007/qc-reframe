import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBridge } from "../bridge/server.ts";
import { recoveryTarget } from "../lib/recovery.ts";

const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
const settings = { view: "platformer", action: "收伞甩水", frameCount: 4 };
const frame = (name, contact = "ground") => ({ name, poseZh: `${name} 姿态`, poseEn: `${name} pose`, durationMs: 100, contact });
const sprite = {
  title: "撑伞的邮差",
  character: { anchorsZh: ["红色雨伞"], anchorsEn: ["red umbrella"], palette: ["#c0392b"], proportion: "约 3 头身" },
  style: { zh: "厚涂 Q 版", en: "chunky painted chibi" },
  anchorPrompt: { zh: "邮差中立站姿全身", en: "the mail carrier in a neutral full-body stance" },
  frames: [frame("ready"), frame("shake"), frame("spin", "air"), frame("settle")],
  negativePrompt: "", uncertainties: [],
};
const planned = { title: sprite.title, observations: [], promptZh: sprite.anchorPrompt.zh, promptEn: sprite.anchorPrompt.en, negativePrompt: "", uncertainties: [], sprite };
const generic = { title: "recreate", observations: [], promptZh: "一只猫", promptEn: "A cat", negativePrompt: "", uncertainties: [] };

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
        if (record?.mode) found.set(record.id, record);
      }
    }
  };
  await walk(dir);
  return found;
}

/** A synthetic service with both skills on disk unless `spriteSkill` is false; the Agent answers from fixtures, never a real model. */
async function start(t, { spriteSkill = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "reframe-sprite-job-"));
  const skillPath = join(dir, "skills/alchemy/SKILL.md"), spriteSkillPath = join(dir, "skills/sprite/SKILL.md");
  await mkdir(join(dir, "skills/alchemy"), { recursive: true });
  await writeFile(skillPath, "---\nname: alchemy\n---\nSynthetic test skill");
  if (spriteSkill) {
    await mkdir(join(dir, "skills/sprite"), { recursive: true });
    await writeFile(spriteSkillPath, "---\nname: sprite\n---\nSynthetic sprite skill");
  }
  const calls = [];
  const models = { busy: false, selectedModel: "test", selection: () => ({ model: "test" }), invalidate: async () => {}, close() {} };
  const manager = () => ({ busy: false, status: async () => ({}), close() {} });
  const app = await createBridge({
    dataDir: dir, skillPath, spriteSkillPath,
    agentOverrides: { codex: { models, cli: manager() }, pi: { models, cli: manager() } }, sessions: { busy: false, close() {} },
    compatibility: { getCompatibility: async () => ({}), snapshot: () => ({}) },
    agent: async args => { calls.push(args); return structuredClone(args.mode === "sprite" ? planned : generic); },
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const request = async (path, body) => {
    const response = await fetch(url + path, { method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${app.token}`, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  const settled = async id => waitFor(async () => {
    const job = (await request(`/jobs/${id}`)).body;
    return job.status !== "running" && !(await request("/health")).body.active ? job : undefined;
  });
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, request, settled, calls, skillPath, spriteSkillPath };
}

test("user: Given a photo and sprite settings, When the sprite reverse runs, Then the Agent plans with the sprite skill and the job, its record and the project keep the settings", { timeout: 15_000 }, async t => {
  const { dir, request, settled, calls, skillPath, spriteSkillPath } = await start(t);
  // When the user starts 互动精灵 with an action typed with stray spaces.
  const accepted = await request("/jobs", { image, mode: "sprite", sprite: { ...settings, action: "  收伞甩水 " } });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  const job = await settled(accepted.body.id);
  // Then the Agent ran the sprite skill with the trimmed, frozen settings.
  assert.equal(job.status, "completed", job.error);
  assert.equal(calls[0].mode, "sprite");
  assert.equal(calls[0].skillPath, spriteSkillPath);
  assert.deepEqual(calls[0].sprite, settings);
  // And the job, its record on disk and its reopened input all carry the settings beside the plan.
  assert.deepEqual(job.sprite, settings);
  assert.deepEqual(job.result.sprite.frames.map(item => item.name), ["ready", "shake", "spin", "settle"]);
  assert.deepEqual((await storedJobs(dir)).get(job.id).sprite, settings);
  assert.deepEqual((await request(`/jobs/${job.id}/reference`)).body.sprite, settings);
  const project = (await request(`/projects/${job.projectId}/reference`)).body;
  assert.deepEqual(project.inputs.sprite.sprite, settings);
  assert.equal(project.inputVersions.sprite, job.id);
  // And another path on the same service still runs alchemy, with no sprite settings.
  const other = await request("/jobs", { image, mode: "recreate" });
  assert.equal(other.status, 202, JSON.stringify(other.body));
  assert.equal((await settled(other.body.id)).status, "completed");
  assert.equal(calls[1].skillPath, skillPath);
  assert.equal(calls[1].sprite, undefined);
});

test("user: Given the sprite skill is missing, When a sprite reverse starts, Then it is refused with a fix to try and nothing is saved", { timeout: 15_000 }, async t => {
  const { dir, request, calls } = await start(t, { spriteSkill: false });
  const refused = await request("/jobs", { image, mode: "sprite", sprite: settings });
  assert.equal(refused.status, 503);
  assert.match(refused.body.error, /找不到互动精灵技能/);
  // The error leads to the connection settings, like the missing alchemy skill does.
  assert.equal(recoveryTarget(refused.body.error)?.section, "connection");
  assert.equal(calls.length, 0);
  assert.equal((await storedJobs(dir)).size, 0);
  // Given invalid settings, Then the start is refused before any work, in the user's words.
  const invalid = await request("/jobs", { image, mode: "sprite", sprite: { ...settings, frameCount: 12 } });
  assert.equal(invalid.status, 400);
  assert.match(invalid.body.error, /帧数须为 4–8 的整数/);
});

test("user: Given a finished sprite version, When the sprite draft is edited, Then only changed settings start a new version", { timeout: 15_000 }, async t => {
  const { request, settled } = await start(t);
  const accepted = await request("/jobs", { image, mode: "sprite", sprite: settings });
  const job = await settled(accepted.body.id);
  const reference = async () => (await request(`/projects/${job.projectId}/reference`)).body;
  const save = async sprite => request(`/projects/${job.projectId}/input`, { expectedRevision: (await reference()).inputRevision, mode: "sprite", sprite });
  // When the same settings are saved again, Then the finished job stays the current version.
  assert.equal((await save(settings)).status, 200);
  assert.equal((await reference()).inputVersions.sprite, job.id);
  // When the frame count changes, Then the draft keeps the change and the next start is a new version.
  assert.equal((await save({ ...settings, frameCount: 6 })).status, 200);
  let restored = await reference();
  assert.deepEqual(restored.inputs.sprite.sprite, { ...settings, frameCount: 6 });
  assert.equal(restored.inputVersions.sprite, "new");
  // When a half-filled draft is saved, Then it comes back as typed.
  assert.equal((await save({ view: "top-down", action: " 打喷嚏" })).status, 200);
  restored = await reference();
  assert.deepEqual(restored.inputs.sprite.sprite, { view: "top-down", action: " 打喷嚏" });
  // When a draft holds a wrong value, Then it is refused and the saved draft stays.
  const wrong = await save({ view: "side" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /精灵视角无效/);
  assert.deepEqual((await reference()).inputs.sprite.sprite, { view: "top-down", action: " 打喷嚏" });
});

test("user: Given an isometric sprite started with a back facing, When the reverse runs, Then the task freezes the back facing; When the draft turns it off, Then the next start is a new version; a side-view draft with a back facing is refused", { timeout: 15_000 }, async t => {
  const { dir, request, settled, calls } = await start(t);
  const withBack = { ...settings, view: "isometric", back: true };
  const accepted = await request("/jobs", { image, mode: "sprite", sprite: withBack });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  const job = await settled(accepted.body.id);
  // The Agent, the job, its record on disk and the project's input all carry the back facing.
  assert.deepEqual(calls[0].sprite, withBack);
  assert.deepEqual(job.sprite, withBack);
  assert.deepEqual((await storedJobs(dir)).get(job.id).sprite, withBack);
  const reference = async () => (await request(`/projects/${job.projectId}/reference`)).body;
  assert.deepEqual((await reference()).inputs.sprite.sprite, withBack);
  const save = async sprite => request(`/projects/${job.projectId}/input`, { expectedRevision: (await reference()).inputRevision, mode: "sprite", sprite });
  // Saving the same settings keeps the finished task as the current version.
  assert.equal((await save(withBack)).status, 200);
  assert.equal((await reference()).inputVersions.sprite, job.id);
  // Failure path: 横版 has no back facing; the refused draft changes nothing.
  const wrong = await save({ ...withBack, view: "platformer" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /横版不提供背面朝向/);
  assert.deepEqual((await reference()).inputs.sprite.sprite, withBack);
  // Turning the back facing off is a change of settings: the draft keeps it and the next start is a new version; the finished task keeps its own.
  const frontOnly = { ...withBack };
  delete frontOnly.back;
  assert.equal((await save(frontOnly)).status, 200);
  const restored = await reference();
  assert.deepEqual(restored.inputs.sprite.sprite, frontOnly);
  assert.equal(restored.inputVersions.sprite, "new");
  assert.deepEqual((await request(`/jobs/${job.id}`)).body.sprite, withBack);
});
