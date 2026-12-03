import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { createTaskFeed } from '../bridge/task-feed.mjs';

const exports = {};
runInNewContext(ts.transpileModule(await readFile(new URL('../lib/task-reminders.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports });
const { newReminderState, reconcileReminders, markRemindersRead, noticeLabel } = exports;
const task = (id, status = 'running', extra = {}) => ({ id, jobId: id, projectId: 'a'.repeat(64), mode: 'style', status, createdAt: new Date(2000).toISOString(), hidden: false, ...extra });

test('first use ignores history, catches fast new tasks and tracks restored running tasks', () => {
  let state = newReminderState(1000);
  assert.equal(state.preferences.sound, false);
  state = reconcileReminders(state, [task('old', 'completed', { createdAt: new Date(0).toISOString() }), task('running', 'running', { createdAt: new Date(0).toISOString() }), task('fast', 'completed')], 3000);
  assert.deepEqual([...state.unread.map(item => item.id)], ['fast']);
  state = reconcileReminders(state, [task('running', 'failed', { createdAt: new Date(0).toISOString() }), task('fast', 'completed')], 4000);
  assert.deepEqual([...state.unread.map(item => item.id)], ['fast', 'running']);
});

test('parallel prompt and image deduplicate across restart; cancellation is silent and reads are exact', () => {
  let state = reconcileReminders(newReminderState(1000), [task('prompt'), task('image', 'running', { jobId: 'prompt', generationId: 'image' }), task('cancel')], 3000);
  const finished = [task('prompt', 'completed'), task('image', 'completed', { jobId: 'prompt', generationId: 'image' }), task('cancel', 'cancelled')];
  state = reconcileReminders(state, finished, 4000);
  assert.equal(state.unread.length, 2); assert.equal(state.due, 9000);
  state = reconcileReminders(JSON.parse(JSON.stringify(state)), finished, 4500);
  assert.equal(state.unread.length, 2); assert.equal(state.due, 9000);
  state = markRemindersRead(state, ['image']);
  assert.deepEqual([...state.unread.map(item => item.id)], ['prompt']);
  state = reconcileReminders(state, finished, 5000);
  assert.deepEqual([...state.unread.map(item => item.id)], ['prompt']);
});

test('hidden completions do not deliver; deletion clears unread and 45 completions survive', () => {
  const tasks = Array.from({ length: 45 }, (_, id) => task(String(id), 'completed', { hidden: id === 0 }));
  let state = reconcileReminders(newReminderState(1000), tasks, 3000);
  assert.equal(state.unread.length, 45); assert.equal(state.pending.length, 44);
  state = reconcileReminders(state, tasks.slice(1), 4000);
  assert.equal(state.unread.length, 44);
});

test('feed keeps committed metadata immutable, wakes long polls and cleans disconnected listeners', async () => {
  const feed = createTaskFeed(), response = new EventEmitter();
  const job = { ...task('job'), result: { promptZh: 'private' }, imageAsset: 'private.png', generations: [] };
  const jobs = new Map([['job', job]]), projects = { isHidden: () => false };
  feed.update(job);
  const first = feed.snapshot(jobs, projects);
  job.status = 'completed';
  assert.equal(feed.snapshot(jobs, projects).tasks[0].status, 'running');
  const waiting = feed.wait(first.revision, response);
  assert.equal(response.listenerCount('close'), 1);
  feed.update(job); await waiting;
  assert.equal(response.listenerCount('close'), 0);
  const next = feed.snapshot(jobs, projects);
  assert.equal(next.tasks[0].status, 'completed');
  assert.ok(!JSON.stringify(next).includes('private'));
  const closed = feed.wait(next.revision, response); response.emit('close'); await closed;
  assert.equal(response.listenerCount('close'), 0);
  jobs.clear(); feed.touch(); assert.equal(feed.snapshot(jobs, projects).tasks.length, 0);
});

test('toast sync removes read, hidden and deleted results; unchanged polling preserves its lifetime', () => {
  const { reconcileToast } = exports;
  const current = [task('prompt', 'completed'), task('image', 'failed')];
  assert.equal(reconcileToast(current, undefined, structuredClone(current), []), current);
  assert.equal(reconcileToast(current, structuredClone(current), structuredClone(current), []), current);
  const remaining = reconcileToast(current, undefined, [current[1]], []);
  assert.deepEqual(Array.from(remaining, item => item.id), ['image']);
  assert.equal(reconcileToast(remaining, undefined, [{ ...current[1], hidden: true }], []).length, 0);
  assert.equal(reconcileToast(current, undefined, [], []).length, 0);
  assert.equal(reconcileToast(current, current, current, ['prompt', 'image']).length, 0);
  // A queued delivery cannot resurrect an already-read/hidden result.
  assert.equal(reconcileToast([], current, [{ ...current[0], hidden: true }], []).length, 0);
});

test("user's group of images reminds once when all end: all made, some failed or none made; a cancelled group is silent", () => {
  const image = (id, status, group) => task(id, status, { jobId: 'job', generationId: id, ...(group ? { group } : {}) });
  let state = reconcileReminders(newReminderState(1000), [image('all', 'running', { size: 3, completed: 0, failed: 0 }), image('cancelled', 'running', { size: 2, completed: 0, failed: 0 })], 2000);
  // When images of a group end one by one, Then the group stays running and nothing reminds.
  state = reconcileReminders(state, [image('all', 'running', { size: 3, completed: 2, failed: 0 }), image('cancelled', 'running', { size: 2, completed: 0, failed: 0 })], 3000);
  assert.equal(state.unread.length, 0);
  // When the last image ends, Then the group reminds once; a group whose images were all cancelled does not.
  state = reconcileReminders(state, [image('all', 'completed', { size: 3, completed: 3, failed: 0 }), image('cancelled', 'cancelled', { size: 2, completed: 0, failed: 0 })], 4000);
  assert.deepEqual([...state.unread.map(item => item.id)], ['all']);
  assert.equal(noticeLabel(state.unread[0]), '3 张图片已生成');
  assert.equal(noticeLabel(image('some', 'completed', { size: 4, completed: 3, failed: 1 })), '3 张已生成，1 张失败');
  assert.equal(noticeLabel(image('none', 'failed', { size: 2, completed: 0, failed: 2 })), '图片生成未完成');
  // A single image reminds as before.
  assert.equal(noticeLabel(image('single', 'completed')), '图片已生成');
  assert.equal(noticeLabel(image('single', 'failed')), '图片生成未完成');
});

test("user's mood board run reminds once as one task and opens its board at that run", async () => {
  // Given a run task in the feed, When its references end one by one, Then it reminds only when the run ends,
  // with the board's name and what failed, and opening it leads to the board and the run.
  const { noticeParams } = await import('../lib/task-reminders.ts');
  const run = (status, counts) => task('run-1', status, { jobId: 'run-1', projectId: '', mode: 'reenact', run: { boardId: 'board-1', boardName: '夏日', size: 3, ...counts } });
  let state = reconcileReminders(newReminderState(1000), [run('running', { completed: 0, failed: 0 })], 2000);
  state = reconcileReminders(state, [run('running', { completed: 2, failed: 0 })], 3000);
  assert.equal(state.unread.length, 0);
  state = reconcileReminders(state, [run('failed', { completed: 2, failed: 1 })], 4000);
  assert.equal(state.unread.length, 1);
  assert.equal(noticeLabel(state.unread[0]), '灵感板「夏日」2 项已完成，1 项失败');
  assert.equal(noticeLabel(run('completed', { completed: 3, failed: 0 })), '灵感板「夏日」3 项已完成');
  assert.equal(noticeLabel(run('failed', { completed: 0, failed: 3 })), '灵感板「夏日」运行未完成');
  assert.equal(String(noticeParams(state.unread[0])), 'board=board-1&run=run-1');
  assert.equal(String(noticeParams({ id: 'g', jobId: 'job', generationId: 'g' })), 'task=job&generation=g');
});
