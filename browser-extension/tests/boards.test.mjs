import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import sharp from "sharp";
import { createBridge } from "../bridge/server.ts";
import { MAX_AGENT_SESSIONS } from "../bridge/agent-gate.ts";
import { decodeImage } from "../bridge/http.ts";

const result = { title: "board", promptZh: "一只猫", promptEn: "A cat", negativePrompt: "", observations: [], uncertainties: [] };
const png = async (width, height, color) => `data:image/png;base64,${(await sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer()).toString("base64")}`;
const waitFor = async (fn, what = "condition") => {
  for (let i = 0; i < 400; i++) { const value = await fn(); if (value) return value; await new Promise(r => setTimeout(r, 10)); }
  assert.fail(`timed out: ${what}`);
};

// A real bridge on a temporary folder whose reverses and images each wait until the test settles them.
async function setup(t, { count = 3, sizes, magpie, sessions } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "reframe-boards-")), skillPath = join(dir, "SKILL.md");
  await writeFile(skillPath, "test");
  const reverse = [], generation = [];
  const hold = calls => args => new Promise((resolve, reject) => { calls.push({ args, resolve, reject }); args.signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }); });
  const models = { busy: false, selectedModel: "test", selection: () => ({ model: "test", reasoningEffort: "low" }), invalidate: async () => {}, close() {} };
  const options = { dataDir: dir, skillPath, agentOverrides: { codex: { models, cli: { close() {} } } }, agentGate: { spacingMs: 0 },
    generationContext: async () => ({ model: "test", provider: "fixture", reasoningEffort: "low", codexGeneration: true }),
    agent: hold(reverse), generator: hold(generation), apiGenerator: hold(generation),
    magpieInspector: async () => ({ version: "test", models: [{ id: "fixture/gpt-image-2" }] }),
    compatibility: { getCompatibility: async () => ({}), snapshot: () => ({}) }, ...(sessions ? { sessions } : {}) };
  let app = await createBridge(options);
  app.server.listen(0, "127.0.0.1"); await once(app.server, "listening");
  const request = async (path, body) => {
    const res = await fetch(`http://127.0.0.1:${app.server.address().port}${path}`, { method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${app.token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() };
  };
  t.after(async () => {
    for (const call of [...reverse, ...generation]) call.reject(new Error("cleanup"));
    app.server.closeAllConnections(); await new Promise(r => app.server.close(r)); await new Promise(r => setTimeout(r, 50));
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  if (magpie) {
    await request("/image-models", { baseUrl: "http://127.0.0.1:3425" });
    assert.equal((await request("/image-settings", { provider: "magpie", baseUrl: "http://127.0.0.1:3425", model: "fixture/gpt-image-2" })).status, 200);
  }
  const projects = [];
  for (let i = 0; i < count; i++) {
    const [width, height] = sizes?.[i] ?? [1, 1];
    const created = await request("/projects", { image: await png(width, height, { r: i * 20, g: 10, b: 200 - i }) });
    assert.equal(created.status, 200);
    projects.push(created.body.id);
  }
  const subject = await png(4, 4, "#00ff00");
  const board = async (body = {}) => (await request("/boards", { name: "测试灵感板", projectIds: projects, ...body })).body;
  // Save settings (and a subject) on a board, returning its new revision.
  const configure = async (value, { settings, subject: subjectBody } = {}) => {
    const saved = await request(`/boards/${value.id}`, { expectedRevision: value.revision, ...(settings ? { settings } : {}), ...(subjectBody ? { subject: subjectBody } : {}) });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    return saved.body;
  };
  const runs = async id => (await request(`/boards/${id}`)).body.runs;
  const settled = async id => waitFor(async () => { const [run] = await runs(id); return run?.items.every(item => !["queued", "running"].includes(item.status)) && run; }, "run settled");
  return { dir, request, reverse, generation, projects, subject, board, configure, runs, settled,
    restart: async () => {
      app.server.closeAllConnections(); await new Promise(r => app.server.close(r)); await new Promise(r => setTimeout(r, 50));
      app = await createBridge(options); app.server.listen(0, "127.0.0.1"); await once(app.server, "listening");
    } };
}

const reenact = { mode: "reenact", paths: { reenact: { instruction: "以主体图提供主体身份，以参考图提供风格" } }, count: 2 };

test("user builds a board of references, reorders and renames it, and an edit from an older revision is refused", async t => {
  const s = await setup(t);
  // Given a new board of 3 references, Then it keeps them in order with default settings.
  const created = await s.board();
  assert.deepEqual(created.members.map(item => item.projectId), s.projects);
  assert.equal(created.settings.mode, "reenact");
  assert.deepEqual((await s.request("/boards")).body.map(item => item.id), [created.id]);
  // When the user reorders and renames it, Then the board saves a new revision.
  const reordered = await s.request(`/boards/${created.id}`, { expectedRevision: created.revision, name: "  人像  ", projectIds: [s.projects[2], s.projects[0], s.projects[1]] });
  assert.equal(reordered.status, 200);
  assert.equal(reordered.body.name, "人像");
  assert.deepEqual(reordered.body.projectIds, [s.projects[2], s.projects[0], s.projects[1]]);
  // When another window saves with the revision it read before, Then it is refused and nothing changes.
  const stale = await s.request(`/boards/${created.id}`, { expectedRevision: created.revision, projectIds: [] });
  assert.deepEqual([stale.status, stale.body.error], [409, "灵感板已在其他窗口更新，请重新打开"]);
  // When adding from the project library, Then only new references are appended and no revision is needed.
  const added = await s.request(`/boards/${created.id}/add`, { projectIds: [s.projects[1]] });
  assert.deepEqual(added.body.projectIds, reordered.body.projectIds);
  // Invalid names, duplicates, unknown projects and modes outside the board are refused.
  for (const [body, error] of [
    [{ name: " " }, "灵感板名称须为 1–40 字"],
    [{ projectIds: [s.projects[0], s.projects[0]] }, "灵感板包含重复的参考图"],
    [{ projectIds: ["0".repeat(64)] }, "项目不存在，请刷新后重试"],
    [{ settings: { mode: "multi-reenact" } }, "灵感板只支持主体重演、提取风格和完整复刻"],
    [{ settings: { paths: { style: { variant: "figure" } } } }, "只有主体重演可以选择身材重建"],
    [{ settings: { count: 9 } }, "生图数量须为 1–8 的整数"],
  ]) assert.equal((await s.request(`/boards/${created.id}`, { expectedRevision: reordered.body.revision, ...body })).body.error, error, JSON.stringify(body));
  // The board survives a restart.
  await s.restart();
  assert.equal((await s.request(`/boards/${created.id}`)).body.name, "人像");
});

test("user runs a board in 主体重演: each reference reverses alone with the subject, images go only into each project's history", async t => {
  const s = await setup(t);
  const board = await s.configure(await s.board(), { settings: reenact, subject: { mode: "reenact", image: s.subject } });
  assert.ok(board.subjects.reenact);
  assert.equal((await s.request(`/boards/${board.id}/subject?mode=reenact`)).body.image.startsWith("data:image/png;base64,"), true);
  // Given a manual reverse running on the first project, When the user previews the run, Then every reference can take part.
  const manual = await s.request("/jobs", { image: (await s.request(`/projects/${s.projects[0]}/reference`)).body.image, projectId: s.projects[0], mode: "recreate" });
  assert.equal(manual.status, 202);
  const preview = await s.request(`/boards/${board.id}/runs/preview`, { expectedRevision: board.revision });
  assert.equal(preview.status, 200);
  assert.deepEqual([preview.body.reverses, preview.body.images, preview.body.items.every(item => item.eligible)], [3, 6, true]);
  // When the user runs it, Then each reference reverses in its own call with the board's subject and instruction, alongside the manual task.
  const started = await s.request(`/boards/${board.id}/runs`, { requestId: "run-1", expectedRevision: board.revision });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.deepEqual([started.body.mode, started.body.count, started.body.hasSubject], ["reenact", 2, true]);
  await waitFor(() => s.reverse.length === 4, "3 board reverses");
  const boardCalls = s.reverse.slice(1);
  assert.ok(boardCalls.every(call => call.args.mode === "reenact" && call.args.subjectImagePath && call.args.basePrompt === "以主体图提供主体身份，以参考图提供风格" && call.args.referenceIndex === 0));
  assert.equal(new Set(boardCalls.map(call => call.args.imagePath)).size, 3);
  // The same request returns the same run.
  assert.equal((await s.request(`/boards/${board.id}/runs`, { requestId: "run-1", expectedRevision: board.revision })).body.id, started.body.id);
  // When the reverses finish, Then each asks for 2 images, at batch priority.
  for (const call of boardCalls) call.resolve(result);
  // Codex draws at most 4 at once; the others start as images finish.
  await waitFor(() => s.generation.length === MAX_AGENT_SESSIONS, "4 images");
  await new Promise(resolve => setTimeout(resolve, 50)); assert.equal(s.generation.length, MAX_AGENT_SESSIONS);
  await waitFor(() => { for (const call of s.generation) call.resolve(decodeImage(s.subject)); return s.generation.length === 6; }, "6 images");
  // Each image follows its reference's ratio, which Codex receives in the prompt.
  assert.ok(s.generation.every(call => call.args.prompt.includes("输出画面宽高比例与参考图一致：1:1")), s.generation[0].args.prompt);
  for (const call of s.generation) call.resolve(decodeImage(s.subject));
  const run = await s.settled(board.id);
  assert.deepEqual(run.items.map(item => [item.status, item.reversed, item.images.length, item.images.every(image => image.status === "completed")]), Array(3).fill(["completed", true, 2, true]));
  // Then the new versions are only history: a path that had no version stays empty, so neither the workspace
  // nor the project's input falls back to the board's version as the newest one.
  for (const projectId of s.projects.slice(1)) {
    const project = (await s.request(`/projects/${projectId}/reference`)).body;
    assert.equal(project.inputVersions.reenact, "new");
    assert.equal(project.inputRevision, 0);
    assert.equal(project.inputs?.reenact?.instruction, undefined, JSON.stringify(project.inputs));
    assert.equal(project.inputs?.reenact?.subjectAsset, undefined);
  }
  const job = (await s.request(`/jobs/${run.items[1].jobId}`)).body;
  assert.deepEqual([job.batchId, job.mode, job.reenact.basePrompt, job.generations.length], [run.id, "reenact", "以主体图提供主体身份，以参考图提供风格", 2]);
  s.reverse[0].resolve(result);
});

test("user compares a run's result with the reference that run used, even after the project's reference is replaced", async t => {
  // Given a finished 完整复刻 run of one reference, When the project's reference is replaced afterwards,
  // Then the run still shows the reference it reversed, and a reference not in the run is not found.
  const s = await setup(t, { count: 1, sizes: [[2, 2]] });
  const board = await s.configure(await s.board(), { settings: { mode: "recreate", count: 1 } });
  const before = (await s.request(`/projects/${s.projects[0]}/thumbnail?reference=1`)).body.image;
  const started = await s.request(`/boards/${board.id}/runs`, { requestId: "run-1", expectedRevision: board.revision });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitFor(() => s.reverse.length === 1, "reverse");
  s.reverse[0].resolve(result);
  await waitFor(() => s.generation.length === 1, "image");
  s.generation[0].resolve(decodeImage(s.subject));
  const run = await s.settled(board.id);
  const project = (await s.request(`/projects/${s.projects[0]}/reference`)).body;
  const replaced = await s.request(`/projects/${s.projects[0]}/input`, { expectedRevision: project.inputRevision, image: await png(6, 3, "#ff0000"), mode: "recreate", instruction: "换图" });
  assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
  const after = (await s.request(`/projects/${s.projects[0]}/thumbnail?reference=1`)).body.image;
  assert.notEqual(after, before);
  const shown = await s.request(`/batches/${run.id}/references/${s.projects[0]}/thumbnail`);
  assert.equal(shown.status, 200, JSON.stringify(shown.body));
  assert.equal(shown.body.image, before);
  assert.equal((await s.request(`/batches/${run.id}/references/${"f".repeat(64)}/thumbnail`)).status, 404);
});

test("user retries a failed reverse after the project's reference was replaced: the retry reverses the reference that run used", async t => {
  // Given a 完整复刻 run whose reverse failed, When the project's reference is replaced and the user retries,
  // Then the retry reverses the run's original reference, not the replacement.
  const s = await setup(t, { count: 1, sizes: [[2, 2]] });
  const board = await s.configure(await s.board(), { settings: { mode: "recreate", count: 1 } });
  const first = (await s.request(`/boards/${board.id}/runs`, { requestId: "first", expectedRevision: board.revision })).body;
  await waitFor(() => s.reverse.length === 1, "reverse");
  s.reverse[0].reject(new Error("逆向失败"));
  const failed = await s.settled(board.id);
  const project = (await s.request(`/projects/${s.projects[0]}/reference`)).body;
  const replaced = await s.request(`/projects/${s.projects[0]}/input`, { expectedRevision: project.inputRevision, image: await png(6, 3, "#ff0000"), mode: "recreate", instruction: "换图" });
  assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
  const retried = await s.request(`/batches/${first.id}/retry`, { requestId: "retry" });
  assert.equal(retried.status, 202, JSON.stringify(retried.body));
  await waitFor(() => s.reverse.length === 2, "reverse again");
  assert.equal(s.reverse[1].args.imagePath, s.reverse[0].args.imagePath);
  const shown = async run => (await s.request(`/batches/${run}/references/${s.projects[0]}/thumbnail`)).body.image;
  assert.equal(await shown(retried.body.id), await shown(failed.id));
});

test("user replaces a board reference's image elsewhere: the board and its cover name the new image", async t => {
  // Given a board, When a member project's reference is replaced, Then the board detail and the board list name the
  // new reference image, so a page showing the old one loads the new one.
  const s = await setup(t, { count: 2 });
  const board = await s.board();
  const before = (await s.request(`/boards/${board.id}`)).body;
  const listed = async () => (await s.request("/boards")).body.find(item => item.id === board.id);
  assert.deepEqual((await listed()).cover.map(item => item.projectId), s.projects);
  assert.equal((await listed()).cover[0].imageAsset, before.members[0].imageAsset);
  const project = (await s.request(`/projects/${s.projects[0]}/reference`)).body;
  assert.equal((await s.request(`/projects/${s.projects[0]}/input`, { expectedRevision: project.inputRevision, image: await png(6, 3, "#ff0000"), mode: "recreate", instruction: "换图" })).status, 200);
  const after = (await s.request(`/boards/${board.id}`)).body;
  assert.ok(before.members[0].imageAsset && after.members[0].imageAsset);
  assert.notEqual(after.members[0].imageAsset, before.members[0].imageAsset);
  assert.equal(after.members[1].imageAsset, before.members[1].imageAsset);
  assert.equal((await listed()).cover[0].imageAsset, after.members[0].imageAsset);
});

test("user opens a board's older run past the newest twenty, numbered as it was", async t => {
  // Given a board with 21 runs, When the board is read, Then the newest 20 show, numbered 21 down to 2;
  // When the first run is asked for, Then it is included as run 1.
  const s = await setup(t, { count: 1 });
  const board = await s.configure(await s.board(), { settings: { mode: "style", count: 1 } });
  const ids = [];
  for (let i = 0; i < 21; i++) {
    const started = await s.request(`/boards/${board.id}/runs`, { requestId: `run-${i}`, expectedRevision: board.revision });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    ids.push(started.body.id);
    await waitFor(() => s.reverse.length === i + 1, `reverse ${i}`);
    s.reverse[i].resolve(result);
    await waitFor(async () => (await s.runs(board.id)).find(run => run.id === started.body.id)?.items.every(item => item.status === "completed"), `run ${i}`);
  }
  const latest = (await s.request(`/boards/${board.id}`)).body.runs;
  assert.deepEqual([latest.length, latest[0].id, latest[0].ordinal, latest.at(-1).ordinal, latest.some(run => run.id === ids[0])], [20, ids[20], 21, 2, false]);
  const asked = (await s.request(`/boards/${board.id}?run=${ids[0]}`)).body.runs;
  assert.deepEqual([asked.length, asked.at(-1).id, asked.at(-1).ordinal], [21, ids[0], 1]);
  assert.equal((await s.request(`/boards/${board.id}?run=not-a-run`)).status, 400);
});

test("user's board paths: 主体重演 needs a subject, 完整复刻 takes none, and a style without subject only reverses", async t => {
  const s = await setup(t, { count: 2 });
  let board = await s.board();
  // Given 主体重演 without a subject, Then the preview and the run are refused.
  board = await s.configure(board, { settings: reenact });
  assert.deepEqual(Object.values(await s.request(`/boards/${board.id}/runs/preview`, { expectedRevision: board.revision })), [400, { error: "主体重演需要主体图" }]);
  assert.equal((await s.request(`/boards/${board.id}/runs`, { requestId: "no-subject", expectedRevision: board.revision })).status, 400);
  // Given 完整复刻 with a subject saved for 主体重演, Then the run sends no subject.
  board = await s.configure(board, { subject: { mode: "reenact", image: s.subject } });
  board = await s.configure(board, { settings: { ...reenact, mode: "recreate", count: 1 } });
  assert.equal((await s.request(`/boards/${board.id}/runs`, { requestId: "recreate", expectedRevision: board.revision })).status, 202);
  await waitFor(() => s.reverse.length === 2, "2 recreate reverses");
  assert.ok(s.reverse.every(call => call.args.mode === "recreate" && !call.args.subjectImagePath));
  for (const call of s.reverse) call.resolve(result);
  await waitFor(() => s.generation.length === 2, "2 images");
  for (const call of s.generation) call.resolve(decodeImage(s.subject));
  await s.settled(board.id);
  // Given 提取风格 without a subject, Then it previews no images, reverses each reference and completes without generating.
  board = await s.configure(board, { settings: { mode: "style", count: 3 } });
  assert.deepEqual([(await s.request(`/boards/${board.id}/runs/preview`, { expectedRevision: board.revision })).body.images], [0]);
  const styled = await s.request(`/boards/${board.id}/runs`, { requestId: "style", expectedRevision: board.revision });
  assert.equal(styled.status, 202);
  // When the answer to that run is lost and another window edits the board, Then the same request still returns the
  // accepted run, while a new request on the old revision is refused.
  const renamed = await s.request(`/boards/${board.id}`, { expectedRevision: board.revision, name: "改名后" });
  assert.equal(renamed.status, 200);
  const replayed = await s.request(`/boards/${board.id}/runs`, { requestId: "style", expectedRevision: board.revision });
  assert.deepEqual([replayed.status, replayed.body.id], [202, styled.body.id]);
  assert.deepEqual(Object.values(await s.request(`/boards/${board.id}/runs`, { requestId: "style-again", expectedRevision: board.revision })), [409, { error: "灵感板已更新，请重新预检" }]);
  board = renamed.body;
  await waitFor(() => s.reverse.length === 4, "2 style reverses");
  for (const call of s.reverse.slice(2)) call.resolve(result);
  const run = await s.settled(board.id);
  assert.deepEqual(run.items.map(item => [item.status, item.images.length]), [["completed", 0], ["completed", 0]]);
  assert.equal(s.generation.length, 2);
  // A run on a revision the user did not confirm is refused.
  assert.deepEqual(Object.values(await s.request(`/boards/${board.id}/runs`, { requestId: "stale", expectedRevision: board.revision - 1 })), [409, { error: "灵感板已更新，请重新预检" }]);
});

test("user's board run follows each reference's own ratio, and Magpie gets a legal size of that ratio", async t => {
  const s = await setup(t, { count: 2, sizes: [[30, 20], [20, 40]], magpie: true });
  const board = await s.configure(await s.board(), { settings: { ...reenact, count: 1 }, subject: { mode: "reenact", projectId: s.projects[0] } });
  assert.equal((await s.request(`/boards/${board.id}/runs`, { requestId: "ratio", expectedRevision: board.revision })).status, 202);
  await waitFor(() => s.reverse.length === 2, "2 reverses");
  for (const call of s.reverse) call.resolve(result);
  await waitFor(() => s.generation.length === 2, "2 images");
  // Then each image asks for a legal Magpie size at its own reference's ratio.
  const sizes = Object.fromEntries(s.generation.map(call => [call.args.imagePath, call.args.imageSize]));
  const ratios = s.reverse.map(call => sizes[call.args.imagePath]).map(size => size.width / size.height);
  assert.ok(Math.abs(ratios[0] - 1.5) < 0.05 && Math.abs(ratios[1] - 0.5) < 0.05, JSON.stringify(ratios));
  assert.ok(s.generation.every(call => call.args.imageSize.width % 16 === 0 && call.args.imageSize.height % 16 === 0));
  for (const call of s.generation) call.resolve(decodeImage(s.subject));
  await s.settled(board.id);
});

test("user cancels the rest of a run: waiting references, running reverses and their images all stop", async t => {
  const s = await setup(t, { count: 6 });
  const board = await s.configure(await s.board(), { settings: { ...reenact, count: 1 }, subject: { mode: "reenact", image: s.subject } });
  const run = (await s.request(`/boards/${board.id}/runs`, { requestId: "cancel", expectedRevision: board.revision })).body;
  // Given 4 reverses running and 2 waiting, When one reverse finishes, Then the fifth reference reverses and the finished one's image waits.
  await waitFor(() => s.reverse.length === 4, "4 reverses");
  s.reverse[0].resolve(result);
  await waitFor(() => s.reverse.length === 5, "fifth reverse");
  await waitFor(async () => (await s.runs(board.id))[0].items.some(item => item.status === "running" && item.reversed), "held image");
  // When the user cancels the rest of the run, Then every reverse stops, and neither the held image nor the waiting reference ever starts.
  const cancelled = await s.request(`/batches/${run.id}/cancel`, {});
  assert.equal(cancelled.status, 200);
  assert.ok(s.reverse.slice(1).every(call => call.args.signal.aborted));
  const done = await s.settled(board.id);
  assert.deepEqual(done.items.map(item => item.status), Array(6).fill("cancelled"));
  assert.deepEqual([s.reverse.length, s.generation.length], [5, 0]);
});

test("user retries a run's failed references: a failed reverse starts over and a failed image only generates again", async t => {
  const s = await setup(t, { count: 3 });
  const board = await s.configure(await s.board(), { settings: { ...reenact, count: 1 }, subject: { mode: "reenact", image: s.subject } });
  const first = (await s.request(`/boards/${board.id}/runs`, { requestId: "first", expectedRevision: board.revision })).body;
  await waitFor(() => s.reverse.length === 3, "3 reverses");
  // Given the first reverse fails, the second's image fails and the third succeeds.
  s.reverse[0].reject(new Error("逆向失败"));
  s.reverse[1].resolve(result); s.reverse[2].resolve(result);
  await waitFor(() => s.generation.length === 2, "2 images");
  const byImage = s.reverse.findIndex(call => call.args.imagePath === s.generation[0].args.imagePath);
  s.generation[0].reject(new Error("生图失败")); s.generation[1].resolve(decodeImage(s.subject));
  const failed = await s.settled(board.id);
  assert.deepEqual(failed.items.map(item => item.status).sort(), ["completed", "failed", "failed"]);
  // When the user retries, Then a new run takes only the failed references.
  const retried = await s.request(`/batches/${first.id}/retry`, { requestId: "retry" });
  assert.equal(retried.status, 202, JSON.stringify(retried.body));
  assert.deepEqual([retried.body.retryOf, retried.body.items.length], [first.id, 2]);
  // Then the failed reverse runs again, and the failed image waits until the run's reverse ends.
  await waitFor(() => s.reverse.length === 4, "one new reverse");
  assert.equal(s.reverse[3].args.imagePath, s.reverse[0].args.imagePath);
  await new Promise(resolve => setTimeout(resolve, 50)); assert.equal(s.generation.length, 2);
  const retriedItem = retried.body.items.find(item => item.generateOnly);
  assert.equal(retriedItem.jobId, failed.items.find(item => item.projectId === retriedItem.projectId).jobId);
  // When the new reverse finishes, Then both images start: the failed one again on its existing prompt without a reverse.
  s.reverse[3].resolve(result);
  await waitFor(() => s.generation.length === 4, "both images after the new reverse");
  assert.ok(s.generation.slice(2).some(call => call.args.imagePath === s.reverse[byImage].args.imagePath));
  for (const call of s.generation.slice(2)) call.resolve(decodeImage(s.subject));
  const done = await waitFor(async () => { const [run] = await s.runs(board.id); return run.id === retried.body.id && run.items.every(item => item.status === "completed") && run; }, "retry completed");
  assert.equal(done.items.length, 2);
  // A run with nothing failed has nothing to retry.
  assert.deepEqual(Object.values(await s.request(`/batches/${done.id}/retry`, { requestId: "again" })), [409, { error: "这次运行没有失败项" }]);
});

test("user retries a reference where only some of its images failed: the run counts it failed and every retry makes only the missing image", async t => {
  const s = await setup(t, { count: 1 });
  const board = await s.configure(await s.board(), { settings: reenact, subject: { mode: "reenact", image: s.subject } });
  const first = (await s.request(`/boards/${board.id}/runs`, { requestId: "partial", expectedRevision: board.revision })).body;
  await waitFor(() => s.reverse.length === 1, "1 reverse");
  s.reverse[0].resolve(result);
  await waitFor(() => s.generation.length === 2, "2 images");
  // Given one of the reference's two images fails, Then the reference counts as failed and keeps the image it made.
  s.generation[0].reject(new Error("生图失败")); s.generation[1].resolve(decodeImage(s.subject));
  const [item] = (await s.settled(board.id)).items;
  assert.deepEqual([item.status, item.images.map(image => image.status).sort()], ["failed", ["completed", "failed"]]);
  assert.deepEqual((await s.request("/task-feed")).body.tasks.map(task => task.run), [{ boardId: board.id, boardName: "测试灵感板", size: 1, completed: 0, failed: 1 }]);
  // Given the user is generating on that prompt by hand, When the user retries, Then the retry cannot start its image.
  assert.equal((await s.request(`/jobs/${item.jobId}/generations`, { language: "zh" })).status, 202);
  await waitFor(() => s.generation.length === 3, "manual image");
  const refused = await s.request(`/batches/${first.id}/retry`, { requestId: "partial-retry" });
  assert.equal(refused.status, 202, JSON.stringify(refused.body));
  const [notStarted] = (await waitFor(async () => { const [run] = await s.runs(board.id); return run.id === refused.body.id && run.items.every(value => value.status === "failed") && run; }, "retry refused")).items;
  assert.equal(notStarted.stage, "启动失败");
  s.generation[2].resolve(decodeImage(s.subject));
  // When the user retries that retry, Then still only the one missing image generates, on the same prompt and without a reverse.
  const retried = await s.request(`/batches/${refused.body.id}/retry`, { requestId: "partial-retry-again" });
  assert.equal(retried.status, 202, JSON.stringify(retried.body));
  await waitFor(() => s.generation.length === 4, "one new image");
  await new Promise(r => setTimeout(r, 100));
  assert.deepEqual([s.generation.length, s.reverse.length], [4, 1]);
  s.generation[3].resolve(decodeImage(s.subject));
  const done = await waitFor(async () => { const [run] = await s.runs(board.id); return run.id === retried.body.id && run.items.every(value => value.status === "completed") && run; }, "retry completed");
  assert.equal(done.items[0].images.length, 1);
});

test("user edits a prompt after retrying its failed image: the accepted retry still generates on the prompt it was accepted with", async t => {
  const sessions = { busy: false, close() {}, resetReader() {} };
  const s = await setup(t, { count: 1, sessions });
  const board = await s.configure(await s.board(), { settings: { ...reenact, count: 1 }, subject: { mode: "reenact", image: s.subject } });
  const first = (await s.request(`/boards/${board.id}/runs`, { requestId: "frozen", expectedRevision: board.revision })).body;
  await waitFor(() => s.reverse.length === 1, "1 reverse");
  s.reverse[0].resolve(result);
  await waitFor(() => s.generation.length === 1, "1 image");
  s.generation[0].reject(new Error("生图失败"));
  const [item] = (await s.settled(board.id)).items;
  // Given a session read is in progress, so an accepted retry waits before it starts
  sessions.busy = true;
  const retried = await s.request(`/batches/${first.id}/retry`, { requestId: "frozen-retry" });
  assert.equal(retried.status, 202, JSON.stringify(retried.body));
  // When the user edits that prompt before the retry starts
  const edited = await s.request(`/jobs/${item.jobId}/prompt`, { promptZh: "一只狗", promptEn: "A dog", negativePrompt: "blur" });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(s.generation.length, 1);
  // Then the retry, once it starts, generates on the prompt it was accepted with
  sessions.busy = false;
  await s.request("/batches");
  await waitFor(() => s.generation.length === 2, "retried image");
  assert.ok(s.generation[1].args.prompt.includes("一只猫") && !s.generation[1].args.prompt.includes("一只狗"), s.generation[1].args.prompt);
  // And an image the user asks for afterwards uses the edited prompt
  s.generation[1].resolve(decodeImage(s.subject));
  await waitFor(async () => { const [run] = await s.runs(board.id); return run.id === retried.body.id && run.items.every(value => value.status === "completed"); }, "retry completed");
  assert.equal((await s.request(`/jobs/${item.jobId}/generations`, { language: "zh" })).status, 202);
  await waitFor(() => s.generation.length === 3, "manual image");
  assert.ok(s.generation[2].args.prompt.includes("一只狗"), s.generation[2].args.prompt);
});

test("user sees one task per run that reminds once when it ends, not one per reverse or image", async t => {
  const s = await setup(t, { count: 2 });
  const board = await s.configure(await s.board(), { settings: reenact, subject: { mode: "reenact", image: s.subject } });
  const run = (await s.request(`/boards/${board.id}/runs`, { requestId: "feed", expectedRevision: board.revision })).body;
  await waitFor(() => s.reverse.length === 2, "2 reverses");
  const feed = async () => (await s.request("/task-feed")).body.tasks;
  // While it runs, the feed has one running task for the run and none for its reverses.
  assert.deepEqual((await feed()).map(task => [task.id, task.status, task.run?.size]), [[run.id, "running", 2]]);
  for (const call of s.reverse) call.resolve(result);
  await waitFor(() => s.generation.length === 4, "4 images");
  s.generation[0].reject(new Error("生图失败"));
  for (const call of s.generation.slice(1)) call.resolve(decodeImage(s.subject));
  await s.settled(board.id);
  // When it ends, Then the one task completes with how many references completed; the one missing an image failed.
  const [task] = await feed();
  assert.deepEqual([task.id, task.status, task.run, task.hidden], [run.id, "completed", { boardId: board.id, boardName: "测试灵感板", size: 2, completed: 1, failed: 1 }, false]);
  assert.equal((await feed()).length, 1);
});

test("user's service restarts mid-run: running references fail and nothing replays", async t => {
  const s = await setup(t, { count: 2 });
  const board = await s.configure(await s.board(), { settings: { ...reenact, count: 1 }, subject: { mode: "reenact", image: s.subject } });
  await s.request(`/boards/${board.id}/runs`, { requestId: "restart", expectedRevision: board.revision });
  await waitFor(() => s.reverse.length === 2, "2 reverses");
  await s.restart();
  const [run] = await s.runs(board.id);
  assert.deepEqual(run.items.map(item => [item.status, item.stage]), Array(2).fill(["failed", "批量任务中断"]));
  await new Promise(r => setTimeout(r, 50));
  assert.equal(s.reverse.length, 2);
});

test("user deletes projects and boards: deleted projects leave every board, and deleting a running board keeps its projects", async t => {
  const s = await setup(t, { count: 3 });
  const board = await s.configure(await s.board(), { settings: { ...reenact, count: 1 }, subject: { mode: "reenact", image: s.subject } });
  const other = await s.board({ name: "另一个" });
  // When a project is deleted, Then it leaves both boards, and the saved subject survives image cleanup.
  assert.equal((await s.request("/projects/delete", { ids: [s.projects[2]] })).status, 200);
  assert.deepEqual((await s.request(`/boards/${board.id}`)).body.projectIds, s.projects.slice(0, 2));
  assert.deepEqual((await s.request(`/boards/${other.id}`)).body.projectIds, s.projects.slice(0, 2));
  assert.equal((await s.request(`/boards/${board.id}/subject?mode=reenact`)).status, 200);
  const stored = JSON.parse(await readFile(join(s.dir, "records", "boards.json"), "utf8"));
  assert.equal(stored.length, 2);
  // Given a run in progress, When the board is deleted, Then the run stops and no longer shows, while the projects remain.
  const current = (await s.request(`/boards/${board.id}`)).body;
  await s.request(`/boards/${board.id}/runs`, { requestId: "delete", expectedRevision: current.revision });
  await waitFor(() => s.reverse.length === 2, "2 reverses");
  assert.equal((await s.request(`/boards/${board.id}/delete`, {})).status, 200);
  assert.ok(s.reverse.every(call => call.args.signal.aborted));
  assert.equal((await s.request(`/boards/${board.id}`)).status, 404);
  // The batch list keeps the run only marked as a deleted board's, once its cancelled reverses have settled.
  const kept = await waitFor(async () => { const list = (await s.request("/batches")).body.filter(batch => batch.boardId === board.id);
    return list.every(batch => !batch.items.some(item => ["queued", "running"].includes(item.status))) && list; }, "deleted board's run stopped");
  assert.deepEqual(kept.map(batch => batch.boardDeleted), [true]);
  for (const projectId of s.projects.slice(0, 2)) assert.equal((await s.request(`/projects/${projectId}/reference`)).status, 200);
});

test("user deletes a board after its run ended: the run's reverses and images never come back as new tasks", async t => {
  const s = await setup(t, { count: 1 });
  const board = await s.configure(await s.board(), { settings: { ...reenact, count: 1 }, subject: { mode: "reenact", image: s.subject } });
  const run = (await s.request(`/boards/${board.id}/runs`, { requestId: "ended", expectedRevision: board.revision })).body;
  await waitFor(() => s.reverse.length === 1, "1 reverse");
  s.reverse[0].resolve(result);
  await waitFor(() => s.generation.length === 1, "1 image");
  s.generation[0].resolve(decodeImage(s.subject));
  await s.settled(board.id);
  const feed = async () => (await s.request("/task-feed")).body.tasks.map(task => task.id);
  assert.deepEqual(await feed(), [run.id]);
  const listed = (await s.request("/batches")).body.find(batch => batch.id === run.id);
  // When the board is deleted, Then the feed shows neither the run nor its reverse or image, also after a restart,
  // the batch list still carries the run, marked as a deleted board's, with the reverse and image it stands for,
  // so the task center lists no run of it and no task of it either, and the run cannot be retried.
  assert.equal((await s.request(`/boards/${board.id}/delete`, {})).status, 200);
  assert.deepEqual(await feed(), []);
  await s.restart();
  assert.deepEqual(await feed(), []);
  const kept = (await s.request("/batches")).body.find(batch => batch.id === run.id);
  assert.equal(kept.boardDeleted, true);
  assert.equal(kept.boardName, "已删除的灵感板");
  assert.deepEqual(kept.items.map(item => [item.jobId, item.images.map(image => image.id)]), listed.items.map(item => [item.jobId, item.images.map(image => image.id)]));
  assert.equal(listed.boardDeleted, undefined);
  assert.equal((await s.request(`/batches/${run.id}/retry`, { requestId: "gone" })).status, 404);
});

// 「一张参考 · 多个主体」: one reference of the board over each subject of its subject list.
const many = (reference, extra = {}) => ({ ...reenact, direction: "subjects", reference, ...extra });
const addSubjects = (s, id, subjects) => s.request(`/boards/${id}/subjects/add`, { subjects });

test("user runs one reference over three subjects in 主体重演: each pair reverses alone, images wait for every reverse, and every result goes into the reference's history", async t => {
  const s = await setup(t, { count: 2 });
  let board = await s.board();
  // Given two uploaded subjects and, from the second project, its reference as a third.
  for (const image of [await png(4, 4, "#ff0000"), await png(4, 4, "#0000ff")]) assert.equal((await addSubjects(s, board.id, [{ image }])).status, 200);
  const lent = (await s.request(`/projects/${s.projects[1]}/subjects`)).body;
  assert.deepEqual(lent.map(item => [item.label, item.image.startsWith("data:image/")]), [["参考图", true]]);
  board = (await addSubjects(s, board.id, [{ projectId: s.projects[1], asset: lent[0].asset }])).body;
  assert.equal(board.subjectList.length, 3);
  assert.equal((await s.request(`/boards/${board.id}/subjects/${board.subjectList[0]}/thumbnail`)).status, 200);
  board = await s.configure(board, { settings: many(s.projects[0]) });
  assert.deepEqual([board.settings.direction, board.settings.reference], ["subjects", s.projects[0]]);
  // When the user previews it, Then it reverses once per subject and makes 2 images each.
  const preview = (await s.request(`/boards/${board.id}/runs/preview`, { expectedRevision: board.revision })).body;
  assert.deepEqual([preview.direction, preview.reverses, preview.images], ["subjects", 3, 6]);
  assert.deepEqual(preview.items.map(item => [item.title, item.eligible, item.subject.asset]), board.subjectList.map((asset, index) => [`主体 ${index + 1}`, true, asset]));
  // When the user runs it, Then each subject reverses in its own call with the one reference.
  const started = await s.request(`/boards/${board.id}/runs`, { requestId: "many", expectedRevision: board.revision });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.deepEqual([started.body.direction, started.body.hasSubject], ["subjects", true]);
  assert.deepEqual(started.body.items.map(item => [item.projectId, item.subject.asset]), board.subjectList.map(asset => [s.projects[0], asset]));
  // When the same confirmation arrives again, Then it answers the run already accepted.
  assert.equal((await s.request(`/boards/${board.id}/runs`, { requestId: "many", expectedRevision: board.revision })).body.id, started.body.id);
  await waitFor(() => s.reverse.length === 3, "3 reverses");
  assert.ok(s.reverse.every(call => call.args.mode === "reenact" && call.args.basePrompt === reenact.paths.reenact.instruction && call.args.imagePath === s.reverse[0].args.imagePath));
  assert.equal(new Set(s.reverse.map(call => call.args.subjectImagePath)).size, 3);
  // When two reverses finish, Then their images wait for the third.
  s.reverse[0].resolve(result); s.reverse[1].resolve(result);
  await waitFor(async () => (await s.runs(board.id))[0].items.filter(item => item.stage === "逆向完成，等待本批其余逆向完成后生图…").length === 2, "2 held");
  await new Promise(r => setTimeout(r, 50)); assert.equal(s.generation.length, 0);
  s.reverse[2].resolve(result);
  await waitFor(() => { for (const call of s.generation) call.resolve(decodeImage(s.subject)); return s.generation.length === 6; }, "6 images");
  for (const call of s.generation) call.resolve(decodeImage(s.subject));
  const run = await s.settled(board.id);
  assert.deepEqual(run.items.map(item => [item.status, item.images.length]), Array(3).fill(["completed", 2]));
  // Then all three versions are history of the reference's project, each with its own subject; nothing became current.
  const project = (await s.request(`/projects/${s.projects[0]}/reference`)).body;
  assert.deepEqual([project.inputVersions.reenact, project.inputRevision, project.inputs?.reenact?.subjectAsset], ["new", 0, undefined]);
  const jobs = await Promise.all(run.items.map(async item => (await s.request(`/jobs/${item.jobId}`)).body));
  assert.deepEqual(jobs.map(job => [job.projectId, job.batchId, job.subjectAsset]), run.items.map(item => [s.projects[0], run.id, item.subject.asset]));
  assert.equal((await s.request(`/projects/${s.projects[0]}`)).body.jobCount, 3);
  // The run shows each subject as it froze it, and nothing else.
  assert.equal((await s.request(`/batches/${run.id}/subjects/${run.items[2].subject.asset}/thumbnail`)).status, 200);
  assert.equal((await s.request(`/batches/${run.id}/subjects/${"a".repeat(64)}.png/thumbnail`)).status, 404);
  assert.equal((await s.request(`/batches/${run.id}/references/${s.projects[0]}/thumbnail`)).status, 200);
});

test("user's run of one reference over many subjects needs a chosen reference, a subject, an instruction and a path that takes a subject", async t => {
  const s = await setup(t, { count: 2 });
  let board = await s.board();
  const refused = async error => assert.deepEqual(Object.values(await s.request(`/boards/${board.id}/runs/preview`, { expectedRevision: board.revision })), [400, { error }]);
  board = await s.configure(board, { settings: { ...many(s.projects[0]), mode: "recreate" } });
  await refused("「一张参考 · 多个主体」只支持主体重演和提取风格");
  board = await s.configure(board, { settings: { ...reenact, direction: "subjects" } });
  await refused("先选一张参考图");
  board = await s.configure(board, { settings: many(s.projects[0]) });
  await refused("先加入主体");
  board = (await addSubjects(s, board.id, [{ image: s.subject }])).body;
  board = await s.configure(board, { settings: many(s.projects[0], { paths: { reenact: {} } }) });
  await refused("主体重演需要任务指令");
  // A reference that is not on the board cannot be chosen.
  const outside = (await s.request("/projects", { image: await png(3, 3, "#123456") })).body.id;
  assert.deepEqual(Object.values(await s.request(`/boards/${board.id}`, { expectedRevision: board.revision, settings: many(outside) })), [409, { error: "参考图须是这个灵感板里的图片，请刷新后重试" }]);
  // Given 提取风格 with a subject list, Then every subject makes images.
  board = await s.configure(board, { settings: many(s.projects[1], { mode: "style", paths: { style: { instruction: "把主体画成参考图的风格" } }, count: 1 }) });
  assert.deepEqual((await s.request(`/boards/${board.id}/runs/preview`, { expectedRevision: board.revision })).body.images, 1);
  assert.equal((await s.request(`/boards/${board.id}/runs`, { requestId: "style", expectedRevision: board.revision })).status, 202);
  await waitFor(() => s.reverse.length === 1, "style reverse");
  assert.ok(s.reverse[0].args.mode === "style" && s.reverse[0].args.subjectImagePath);
  s.reverse[0].resolve(result);
  await waitFor(() => s.generation.length === 1, "style image");
  s.generation[0].resolve(decodeImage(s.subject));
  await s.settled(board.id);
  // Given 身材重建, Then the run reverses with it.
  board = await s.configure(board, { settings: many(s.projects[1], { paths: { reenact: { instruction: "身材重建", variant: "figure" } }, count: 1 }) });
  const figure = (await s.request(`/boards/${board.id}/runs`, { requestId: "figure", expectedRevision: board.revision })).body;
  await waitFor(() => s.reverse.length === 2, "figure reverse");
  assert.deepEqual([figure.variant, s.reverse[1].args.variant], ["figure", "figure"]);
  // When the chosen reference leaves the board, Then nothing is chosen; the same happens when its project is deleted.
  board = (await s.request(`/boards/${board.id}`)).body;
  board = await s.configure(board, { settings: many(s.projects[0]) });
  const left = (await s.request(`/boards/${board.id}`, { expectedRevision: board.revision, projectIds: [s.projects[1]] })).body;
  assert.deepEqual([left.settings.direction, left.settings.reference], ["subjects", undefined]);
  board = await s.configure(left, { projectIds: undefined, settings: many(s.projects[1]) });
  s.reverse[1].resolve(result);
  await waitFor(() => s.generation.length === 2, "figure image");
  s.generation[1].resolve(decodeImage(s.subject));
  await s.settled(board.id);
  assert.equal((await s.request("/projects/delete", { ids: [s.projects[1]] })).status, 200);
  assert.equal((await s.request(`/boards/${board.id}`)).body.settings.reference, undefined);
});

test("user builds a subject list from uploads and from projects: each image once, at most 100, reordered and trimmed on the revision it was made on", async t => {
  const s = await setup(t, { count: 2 });
  const [face, shared, other] = [await png(4, 4, "#ff0000"), await png(5, 5, "#00ff00"), await png(6, 6, "#0000ff")];
  // Given the second project keeps a 主体重演 subject and two 多图重演 subjects, one of them the same image.
  const save = async body => { const project = (await s.request(`/projects/${s.projects[1]}/reference`)).body;
    const saved = await s.request(`/projects/${s.projects[1]}/input`, { expectedRevision: project.inputRevision, ...body }); assert.equal(saved.status, 200, JSON.stringify(saved.body)); };
  await save({ mode: "reenact", instruction: "主体", subjectImage: shared });
  await save({ mode: "multi-reenact", instruction: "", subjects: [{ id: "a", role: "人物", detail: "", subjectImage: shared }, { id: "b", role: "人物", detail: "", subjectImage: other }] });
  // When the user picks from it, Then its reference and each saved subject show once.
  const lent = (await s.request(`/projects/${s.projects[1]}/subjects`)).body;
  assert.deepEqual(lent.map(item => item.label), ["参考图", "主体重演的主体", "多图重演的主体 2"]);
  let board = (await addSubjects(s, (await s.board()).id, [{ projectId: s.projects[1], asset: lent[1].asset }, { projectId: s.projects[1], asset: lent[2].asset }])).body;
  board = (await addSubjects(s, board.id, [{ image: face }])).body;
  assert.deepEqual(board.subjectList.slice(0, 2), [lent[1].asset, lent[2].asset]);
  // The same image again, from a project or uploaded, twice in one request, or a project's image it does not have, is refused.
  for (const [subjects, status, error] of [
    [[{ projectId: s.projects[1], asset: lent[1].asset }], 409, "这张主体已在列表中"],
    [[{ image: shared }], 409, "这张主体已在列表中"],
    [[{ image: await png(7, 7, "#777777") }, { image: await png(7, 7, "#777777") }], 409, "这张主体已在列表中"],
    [[{ projectId: s.projects[0], asset: lent[1].asset }], 409, "这张图不属于所选项目，请刷新后重试"],
    [[{ projectId: s.projects[0] }], 400, "请提供一张主体图"],
  ]) assert.deepEqual(Object.values(await addSubjects(s, board.id, subjects)), [status, { error }], JSON.stringify(subjects).slice(0, 80));
  assert.equal((await s.request(`/boards/${board.id}`)).body.subjectList.length, 3);
  // When the project later changes its subject, Then the board keeps the image it added.
  await save({ mode: "reenact", instruction: "主体", subjectImage: await png(8, 8, "#888888") });
  assert.deepEqual((await s.request(`/boards/${board.id}`)).body.subjectList, board.subjectList);
  assert.equal((await s.request(`/boards/${board.id}/subjects/${lent[1].asset}/thumbnail`)).status, 200);
  // Reordering and removing name the revision they were made on and only reorder or shorten the list.
  const reordered = await s.request(`/boards/${board.id}`, { expectedRevision: board.revision, subjectList: [...board.subjectList].reverse() });
  assert.deepEqual([reordered.status, reordered.body.subjectList], [200, [...board.subjectList].reverse()]);
  for (const [body, status, error] of [
    [{ expectedRevision: board.revision, subjectList: [] }, 409, "灵感板已在其他窗口更新，请重新打开"],
    [{ expectedRevision: reordered.body.revision, subjectList: [lent[0].asset] }, 409, "主体列表已更新，请刷新后重试"],
    [{ expectedRevision: reordered.body.revision, subjectList: [lent[1].asset, lent[1].asset] }, 400, "这张主体已在列表中"],
  ]) assert.deepEqual(Object.values(await s.request(`/boards/${board.id}`, body)), [status, { error }]);
  const trimmed = (await s.request(`/boards/${board.id}`, { expectedRevision: reordered.body.revision, subjectList: [lent[1].asset] })).body;
  assert.deepEqual(trimmed.subjectList, [lent[1].asset]);
  assert.equal((await s.request(`/boards/${board.id}/subjects/${lent[2].asset}/thumbnail`)).status, 404);
  // At most 100 subjects.
  const ninetyNine = await Promise.all(Array.from({ length: 99 }, (_, i) => png(1, 1, { r: i, g: 1, b: 2 })));
  assert.equal((await addSubjects(s, board.id, ninetyNine.map(image => ({ image })))).body.subjectList.length, 100);
  assert.deepEqual(Object.values(await addSubjects(s, board.id, [{ image: face }])), [409, { error: "最多 100 个主体" }]);
  await s.restart();
  assert.equal((await s.request(`/boards/${board.id}`)).body.subjectList.length, 100);
});

test("user retries a run of many subjects: a failed reverse reverses its own subject again and a failed image only generates again", async t => {
  const s = await setup(t, { count: 1 });
  let board = await s.board();
  board = (await addSubjects(s, board.id, await Promise.all(["#ff0000", "#00ff00", "#0000ff"].map(async color => ({ image: await png(4, 4, color) }))))).body;
  board = await s.configure(board, { settings: many(s.projects[0], { count: 1 }) });
  const first = (await s.request(`/boards/${board.id}/runs`, { requestId: "first", expectedRevision: board.revision })).body;
  await waitFor(() => s.reverse.length === 3, "3 reverses");
  // Given the first subject's reverse fails and the second subject's image fails.
  s.reverse[0].reject(new Error("逆向失败"));
  s.reverse[1].resolve(result); s.reverse[2].resolve(result);
  await waitFor(() => s.generation.length === 2, "2 images");
  const secondImage = s.generation.findIndex(call => call.args.subjectImagePath === s.reverse[1].args.subjectImagePath);
  s.generation[secondImage].reject(new Error("生图失败")); s.generation[1 - secondImage].resolve(decodeImage(s.subject));
  const failed = await s.settled(board.id);
  assert.deepEqual(failed.items.map(item => item.status), ["failed", "failed", "completed"]);
  // When the user removes the first subject from the board and retries, Then the retry still takes both failed subjects.
  board = (await s.request(`/boards/${board.id}`)).body;
  assert.equal((await s.request(`/boards/${board.id}`, { expectedRevision: board.revision, subjectList: board.subjectList.slice(1) })).status, 200);
  const retried = await s.request(`/batches/${first.id}/retry`, { requestId: "retry" });
  assert.equal(retried.status, 202, JSON.stringify(retried.body));
  assert.deepEqual(retried.body.items.map(item => [item.title, item.subject.asset, !!item.generateOnly]), [["主体 1", failed.items[0].subject.asset, false], ["主体 2", failed.items[1].subject.asset, true]]);
  assert.equal(retried.body.items[1].jobId, failed.items[1].jobId);
  // Then the first subject reverses again on the same reference, and the second only generates again after it.
  await waitFor(() => s.reverse.length === 4, "one new reverse");
  assert.deepEqual([s.reverse[3].args.subjectImagePath, s.reverse[3].args.imagePath], [s.reverse[0].args.subjectImagePath, s.reverse[0].args.imagePath]);
  await new Promise(r => setTimeout(r, 50)); assert.equal(s.generation.length, 2);
  s.reverse[3].resolve(result);
  await waitFor(() => s.generation.length === 4, "both images");
  assert.ok(s.generation.slice(2).some(call => call.args.subjectImagePath === s.reverse[1].args.subjectImagePath));
  for (const call of s.generation.slice(2)) call.resolve(decodeImage(s.subject));
  const done = await waitFor(async () => { const [run] = await s.runs(board.id); return run.id === retried.body.id && run.items.every(item => item.status === "completed") && run; }, "retry completed");
  assert.equal(done.items.length, 2);
});

test("user removes a subject after its run was accepted: the waiting run still reverses it, its image kept through cleanup", async t => {
  const sessions = { busy: false, close() {}, resetReader() {} };
  const s = await setup(t, { count: 2, sessions });
  let board = await s.board();
  board = (await addSubjects(s, board.id, [{ image: await png(4, 4, "#ff0000") }, { image: await png(4, 4, "#00ff00") }])).body;
  board = await s.configure(board, { settings: many(s.projects[0], { count: 1 }) });
  // Given a session read keeps the accepted run waiting
  sessions.busy = true;
  assert.equal((await s.request(`/boards/${board.id}/runs`, { requestId: "kept", expectedRevision: board.revision })).status, 202);
  // When the user removes its second subject and an input save cleans up unused images
  assert.equal((await s.request(`/boards/${board.id}`, { expectedRevision: board.revision, subjectList: board.subjectList.slice(0, 1) })).status, 200);
  const project = (await s.request(`/projects/${s.projects[1]}/reference`)).body;
  assert.equal((await s.request(`/projects/${s.projects[1]}/input`, { expectedRevision: project.inputRevision, mode: "recreate", instruction: "清理" })).status, 200);
  // Then the run reverses both subjects once it starts.
  sessions.busy = false;
  await s.request("/batches");
  await waitFor(() => s.reverse.length === 2, "2 reverses");
  for (const call of s.reverse) assert.ok((await readFile(call.args.subjectImagePath)).length > 0);
  // And a restart mid-run fails both and replays nothing.
  await s.restart();
  assert.deepEqual((await s.runs(board.id))[0].items.map(item => [item.status, item.stage]), Array(2).fill(["failed", "批量任务中断"]));
});

test("user's board saved before runs had a direction reads as one subject over its references and is not rewritten until edited", async t => {
  const s = await setup(t, { count: 1 });
  const board = await s.configure(await s.board(), { settings: { mode: "style", count: 1 } });
  // Given the board as an older version stored it: no direction, reference or subject list.
  const file = join(s.dir, "records", "boards.json");
  const stored = JSON.parse(await readFile(file, "utf8"));
  for (const value of stored) { delete value.settings.direction; delete value.settings.reference; delete value.subjectList; }
  await writeFile(file, JSON.stringify(stored));
  await s.restart();
  const before = await readFile(file, "utf8");
  // Then it reads as 「一个主体 · 多张参考」 with an empty subject list, and runs each reference as before.
  const read = (await s.request(`/boards/${board.id}`)).body;
  assert.deepEqual([read.settings.direction, read.settings.reference, read.subjectList], ["references", undefined, []]);
  const run = await s.request(`/boards/${board.id}/runs`, { requestId: "old", expectedRevision: read.revision });
  assert.equal(run.status, 202, JSON.stringify(run.body));
  assert.deepEqual([run.body.direction, run.body.items.map(item => item.subject)], [undefined, [undefined]]);
  await waitFor(() => s.reverse.length === 1, "reverse");
  s.reverse[0].resolve(result);
  await s.settled(board.id);
  assert.equal(await readFile(file, "utf8"), before);
});

test("user runs many subjects whose first image is gone: that subject is not accepted, and the run still shows its reference", async t => {
  const s = await setup(t, { count: 1 });
  let board = await s.board();
  board = (await addSubjects(s, board.id, [{ image: await png(4, 4, "#ff0000") }, { image: await png(4, 4, "#00ff00") }])).body;
  board = await s.configure(board, { settings: many(s.projects[0], { count: 1 }) });
  // Given the first subject's image was lost from disk
  await rm(join(s.dir, "images", board.subjectList[0]));
  // When the user runs the board, Then only the second subject is accepted
  const run = (await s.request(`/boards/${board.id}/runs`, { requestId: "lost", expectedRevision: board.revision })).body;
  assert.deepEqual(run.items.map(item => item.status), ["rejected", "queued"]);
  // And the run's reference still shows, read from the accepted subject's frozen snapshot.
  assert.equal((await s.request(`/batches/${run.id}/references/${s.projects[0]}/thumbnail`)).status, 200);
  await waitFor(() => s.reverse.length === 1, "1 reverse");
  s.reverse[0].resolve(result);
  await waitFor(() => s.generation.length === 1, "1 image");
  s.generation[0].resolve(decodeImage(s.subject));
  await s.settled(board.id);
});
