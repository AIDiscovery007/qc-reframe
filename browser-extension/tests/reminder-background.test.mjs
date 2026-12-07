import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { webcrypto } from 'node:crypto';
import * as unknownValue from '../lib/unknown-value.ts';

const compile = async path => ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const stateCode = await compile('../lib/task-reminders.ts'), serviceCode = await compile('../lib/reminder-background.ts'), navigationCode = await compile('../lib/workspace-navigation.ts');
const tick = () => new Promise(resolve => setImmediate(resolve));
const task = (id, extra = {}) => ({ id, jobId: 'prompt', projectId: 'a'.repeat(64), mode: 'style', status: 'completed', createdAt: new Date(2000).toISOString(), hidden: false, ...extra });

async function harness({ upgradeBadge, denied = false, stored, audioFails = false, paired = false, feed, existingTabs = [], updateFails = false, restrictedUrls = false, contextsFail = false } = {}) {
  let now = 10000, listener, clicked, alarm, serial = 0, tasks = [], contexts = [];
  const timers = new Map(), notices = [], sounds = [], tabs = [], badges = [], titles = [], updates = [], windows = [];
  const stateExports = {};
  class Clock extends Date { static now() { return now; } }
  runInNewContext(stateCode, { exports: stateExports, Date: Clock, URLSearchParams });
  const local = { taskReminders: stored || stateExports.newReminderState(1000), ...(paired ? { preferences: { token: "test-only" } } : {}), ...(upgradeBadge ? { upgradeBadge } : {}) }, session = {};
  const area = data => ({ get: async () => structuredClone(data), set: async values => Object.assign(data, structuredClone(values)), remove: async key => { delete data[key]; } });
  const browser = {
    storage: { local: area(local), session: area(session), onChanged: { addListener() {} } },
    action: { setBadgeText: async value => badges.push(value.text), setBadgeBackgroundColor: async () => {}, setTitle: async value => titles.push(value.title) },
    alarms: { create: async () => {}, onAlarm: { addListener(fn) { alarm = fn; } } },
    runtime: { id: 'test', getURL: path => `chrome-extension://test${path}`, getContexts: async filter => { if (contextsFail && filter.contextTypes?.includes("TAB")) throw new Error("contexts unavailable"); return filter.contextTypes?.includes("TAB")
      ? existingTabs.map(tab => ({ tabId: tab.id, documentUrl: tab.url })) : contexts; },
      onMessage: { addListener(fn) { listener = fn; } }, sendMessage: async message => { sounds.push(message); return audioFails ? { error: 'blocked' } : { ok: true }; } },
    offscreen: { createDocument: async () => { contexts = [{}]; } },
    notifications: { getPermissionLevel: async () => denied ? 'denied' : 'granted', create: async (id, value) => notices.push({ id, ...value }), clear: async () => {}, onClicked: { addListener(fn) { clicked = fn; } } },
    tabs: {
      query: async filter => restrictedUrls
        ? filter.url ? [] : existingTabs.map(tab => { const withoutUrl = { ...tab }; delete withoutUrl.url; return withoutUrl; })
        : existingTabs,
      create: async value => { tabs.push(value); existingTabs.push({ ...value, id: 100 + tabs.length, windowId: 1, active: true }); },
      update: async (id, value) => { if (updateFails) throw new Error('cannot activate'); updates.push({ id, ...value }); Object.assign(existingTabs.find(tab => tab.id === id), value); },
    },
    windows: { update: async (id, value) => windows.push({ id, ...value }) },
  };
  if (contextsFail === 'missing') delete browser.runtime.getContexts;
  const navigation = {};
  runInNewContext(navigationCode, { exports: navigation, URLSearchParams, crypto: webcrypto, require: () => ({ browser }) });
  const exports = {};
  runInNewContext(serviceCode, { exports, Date: Clock, URLSearchParams, console, crypto: webcrypto,
    setTimeout: (fn, delay) => { const id = ++serial; timers.set(id, { fn, at: now + delay }); return id; }, clearTimeout: id => timers.delete(id),
    require: name => name === 'wxt/browser' ? { browser } : name === './task-reminders' ? stateExports : name === './workspace-navigation' ? navigation : name === './upgrade-reminder' ? { UPGRADE_BADGE_KEY: 'upgradeBadge' } : name === './unknown-value.ts' ? unknownValue : undefined,
  });
  const service = exports.startReminderService(async path => feed ? feed(path) : ({ revision: String(now), tasks })); await tick();
  const message = (type, props = {}, tab = 1) => new Promise((resolve, reject) => listener({ type: `alchemy:reminder-${type}`, ...props }, { id: 'test', url: 'chrome-extension://test/workspace.html', tab: { id: tab } }, reply => reply.error ? reject(new Error(reply.error)) : resolve(reply.value)));
  return { refreshBadge: service.refreshBadge, titles, local, session, notices, sounds, tabs, badges, updates, windows, message, openWorkspace: navigation.openWorkspace, setFeed(next) { feed = next; }, projectsChanged: service.projectsChanged,
    async snapshot(next) { tasks = next; local.preferences = { token: 'test-only' }; await service.wake(); },
    async advance(ms) { now += ms; for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); } await tick(); await message('get'); },
    async click() { clicked('reframe-tasks'); await tick(); },
    async alarm() { alarm({ name: 'reframe-task-reminders' }); await tick(); await message('get'); },
  };
}

test('background completion is silent by default, batches tasks and restores without replay', async () => {
  const h = await harness();
  await h.snapshot([task('prompt'), task('image', { generationId: 'image' })]);
  assert.equal(h.notices.length, 0); assert.equal(h.badges.at(-1), '2');
  await h.advance(5000);
  assert.equal(h.notices.length, 1); assert.equal(h.notices[0].silent, true); assert.equal(h.sounds.length, 0);
  await h.click(); assert.ok(h.tabs[0].url.endsWith('?tasks=unread'));
  const restored = await harness({ stored: h.local.taskReminders });
  await restored.snapshot([task('prompt'), task('image', { generationId: 'image' })]); await restored.advance(60000);
  assert.equal(restored.notices.length, 0); assert.equal(restored.local.taskReminders.unread.length, 2);
});

// Scenario: user keeps seeing unread task results on the icon
//   Given 2 unread task results and a new release 0.9.0
//   Then the icon shows 2; once the results are read it shows NEW, and nothing once the release is no longer reminded
test('unread task results take the icon before a new release, which takes it before nothing', async () => {
  const h = await harness({ upgradeBadge: '0.9.0' });
  await h.refreshBadge();
  assert.equal(h.badges.at(-1), 'NEW'); assert.equal(h.titles.at(-1), 'QC-Reframe 0.9.0 可用 · 打开设置中心升级');
  await h.snapshot([task('one'), task('two')]);
  assert.equal(h.badges.at(-1), '2');
  await h.message('read', { ids: h.local.taskReminders.unread.map(item => item.id) });
  assert.equal(h.badges.at(-1), 'NEW');
  delete h.local.upgradeBadge;
  await h.refreshBadge();
  assert.equal(h.badges.at(-1), ''); assert.equal(h.titles.at(-1), '打开 QC-Reframe');
});

test('denied desktop permission preserves badge; sound is opt-in, coalesced and cooldown applies', async () => {
  const h = await harness({ denied: true });
  await h.message('settings', { preferences: { sound: true, tone: 'soft', volume: 30 } });
  assert.equal(h.sounds.length, 0);
  await h.snapshot([task('one'), task('two')]); await h.advance(5000);
  assert.equal(h.notices.length, 0); assert.equal(h.badges.at(-1), '2'); assert.equal(h.sounds.length, 1);
  await h.snapshot([task('one'), task('two'), task('three')]); await h.advance(5000);
  assert.equal(h.sounds.length, 1);
  await h.advance(5000); await h.snapshot([task('one'), task('two'), task('three'), task('four')]); await h.advance(5000);
  assert.equal(h.sounds.length, 2);
});

test('foreground result is read without interruption, other result goes to only one foreground view', async () => {
  const h = await harness();
  await h.snapshot([task('prompt')]); await h.advance(4000);
  await h.message('view', { viewId: 'a', visible: true, seen: ['prompt'] });
  await h.advance(1000); assert.equal(h.notices.length, 0); assert.equal(h.badges.at(-1), '');
  await h.snapshot([task('prompt'), task('image', { generationId: 'image' })]); await h.advance(4000);
  await h.message('view', { viewId: 'a', visible: true, seen: [] });
  await h.message('view', { viewId: 'b', visible: true, seen: [] }, 2);
  await h.advance(1000);
  const a = await h.message('view', { viewId: 'a', visible: true, seen: [] });
  const b = await h.message('view', { viewId: 'b', visible: true, seen: [] }, 2);
  assert.equal(a.toast.length, 1); assert.equal(b.toast, undefined); assert.equal(h.notices.length, 0);
  assert.equal((await h.message('view', { viewId: 'a', visible: true, seen: [] })).toast, undefined);
  await h.message('open', { id: 'image' }); assert.ok(h.tabs[0].url.endsWith('?task=prompt&generation=image'));
});

test('worker restart recovers pending delivery; hidden tasks remain quiet; failed audio has feedback', async () => {
  const h = await harness(); await h.snapshot([task('visible'), task('secret', { hidden: true })]);
  const restored = await harness({ stored: h.local.taskReminders, audioFails: true });
  await restored.message('settings', { preferences: { sound: true, tone: 'bell', volume: 15 } });
  await restored.snapshot([task('visible'), task('secret', { hidden: true })]); await restored.advance(60000);
  assert.equal(restored.notices.length, 1); assert.equal(restored.badges.at(-1), '1');
  assert.equal((await restored.message('get')).audioError, 'blocked');
  await assert.rejects(restored.message('open', { id: 'secret' }), /已隐藏/);
  await restored.message('read', { ids: ['visible', 'secret'] });
  assert.deepEqual(restored.local.taskReminders.unread.map(item => item.id), ['secret']);
  await restored.alarm(); assert.equal(restored.notices.length, 1);
});

test('hiding during delivery grace cancels the interruption even with hidden projects shown; deletion clears badge', async () => {
  const h = await harness(); h.session.showHiddenProjects = true;
  await h.snapshot([task('prompt')]); await h.projectsChanged(['a'.repeat(64)], true); await h.advance(5000);
  assert.equal(h.notices.length, 0); assert.equal(h.badges.at(-1), '1');
  await h.snapshot([task('prompt', { hidden: true })]); await h.advance(5000);
  assert.equal(h.notices.length, 0);
  await h.projectsChanged(['a'.repeat(64)]); assert.equal(h.badges.at(-1), '');
});

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
for (const changed of ['hidden', 'deleted']) test(`overdue restart waits for a delayed fresh feed and suppresses ${changed} tasks`, async () => {
  const original = await harness();
  await original.message('settings', { preferences: { sound: true, tone: 'soft', volume: 30 } });
  await original.snapshot([task('prompt')]);
  const stored = structuredClone(original.local.taskReminders); stored.due = 9000;
  const gate = deferred();
  const restored = await harness({ stored, paired: true, feed: () => gate.promise });
  await restored.advance(60000); await restored.alarm();
  assert.equal(restored.notices.length, 0); assert.equal(restored.sounds.length, 0);
  assert.deepEqual(restored.local.taskReminders.pending, ['prompt']);
  gate.resolve({ revision: 'fresh', tasks: changed === 'hidden' ? [task('prompt', { hidden: true })] : [] });
  await tick(); await restored.advance(0);
  assert.equal(restored.notices.length, 0); assert.equal(restored.sounds.length, 0);
  assert.deepEqual(restored.local.taskReminders.pending, []);
});

test('offline restart keeps pending; a fresh recovery delivers once and later alarms cannot replay', async () => {
  const original = await harness();
  await original.message('settings', { preferences: { sound: true, tone: 'bell', volume: 15 } });
  await original.snapshot([task('prompt')]);
  const stored = structuredClone(original.local.taskReminders); stored.due = 9000;
  const restored = await harness({ stored, paired: true, feed: async () => { throw new Error('offline'); } });
  await restored.advance(60000); await restored.alarm();
  assert.deepEqual(restored.local.taskReminders.pending, ['prompt']);
  assert.equal(restored.notices.length, 0); assert.equal(restored.sounds.length, 0);
  assert.match((await restored.message('get')).connectionError, /连接中断/);
  const gate = deferred(); restored.setFeed(() => gate.promise);
  await restored.alarm(); await restored.advance(60000);
  assert.equal(restored.notices.length, 0); assert.equal(restored.sounds.length, 0);
  gate.resolve({ revision: 'recovered', tasks: [task('prompt')] }); await tick();
  assert.equal(restored.notices.length, 1); assert.equal(restored.sounds.length, 1);
  assert.deepEqual(restored.local.taskReminders.pending, []);
  await restored.alarm(); await restored.advance(60000);
  assert.equal(restored.notices.length, 1); assert.equal(restored.sounds.length, 1);
});

test('delivery grace expiry revalidates the feed and preserves pending if disconnected', async () => {
  const h = await harness(); await h.snapshot([task('prompt')]);
  h.setFeed(async () => { throw new Error('offline'); });
  await h.advance(5000);
  assert.equal(h.notices.length, 0); assert.deepEqual(h.local.taskReminders.pending, ['prompt']);
  h.setFeed(async () => ({ revision: 'hidden', tasks: [task('prompt', { hidden: true })] }));
  await h.alarm(); assert.equal(h.notices.length, 0); assert.deepEqual(h.local.taskReminders.pending, []);
});

test('a hide action while the feed is in flight cannot be undone by the older response', async () => {
  const h = await harness(); await h.snapshot([task('prompt')]);
  const gate = deferred(); h.setFeed(() => gate.promise);
  await h.advance(5000);
  await h.projectsChanged(['a'.repeat(64)], true);
  h.setFeed(async () => ({ revision: 'after-hide', tasks: [task('prompt', { hidden: true })] }));
  gate.resolve({ revision: 'before-hide', tasks: [task('prompt')] }); await tick();
  assert.equal(h.notices.length, 0); assert.equal(h.local.taskReminders.unread[0].hidden, true);
});


test('a repeated wake cannot strand a five-second pending batch behind unchanged long polls', async () => {
  const initial = deferred(), unchanged = deferred(), calls = [];
  const h = await harness({ paired: true, feed: path => {
    calls.push(path);
    if (calls.length === 1) return initial.promise;
    if (path.includes('?revision=')) return unchanged.promise;
    return { revision: 'complete', tasks: [task('prompt')] };
  } });
  await h.alarm(); // A second task-start/alarm arrives while the initial feed is in flight.
  initial.resolve({ revision: 'complete', tasks: [task('prompt')] }); await tick();
  await h.advance(5000);
  unchanged.resolve({ revision: 'complete' }); await tick();
  assert.equal(h.notices.length, 1);
  assert.deepEqual(h.local.taskReminders.pending, []);
  assert.equal(calls.some(path => path.includes('?revision=')), false);
  await h.alarm(); assert.equal(h.notices.length, 1);
});

const workspaceTab = (id, extra = {}) => ({ id, windowId: id + 10, url: 'chrome-extension://test/workspace.html', active: false, ...extra });

test('reminders reuse their originating workspace without reloading it or touching other tabs', async () => {
  const h = await harness({ existingTabs: [workspaceTab(2, { active: true }), workspaceTab(1, { url: 'chrome-extension://test/workspace.html?handoff=old' })] });
  await h.snapshot([task('image', { generationId: 'image' })]);
  await h.message('open', { id: 'image' });
  await h.message('open', { id: 'all' });
  assert.equal(h.tabs.length, 0);
  assert.deepEqual(h.updates.map(tab => tab.id), [1, 1]);
  const result = new URL(h.updates[0].url);
  assert.equal(result.search, '?handoff=old', 'reuse only changes the fragment');
  assert.equal(new URLSearchParams(result.hash.slice(10)).get('generation'), 'image');
  assert.ok(h.updates[1].url.includes('#workspace=tasks=unread'));
  assert.deepEqual(h.windows.map(window => window.id), [11, 11]);
});

test('desktop single and batch reminders reuse an active workspace across windows', async () => {
  for (const tasks of [[task('prompt')], [task('prompt'), task('image', { generationId: 'image' })]]) {
    const h = await harness({ existingTabs: [workspaceTab(1), workspaceTab(2, { active: true })] });
    await h.snapshot(tasks); await h.advance(5000); await h.click();
    assert.equal(h.tabs.length, 0); assert.equal(h.updates[0].id, 2);
    assert.ok(h.updates[0].url.includes(tasks.length === 1 ? '#workspace=task=prompt' : '#workspace=tasks=unread'));
    assert.equal(h.windows[0].id, 12);
  }
});

test('rapid reminder clicks create only one workspace and repeated targets get distinct navigations', async () => {
  const h = await harness({ existingTabs: [workspaceTab(7, { url: 'chrome-extension://test/workspace.html.other' })] });
  await h.snapshot([task('prompt')]);
  await Promise.all([h.message('open', { id: 'prompt' }), h.message('open', { id: 'prompt' }), h.message('open', { id: 'prompt' })]);
  assert.equal(h.tabs.length, 1); assert.equal(h.updates.length, 2);
  assert.notEqual(h.updates[0].url, h.updates[1].url);
});

test('activation failure reports an error instead of creating a duplicate workspace', async () => {
  const h = await harness({ existingTabs: [workspaceTab(1)], updateFails: true });
  await assert.rejects(h.message('open', { id: 'all' }), /cannot activate/);
  assert.equal(h.tabs.length, 0);
});


test('generic entries and reminders share one queue even when the workspace is opening', async () => {
  const h = await harness();
  await Promise.all([
    h.openWorkspace(new URLSearchParams({ handoff: 'draft', view: 'settings' })),
    h.message('open', { id: 'all' }),
    h.openWorkspace(new URLSearchParams({ handoff: 'next' })),
  ]);
  assert.equal(h.tabs.length, 1);
  assert.equal(h.updates.length, 2);
  assert.equal(new URL(h.tabs[0].url).searchParams.get('handoff'), 'draft');
  assert.ok(h.updates.some(tab => tab.url.includes('tasks=unread')));
  assert.ok(h.updates.some(tab => tab.url.includes('handoff=next')));
});

for (const [legacy, current] of [['soft', 'calm'], ['bell', 'glisten'], ['unknown', 'calm']]) test(`stored ${legacy} tone restores as ${current} without replay or loss`, async () => {
  const original = await harness(); await original.snapshot([task('pending')]);
  const stored = structuredClone(original.local.taskReminders);
  stored.preferences = { sound: true, tone: legacy, volume: 15 };
  const restored = await harness({ stored });
  const view = await restored.message('get');
  assert.equal(view.preferences.tone, current);
  assert.equal(view.preferences.sound, true); assert.equal(view.preferences.volume, 15);
  assert.equal(restored.local.taskReminders.preferences.tone, current);
  assert.deepEqual(restored.local.taskReminders.unread, stored.unread);
  assert.deepEqual(restored.local.taskReminders.pending, stored.pending);
  assert.equal(restored.sounds.length, 0);
});

test('new choices persist without sounding; preview uses the saved choice and invalid values cannot overwrite it', async () => {
  const choices = {};
  runInNewContext(stateCode, { exports: choices });
  const h = await harness();
  assert.equal((await h.message('get')).preferences.tone, 'calm');
  for (const tone of choices.REMINDER_TONES) {
    const count = h.sounds.length;
    const view = await h.message('settings', { preferences: { sound: true, tone: tone.id, volume: 60 } });
    assert.equal(view.preferences.tone, tone.id); assert.equal(h.sounds.length, count);
    await h.message('test'); assert.equal(h.sounds.at(-1).preferences.tone, tone.id);
  }
  for (const tone of ['missing', '__proto__', '../../private.ogg']) await assert.rejects(h.message('settings', { preferences: { sound: true, tone, volume: 60 } }), /无效提醒设置/);
  assert.equal(h.local.taskReminders.preferences.tone, 'tech');
});


test('external entries reuse extension contexts when URL-filtered tab queries cannot see the workspace', async () => {
  const h = await harness({ restrictedUrls: true, existingTabs: [
    workspaceTab(5, { url: 'chrome-extension://test/popup.html', active: true }),
    workspaceTab(7, { url: 'chrome-extension://test/workspace.html?handoff=pending#old' }),
  ] });
  await h.openWorkspace(new URLSearchParams({ handoff: 'new' }));
  await h.snapshot([task('prompt')]);
  await h.message('open', { id: 'prompt' });
  assert.equal(h.tabs.length, 0);
  assert.deepEqual(h.updates.map(tab => tab.id), [7, 7]);
  assert.ok(h.updates[0].url.startsWith('chrome-extension://test/workspace.html?handoff=pending#workspace='));
  assert.ok(h.updates[1].url.includes('#workspace=task=prompt'));
});


test('context lookup rejection is surfaced without creating a duplicate workspace', async () => {
  const h = await harness({ contextsFail: true, restrictedUrls: true, existingTabs: [workspaceTab(1)] });
  await assert.rejects(h.message('open', { id: 'all' }), /无法确认已打开的工作台/);
  assert.equal(h.tabs.length, 0); assert.equal(h.updates.length, 0);
});

test('missing context API is surfaced without guessing that no workspace is open', async () => {
  const h = await harness({ contextsFail: 'missing', restrictedUrls: true, existingTabs: [workspaceTab(1)] });
  await assert.rejects(h.message('open', { id: 'all' }), /无法确认已打开的工作台/);
  assert.equal(h.tabs.length, 0); assert.equal(h.updates.length, 0);
});

for (const contextsFail of [true, 'missing']) test(`visible workspace URL remains reusable when context lookup is unavailable (${contextsFail})`, async () => {
  const h = await harness({ contextsFail, existingTabs: [workspaceTab(7)] });
  await h.message('open', { id: 'all' });
  assert.equal(h.tabs.length, 0); assert.equal(h.updates.length, 1);
  assert.equal(h.updates[0].id, 7);
});

for (const contextsFail of [true, 'missing']) test(`known absence creates only one workspace without context lookup (${contextsFail})`, async () => {
  for (const existingTabs of [[], [{ id: 2, windowId: 1, url: 'https://www.pinterest.com/' }, { id: 3, windowId: 1, pendingUrl: 'chrome-extension://test/popup.html' }]]) {
    const h = await harness({ contextsFail, existingTabs });
    await Promise.all([h.message('open', { id: 'all' }), h.message('open', { id: 'all' })]);
    assert.equal(h.tabs.length, 1); assert.equal(h.updates.length, 1);
    assert.equal(h.updates[0].id, 101);
  }
});
