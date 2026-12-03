import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createBridge } from "../bridge/server.mjs";
import { decodeImage } from "../bridge/http.mjs";
import { createProjectStore, projectIdFor } from "../bridge/projects.mjs";

import { createImageStore } from "../bridge/images.mjs";
import { mkdir } from "node:fs/promises";
const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=";
const otherImage = "data:image/jpeg;base64,/9j/2Q==";
const result = { title: "模板项目", observations: ["观察"], promptZh: "中文提示词", promptEn: "English prompt", negativePrompt: "排除项", uncertainties: [] };
const post = (body) => ({ method: "POST", body: JSON.stringify(body) });

async function setup(t, options = {}, prepare) {
  const dir = await mkdtemp(join(tmpdir(), "alchemy-projects-"));
  const skillPath = join(dir, "SKILL.md");
  await writeFile(join(dir, "model-settings.json"), JSON.stringify({ model: "test-model", accountKey: "test" }));
  await writeFile(skillPath, "---\nname: alchemy\n---\nTest skill");
  if (prepare) await prepare(dir);
  let app;
  async function start() {
    app = await createBridge({ dataDir: dir, skillPath, agentOverrides: { codex: { cli: { close() {} } } }, generationContext: async () => ({ model: 'test-model', provider: 'fixture', reasoningEffort: 'low', codexGeneration: true }), agent: async () => result, generator: async () => ({ ...decodeImage(image) }), ...options });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
  }
  async function close() {
    app.server.closeAllConnections();
    await new Promise((resolve) => app.server.close(resolve));
  }
  await start();
  t.after(async () => { await close(); await rm(dir, { recursive: true, force: true }); });
  return {
    dir,
    restart: async () => { await close(); await start(); },
    request: (path, options = {}) => fetch(`http://127.0.0.1:${app.server.address().port}${path}`, { ...options, headers: { Authorization: `Bearer ${app.token}`, "Content-Type": "application/json", ...options.headers } }),
  };
}

async function settled(request, id) {
  for (let i = 0; i < 100; i++) {
    const job = await (await request(`/jobs/${id}`)).json();
    if (job.status !== "running" && !job.generations?.some((item) => item.status === "running") && !(await (await request("/health")).json()).active) return job;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("Job did not settle");
}


const variant = name => `data:image/png;base64,${Buffer.concat([decodeImage(image).bytes, Buffer.from(name)]).toString("base64")}`;

for (const mode of ["reenact", "multi-reenact"]) test(`${mode} restores legacy order, isolates edits and preserves historical generation snapshots`, async t => {
  const calls = [];
  const { request, restart, dir } = await setup(t, { generator: async args => { calls.push(args); return decodeImage(image); } });
  const subjects = [{ id: "person", role: "人物", detail: "身份", subjectImage: image }, { id: "bag", role: "物品", detail: "手持", subjectImage: otherImage }];
  const count = mode === "reenact" ? 1 : 2;
  const composition = mode === "reenact" ? { subjectImage: otherImage } : { subjects };
  const created = await (await request("/jobs", post({ image, mode, referenceIndex: count, instruction: "融合", reenact: composition }))).json();
  await settled(request, created.id);
  assert.equal((await request(`/jobs/${created.id}/generations`, post({ language: "zh" }))).status, 202);
  const completed = await settled(request, created.id);
  const jobFile = join(dir, "records", `${created.id}.json`);
  const projectFile = join(dir, "records", `project-${created.projectId}.json`);
  const legacy = JSON.parse(await readFile(jobFile));
  delete legacy.referenceIndex;
  delete legacy.generations[0].referenceIndex;
  if (mode === "multi-reenact") legacy.generations[0].subjects.push({ ...legacy.reenact.subjects[1], id: "extra" });
  const historicalCount = mode === "multi-reenact" ? count + 1 : count;
  await writeFile(jobFile, JSON.stringify(legacy));
  const project = JSON.parse(await readFile(projectFile));
  delete project.inputs[mode].referenceIndex;
  await writeFile(projectFile, JSON.stringify(project));
  await restart();
  const path = `/projects/${created.projectId}`;
  const restored = await (await request(`${path}/reference`)).json();
  assert.equal(restored.inputs[mode].referenceIndex, count);
  assert.equal((await (await request(`/jobs/${created.id}/reference`)).json()).referenceIndex, historicalCount);
  const generationPath = `/jobs/${created.id}/generations/${completed.generations[0].id}/reference`;
  assert.equal((await (await request(generationPath)).json()).referenceIndex, historicalCount);
  assert.equal((await request(`/jobs/${created.id}/generations`, post({ language: "zh" }))).status, 202);
  const generated = await settled(request, created.id);
  assert.equal(calls.at(-1).referenceIndex, count);
  assert.equal(generated.generations.at(-1).referenceIndex, count);
  for (const referenceIndex of [-1, count + 1, null, "0"])
    assert.equal((await request(`${path}/input`, post({ expectedRevision: restored.inputRevision, mode, instruction: "融合", ...composition, referenceIndex }))).status, 400);
  const edited = await (await request(`${path}/input`, post({ expectedRevision: restored.inputRevision, mode, instruction: "融合", ...composition }))).json();
  assert.equal(edited.inputs[mode].referenceIndex, 0, "new input without a position defaults to reference first");
  assert.equal(edited.inputVersions[mode], "new", "changing only image order invalidates the old prompt");
  assert.equal((await request(`${path}/input`, post({ expectedRevision: restored.inputRevision, mode, instruction: "融合", ...composition, referenceIndex: count }))).status, 409);
  await restart();
  assert.equal((await (await request(`${path}/reference`)).json()).inputs[mode].referenceIndex, 0);
  assert.equal((await (await request(generationPath)).json()).referenceIndex, historicalCount, "current edits never rewrite historical input numbering");
  assert.equal((await (await request(`/jobs/${created.id}`)).json()).result.promptZh, result.promptZh);
});

test("edited inputs keep project identity, historical snapshots and restart state", async t => {
  const { request, restart } = await setup(t);
  const project = await (await request("/projects", post({ image }))).json();
  const first = await (await request("/jobs", post({ projectId: project.id, image, mode: "recreate", inputRevision: 0 }))).json();
  await settled(request, first.id);
  const path = `/projects/${project.id}`, rotated = variant("rotated");
  const changed = await request(`${path}/input`, post({ expectedRevision: 1, image: rotated, mode: "recreate", instruction: "rotate" }));
  assert.equal(changed.status, 200);
  const selection = await changed.json();
  assert.equal(selection.projectId, project.id);
  assert.equal(selection.id, `${project.id}:2`);
  assert.equal(selection.inputRevision, 2);
  assert.equal(selection.image, rotated);
  assert.deepEqual(Object.values(selection.inputVersions), Array(5).fill("new"));
  assert.equal((await request("/jobs", post({ projectId: project.id, image: rotated, mode: "recreate", inputRevision: 0 }))).status, 409);
  assert.equal((await request("/jobs", post({ projectId: project.id, image, mode: "recreate", inputRevision: 2 }))).status, 400);
  const second = await (await request("/jobs", post({ projectId: project.id, image: rotated, mode: "recreate", inputRevision: 2 }))).json();
  await settled(request, second.id);
  const historical = await (await request("/jobs", post({ projectId: project.id, image, mode: "recreate", referenceJobId: first.id, inputRevision: 3 }))).json();
  await settled(request, historical.id);
  assert.equal((await (await request(`${path}/reference`)).json()).inputVersions.recreate, second.id);
  assert.equal((await (await request(`/jobs/${first.id}/reference`)).json()).image, image);
  assert.equal((await (await request(`/jobs/${second.id}/reference`)).json()).image, rotated);
  assert.equal((await (await request("/projects", post({ image }))).json()).id, project.id);
  assert.equal((await (await request(`${path}/reference`)).json()).image, rotated);
  await restart();
  assert.equal((await (await request("/projects")).json()).length, 1);
  assert.equal((await (await request(path)).json()).jobCount, 3);
  assert.equal((await (await request(`${path}/reference`)).json()).image, rotated);
  assert.equal((await (await request(`/jobs/${historical.id}`)).json()).projectId, project.id);
});

test("draft roles survive restart, and collection respects current inputs and shared images", async t => {
  const { request, restart, dir } = await setup(t);
  const rotated = variant("rotated"), subject = variant("subject");
  const project = await (await request("/projects", post({ image }))).json();
  const shared = await (await request("/projects", post({ image: rotated }))).json();
  const path = `/projects/${project.id}`;
  const subjects = [{ id: "person", role: "人物", detail: "保留", subjectImage: subject }];
  const updated = await request(`${path}/input`, post({ expectedRevision: 0, image: rotated, mode: "multi-reenact", instruction: "", subjects }));
  assert.equal(updated.status, 200);
  assert.deepEqual((await updated.json()).inputs["multi-reenact"].subjects, subjects);
  assert.equal((await (await request("/projects")).json()).length, 2);
  assert.equal((await readdir(join(dir, "images"))).length, 2, "unreferenced original is collected");
  await restart();
  assert.deepEqual((await (await request(`${path}/reference`)).json()).inputs["multi-reenact"].subjects, subjects);
  await request("/projects/delete", post({ ids: [shared.id] }));
  assert.equal((await (await request(`${path}/reference`)).json()).image, rotated);
  await request(`${path}/input`, post({ expectedRevision: 1, mode: "multi-reenact", instruction: "", subjects: [] }));
  assert.equal((await readdir(join(dir, "images"))).length, 1);
  const paired = await (await request(`${path}/input`, post({ expectedRevision: 2, mode: "reenact", instruction: "retain", subjectImage: subject }))).json();
  assert.equal(paired.inputs.reenact.subjectImage, subject);
  await restart();
  assert.equal((await (await request(`${path}/reference`)).json()).inputs.reenact.subjectImage, subject);
});

test("input updates validate complete requests and reject concurrent stale writes", async t => {
  const { request } = await setup(t);
  const project = await (await request("/projects", post({ image }))).json();
  const path = `/projects/${project.id}/input`;
  for (const extra of [{ expectedRevision: -1 }, { expectedRevision: "0" }, { mode: "invalid" }, { instruction: null }, { image: "invalid" }, { subjectImage: "invalid", mode: "reenact" }, { subjects: [null], mode: "multi-reenact" }])
    assert.equal((await request(path, post({ expectedRevision: 0, mode: "recreate", instruction: "", ...extra }))).status, 400);
  const responses = await Promise.all(["one", "two"].map(instruction => request(path, post({ expectedRevision: 0, mode: "recreate", instruction }))));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  assert.equal((await (await request(`/projects/${project.id}/reference`)).json()).inputRevision, 1);
});

test("failed project input persistence does not alter the in-memory selection", async t => {
  const dir = await mkdtemp(join(tmpdir(), "qc-input-failure-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const images = await createImageStore(dir);
  const store = await createProjectStore({ dataDir: dir, jobs: new Map(), images });
  const project = await store.register(decodeImage(image));
  const file = join(dir, `project-${project.id}.json`);
  await rm(file);
  await mkdir(file);
  await assert.rejects(store.saveInput(project.id, { image: decodeImage(otherImage), mode: "recreate", input: { instruction: "new" } }));
  assert.equal((await store.reference(project.id)).image, image);
  assert.equal(store.summary(project.id).inputRevision, 0);
});

test("late task completion cannot restore replaced inputs or their selected version", async t => {
  let finish;
  const { request, restart } = await setup(t, { agent: () => new Promise(resolve => { finish = resolve; }) });
  const job = await (await request("/jobs", post({ image, mode: "recreate" }))).json();
  const path = `/projects/${job.projectId}`;
  const rotated = variant("while-running");
  assert.equal((await request(`${path}/input`, post({ expectedRevision: 1, image: rotated, mode: "recreate", instruction: "" }))).status, 200);
  finish(result);
  await settled(request, job.id);
  await restart();
  const selection = await (await request(`${path}/reference`)).json();
  assert.equal(selection.image, rotated);
  assert.equal(selection.inputVersions.recreate, "new");
  assert.equal((await (await request(`/jobs/${job.id}/reference`)).json()).image, image);
});

test("paired subject edits preserve prompt selection while changed instructions invalidate it", async t => {
  const { request } = await setup(t);
  const job = await (await request("/jobs", post({ image, mode: "reenact", instruction: "same", reenact: { subjectImage: otherImage } }))).json();
  await settled(request, job.id);
  const path = `/projects/${job.projectId}/input`;
  const saved = await (await request(path, post({ expectedRevision: 1, mode: "reenact", instruction: "same", subjectImage: variant("new subject") }))).json();
  assert.equal(saved.inputVersions.reenact, job.id);
  const edited = await (await request(path, post({ expectedRevision: 2, mode: "reenact", instruction: "different", subjectImage: otherImage }))).json();
  assert.equal(edited.inputVersions.reenact, "new");
  const foreign = await (await request("/jobs", post({ image: variant("foreign"), mode: "recreate" }))).json();
  await settled(request, foreign.id);
  assert.equal((await request("/jobs", post({ projectId: job.projectId, referenceJobId: foreign.id, inputRevision: 3, image: variant("foreign"), mode: "recreate" }))).status, 400);
});

test("new task submission commits its current instruction and subjects without reverting saved edits", async t => {
  const { request, restart } = await setup(t);
  const project = await (await request("/projects", post({ image }))).json();
  const path = `/projects/${project.id}`;
  await request(`${path}/input`, post({ expectedRevision: 0, mode: "reenact", instruction: "old", subjectImage: otherImage }));
  const job = await (await request("/jobs", post({ projectId: project.id, inputRevision: 1, image, mode: "reenact", instruction: "new", reenact: { subjectImage: variant("new") } }))).json();
  await settled(request, job.id);
  await restart();
  const selected = await (await request(`${path}/reference`)).json();
  assert.equal(selected.inputRevision, 2);
  assert.equal(selected.inputVersions.reenact, job.id);
  assert.deepEqual(selected.inputs.reenact, { instruction: "new", subjectImage: variant("new"), referenceIndex: 0 });
  assert.equal((await request(`${path}/input`, post({ expectedRevision: 1, mode: "reenact", instruction: "stale", subjectImage: otherImage }))).status, 409);
  assert.equal((await (await request(`${path}/reference`)).json()).inputs.reenact.instruction, "new");
});

for (const automatic of [false, true]) test(`failure selecting a new ${automatic ? "automatic" : "reverse"} task leaves a persisted failed task and no running controller`, async t => {
  const { default: fs } = await import("node:fs");
  const { syncBuiltinESMExports } = await import("node:module");
  const { request, dir, restart } = await setup(t);
  const project = await (await request("/projects", post({ image }))).json();
  const rename = fs.promises.rename;
  fs.promises.rename = async (source, target) => {
    if (target === join(dir, "records", `project-${project.id}.json`))
      throw Object.assign(new Error("simulated input selection failure"), { code: "EIO" });
    return rename(source, target);
  };
  syncBuiltinESMExports();
  try {
    assert.equal((await request("/jobs", post({ projectId: project.id, image, mode: "recreate", ...(automatic ? { generation: { language: "zh" } } : {}) }))).status, 500);
  } finally {
    fs.promises.rename = rename;
    syncBuiltinESMExports();
  }
  const jobs = await (await request("/jobs")).json();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].status, "failed");
  if (automatic) {
    assert.equal(jobs[0].autoGeneration.status, "failed");
    assert.match(jobs[0].autoGeneration.error, /未启动/);
    assert.equal((await (await request("/task-feed")).json()).tasks[0].status, "failed");
  }
  assert.equal((await (await request("/health")).json()).active, 0);
  assert.equal(JSON.parse(await readFile(join(dir, "records", `${jobs[0].id}.json`))).status, "failed");
  await restart();
  assert.equal((await (await request(`/jobs/${jobs[0].id}`)).json()).status, "failed");
});

test("missing draft subjects do not block project opening or independent input repair", async t => {
  const { request, dir } = await setup(t);
  const project = await (await request("/projects", post({ image }))).json();
  const path = `/projects/${project.id}`;
  await request(`${path}/input`, post({ expectedRevision: 0, mode: "reenact", instruction: "", subjectImage: otherImage }));
  const subjects = [{ id: "one", role: "人物", detail: "", subjectImage: variant("kept") }];
  await request(`${path}/input`, post({ expectedRevision: 1, mode: "multi-reenact", instruction: "", subjects }));
  const record = JSON.parse(await readFile(join(dir, "records", `project-${project.id}.json`)));
  await rm(join(dir, "images", record.inputs.reenact.subjectAsset));
  const opened = await request(`${path}/reference`);
  assert.equal(opened.status, 200);
  const selection = await opened.json();
  assert.equal(selection.image, image);
  assert.equal(selection.inputs.reenact.subjectImage, "");
  assert.match(selection.inputs.reenact.subjectError, /主体图/);
  assert.deepEqual(selection.inputs["multi-reenact"].subjects, subjects);
  const independent = await request(`${path}/input`, post({ expectedRevision: 2, image: variant("new reference"), mode: "recreate", instruction: "" }));
  assert.equal(independent.status, 200);
  assert.equal((await independent.json()).image, variant("new reference"));
  const repaired = await request(`${path}/input`, post({ expectedRevision: 3, mode: "reenact", instruction: "", subjectImage: otherImage }));
  assert.equal(repaired.status, 200);
  assert.equal((await repaired.json()).inputs.reenact.subjectImage, otherImage);
});

test("all input modes enforce the same five-megabyte reference limit", async t => {
  const { request } = await setup(t);
  const project = await (await request("/projects", post({ image }))).json();
  const oversized = `data:image/png;base64,${Buffer.concat([decodeImage(image).bytes, Buffer.alloc(5 * 1024 * 1024)]).toString("base64")}`;
  for (const mode of ["style", "recreate", "reenact", "multi-reenact", "session"])
    assert.equal((await request(`/projects/${project.id}/input`, post({ expectedRevision: 0, image: oversized, mode, instruction: "" }))).status, 400);
  assert.equal((await (await request(`/projects/${project.id}/reference`)).json()).inputRevision, 0);
});

const oversizedReference = `data:image/png;base64,${Buffer.concat([decodeImage(image).bytes, Buffer.alloc(5 * 1024 * 1024)]).toString("base64")}`;
const failure = async response => ({ status: response.status, error: (await response.json()).error });

test("user cannot bring a reference over 5 MB into a new project or a project-less reverse", async t => {
  const { request } = await setup(t);
  // Given a reference image just over 5 MB.
  // When the user creates a project from it, Then it is refused with the reference limit.
  assert.deepEqual(await failure(await request("/projects", post({ image: oversizedReference }))), { status: 400, error: "参考图最多 5 MB，请压缩后重试" });
  // When the user starts any path without a project, Then the reference enters the same way and is refused.
  for (const mode of ["style", "recreate"])
    assert.deepEqual(await failure(await request("/jobs", post({ image: oversizedReference, mode }))), { status: 400, error: "参考图最多 5 MB，请压缩后重试" }, mode);
  // Then nothing was stored.
  assert.deepEqual(await (await request("/projects")).json(), []);
});

test("user's older project whose stored reference exceeds 5 MB keeps saving inputs and reversing", async t => {
  // Given a project saved by an older version with a reference over 5 MB.
  let projectId;
  const { request } = await setup(t, {}, async dir => {
    await mkdir(join(dir, "records"), { recursive: true });
    const images = await createImageStore(dir, join(dir, "records"));
    const store = await createProjectStore({ dataDir: join(dir, "records"), legacyDir: dir, jobs: new Map(), images });
    projectId = (await store.register(decodeImage(oversizedReference))).id;
  });
  const path = `/projects/${projectId}`;
  const subjects = [{ id: "person", role: "人物", detail: "", subjectImage: image }, { id: "bag", role: "物品", detail: "", subjectImage: otherImage }];
  // When the user saves a subject input without replacing the reference, Then the stored reference is not rechecked.
  const saved = await request(`${path}/input`, post({ expectedRevision: 0, mode: "reenact", instruction: "重演", subjectImage: otherImage }));
  assert.equal(saved.status, 200);
  assert.equal((await request(`${path}/input`, post({ expectedRevision: 1, mode: "multi-reenact", instruction: "", subjects }))).status, 200);
  // When the user reverses with that project, Then paired, multi and single-image paths all start.
  for (const body of [{ mode: "reenact", reenact: { subjectImage: otherImage, basePrompt: "重演" } }, { mode: "multi-reenact", reenact: { subjects, basePrompt: "融合" } }, { mode: "recreate" }]) {
    const started = await request("/jobs", post({ projectId, image: oversizedReference, ...body }));
    assert.equal(started.status, 202, body.mode);
    await settled(request, (await started.json()).id);
  }
  // Failure branch: replacing the reference with another oversized image is still refused.
  const revision = (await (await request(`${path}/reference`)).json()).inputRevision;
  const replacement = `data:image/png;base64,${Buffer.concat([decodeImage(image).bytes, Buffer.alloc(5 * 1024 * 1024, 1)]).toString("base64")}`;
  assert.deepEqual(await failure(await request(`${path}/input`, post({ expectedRevision: revision, image: replacement, mode: "recreate", instruction: "" }))),
    { status: 400, error: "参考图最多 5 MB，请压缩后重试" });
});

test("user's 完整复刻 reverse refuses a subject instead of silently dropping it", async t => {
  const { request } = await setup(t);
  // Given a 完整复刻 request that also carries a subject.
  // When it is submitted, Then it is refused with the path's own wording and nothing is stored.
  assert.deepEqual(await failure(await request("/jobs", post({ image, mode: "recreate", reenact: { subjectImage: otherImage, basePrompt: "复刻" } }))), { status: 400, error: "完整复刻不接受主体图" });
  assert.deepEqual(await (await request("/projects")).json(), []);
  // Success branch: the same request without a subject starts.
  const started = await request("/jobs", post({ image, mode: "recreate", instruction: "复刻" }));
  assert.equal(started.status, 202);
  // Let the started task finish writing its records before cleanup removes the data directory.
  await settled(request, (await started.json()).id);
});

test("missing project metadata recovers its stable identity and latest surviving job image", async t => {
  const { request, dir, restart } = await setup(t);
  const first = await (await request("/jobs", post({ image, mode: "recreate" }))).json();
  await settled(request, first.id);
  const path = `/projects/${first.projectId}`;
  const rotated = variant("latest");
  await request(`${path}/input`, post({ expectedRevision: 1, image: rotated, mode: "recreate", instruction: "" }));
  const second = await (await request("/jobs", post({ projectId: first.projectId, image: rotated, mode: "recreate", inputRevision: 2 }))).json();
  await settled(request, second.id);
  const file = join(dir, "records", `project-${first.projectId}.json`);
  await rm(file);
  await restart();
  assert.equal((await (await request("/projects")).json()).length, 1);
  assert.equal((await (await request(path)).json()).jobCount, 2);
  assert.equal((await (await request(`${path}/reference`)).json()).image, rotated);
  assert.equal((await (await request(`/jobs/${second.id}`)).json()).projectId, first.projectId);
  await rm(file);
  for (const asset of [first.imageAsset, second.imageAsset]) await rm(join(dir, "images", asset));
  await restart();
  const projects = await (await request("/projects")).json();
  assert.equal(projects.length, 1);
  assert.equal(projects[0].id, first.projectId);
  assert.equal(projects[0].jobCount, 2);
});

test("editing a historical version with the same reference creates a new mode input without borrowing the latest prompt", async t => {
  const { request, dir, restart } = await setup(t);
  const create = async mode => {
    const job = await (await request("/jobs", post({ image, mode, instruction: "same", ...(mode === "reenact" ? { reenact: { subjectImage: otherImage } } : {}) }))).json();
    await settled(request, job.id);
    return job;
  };
  const first = await create("reenact"), latest = await create("reenact"), unrelated = await create("recreate");
  const path = `/projects/${first.projectId}`;
  const current = await (await request(`${path}/input`, post({ expectedRevision: 3, referenceJobId: latest.id, mode: "reenact", instruction: "same", subjectImage: variant("current edit") }))).json();
  assert.equal(current.inputVersions.reenact, latest.id);
  const historical = await (await request(`${path}/input`, post({ expectedRevision: 4, referenceJobId: first.id, mode: "reenact", instruction: "same", subjectImage: variant("historical edit") }))).json();
  assert.equal(historical.inputVersions.reenact, "new");
  assert.equal(historical.inputVersions.recreate, unrelated.id);
  assert.equal(historical.image, image);
  assert.equal((await request(`${path}/input`, post({ expectedRevision: 5, referenceJobId: "missing", mode: "reenact", instruction: "same" }))).status, 400);
  const recordPath = join(dir, "records", `project-${first.projectId}.json`);
  const record = JSON.parse(await readFile(recordPath));
  delete record.inputVersions;
  await writeFile(recordPath, JSON.stringify(record));
  await restart();
  const legacy = await (await request(`${path}/input`, post({ expectedRevision: 5, referenceJobId: first.id, mode: "reenact", instruction: "same", subjectImage: otherImage }))).json();
  assert.equal(legacy.inputVersions.reenact, "new");
});

for (const legacy of [false, true]) test(`historical submissions preserve current same-image inputs and selection (legacy=${legacy})`, async t => {
  const { request, dir, restart } = await setup(t);
  const create = async instruction => {
    const job = await (await request("/jobs", post({ image, mode: "reenact", instruction, reenact: { subjectImage: otherImage } }))).json();
    await settled(request, job.id);
    return job;
  };
  const first = await create("first"), latest = await create("latest");
  const path = `/projects/${first.projectId}`;
  await request(`${path}/input`, post({ expectedRevision: 2, mode: "reenact", instruction: "latest", subjectImage: variant("draft subject") }));
  if (legacy) {
    const recordPath = join(dir, "records", `project-${first.projectId}.json`);
    const record = JSON.parse(await readFile(recordPath));
    delete record.inputVersions;
    await writeFile(recordPath, JSON.stringify(record));
    await restart();
  }
  const created = await request("/jobs", post({ projectId: first.projectId, referenceJobId: first.id, inputRevision: 3, image, mode: "reenact", instruction: "historical revision", reenact: { subjectImage: image } }));
  assert.equal(created.status, 202);
  const job = await created.json();
  await settled(request, job.id);
  await restart();
  const selection = await (await request(`${path}/reference`)).json();
  assert.equal(selection.inputRevision, 3, "historical submission preserves the current input revision");
  assert.equal(selection.inputVersions.reenact, latest.id);
  assert.deepEqual(selection.inputs.reenact, { instruction: "latest", subjectImage: variant("draft subject"), referenceIndex: 0 });
  assert.equal((await (await request(`/jobs/${job.id}/reference`)).json()).instruction, "historical revision");
  assert.equal((await (await request(path)).json()).jobCount, 3);
});

test("the first legacy paired-subject edit fixes its current version and survives reopening", async t => {
  const { request, dir, restart } = await setup(t);
  const job = await (await request("/jobs", post({ image, mode: "reenact", instruction: "same", reenact: { subjectImage: otherImage } }))).json();
  await settled(request, job.id);
  const file = join(dir, "records", `project-${job.projectId}.json`);
  const record = JSON.parse(await readFile(file));
  delete record.inputs;
  delete record.inputVersions;
  await writeFile(file, JSON.stringify(record));
  await restart();
  const edited = await (await request(`/projects/${job.projectId}/input`, post({ expectedRevision: 1, mode: "reenact", instruction: "same", subjectImage: variant("first edit") }))).json();
  assert.equal(edited.inputVersions.reenact, job.id);
  assert.equal(edited.inputs.reenact.subjectImage, variant("first edit"));
  await restart();
  const reopened = await (await request(`/projects/${job.projectId}/reference`)).json();
  assert.equal(reopened.inputVersions.reenact, job.id);
  assert.equal(reopened.inputs.reenact.subjectImage, variant("first edit"));
});

for (const emptyInput of [true, false]) test(`changing a legacy reference preserves other modes' current composition (saved empty=${emptyInput})`, async t => {
  const dir = await mkdtemp(join(tmpdir(), "qc-input-recovery-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const images = await createImageStore(dir);
  const imageAsset = await images.put(decodeImage(image));
  const initial = await images.put(decodeImage(otherImage));
  const latestSubject = await images.put(decodeImage(variant("latest generation subject")));
  const projectId = "a".repeat(64);
  const referenceJob = { id: "00000000-0000-0000-0000-000000000001", projectId, mode: "reenact", createdAt: "2026-01-01", imageAsset, subjectAsset: initial, instruction: "selected older prompt", generations: [{ subjectAsset: latestSubject }] };
  const newestJob = { ...referenceJob, id: "00000000-0000-0000-0000-000000000002", createdAt: "2026-01-02", instruction: "newer prompt", generations: [] };
  const oldSubjects = [{ id: "one", role: "人物", detail: "", subjectAsset: initial }, { id: "two", role: "物品", detail: "", subjectAsset: initial }];
  const latestSubjects = [...oldSubjects, { ...oldSubjects[1], id: "three" }].map(subject => ({ ...subject, subjectAsset: latestSubject }));
  const multi = { id: "00000000-0000-0000-0000-000000000003", projectId, mode: "multi-reenact", createdAt: "2026-01-03", imageAsset, reenact: { basePrompt: "preserve roles", subjects: oldSubjects }, generations: [{ subjects: latestSubjects }] };
  const style = { ...referenceJob, id: "00000000-0000-0000-0000-000000000004", mode: "style", createdAt: "2026-01-04" };
  await writeFile(join(dir, `project-${projectId}.json`), JSON.stringify({ id: projectId, createdAt: "2026-01-01", updatedAt: "2026-01-04", extension: "png", imageAsset,
    inputVersions: { reenact: referenceJob.id, ...(!emptyInput ? { style: "new" } : {}) }, ...(emptyInput ? { inputs: { style: { instruction: "" } } } : {}) }));
  const store = await createProjectStore({ dataDir: dir, images, jobs: new Map([referenceJob, newestJob, multi, style].map(job => [job.id, job])) });
  await store.saveInput(projectId, { image: decodeImage(variant("rotated")), mode: "recreate", input: { instruction: "rotate" } });
  const selection = await store.reference(projectId);
  assert.equal(selection.inputs.reenact.instruction, "selected older prompt");
  assert.equal(selection.inputs.reenact.referenceIndex, 1);
  assert.equal(selection.inputs.reenact.subjectImage, variant("latest generation subject"));
  assert.equal(selection.inputs["multi-reenact"].instruction, "preserve roles");
  assert.equal(selection.inputs["multi-reenact"].referenceIndex, 3);
  assert.deepEqual(selection.inputs["multi-reenact"].subjects.map(subject => subject.subjectImage), Array(3).fill(variant("latest generation subject")));
  assert.deepEqual(selection.inputs.style, emptyInput ? { instruction: "", referenceIndex: 0 } : undefined);
  assert.deepEqual(Object.values(selection.inputVersions), Array(5).fill("new"));
});

test("post-commit collection failure does not turn a saved input into a failed request", async t => {
  const { default: fs } = await import("node:fs");
  const { syncBuiltinESMExports } = await import("node:module");
  const { request, dir } = await setup(t);
  const project = await (await request("/projects", post({ image }))).json();
  const remove = fs.promises.rm;
  const obsolete = join(dir, "images", project.imageAsset);
  fs.promises.rm = async (file, options) => {
    if (file === obsolete) throw Object.assign(new Error("simulated collection failure"), { code: "EIO" });
    return remove(file, options);
  };
  syncBuiltinESMExports();
  try {
    const response = await request(`/projects/${project.id}/input`, post({ expectedRevision: 0, image: variant("replacement"), mode: "recreate", instruction: "" }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).inputRevision, 1);
  } finally {
    fs.promises.rm = remove;
    syncBuiltinESMExports();
  }
  assert.equal((await (await request(`/projects/${project.id}/reference`)).json()).image, variant("replacement"));
  assert.equal((await readdir(join(dir, "images"))).length, 2);
  const job = await (await request("/jobs", post({ projectId: project.id, inputRevision: 1, image: variant("replacement"), mode: "recreate" }))).json();
  await settled(request, job.id);
  await request("/projects", post({ image: variant("replacement") }));
  assert.equal((await readdir(join(dir, "images"))).length, 1, "pending collection retries when the next task settles");
});

test("session history keeps immutable sources while input edits and reference changes stay in the current project", async t => {
  const firstId = "11111111-1111-4111-8111-111111111111", nextId = "22222222-2222-4222-8222-222222222222";
  const sources = ids => ids.map(id => ({ id, title: id === firstId ? "第一篇小说" : "第二篇小说", updatedAt: 1 }));
  const sessions = {
    metadata: async ids => sources(ids),
    capture: async (sources, { jobId }) => ({ sources, jobId, capturedAt: "2026-10-05T00:00:00.000Z", hash: jobId, messageCount: 1, attachmentCount: 0, messages: [{ threadId: sources[0].id, role: "user", text: "故事正文" }] }),
  };
  const { request, restart } = await setup(t, { sessions });
  const first = await (await request("/jobs", post({ image, mode: "session", instruction: "配图", sessionIds: [firstId] }))).json();
  await settled(request, first.id);
  const path = `/projects/${first.projectId}`;
  const latest = await (await request("/jobs", post({ projectId: first.projectId, inputRevision: 1, image, mode: "session", instruction: "配图", sessionIds: [nextId] }))).json();
  await settled(request, latest.id);
  const unrelated = await (await request("/jobs", post({ projectId: first.projectId, inputRevision: 2, image, mode: "recreate", instruction: "复刻" }))).json();
  await settled(request, unrelated.id);
  const historical = await (await request(`${path}/input`, post({ expectedRevision: 3, referenceJobId: first.id, mode: "session", instruction: "配图", sessionIds: [firstId] }))).json();
  assert.equal(historical.inputVersions.session, "new");
  assert.equal(historical.inputVersions.recreate, unrelated.id);
  assert.deepEqual(historical.inputs.session.sessions, sources([firstId]));
  const oldRerun = await (await request("/jobs", post({ projectId: first.projectId, referenceJobId: first.id, inputRevision: 4, image, mode: "session", instruction: "历史另稿", sessionIds: [firstId] }))).json();
  await settled(request, oldRerun.id);
  assert.equal((await (await request(`${path}/reference`)).json()).inputRevision, 4, "historical rerun cannot overwrite current input");
  const current = await (await request("/jobs", post({ projectId: first.projectId, inputRevision: 4, image, mode: "session", instruction: "配图", sessionIds: [nextId] }))).json();
  await settled(request, current.id);
  const replaced = await (await request(`${path}/input`, post({ expectedRevision: 5, image: variant("new reference"), mode: "recreate", instruction: "" }))).json();
  assert.equal(replaced.inputVersions.session, "new");
  assert.deepEqual(replaced.inputs.session.sessions, sources([nextId]));
  await restart();
  const restored = await (await request(`${path}/reference`)).json();
  assert.equal(restored.inputRevision, 6);
  assert.deepEqual(restored.inputs.session.sessions, sources([nextId]));
  assert.deepEqual((await (await request(`/jobs/${first.id}/reference`)).json()).sessions, sources([firstId]));
  assert.deepEqual((await (await request(`/jobs/${latest.id}/reference`)).json()).sessions, sources([nextId]));
});

test("task completion publishes its committed record even when project metadata cannot be written", async t => {
  const { default: fs } = await import("node:fs");
  const { syncBuiltinESMExports } = await import("node:module");
  let finish;
  const { request, dir, restart } = await setup(t, { agent: () => new Promise(resolve => { finish = resolve; }) });
  const job = await (await request("/jobs", post({ image, mode: "recreate" }))).json();
  const rename = fs.promises.rename;
  fs.promises.rename = async (source, target) => {
    if (target === join(dir, "records", `project-${job.projectId}.json`))
      throw Object.assign(new Error("simulated project metadata failure"), { code: "EIO" });
    return rename(source, target);
  };
  syncBuiltinESMExports();
  try {
    finish(result);
    await settled(request, job.id);
    const committed = JSON.parse(await readFile(join(dir, "records", `${job.id}.json`)));
    assert.equal(committed.status, "completed");
    const feed = await (await request("/task-feed")).json();
    assert.equal(feed.tasks.find(task => task.id === job.id).status, committed.status);
  } finally {
    fs.promises.rename = rename;
    syncBuiltinESMExports();
  }
  await restart();
  assert.equal((await (await request(`/jobs/${job.id}`)).json()).status, "completed");
});

test("project input revision is checked inside its edit queue without an HTTP lock", async t => {
  const dir = await mkdtemp(join(tmpdir(), "reframe-input-cas-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const images = await createImageStore(dir);
  const store = await createProjectStore({ dataDir: dir, jobs: new Map(), images });
  const project = await store.register(decodeImage(image));
  const results = await Promise.allSettled(["first", "stale"].map(instruction => store.saveInput(project.id, {
    mode: "recreate", input: { instruction }, expectedRevision: 0,
  })));
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].status, "rejected");
  assert.equal(results[1].reason.status, 409);
  assert.equal(store.summary(project.id).inputRevision, 1);
  assert.equal((await store.reference(project.id)).inputs.recreate.instruction, "first");
});

test("failed terminal rename records an explicit failure and agrees with feed after restart", async t => {
  const { default: fs } = await import("node:fs");
  const { syncBuiltinESMExports } = await import("node:module");
  let finish;
  const { request, dir, restart } = await setup(t, { agent: () => new Promise(resolve => { finish = resolve; }) });
  const job = await (await request("/jobs", post({ image, mode: "recreate" }))).json();
  const rename = fs.promises.rename;
  let failed = false;
  fs.promises.rename = async (source, target) => {
    if (!failed && target === join(dir, "records", `${job.id}.json`)) {
      failed = true;
      throw Object.assign(new Error("simulated terminal commit failure"), { code: "EIO" });
    }
    return rename(source, target);
  };
  syncBuiltinESMExports();
  try {
    finish(result);
    await settled(request, job.id);
    const terminal = await (await request(`/jobs/${job.id}`)).json();
    assert.equal(failed, true);
    assert.equal(terminal.status, "failed");
    assert.match(terminal.error, /未能保存/);
    assert.equal(JSON.parse(await readFile(join(dir, "records", `${job.id}.json`))).status, "failed");
    assert.equal((await (await request("/task-feed")).json()).tasks.find(task => task.id === job.id).status, "failed");
  } finally {
    fs.promises.rename = rename;
    syncBuiltinESMExports();
  }
  await restart();
  assert.equal((await (await request(`/jobs/${job.id}`)).json()).status, "failed");
});
