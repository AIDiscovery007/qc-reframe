import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createBridge } from '../bridge/server.mjs';
import { MAX_AGENT_SESSIONS } from '../bridge/agent-gate.mjs';
import { decodeImage } from '../bridge/http.mjs';
import { BATCH_WAITING_STAGE, HELD_STAGE } from '../bridge/batch-scheduler.mjs';
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=';
const result = { title: 'batch', promptZh: '一只猫', promptEn: 'A cat', negativePrompt: '', observations: [], uncertainties: [] };
// Finish every held reverse and image call until no batch item is queued or running.
const drain = async (request, reverse, generation) => waitFor(async () => {
  for (const call of reverse) call.resolve(result);
  for (const call of generation) call.resolve(decodeImage(image));
  return (await request('/batches')).body.every(batch => batch.items.every(item => !['queued', 'running'].includes(item.status)));
});
const waitFor = async fn => { for (let i = 0; i < 300; i++) { const value = await fn(); if (value) return value; await new Promise(r => setTimeout(r, 10)); } assert.fail('timed out'); };
async function setup(t, immediate = false, { count = 4, instantReverse = immediate } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'reframe-batches-')), skillPath = join(dir, 'SKILL.md');
  await writeFile(skillPath, 'test');
  const reverse = [], generation = [];
  const hold = calls => args => new Promise((resolve, reject) => { calls.push({ args, resolve, reject }); args.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }); });
  const models = { busy: false, selectedModel: 'test', selection: () => ({ model: 'test', reasoningEffort: 'low' }), invalidate: async () => {}, close() {} };
  const options = { dataDir: dir, skillPath, agentOverrides: { codex: { models, cli: { close() {} } } }, agentGate: { spacingMs: 0 }, generationContext: async () => ({ model: 'test', provider: 'fixture', reasoningEffort: 'low', codexGeneration: true }), agent: instantReverse ? async args => { reverse.push({ args, resolve() {}, reject() {} }); return result; } : hold(reverse), generator: immediate ? async () => { generation.push({}); return decodeImage(image); } : hold(generation), compatibility: { getCompatibility: async () => ({}), snapshot: () => ({}) } };
  let app = await createBridge(options);
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  const request = async (path, body) => { const res = await fetch(`http://127.0.0.1:${app.server.address().port}${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${app.token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: res.status, body: await res.json() }; };
  t.after(async () => {
    app.server.closeAllConnections(); await new Promise(r => app.server.close(r)); await new Promise(r => setTimeout(r, 50));
    // Tasks cancelled by the close may still be saving their records; retry until the folder empties.
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  const projects = [];
  for (let i = 0; i < count; i++) { const p = await request('/projects', { image: i ? `data:image/jpeg;base64,${Buffer.from([255,216,255,i]).toString('base64')}` : image }); assert.equal(p.status, 200); projects.push({ projectId: p.body.id, inputRevision: p.body.inputRevision }); }
  return { request, reverse, generation, projects, dir, restart: async () => {
    app.server.closeAllConnections(); await new Promise(r => app.server.close(r)); await new Promise(r => setTimeout(r, 50));
    app = await createBridge(options); app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  } };
}
test('batch reverses at most 4 items at once, frees a place as soon as a reverse settles, generates only after every reverse, freezes queued inputs and supports idempotent partial admission', async t => {
  const { request, reverse, generation, projects } = await setup(t, false, { count: 6 });
  const preview = await request('/batches/preview', { projects }); assert.equal(preview.status, 200); assert.equal(preview.body.items.filter(x => x.eligible).length, 6);
  const payload = { requestId: 'test-request', projects: [...projects.slice(0, 5), { ...projects[5], inputRevision: 99 }], language: 'en' };
  const submitted = await request('/batches', payload); assert.equal(submitted.status, 202); assert.equal(submitted.body.items[5].status, 'rejected');
  // Given 5 accepted items, Then 4 reverse at once and the fifth waits.
  await waitFor(() => reverse.length === 4); await new Promise(r => setTimeout(r, 50)); assert.equal(reverse.length, 4);
  assert.equal((await request('/batches', payload)).body.id, submitted.body.id);
  assert.equal((await request('/batches', { ...payload, language: 'zh' })).status, 409);
  assert.equal((await request('/projects/delete', { ids: [projects[4].projectId] })).status, 409);
  assert.equal((await request('/models/verify', { model: 'other' })).status, 409);
  const edit = await request(`/projects/${projects[4].projectId}/input`, { expectedRevision: projects[4].inputRevision, mode: 'recreate', instruction: 'later edit' }); assert.equal(edit.status, 200);
  // When one reverse finishes, Then the waiting item takes its place, and its image waits while the batch still reverses.
  reverse[0].resolve(result); await waitFor(() => reverse.length === 5);
  const held = await waitFor(async () => (await request('/batches')).body[0].items.find(item => item.stage === HELD_STAGE));
  assert.equal(held.status, 'running');
  await new Promise(r => setTimeout(r, 50)); assert.equal(generation.length, 0);
  // The service stays busy for the held item: 4 reverses plus the one holding its image.
  assert.equal((await request('/health')).body.active, 5);
  assert.notEqual(reverse[4].args.instruction, 'later edit');
  assert.equal(reverse[4].args.modelSettings.model, 'test');
  const current = (await request(`/projects/${projects[4].projectId}/reference`)).body;
  assert.equal(current.inputRevision, edit.body.inputRevision);
  assert.deepEqual(current.inputVersions, edit.body.inputVersions);
  assert.equal(current.inputs.recreate.instruction, 'later edit');
  const stopped = await request(`/batches/${submitted.body.id}/cancel`, { projectId: projects[4].projectId }); assert.equal(stopped.status, 200);
  assert.equal(reverse[4].args.signal.aborted, true);
  // When all but one of the other reverses finish, Then still no image starts; when the last one finishes, Then all 4 images start.
  reverse[1].resolve(result); reverse[2].resolve(result);
  await waitFor(async () => (await request('/batches')).body[0].items.filter(item => item.stage === HELD_STAGE).length === 3);
  await new Promise(r => setTimeout(r, 50)); assert.equal(generation.length, 0);
  reverse[3].resolve(result); await waitFor(() => generation.length === 4);
  await drain(request, reverse, generation);
  assert.deepEqual((await request('/batches')).body[0].items.map(x => x.status), [...Array(4).fill('completed'), 'cancelled', 'rejected']);
});
test('batch items keep the plugin instruction frozen when the batch was accepted', async t => {
  // Given a saved plugin instruction and an accepted batch with one item waiting for a reverse place.
  const { request, reverse, generation, projects } = await setup(t, false, { count: 5 });
  const view = (await request('/plugin-instructions')).body;
  const saved = await request('/plugin-instructions', { text: '批量受理时的指令', revision: view.revision }); assert.equal(saved.status, 200);
  const submitted = await request('/batches', { requestId: 'instructions', projects, language: 'zh' }); assert.equal(submitted.status, 202);
  await waitFor(() => reverse.length === 4);
  // When the user edits the instruction before the waiting item starts.
  assert.equal((await request('/plugin-instructions', { text: '之后修改的指令', revision: saved.body.revision })).status, 200);
  reverse[0].resolve(result); await waitFor(() => reverse.length === 5);
  // Then every item, including the one that started later, uses the accepted snapshot, and the batch view does not expose it.
  assert.deepEqual(reverse.map(call => call.args.pluginInstructions), Array(5).fill('批量受理时的指令'));
  assert.equal(JSON.stringify((await request('/batches')).body).includes('批量受理时的指令'), false);
  await drain(request, reverse, generation);
});
test('stop remaining cancels queued items without cancelling running flow and skips busy projects', async t => {
  const { request, reverse, generation, projects } = await setup(t, false, { count: 6 });
  const payload = { requestId: 'stop-request', projects, language: 'zh' };
  const submitted = await request('/batches', payload); assert.equal(submitted.status, 202); await waitFor(() => reverse.length === 4);
  const other = await request('/batches', { ...payload, requestId: 'other-request' }); assert.ok(other.body.items.every(x => x.status === 'rejected'));
  const stopped = await request(`/batches/${submitted.body.id}/cancel`, {}); assert.equal(stopped.status, 200);
  assert.equal(stopped.body.items.filter(x => x.status === 'cancelled').length, 2); assert.ok(reverse.every(x => !x.args.signal.aborted));
  assert.equal((await request('/batches', payload)).body.items.filter(x => x.status === 'cancelled').length, 2);
  await drain(request, reverse, generation);
});
test('separate batches run one after another in acceptance order, manual reverses neither count nor wait, and queued projects remain visibly busy', async t => {
  const { request, reverse, generation, projects } = await setup(t, false, { count: 7 });
  const manual = await request('/jobs', { image, mode: 'recreate', projectId: projects[0].projectId }); assert.equal(manual.status, 202);
  const first = await request('/batches', { requestId: 'first', projects: projects.slice(1, 5), language: 'zh' }); assert.equal(first.status, 202);
  const second = await request('/batches', { requestId: 'second', projects: projects.slice(5), language: 'zh' }); assert.equal(second.status, 202);
  // Given a manual reverse and 6 batch items, Then the manual one and 4 batch items reverse; the second batch waits.
  await waitFor(() => reverse.length === 5); await new Promise(r => setTimeout(r, 50)); assert.equal(reverse.length, 5);
  // Every reverse waits in its Agent's gate: the manual one ahead of batch items.
  assert.deepEqual(reverse.map(call => [call.args.gate.label, call.args.priority]), [['Codex', 'interactive'], ...Array(4).fill(['Codex', 'batch'])]);
  assert.equal((await request(`/projects/${projects[6].projectId}`)).body.busy, true);
  await request('/projects/visibility', { ids: [projects[6].projectId], hidden: true });
  assert.equal((await request('/batches')).body.some(batch => batch.id === second.body.id), true);
  const health = (await request('/health')).body; assert.equal(health.active, 7); assert.equal(health.visibleActive, 6);
  // When the manual reverse finishes, Then no batch item starts in its place.
  reverse[0].resolve(result); await waitFor(async () => (await request(`/jobs/${manual.body.id}`)).body.status === 'completed');
  await new Promise(r => setTimeout(r, 50)); assert.equal(reverse.length, 5);
  const waiting = (await request('/batches?includeHidden=true')).body.find(batch => batch.id === second.body.id);
  assert.ok(waiting.items.every(item => item.status === 'queued' && item.stage === BATCH_WAITING_STAGE));
  // When the first batch's reverses finish and its images start, Then the second batch still waits.
  for (const call of reverse.slice(1)) call.resolve(result);
  await waitFor(() => generation.length === 4); await new Promise(r => setTimeout(r, 50)); assert.equal(reverse.length, 5);
  // When the first batch's last image finishes, Then the second batch starts in its own order.
  generation.slice(0, 3).forEach(call => call.resolve(decodeImage(image)));
  await new Promise(r => setTimeout(r, 50)); assert.equal(reverse.length, 5);
  generation[3].resolve(decodeImage(image)); await waitFor(() => reverse.length === 7);
  const started = (await request('/batches?includeHidden=true')).body.find(batch => batch.id === second.body.id);
  assert.deepEqual(started.items.map(item => item.projectId), projects.slice(5).map(item => item.projectId));
  assert.ok(started.items.every(item => item.stage !== BATCH_WAITING_STAGE));
  assert.deepEqual([reverse[5].args.imagePath, reverse[6].args.imagePath].map(Boolean), [true, true]);
  await drain(request, reverse, generation);
});
test('batch images wait at batch priority: Codex draws 4 images at once and a manual image goes ahead of waiting batch images', async t => {
  const { request, generation, projects } = await setup(t, false, { count: 10, instantReverse: true });
  // Given a completed manual prompt version outside the batch.
  const manual = (await request('/jobs', { image, mode: 'recreate', projectId: projects[0].projectId })).body;
  await waitFor(async () => (await request(`/jobs/${manual.id}`)).body.status === 'completed' && !(await request('/health')).body.active);
  // When 9 batch reverses finish at once, Then Codex draws 4 images and the other 5 wait for a Codex session, shown as queued.
  const submitted = await request('/batches', { requestId: 'queue', projects: projects.slice(1), language: 'zh' }); assert.equal(submitted.status, 202);
  await waitFor(() => generation.length === MAX_AGENT_SESSIONS);
  const waiting = await waitFor(async () => (await request('/batches')).body[0].items.find(item => item.stage === '排队中'));
  await new Promise(r => setTimeout(r, 50)); assert.equal(generation.length, MAX_AGENT_SESSIONS);
  assert.ok(generation.every(call => call.args.session?.heard));
  // When the user generates from the manual version, Then that image waits too, but ahead of the waiting batch images:
  // they wait for a session without holding a generation slot, so the next free session is the manual image's.
  const generated = await request(`/jobs/${manual.id}/generations`, { language: 'zh' }); assert.equal(generated.status, 202);
  assert.equal(generated.body.generations[0].stage, '排队中');
  generation[0].resolve(decodeImage(image)); await waitFor(() => generation.length === MAX_AGENT_SESSIONS + 1);
  await new Promise(r => setTimeout(r, 50)); assert.equal(generation.length, MAX_AGENT_SESSIONS + 1);
  assert.notEqual((await request(`/jobs/${manual.id}`)).body.generations[0].stage, '排队中');
  assert.equal((await request('/batches')).body[0].items.find(item => item.projectId === waiting.projectId).stage, '排队中');
  // When the next image finishes, Then a batch image runs.
  generation[1].resolve(decodeImage(image)); await waitFor(() => generation.length === MAX_AGENT_SESSIONS + 2);
  await drain(request, [], generation);
  const manualDone = await waitFor(async () => { const job = (await request(`/jobs/${manual.id}`)).body; return job.generations[0].status === 'completed' && job; });
  assert.equal(manualDone.generations[0].stage, '图片已生成');
  assert.ok((await request('/batches')).body[0].items.every(item => item.status === 'completed'));
});
test('restart interrupts both running and queued batch items without replaying the idempotent request', async t => {
  const { request, reverse, projects, restart, dir } = await setup(t, false, { count: 10 });
  const payload = { requestId: 'restart', projects, language: 'zh', aspectRatio: { width: 3, height: 4 } };
  const submitted = await request('/batches', payload); assert.equal(submitted.status, 202); await waitFor(() => reverse.length === 4);
  assert.ok((await request('/batches')).body[0].items.slice(4).every(item => item.status === 'queued'));
  await restart();
  const resumed = await request('/batches', payload); assert.equal(resumed.body.id, submitted.body.id);
  assert.ok(resumed.body.items.every(item => item.status === 'failed')); assert.equal(reverse.length, 4);
  const saved = JSON.parse(await readFile(join(dir, 'records', 'batches.json'), 'utf8'));
  assert.ok(saved[0].items.every(item => item.status === 'failed'));
});
test('admission write failure starts no tasks and permits retry after storage recovers', async t => {
  const { request, reverse, projects, dir } = await setup(t);
  const path = join(dir, 'records', 'batches.json'); await mkdir(path);
  const payload = { requestId: 'disk-failure', projects, language: 'zh' };
  assert.equal((await request('/batches', payload)).status, 500); assert.equal(reverse.length, 0);
  await rm(path, { recursive: true }); assert.equal((await request('/batches', payload)).status, 202); await waitFor(() => reverse.length === 4);
});
test('queued snapshot remains referenced during idle collection after input replacement', async t => {
  const { createImageStore } = await import('../bridge/images.mjs');
  const { request, reverse, projects, dir } = await setup(t, false, { count: 10 });
  const original = (await request(`/projects/${projects[9].projectId}/reference`)).body.image;
  const submitted = await request('/batches', { requestId: 'assets', projects, language: 'zh' }); assert.equal(submitted.status, 202); await waitFor(() => reverse.length === 4);
  await request(`/projects/${projects[9].projectId}/input`, { expectedRevision: 0, mode: 'recreate', instruction: 'new', image });
  const saved = JSON.parse(await readFile(join(dir, 'records', 'batches.json'), 'utf8'));
  assert.equal(saved[0].items[9].status, 'queued');
  const asset = saved[0].items[9].snapshot.imageAsset;
  const images = await createImageStore(dir, join(dir, 'records'));
  await images.collect(saved.flatMap(batch => batch.items.filter(item => ['queued','running'].includes(item.status)).map(item => item.snapshot.imageAsset)));
  assert.deepEqual(await images.read(asset), decodeImage(original).bytes);
});
test('a closed client is unnecessary for dispatch or automatic continuation even when phases finish immediately', async t => {
  const { request, reverse, generation, projects } = await setup(t, true);
  assert.equal((await request('/batches', { requestId: 'no-poll', projects, language: 'zh' })).status, 202);
  await waitFor(() => generation.length === 4);
  assert.equal(reverse.length, 4);
  await waitFor(async () => (await request('/batches')).body[0].items.every(item => item.status === 'completed'));
});
test('project deletion erases batch snapshots while retaining an opaque idempotency tombstone across restart', async t => {
  const { request, reverse, projects, dir, restart } = await setup(t, true);
  const edited = await request(`/projects/${projects[0].projectId}/input`, { expectedRevision: 0, mode: 'recreate', instruction: 'private-deleted-instruction' });
  const payload = { requestId: 'deleted-request', projects: [{ ...projects[0], inputRevision: edited.body.inputRevision }, ...projects.slice(1)], language: 'zh' };
  const submitted = await request('/batches', payload); assert.equal(submitted.status, 202);
  await waitFor(async () => (await request('/batches')).body[0].items.every(item => item.status === 'completed'));
  const path = join(dir, 'records', 'batches.json'), before = JSON.parse(await readFile(path, 'utf8'));
  assert.equal((await request('/projects/delete', { ids: [projects[0].projectId] })).status, 200);
  const raw = await readFile(path, 'utf8'), after = JSON.parse(raw);
  assert.equal(after[0].items.length, 3);
  assert.deepEqual(after[0].items, before[0].items.slice(1));
  for (const value of [projects[0].projectId, 'private-deleted-instruction', before[0].items[0].snapshot.imageAsset]) assert.equal(raw.includes(value), false);
  assert.match(after[0].requestHash, /^[a-f0-9]{64}$/); assert.equal(after[0].request, undefined);
  assert.equal((await request('/batches', payload)).body.items.length, 3);
  assert.equal((await request('/batches', { ...payload, language: 'en' })).status, 409);
  await restart(); assert.equal((await request('/batches', payload)).body.items.length, 3); assert.equal(reverse.length, 4);
  assert.equal((await request('/projects/delete', { ids: projects.slice(1).map(item => item.projectId) })).status, 200);
  const tombstone = (await request('/batches', payload)).body; assert.equal(tombstone.id, submitted.body.id); assert.deepEqual(tombstone.items, []);
  assert.deepEqual((await request('/batches')).body, []);
  await request('/projects', { image });
  assert.deepEqual((await request('/batches', payload)).body.items, []); assert.equal(reverse.length, 4);
});
test('failure to persist the project deletion journal preserves batch history and project records', async t => {
  const { request, projects, dir } = await setup(t, true);
  await request('/batches', { requestId: 'journal-failure', projects, language: 'zh' });
  await waitFor(async () => (await request('/batches')).body[0].items.every(item => item.status === 'completed'));
  const path = join(dir, 'records', 'batches.json'), before = await readFile(path, 'utf8');
  await mkdir(join(dir, 'records', '.project-deletion.json.tmp'));
  assert.equal((await request('/projects/delete', { ids: [projects[0].projectId] })).status, 500);
  assert.equal(await readFile(path, 'utf8'), before);
  assert.equal((await request(`/projects/${projects[0].projectId}/reference`)).status, 200);
});
test('batch cleanup failure retains the deletion journal and files, and restart completes the same transaction', async t => {
  const { default: fs } = await import('node:fs');
  const { syncBuiltinESMExports } = await import('node:module');
  const { request, reverse, projects, dir, restart } = await setup(t, true);
  const payload = { requestId: 'cleanup-failure', projects, language: 'zh' };
  await request('/batches', payload);
  await waitFor(async () => (await request('/batches')).body[0].items.every(item => item.status === 'completed'));
  const path = join(dir, 'records', 'batches.json'), before = await readFile(path, 'utf8'), rename = fs.promises.rename;
  fs.promises.rename = async (from, to) => { if (to === path) throw new Error('batch cleanup disk failure'); return rename(from, to); };
  syncBuiltinESMExports();
  try {
    assert.equal((await request('/projects/delete', { ids: [projects[0].projectId] })).status, 500);
    assert.equal(await readFile(path, 'utf8'), before);
    assert.ok(JSON.parse(await readFile(join(dir, 'records', '.project-deletion.json'), 'utf8')).includes(`project-${projects[0].projectId}.json`));
    assert.equal((await request(`/projects/${projects[0].projectId}/reference`)).status, 200);
  } finally { fs.promises.rename = rename; syncBuiltinESMExports(); }
  await restart();
  assert.equal((await request(`/projects/${projects[0].projectId}/reference`)).status, 404);
  const raw = await readFile(path, 'utf8'); assert.equal(raw.includes(projects[0].projectId), false);
  assert.equal((await request('/batches', payload)).body.items.length, 3); assert.equal(reverse.length, 4);
  await assert.rejects(readFile(join(dir, 'records', '.project-deletion.json')), { code: 'ENOENT' });
});
test('interruption after batch cleanup leaves the original deletion journal recoverable without restoring deleted snapshots', async t => {
  const { default: fs } = await import('node:fs');
  const { syncBuiltinESMExports } = await import('node:module');
  const { request, projects, dir, restart } = await setup(t, true);
  const payload = { requestId: 'file-delete-failure', projects, language: 'zh' };
  await request('/batches', payload);
  await waitFor(async () => (await request('/batches')).body[0].items.every(item => item.status === 'completed'));
  const projectPath = join(dir, 'records', `project-${projects[0].projectId}.json`), rmFile = fs.promises.rm;
  fs.promises.rm = async (path, options) => { if (path === projectPath) throw new Error('project deletion interrupted'); return rmFile(path, options); };
  syncBuiltinESMExports();
  try {
    assert.equal((await request('/projects/delete', { ids: [projects[0].projectId] })).status, 500);
    assert.equal((await readFile(join(dir, 'records', 'batches.json'), 'utf8')).includes(projects[0].projectId), false);
    assert.equal((await request('/batches')).body[0].items.length, 3);
    assert.ok(await readFile(join(dir, 'records', '.project-deletion.json'), 'utf8'));
    assert.ok(await readFile(projectPath, 'utf8'));
  } finally { fs.promises.rm = rmFile; syncBuiltinESMExports(); }
  await restart();
  assert.equal((await request(`/projects/${projects[0].projectId}`)).status, 404);
  assert.equal((await request('/batches', payload)).body.items.length, 3);
});
test('reverse and generation failures end only their own item, continue the queue and preserve a successful prompt', async t => {
  const { request, reverse, generation, projects } = await setup(t, false, { count: 10 });
  const submitted = await request('/batches', { requestId: 'phase-failures', projects, language: 'zh' }); assert.equal(submitted.status, 202);
  await waitFor(() => reverse.length === 4);
  reverse[0].reject(new Error('reverse failure'));
  await waitFor(() => reverse.length === 5);
  // When every other reverse finishes, Then the images start in the batch's order, the failed reverse making none.
  await waitFor(() => { reverse.slice(1).forEach(call => call.resolve(result)); return generation.length > 0; });
  assert.equal(reverse.length, 10);
  generation[0].reject(new Error('generation failure'));
  await drain(request, reverse, generation);
  const batch = (await request('/batches')).body[0];
  assert.deepEqual(batch.items.map(item => item.status), ['failed', 'failed', ...Array(8).fill('completed')]);
  assert.equal(batch.items[0].error, 'reverse failure'); assert.equal(batch.items[1].error, 'generation failure');
  const reverseFailed = (await request(`/jobs/${batch.items[0].jobId}`)).body;
  assert.equal(reverseFailed.generations, undefined);
  const imageFailed = (await request(`/jobs/${batch.items[1].jobId}`)).body;
  assert.equal(imageFailed.status, 'completed'); assert.deepEqual(imageFailed.result, result);
  assert.equal(imageFailed.generations[0].status, 'failed');
  assert.equal(imageFailed.batchId, submitted.body.id);
  await waitFor(async () => (await request('/health')).body.active === 0);
});
for (const cancel of [false, true]) test(`a running batch item without a job can ${cancel ? 'be cancelled' : 'terminate'} after both pre-job input reading and failure persistence break`, async t => {
  const { default: fs } = await import('node:fs');
  const { syncBuiltinESMExports } = await import('node:module');
  const { request, reverse, generation, projects, dir } = await setup(t, true);
  const asset = (await request(`/projects/${projects[0].projectId}`)).body.imageAsset;
  const batchPath = join(dir, 'records', 'batches.json'), imagePath = join(dir, 'images', asset);
  const originalRead = fs.promises.readFile, originalRename = fs.promises.rename, failedWrite = Promise.withResolvers();
  let armed = false, readsFailed = 0, writesFailed = 0;
  fs.promises.readFile = async (path, ...args) => {
    if (armed && path === imagePath) { readsFailed++; throw Object.assign(new Error('pre-job input read failed'), { code: 'EIO' }); }
    return originalRead(path, ...args);
  };
  fs.promises.rename = async (from, to) => {
    const batch = to === batchPath ? JSON.parse(await originalRead(from, 'utf8'))[0] : undefined;
    if (armed && batch?.items[0].status === 'failed') { writesFailed++; failedWrite.resolve(); throw new Error('failed batch state write failed'); }
    await originalRename(from, to);
    if (batch?.items[0].status === 'running') armed = true;
  };
  syncBuiltinESMExports();
  const payload = { requestId: `missing-job-${cancel}`, projects, language: 'zh' };
  let submitted;
  try {
    submitted = await request('/batches', payload); assert.equal(submitted.status, 202);
    await failedWrite.promise;
    const saved = JSON.parse(await originalRead(batchPath, 'utf8'))[0];
    assert.equal(saved.items[0].status, 'running'); assert.ok(readsFailed && writesFailed);
    await assert.rejects(originalRead(join(dir, 'records', `${saved.items[0].jobId}.json`)), { code: 'ENOENT' });
    assert.equal(reverse.length, 0);
  } finally { fs.promises.readFile = originalRead; fs.promises.rename = originalRename; syncBuiltinESMExports(); }
  if (cancel) {
    const stopped = await request(`/batches/${submitted.body.id}/cancel`, { projectId: projects[0].projectId });
    assert.equal(stopped.body.items[0].status, 'cancelled');
  } else await request('/batches');
  await waitFor(() => reverse.length === 3 && generation.length === 3);
  const batch = await waitFor(async () => {
    const batch = (await request('/batches')).body[0];
    return batch.items.slice(1).every(item => item.status === 'completed') && batch;
  });
  assert.equal(batch.items[0].status, cancel ? 'cancelled' : 'failed');
  assert.equal(batch.items[0].jobId, undefined);
  assert.equal((await request(`/projects/${projects[0].projectId}`)).body.busy, false);
  assert.equal((await request('/batches', payload)).body.items[0].status, cancel ? 'cancelled' : 'failed');
  assert.equal(reverse.length, 3); assert.equal((await request('/health')).body.active, 0);
});

test('user sees recovered generation reconcile a stale failed batch after restart without replay', async t => {
  // Given the image commit succeeded before the batch record could update, When the service restarts, Then batch history converges without model calls.
  const { request, reverse, generation, projects, dir, restart } = await setup(t, true);
  await request('/batches', { requestId: 'recovered-output', projects: projects.slice(0, 1), language: 'en' });
  await waitFor(async () => (await request('/batches')).body[0].items[0].status === 'completed');
  const path = join(dir, 'records/batches.json'), stale = JSON.parse(await readFile(path, 'utf8'));
  Object.assign(stale[0].items[0], { status: 'failed', stage: '任务保存失败', error: 'fixture save failed' });
  await writeFile(path, JSON.stringify(stale));
  await restart();
  await waitFor(async () => (await request('/batches')).body[0].items[0].status === 'completed');
  assert.equal((await request('/batches')).body[0].items[0].error, undefined);
  assert.equal(reverse.length, 1);
  assert.equal(generation.length, 1);
});
test('a batch whose last queued reverse fails to start still releases its held images and starts the next batch without another request', async () => {
  const { createBatchScheduler } = await import('../bridge/batch-scheduler.mjs');
  // Given one item holding its images and one queued item whose admission fails, and a later batch waiting.
  let all = [
    { id: 'first', createdAt: '2026-12-04T00:00:00.000Z', items: [{ projectId: 'p1', status: 'running', jobId: 'j1' }, { projectId: 'p2', status: 'queued', jobId: 'j2' }] },
    { id: 'second', createdAt: '2026-12-04T00:00:01.000Z', items: [{ projectId: 'p3', status: 'queued', jobId: 'j3' }] },
  ];
  const jobs = new Map([['j1', { id: 'j1', status: 'completed', autoGeneration: { status: 'pending' }, generations: [] }]]);
  const released = [], launched = [];
  const scheduler = createBatchScheduler({
    batches: { get all() { return all; }, get active() { return all.flatMap(batch => batch.items).filter(item => ['queued', 'running'].includes(item.status)); }, async put(batch) { all = all.map(value => value.id === batch.id ? structuredClone(batch) : value); } },
    jobs, projects: { get: () => undefined }, runtime: { has: () => false }, batchGenerationSettings: new Map(),
    jobAdmission: { fromBatchItem: async (batch, item) => { if (item.projectId === 'p2') throw new Error('参考图读取失败'); return { batch: batch.id, item: item.projectId }; } },
    launchJob: async record => { launched.push(record.item); },
    releaseHeldGeneration: async job => { released.push(job.id); Object.assign(job.autoGeneration, { status: 'failed', error: '生图未能启动' }); },
    generateItem: async () => {}, acquireMutation: async () => () => {}, stopped: () => false, idle: () => true,
  });
  // When the scheduler runs once, Then the failed admission leaves no reverse, so the held images start and the next batch follows.
  scheduler.kick();
  await waitFor(() => released.includes('j1') && launched.includes('p3'));
  assert.deepEqual(all[0].items.map(item => item.status), ['failed', 'failed']);
  scheduler.close();
});
