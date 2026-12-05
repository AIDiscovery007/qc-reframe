import test from 'node:test';
import assert from 'node:assert/strict';
import { taskCoverage } from '../lib/task-coverage.ts';

const project = n => String(n).repeat(64);
const uuid = n => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const job = (n, patch = {}) => ({ id: uuid(n), projectId: project(1), mode: 'reenact', status: 'completed', stage: '', createdAt: '2026-12-03T00:00:00.000Z', ...patch });
const generation = n => ({ id: uuid(n), status: 'completed', createdAt: '2026-12-03T00:01:00.000Z' });
const item = (projectId, jobId, imageId) => ({ projectId, title: 'A', status: 'completed', stage: '已完成', jobId, generationId: imageId, reversed: true, images: [{ id: imageId, status: 'completed' }] });
const run = (patch = {}) => ({ id: uuid(9), createdAt: '2026-12-03T00:00:00.000Z', language: 'zh', model: 'gpt-5.5', boardId: uuid(8), boardName: '夏日', mode: 'reenact', count: 1,
  items: [item(project(1), uuid(1), uuid(2))], ...patch });

test("user deletes a board after its run ended: the task center lists no run of it and still counts the run's reverse and image as the run's", () => {
  // Given a finished run of a board the user then deleted, and an image the user later asked for on the same version
  const reverse = job(1, { autoGeneration: { generationId: uuid(2) }, generations: [generation(2), generation(3)] });
  // When the task center reads the batch list, which still carries the run marked as a deleted board's
  const coverage = taskCoverage([run({ boardName: '已删除的灵感板', boardDeleted: true })], false, []);
  // Then it lists no run, the run's reverse and image are not listed again, and the separately requested image is
  assert.deepEqual(coverage.runs, []);
  assert.equal(coverage.covers(reverse), true);
  assert.equal(coverage.covers(reverse, generation(2)), true);
  assert.equal(coverage.covers(reverse, generation(3)), false);
});

test("user opens the task center with a board run and a batch recreate: the run is one row whatever the hidden-projects switch, the batch shows only shown projects", () => {
  // Given a board run over a hidden project, and a batch recreate over a hidden and a shown project
  const boardRun = run({ items: [item(project(1), uuid(1), uuid(2))] });
  const batch = { id: uuid(7), createdAt: '2026-12-03T00:00:00.000Z', language: 'zh', model: 'gpt-5.5',
    items: [item(project(1), uuid(4), uuid(5)), item(project(3), uuid(6), undefined)] };
  // When the task center hides hidden projects
  const coverage = taskCoverage([boardRun, batch], false, [project(1)]);
  // Then the run is listed with its reverse covered, and the batch keeps only the shown project's item, which covers its task
  assert.deepEqual(coverage.runs.map(value => value.id), [boardRun.id]);
  assert.equal(coverage.covers(job(1)), true);
  assert.deepEqual(coverage.batches.map(value => value.items.map(entry => entry.projectId)), [[project(3)]]);
  assert.equal(coverage.covers(job(6, { projectId: project(3) })), true);
  // And a run whose every reference was refused is not listed
  assert.deepEqual(taskCoverage([run({ items: [{ ...item(project(1)), status: 'rejected', jobId: undefined }] })], true, []).runs, []);
});

test("user cancels the rest of a run of one reference over many subjects: each subject keeps its own result, and the run still stands for every reverse", async () => {
  const { withCancelled } = await import('../lib/task-coverage.ts');
  // Given a run where 主体 1 finished and 主体 2 is still reversing, both on the same reference project
  const subject = (n, patch) => ({ ...item(project(1), uuid(n), uuid(n + 1)), title: `主体 ${n}`, subject: { asset: `${String(n).repeat(64)}.png` }, ...patch });
  const before = run({ direction: 'subjects', items: [subject(1), subject(3, { status: 'running', stage: '逆向中', images: [], generationId: undefined, reversed: false })] });
  // When 「取消剩余」 answers with the run as the service now holds it
  const answer = { ...before, items: [subject(1), subject(3, { status: 'cancelled', stage: '已取消', images: [], generationId: undefined, reversed: false })] };
  const [after] = withCancelled([before], answer);
  // Then 主体 1 stays completed and 主体 2 becomes cancelled, rather than both turning into copies of the first
  assert.deepEqual(after.items.map(value => [value.title, value.status]), [['主体 1', 'completed'], ['主体 3', 'cancelled']]);
  // And the task center still counts both reverses as the run's, so neither shows as a separate task
  const coverage = taskCoverage([after], false, []);
  assert.equal(coverage.covers(job(1)), true);
  assert.equal(coverage.covers(job(3)), true);
  // And an item the answer leaves out keeps what the list held
  assert.deepEqual(withCancelled([before], { ...answer, items: [answer.items[1]] })[0].items.map(value => value.status), ['completed', 'cancelled']);
});
