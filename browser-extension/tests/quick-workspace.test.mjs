import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { emptyCreationState } from '../lib/creation-context.ts';
import { createCreationSurface } from '../lib/creation-surface.ts';
import { inheritedGenerationSize } from '../lib/generation-size.ts';
import { createGenerationSession, shownGeneration } from '../lib/generation-session.ts';
import { createSurfaceStore } from '../lib/surface-store.ts';
import { createSurfaceSync } from '../lib/surface-sync.ts';
import { createWorkspaceOpener, draftSnapshot, projectDraft, workspaceContext } from '../lib/workspace-handoff.ts';

const app = await readFile(new URL('../entrypoints/popup/App.tsx', import.meta.url), 'utf8');
const quick = await readFile(new URL('../entrypoints/popup/QuickWorkspace.tsx', import.meta.url), 'utf8');
function evaluate(source, globals, names) {
  const exports = {};
  runInNewContext(ts.transpileModule(`${source}\nObject.assign(exports,{${names.join(',')}});`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, { exports, ...globals });
  return exports;
}
const tick = () => new Promise(resolve => setImmediate(resolve));

// The surface sync module on a real surface store. `state` and `facts` read back what the surface shows;
// `log` records, in order, every selection it showed, every error it reported and every busy change.
// Any background read a scenario does not script fails the test.
function syncSurface({ workspace = false, projectViews, initial = {}, ...io } = {}) {
  const store = createSurfaceStore({ workspace, ...initial });
  const log = { selections: [], errors: [], busy: [] };
  let last = store.getState();
  store.subscribe(() => {
    const now = store.getState();
    if (now.selection !== last.selection) log.selections.push(now.selection);
    if (now.error && now.error !== last.error) log.errors.push(now.error);
    if (now.busy !== last.busy) log.busy.push(now.busy);
    last = now;
  });
  const sync = createSurfaceSync(store, {
    query: async () => assert.fail('Unexpected query in this fixture'), readState: async () => assert.fail('Unexpected poll in this fixture'),
    pollWhileVisible: () => () => {}, location: { search: '', hash: '', pathname: '/' }, history: { replaceState() {} },
    window: { addEventListener() {}, removeEventListener() {} },
    ...io,
    request: async message => message.type === 'alchemy:project-views' ? projectViews || {}
      : io.request ? io.request(message) : assert.fail(`Unexpected ${message.type} in this fixture`),
  });
  return { ...sync, store, log, get state() { return store.getState(); }, get facts() { return store.derived(); } };
}

test('quick handoff captures the displayed version, keeps draft edits and blocks pending inputs', async () => {
  for (const job of [{ id: 'old' }, { id: 'latest' }, undefined]) {
    const sent = [], errors = [];
    let request = async message => { sent.push(message); };
    const opener = createWorkspaceOpener({ request: message => request(message), setBusy() {}, setError: value => errors.push(value) });
    const selection = { id: 'selected', projectId: 'A', inputRevision: 7, image: 'large-image', sourceUrl: '' };
    const creation = { ...emptyCreationState, instructions: { 'A:style:old': 'unsaved', 'B:style:new': 'other project' }, subjectDrafts: { 'A:style': 'subject' } };
    const promptDrafts = { old: { promptZh: 'edited' }, unrelated: {} };
    const open = (blocked = false) => opener({ blocked, context: workspaceContext('style', selection),
      draft: projectDraft(draftSnapshot(creation, { promptDrafts, lang: 'en', shown: { key: 'A:style', version: job?.id || 'new' } }), selection.projectId, ['old']) });
    await open();
    assert.equal(sent[0].context.selection.projectId, 'A');
    assert.equal(sent[0].context.selection.image, undefined);
    assert.equal(sent[0].context.selection.inputRevision, 7);
    assert.equal(sent[0].draft.versions['A:style'], job?.id || 'new');
    assert.equal(sent[0].draft.instructions['A:style:old'], 'unsaved');
    assert.equal(sent[0].draft.instructions['B:style:new'], undefined);
    assert.equal(sent[0].draft.promptDrafts.unrelated, undefined);
    assert.equal(sent[0].draft.lang, 'en');
    await open(true);
    assert.equal(sent.length, 1, 'a blocked surface must not hand off');
    assert.match(errors.at(-1), /正在处理当前输入/);
    let release;
    request = message => new Promise(resolve => { sent.push(message); release = resolve; });
    const first = open(); await open();
    assert.equal(sent.length, 2, 'a second click while opening is dropped');
    release(); await first;
    request = async () => { throw new Error('tab failed'); };
    await open();
    assert.equal(errors.at(-1), 'tab failed');
    request = async message => { sent.push(message); };
    await open();
    assert.equal(sent.length, 3, 'a failed handoff releases its lock');
  }
});

test('quick reopen keeps durable project choices while restoring inputs; explicit handoff and legacy drafts retain their choices', async () => {
  for (const scenario of ['saved-project', 'legacy-draft', 'explicit-handoff']) {
    let refresh;
    const source = { id: 'reference-A', projectId: 'A' };
    const saved = { mode: 'style', selection: source, draft: {
      versions: { 'A:style': 'old-choice', 'B:reenact': 'old-B', 'C:style': 'legacy-C' },
      instructions: { 'A:style:old-choice': 'unsaved input' }, subjectDrafts: { 'A:style': 'subject-image' },
    } };
    const ui = syncSurface({
      workspace: scenario === 'explicit-handoff',
      projectViews: scenario === 'legacy-draft' ? {} : {
        A: { mode: 'recreate', versions: { style: 'new-choice', recreate: 'chosen-recreate' } },
        B: { mode: 'reenact', versions: { reenact: 'chosen-B' } },
      },
      location: { search: scenario === 'explicit-handoff' ? '?handoff=test' : '', hash: '', pathname: '/popup.html' },
      request: async message => message.type === 'alchemy:project-reference' ? { ...source, image: 'reference' } : saved,
      readState: async () => ({ preferences: { paired: true, mode: 'reenact' }, selection: source }),
      pollWhileVisible: callback => { refresh = callback; return () => {}; },
    });
    ui.start();
    await tick();
    await refresh();
    const { projectModes, creation } = ui.state;
    assert.equal(projectModes.A, scenario === 'saved-project' ? 'recreate' : 'style', scenario);
    assert.equal(creation.versions['A:style'], scenario === 'saved-project' ? 'new-choice' : 'old-choice', scenario);
    assert.equal(creation.versions['B:reenact'], scenario === 'saved-project' ? 'chosen-B' : 'old-B', scenario);
    if (scenario !== 'legacy-draft') assert.equal(creation.versions['A:recreate'], 'chosen-recreate');
    assert.equal(creation.versions['C:style'], 'legacy-C');
    assert.equal(creation.instructions['A:style:old-choice'], 'unsaved input');
    assert.equal(creation.subjectDrafts['A:style'], 'subject-image');
    assert.deepEqual(ui.log.errors, [], scenario); assert.equal(ui.state.draftError, '');
  }
});

test('workspace handoff restores its own source and mode without polling back to another view', async () => {
  let refresh;
  const source = { id: 'A', projectId: 'A-project', sourceUrl: '', inputRevision: 8 };
  const ui = syncSurface({
    workspace: true, location: { search: '?handoff=test', hash: '', pathname: '/workspace.html' },
    request: async message => message.type === 'alchemy:workspace-handoff' ? { selection: source, mode: 'reenact', draft: { instructions: { key: 'unsaved' }, versions: { key: 'new' } } } : { ...source, id: 'A-current', inputRevision: 8, image: 'A-image' },
    readState: async () => ({ preferences: { paired: true, mode: 'recreate' }, selection: { id: 'B', image: 'B-image' } }),
    pollWhileVisible: callback => { refresh = callback; return () => {}; },
  });
  ui.start();
  await tick();
  await refresh(); await refresh();
  assert.equal(ui.facts.mode, 'reenact');
  assert.equal(ui.state.preferences.paired, true);
  assert.equal(ui.state.selection.id, 'A-current');
  assert.equal(ui.state.selection.inputRevision, 8);
  assert.equal(ui.state.selection.image, 'A-image');
  assert.equal(ui.state.creation.instructions.key, 'unsaved');
  assert.deepEqual(ui.log.errors, []);
});

test('live reminder navigation switches versions without reinitializing and ignores stale results', async () => {
  const location = { hash: '', pathname: '/workspace.html', search: '?preview=yes' };
  let resolveSlow, url;
  const jobId = '11111111-1111-4111-8111-111111111111', imageId = '22222222-2222-4222-8222-222222222222';
  const target = { id: jobId, projectId: 'project', mode: 'reenact', generations: [{ id: imageId }] };
  const ui = syncSurface({
    workspace: true, location, initial: { view: 'gallery' },
    history: { replaceState(_state, _title, next) { url = next; location.hash = ''; } },
    query: async path => path.endsWith('33333333-3333-4333-8333-333333333333') ? new Promise(resolve => { resolveSlow = resolve; }) : target,
    request: async () => ({ id: 'reference', projectId: 'project', image: 'image' }),
  });
  const drawer = () => ui.state.drawers[`project:reenact:${jobId}`];
  location.hash = `#reminder=task=${jobId}&generation=${imageId}`;
  ui.onHashChange(); await tick();
  assert.equal(url, '/workspace.html?preview=yes');
  assert.equal(ui.log.selections.length, 1); assert.equal(ui.facts.mode, 'reenact');
  assert.equal(ui.state.creation.versions['project:reenact'], jobId); assert.equal(ui.state.targetGeneration.id, imageId);
  assert.equal(drawer().open, true); assert.equal(ui.state.view, 'editor');
  await ui.navigateReminder(new URLSearchParams({ task: jobId }));
  assert.equal(ui.state.targetPrompt.jobId, jobId); assert.equal(drawer().open, false);
  const slow = ui.navigateReminder(new URLSearchParams({ task: '33333333-3333-4333-8333-333333333333' }));
  await ui.navigateReminder(new URLSearchParams({ tasks: 'unread' }));
  resolveSlow(target); await slow;
  assert.equal(ui.state.tasksOpen, true); assert.equal(ui.log.selections.length, 2, 'late task must not replace newer navigation');
  assert.deepEqual(ui.log.errors, []);
});

for (const delayed of ['handoff', 'reference']) for (const kind of ['single', 'batch', 'latest']) {
  test(`reminders during delayed ${delayed} initialization preserve drafts and navigate to ${kind}`, async () => {
    let finish, refresh;
    const gate = new Promise(resolve => { finish = resolve; });
    const source = { id: 'source', projectId: 'source-project', sourceUrl: '' };
    const jobId = '11111111-1111-4111-8111-111111111111', generationId = '22222222-2222-4222-8222-222222222222';
    const target = { id: jobId, projectId: 'target-project', mode: 'style', generations: [{ id: generationId }] };
    const requests = [], listeners = new Map();
    const location = new URL('https://example.test/workspace.html?handoff=test&keep=value');
    const handoff = { selection: source, mode: 'reenact', draft: { instructions: { draft: 'unsaved' }, subjectDrafts: { draft: 'subject-image' }, versions: { draft: 'new' } } };
    const ui = syncSurface({
      workspace: true, location,
      window: { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) },
      history: { replaceState(_state, _title, url) { location.href = new URL(url, location).href; } },
      request: async message => {
        if (message.type === 'alchemy:workspace-handoff') { if (delayed === 'handoff') await gate; return handoff; }
        if (message.id === source.projectId) { if (delayed === 'reference') await gate; return { ...source, image: 'source-image' }; }
        return { id: 'target', projectId: target.projectId, image: 'target-image' };
      },
      query: async path => { requests.push(path); return target; },
      readState: async () => ({ preferences: { paired: true, mode: 'recreate' }, selection: { id: 'unrelated' } }),
      pollWhileVisible: callback => { refresh = callback; return () => {}; },
    });
    ui.start();
    await tick();
    if (kind === 'latest') {
      location.hash = '#reminder=tasks=unread&request=first';
      location.hash = '#reminder=task=33333333-3333-4333-8333-333333333333&request=second';
    }
    location.hash = kind === 'batch' ? '#reminder=tasks=unread&request=latest' : `#reminder=task=${jobId}&generation=${generationId}&request=latest`;
    finish(); await tick(); await refresh();
    assert.equal(location.search, '?keep=value'); assert.equal(location.hash, '');
    const { creation } = ui.state;
    assert.equal(creation.instructions.draft, 'unsaved'); assert.equal(creation.subjectDrafts.draft, 'subject-image'); assert.equal(creation.versions.draft, 'new');
    if (kind === 'batch') {
      assert.equal(ui.state.tasksOpen, true); assert.equal(ui.state.selection.id, source.id);
      assert.equal(ui.facts.mode, 'reenact'); assert.deepEqual(requests, []);
    } else {
      assert.equal(ui.state.tasksOpen, false); assert.equal(ui.state.selection.id, 'target');
      assert.equal(ui.facts.mode, 'style'); assert.equal(ui.state.targetGeneration.id, generationId);
      assert.equal(creation.versions['target-project:style'], jobId); assert.equal(ui.state.drawers[`target-project:style:${jobId}`].open, true);
      assert.deepEqual(requests, [`/jobs/${jobId}`], 'only the latest reminder is consumed');
    }
    assert.deepEqual(ui.log.errors, []);
    ui.dispose(); assert.equal(listeners.has('hashchange'), false);
  });
}


test('live workspace handoff merges drafts, routes settings/tasks, and ignores superseded responses', async () => {
  const pending = new Map();
  const handoff = { selection: { id: 'source', projectId: 'project' }, mode: 'reenact', draft: { instructions: { 'project:reenact:new': 'incoming' }, versions: { 'project:reenact': 'new' } } };
  const ui = syncSurface({
    workspace: true,
    initial: { creation: { ...emptyCreationState, instructions: { 'other:style:new': 'keep me' }, versions: { 'other:style': 'old' }, subjectDrafts: { other: 'image' } } },
    request: message => {
      if (message.id === 'slow-handoff' || message.id === 'slow-project') return new Promise(resolve => pending.set(message.id, resolve));
      return Promise.resolve(message.type === 'alchemy:workspace-handoff' ? handoff : { id: 'reference', projectId: message.id, image: 'reference-image' });
    },
  });
  await ui.navigateHandoff(new URLSearchParams({ handoff: 'one', view: 'settings', section: 'models' }));
  let { state } = ui;
  assert.equal(state.settings, true); assert.deepEqual(state.settingsTarget, { section: 'models' }); assert.equal(state.tasksOpen, false); assert.equal(state.projectModes.project, 'reenact');
  assert.equal(state.selection.image, 'reference-image');
  assert.equal(state.selection.error, undefined);
  assert.equal(state.creation.inputRevisions.project, 0);
  assert.equal(state.creation.instructions['other:style:new'], 'keep me'); assert.equal(state.creation.instructions['project:reenact:new'], 'incoming');
  assert.equal(state.creation.subjectDrafts.other, 'image'); assert.equal(state.creation.versions['other:style'], 'old'); assert.equal(state.creation.versions['project:reenact'], 'new');
  // A recovery link for one Agent's CLI keeps that Agent, an old per-Agent id opens that Agent's CLI, and no section opens the models settings.
  for (const [params, target] of [[{ section: 'cli', agent: 'cursor' }, { section: 'cli', agent: 'cursor' }], [{ section: 'pi-cli' }, { section: 'cli', agent: 'pi' }], [{ section: 'storage' }, { section: 'models' }], [{}, { section: 'models' }]]) {
    await ui.navigateHandoff(new URLSearchParams({ handoff: 'one', view: 'settings', ...params }));
    assert.deepEqual(ui.state.settingsTarget, target);
  }
  const stale = ui.navigateHandoff(new URLSearchParams({ handoff: 'slow-handoff', view: 'settings' }));
  await ui.navigateHandoff(new URLSearchParams({ handoff: 'two', view: 'tasks' }));
  const count = ui.log.selections.length;
  pending.get('slow-handoff')({ ...handoff, mode: 'recreate' }); await stale;
  ({ state } = ui);
  assert.equal(ui.log.selections.length, count); assert.equal(state.tasksOpen, true); assert.equal(state.settings, false); assert.equal(state.projectModes.project, 'reenact');
  handoff.selection.projectId = 'slow-project';
  const staleReference = ui.navigateHandoff(new URLSearchParams({ handoff: 'three', view: 'settings' }));
  await tick();
  await ui.navigateReminder(new URLSearchParams({ tasks: 'unread' }));
  const before = ui.log.selections.length;
  pending.get('slow-project')({ id: 'late', projectId: 'slow-project' }); await staleReference;
  assert.equal(ui.log.selections.length, before); assert.equal(ui.state.tasksOpen, true); assert.equal(ui.state.settings, false);
  assert.deepEqual(ui.log.errors, []);
});


test('stale handoff opens the latest reference without restoring outdated drafts and marks input for hydration', async () => {
  const handoff = { selection: { id: 'old-source', projectId: 'project', inputRevision: 6 }, mode: 'style', draft: {
    instructions: { 'project:style:new': 'outdated instruction' }, subjectDrafts: { 'project:style:new': 'outdated subject' }, versions: { 'project:style': 'outdated-version' },
  } };
  const reference = { id: 'latest-source', projectId: 'project', image: 'latest-reference', inputRevision: 8, inputs: { style: { subjectImage: 'latest subject' } } };
  const ui = syncSurface({
    workspace: true,
    initial: { creation: { ...emptyCreationState, inputRevisions: { project: 6 }, instructions: { 'other:style:new': 'keep instruction' }, versions: { 'other:style': 'old' }, subjectDrafts: { other: 'keep subject' } } },
    request: async message => message.type === 'alchemy:workspace-handoff' ? handoff : reference,
  });
  await ui.navigateHandoff(new URLSearchParams({ handoff: 'stale' }));
  const { selection: selected, creation, promptDrafts } = ui.state;
  assert.equal(selected.id, 'latest-source');
  assert.equal(selected.image, 'latest-reference');
  assert.equal(selected.inputRevision, 8);
  assert.equal(selected.error, undefined);
  assert.equal(selected.inputs, undefined, 'durable inputs must be hydrated before resuming work');
  assert.equal(creation.inputRevisions.project, -1, 'hydration must refresh current lane choices even for a previously visited project');
  assert.match(ui.log.errors.at(-1), /项目输入已更新.*旧窗口草稿未覆盖/);
  assert.deepEqual(creation.instructions, { 'other:style:new': 'keep instruction' });
  assert.deepEqual(creation.subjectDrafts, { other: 'keep subject' });
  assert.deepEqual(creation.versions, { 'other:style': 'old' });
  assert.deepEqual(creation.multiSubjectDrafts, {}, 'stale multi drafts must not restore');
  assert.deepEqual(promptDrafts, {}, 'stale prompt drafts must not restore');
});

for (const draftRevision of [7, 8]) test(`ordinary quick initialization validates draft revision ${draftRevision} against durable input`, async () => {
  let refresh;
  const selection = { id: 'input-8', projectId: 'A', inputRevision: 8 };
  const saved = { mode: 'style', selection: { ...selection, inputRevision: draftRevision }, draft: {
    versions: { 'A:style': 'new' }, instructions: { 'A:style:new': 'quick instruction', 'B:style:new': 'other instruction' },
    subjectDrafts: { 'A:style:new': 'quick subject', 'B:style:new': 'other subject' },
    multiSubjectDrafts: { 'A:multi-reenact:new': [{ id: 'quick multi' }] },
    promptDrafts: { historicalJob: { promptZh: 'unsaved historical prompt' } },
  } };
  const ui = syncSurface({
    projectViews: { A: { mode: 'style', versions: { style: 'new' }, inputRevision: 8 } },
    location: { search: '', hash: '', pathname: '/popup.html' },
    request: async message => message.type === 'alchemy:project-reference' ? { ...selection, inputs: { style: { instruction: 'workspace instruction' } } } : saved,
    readState: async () => ({ preferences: { paired: true, mode: 'style' }, selection }),
    pollWhileVisible: callback => { refresh = callback; return () => {}; },
  });
  ui.start();
  await tick();
  await refresh();
  const fresh = draftRevision === 8, { creation, promptDrafts } = ui.state;
  assert.equal(creation.instructions['A:style:new'], fresh ? 'quick instruction' : undefined);
  assert.equal(creation.subjectDrafts['A:style:new'], fresh ? 'quick subject' : undefined);
  assert.equal(creation.multiSubjectDrafts['A:multi-reenact:new']?.[0].id, fresh ? 'quick multi' : undefined);
  assert.equal(creation.instructions['B:style:new'], 'other instruction');
  assert.equal(creation.subjectDrafts['B:style:new'], 'other subject');
  assert.equal(promptDrafts.historicalJob.promptZh, 'unsaved historical prompt', 'prompt edits belong to immutable jobs, not the current input revision');
  assert.equal(creation.versions['A:style'], 'new');
  assert.deepEqual(ui.log.errors, []); assert.equal(ui.state.draftError, '');
  ui.dispose();
});


test('toast and unread entries route inside every Reframe surface without calling the background or changing the host URL', async () => {
  const jobId = '11111111-1111-4111-8111-111111111111', imageId = '22222222-2222-4222-8222-222222222222';
  const target = { id: jobId, projectId: 'project', mode: 'style', generations: [{ id: imageId }] };
  for (const workspace of [true, false]) {
    const reads = [];
    const ui = syncSurface({ workspace,
      request: async message => {
        if (message.type === 'alchemy:quick-draft') return undefined;
        if (message.type === 'alchemy:project-reference') return { id: 'reference', projectId: message.id, image: 'image' };
        assert.fail(`must not ask the background for ${message.type}`);
      },
      query: async path => { reads.push(path); return target; },
      location: new Proxy({ search: '', hash: '', pathname: '/' }, { set() { assert.fail('must not change host URL'); } }),
      history: { replaceState() { assert.fail('must not change host URL'); } },
    });
    await ui.openNotice();
    assert.match(ui.log.errors[0], /正在恢复界面/, 'a notice before restoration reports instead of navigating');
    ui.start(); await tick();
    await ui.openNotice({ jobId, generationId: imageId });
    assert.deepEqual(ui.state.targetGeneration, { jobId, id: imageId });
    await ui.openNotice({ jobId });
    assert.equal(ui.state.targetPrompt.jobId, jobId); assert.equal(ui.state.targetGeneration, undefined);
    await ui.openNotice();
    assert.equal(ui.state.tasksOpen, true);
    assert.deepEqual(reads, [`/jobs/${jobId}`, `/jobs/${jobId}`]);
    assert.equal(ui.log.errors.length, 1);
    ui.dispose();
    await ui.openNotice();
    assert.match(ui.log.errors.at(-1), /正在恢复界面/, 'a disposed surface no longer navigates');
  }
});

test('lightweight reminder navigation keeps its local version through polling, preserves drafts and accepts a new collected selection', async () => {
  let refresh, finishRead, delayRead = false, globalSelection = { id: 'A', projectId: 'A', image: 'A-image' };
  const jobId = '11111111-1111-4111-8111-111111111111', generationId = '22222222-2222-4222-8222-222222222222';
  const target = { id: jobId, projectId: 'B', mode: 'recreate', generations: [{ id: generationId }, { id: 'newer' }] };
  const ui = syncSurface({
    location: { search: '?website=yes', hash: '#pinterest-section', pathname: '/pin/123' },
    history: { replaceState() { assert.fail('must not rewrite the website URL'); } },
    window: { addEventListener() { assert.fail('must not listen to the website hash'); }, removeEventListener() {} },
    request: async message => {
      if (message.type === 'alchemy:quick-draft') return { mode: 'style', selection: null, draft: { instructions: { 'A:style:new': 'keep A', 'B:recreate:new': 'keep B' }, promptDrafts: { edited: { promptZh: 'unsaved' } } } };
      if (message.type === 'alchemy:project-reference') return { id: 'B', projectId: 'B', image: 'B-image', inputRevision: 3 };
      assert.fail(message.type);
    },
    query: async () => target,
    readState: async () => {
      if (delayRead) await new Promise(resolve => { finishRead = resolve; });
      return { preferences: { paired: true, mode: 'style' }, selection: globalSelection };
    },
    pollWhileVisible: callback => { refresh = callback; return () => {}; },
  });
  ui.start();
  await tick(); await refresh();
  await ui.navigateReminder(new URLSearchParams({ task: jobId, generation: generationId }));
  assert.equal(ui.state.selection.projectId, 'B'); assert.equal(ui.state.creation.versions['B:recreate'], jobId);
  assert.equal(ui.state.targetGeneration.id, generationId); assert.equal(ui.state.targetPrompt, undefined);
  await refresh(); await refresh();
  globalSelection = { ...globalSelection, jobId: 'finished-A', inputRevision: 4 }; await refresh();
  assert.equal(ui.state.selection.projectId, 'B', 'unchanged global A must not override locally selected B');
  assert.equal(ui.state.creation.instructions['A:style:new'], 'keep A'); assert.equal(ui.state.creation.instructions['B:recreate:new'], 'keep B');
  assert.equal(ui.state.promptDrafts.edited.promptZh, 'unsaved');
  await ui.navigateReminder(new URLSearchParams({ task: jobId }));
  const first = ui.state.targetPrompt.request;
  await ui.navigateReminder(new URLSearchParams({ task: jobId }));
  assert.ok(ui.state.targetPrompt.request > first); assert.equal(ui.state.targetGeneration, undefined);
  await ui.navigateReminder(new URLSearchParams({ tasks: 'unread' })); assert.equal(ui.state.tasksOpen, true);
  delayRead = true;
  const stalePoll = refresh();
  await ui.navigateReminder(new URLSearchParams({ task: jobId }));
  globalSelection = { id: 'C', projectId: 'C', image: 'C-image' };
  finishRead(); await stalePoll;
  assert.equal(ui.state.selection.projectId, 'B', 'a stale poll must not override newer local navigation');
  delayRead = false; await refresh();
  assert.equal(ui.state.selection.projectId, 'C', 'a new image collection must still reach the panel');
  assert.deepEqual(ui.log.errors, []); assert.equal(ui.state.draftError, ''); ui.dispose();
  await ui.openNotice(); assert.match(ui.log.errors.at(-1), /正在恢复界面/);
});

const work = { projectId: 'A', mode: 'recreate', jobId: '11111111-1111-4111-8111-111111111111', generationId: '22222222-2222-4222-8222-222222222222' };
// A surface on the gallery whose poll reads `ui.global`, held while `ui.delayRead` until the next `ui.reads` entry is called.
function navigationSurface(workspace, open) {
  const ui = syncSurface({ workspace, initial: { view: 'gallery', tasksOpen: true },
    request: async message => {
      if (message.type === 'alchemy:quick-draft') return undefined;
      assert.equal(message.type, 'alchemy:open-project');
      return open(message.id);
    },
    readState: async () => {
      const global = ui.global;
      if (ui.delayRead) await new Promise(resolve => ui.reads.push(resolve));
      return { preferences: { paired: true, mode: 'style' }, selection: global };
    },
    pollWhileVisible: callback => { ui.refresh = callback; return () => {}; },
  });
  return Object.assign(ui, { reads: [], global: { id: 'X', projectId: 'X', image: 'X-image' }, delayRead: false });
}

for (const [where, entry] of [['workspace', 'project list'], ['workspace', 'gallery'], ['quick panel', 'project list']]) {
  test(`user opening ${entry === 'gallery' ? 'a gallery work' : 'a project'} in the ${where} keeps it when an older poll lands afterwards`, async () => {
    // Given a poll that started after the open began but read the old global selection X,
    // When the open commits project A and that poll returns X, Then A stays open with its view, mode and version;
    // only a newly collected image moves the quick panel again, and the workspace keeps its own project.
    let finishOpen;
    const ui = navigationSurface(where === 'workspace', () => new Promise(resolve => { finishOpen = resolve; }));
    ui.start(); await tick();
    const opening = entry === 'gallery' ? ui.openWork(work) : ui.openProject('A');
    ui.delayRead = true;
    const stalePoll = ui.refresh();
    ui.global = { id: 'A', projectId: 'A', image: 'A-image', inputRevision: 4 };
    finishOpen({ id: 'A', projectId: 'A', image: 'A-image', inputRevision: 4, inputs: { recreate: { instruction: 'saved' } } });
    await opening;
    ui.reads.shift()(); await stalePoll;
    const { state } = ui;
    assert.equal(state.selection.projectId, 'A', 'an older poll must not replace the project the user opened');
    assert.equal(state.view, 'editor'); assert.deepEqual(ui.log.busy, [true, false]); assert.deepEqual(ui.log.errors, []);
    if (entry === 'gallery') {
      assert.equal(state.projectModes.A, 'recreate'); assert.equal(state.creation.versions['A:recreate'], work.jobId);
      assert.deepEqual(state.targetGeneration, { jobId: work.jobId, id: work.generationId }); assert.equal(state.targetPrompt, undefined);
      assert.deepEqual(state.drawers[`A:recreate:${work.jobId}`], { open: true, pending: false, error: '', seen: '' });
      assert.equal(state.tasksOpen, false); assert.equal(state.selection.inputs.recreate.instruction, 'saved');
    } else {
      assert.equal(state.selection.inputs, undefined, 'reopening drops loaded inputs so they rehydrate');
      assert.equal(state.inputReload, 1);
    }
    ui.delayRead = false; await ui.refresh();
    assert.equal(ui.state.selection.projectId, 'A');
    ui.global = { id: 'C', projectId: 'C', image: 'C-image' }; await ui.refresh();
    assert.equal(ui.state.selection.projectId, where === 'workspace' ? 'A' : 'C');
  });
}

test('user sees gallery open failures in the gallery, and a superseded open never replaces the newer project or reports its error', async () => {
  // Given the gallery and project list share one navigation round,
  // When opening a work fails, Then the gallery receives the error and nothing else changes;
  // When a project-list open starts while an earlier open is pending, Then the earlier response or error is discarded.
  const pending = {};
  const ui = navigationSurface(true, id => {
    if (id === 'hidden') return Promise.reject(new Error('项目已隐藏'));
    return new Promise((resolve, reject) => { pending[id] = { resolve, reject }; });
  });
  await assert.rejects(ui.openWork({ ...work, projectId: 'hidden' }), /项目已隐藏/);
  assert.equal(ui.state.selection, undefined); assert.equal(ui.state.view, 'gallery'); assert.deepEqual(ui.log.errors, []);
  assert.deepEqual(ui.log.busy, [true, false]);

  const gallery = ui.openWork(work);
  const projectList = ui.openProject('B');
  pending.B.resolve({ id: 'B', projectId: 'B', image: 'B-image' }); await projectList;
  pending.A.resolve({ id: 'A', projectId: 'A', image: 'A-image' }); await gallery;
  assert.equal(ui.state.selection.projectId, 'B'); assert.equal(ui.state.creation.versions['A:recreate'], undefined); assert.equal(ui.state.targetGeneration, undefined);

  const stale = ui.openProject('A');
  const current = ui.openProject('C');
  pending.C.reject(new Error('项目不存在')); await current;
  pending.A.reject(new Error('旧项目失败')); await stale;
  assert.deepEqual(ui.log.errors, ['项目不存在']); assert.equal(ui.state.selection.projectId, 'B');
});

test('user opening a reminder for an older generation sees it before the running or latest one', () => {
  // Given a version with an older, a running and a latest generation.
  const job = { generations: [{ id: 'old', status: 'completed' }, { id: 'running', status: 'running' }, { id: 'latest', status: 'completed' }] };
  // When a reminder targets the older one, Then it is shown; without a target the running one is, and after that the latest.
  assert.equal(shownGeneration(job, 'old').id, 'old');
  assert.equal(shownGeneration(job, undefined).id, 'running');
  assert.equal(shownGeneration({ generations: [job.generations[0], job.generations[2]] }, 'missing').id, 'latest');
  assert.equal(shownGeneration({}, 'old'), undefined);
});

// Follow the actual JSX callback path, rather than recreating the intended wiring in the test.
function callbackProps(source, component, names) {
  const ast = ts.createSourceFile('callbacks.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let attributes;
  const visit = node => {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(ast) === component) attributes = node.attributes.properties;
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.ok(attributes, `${component} must be rendered`);
  return `{${names.map(name => {
    const attribute = attributes.find(item => ts.isJsxAttribute(item) && item.name.getText(ast) === name);
    assert.ok(attribute && ts.isJsxExpression(attribute.initializer), `${component}.${name} must be wired`);
    return `${name}: ${attribute.initializer.expression.getText(ast)}`;
  }).join(',')}}`;
}

// A quick creation surface showing project A's recreate job; nothing in these scenarios may reach the background.
function quickSurface() {
  const surface = createCreationSurface({ request: async message => assert.fail(`Unexpected ${message.type}`), query: async path => assert.fail(`Unexpected ${path}`) }, false);
  surface.store.update({ selection: { id: 'reference-A', projectId: 'A', image: 'A-image' }, projectModes: { A: 'recreate' } });
  return surface;
}

// The quick panel's generation options with App's own `QuickWorkspace` wiring evaluated against `surface`.
function quickGenerationCallbacks({ surface, magpie = false }, job) {
  const names = ['pixelSize', 'onUpdate', 'onGenerationViewUpdate'];
  const workspace = evaluate(`const props = ${callbackProps(app, 'QuickWorkspace', names)};`, { magpie, surface }, ['props']).props;
  const result = evaluate(`const props = ${callbackProps(quick, 'QuickResult', names)};`, workspace, ['props']).props;
  const ast = ts.createSourceFile('QuickWorkspace.tsx', quick, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let options;
  const visit = node => {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useGeneration') options = node.arguments[0].getText(ast);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.ok(options, 'QuickResult must use the shared generation session');
  return evaluate(`const options = ${options};`, { ...result, inheritedGenerationSize, job, lang: 'zh', subject: '', disabled: false, generation: job.generations?.at(-1) }, ['options']).options;
}

test('user quick Magpie submission omits historical ratios without changing history', () => {
  // Given existing ratio history, When the user switches to Magpie, Then no ratio is sent or history mutated.
  for (const history of ['manual', 'automatic']) {
    const aspectRatio = { width: 3, height: 2 };
    const job = { id: 'job-A', mode: 'recreate', result: { promptZh: '完整提示词' },
      ...(history === 'manual' ? { generations: [{ id: 'old', aspectRatio }] } : { autoGeneration: { aspectRatio } }) };
    const before = JSON.stringify(job), surface = quickSurface();
    assert.deepEqual(quickGenerationCallbacks({ surface }, job).aspectRatio, aspectRatio);
    assert.equal(quickGenerationCallbacks({ surface, magpie: true }, job).aspectRatio, undefined);
    assert.equal(JSON.stringify(job), before);
  }
});

for (const cancel of [false, true]) for (const navigation of ['unchanged', 'A-to-B', 'A-to-B-to-A', 'same-job-new-navigation', 'changed-context']) {
  test(`quick ${cancel ? 'cancellation' : 'submission'} keeps durable updates separate from view delivery: ${navigation}`, async () => {
    const surface = quickSurface(), { store } = surface, projectA = store.getState().selection;
    const updates = [], requests = [];
    let finish;
    store.selectionRevision.current = 7;
    store.update({ targetGeneration: { jobId: 'job-A', id: 'historical-A' } });
    const job = { id: 'job-A', projectId: 'A', mode: 'recreate', result: { promptZh: '完整提示词' },
      generations: cancel ? [{ id: 'running-A', status: 'running' }] : [] };
    const input = quickGenerationCallbacks({ surface: { ...surface, updateJob: value => updates.push(value) } }, job);
    const session = createGenerationSession(job.id, message => {
      requests.push(message);
      return new Promise(resolve => { finish = resolve; });
    });
    const dispose = session.activate();
    const pending = session.act(input, cancel, input);
    assert.equal(requests.length, 1, 'the real quick options must allow the action');
    assert.equal(requests[0].type, cancel ? 'alchemy:generation-cancel' : 'alchemy:generate');
    if (cancel) assert.equal(requests[0].generationId, 'running-A');
    // Navigations go through the store: another project, a new navigation round, or the shown version leaving and returning.
    if (navigation === 'A-to-B' || navigation === 'A-to-B-to-A') {
      dispose();
      store.selectionRevision.current++;
      store.update({ selection: { id: 'reference-B', projectId: 'B', image: 'B-image' } });
      if (navigation === 'A-to-B-to-A') {
        store.selectionRevision.current++;
        store.update({ selection: projectA });
      }
    } else if (navigation === 'same-job-new-navigation') store.selectionRevision.current++;
    else if (navigation === 'changed-context') { store.setMode('A', 'style'); store.setMode('A', 'recreate'); }
    if (navigation !== 'unchanged') store.update({ targetGeneration: { jobId: navigation === 'A-to-B' ? 'job-B' : 'job-A', id: 'newly-selected-history' } });
    const selected = store.getState().targetGeneration;
    const updated = { ...job, generations: [{ id: 'submitted-A', status: cancel ? 'cancelled' : 'running' }] };
    finish(updated);
    await pending;
    assert.deepEqual(updates, [updated], 'the originating job update must survive navigation and unmount');
    assert.equal(store.getState().targetGeneration, navigation === 'unchanged' ? undefined : selected,
      'only the originating live view may clear the user-selected historical generation');
    dispose();
  });
}


test('user cannot change modes before restored inputs are ready and can change them without a text model afterwards', () => {
  // Given delayed initialization, When the user picks a mode, Then the picker is disabled and the mode stays until drafts are restored.
  const surface = quickSurface(), { store } = surface;
  store.update({ projectModes: {} });
  assert.equal(store.derived().modeDisabled, true);
  surface.saveMode('recreate');
  assert.equal(store.derived().mode, 'style');
  // Given restored inputs without a text model, When selecting an existing mode, Then the picker remains available.
  store.update({ draftReady: true });
  assert.equal(store.derived().modeDisabled, false);
  surface.saveMode('recreate');
  assert.equal(store.derived().mode, 'recreate');
  // Given a submission in progress, Then the picker is disabled again and a pick changes nothing.
  store.update({ busy: true });
  assert.equal(store.derived().modeDisabled, true);
  surface.saveMode('reenact');
  assert.equal(store.derived().mode, 'recreate');
});
