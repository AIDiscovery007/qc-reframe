import test from 'node:test';
import assert from 'node:assert/strict';
import { creationContext, emptyCreationState, resolveCreation, restoredQuickDraft } from '../lib/creation-context.ts';
import { hydrateProjectInput, hydrationDependencies, inputConflict, restoreJobReference } from '../lib/project-inputs.ts';
import { createSurfaceSync } from '../lib/surface-sync.ts';
import { createSurfaceStore } from '../lib/surface-store.ts';

test('project, mode and version choices resolve through the public context interface', () => {
  let state = creationContext(emptyCreationState, { type: 'views', views: {
    A: { versions: { recreate: 'A-old', style: 'A-style' } }, B: { versions: { reenact: 'B-third', style: 'new' } },
  } });
  const jobs = [{ id: 'A-new', mode: 'recreate' }, { id: 'A-old', mode: 'recreate' }, { id: 'A-style', mode: 'style' }];
  const resolve = (id, mode, records = jobs) => resolveCreation(state, { projectId: id }, { id, jobs: records }, {}, mode, 'default');
  assert.equal(resolve('A', 'recreate').job.id, 'A-old');
  assert.equal(resolve('B', 'reenact', [{ id: 'B-third', mode: 'reenact' }]).job.id, 'B-third');
  assert.equal(resolve('A', 'style').job.id, 'A-style');
  assert.equal(resolve('B', 'style', [{ id: 'B-style', mode: 'style' }]).job, undefined);
  state = creationContext(state, { type: 'select', key: 'A:recreate', version: 'removed' });
  assert.equal(resolve('A', 'recreate').job.id, 'A-new');
  assert.equal(resolveCreation(state, { projectId: 'B' }, { id: 'A', jobs }, {}, 'style', 'default').job, undefined);
});

test('durable empty input, historical snapshots and version drafts have explicit precedence', () => {
  let state = creationContext(emptyCreationState, { type: 'restore', draft: {
    versions: { 'A:style': 'v1' }, subjectDrafts: { 'A:style:v2': 'edited latest subject', 'A:style': 'legacy unscoped subject' },
  } });
  const selection = { projectId: 'A', image: 'current reference', inputVersions: { style: 'v2' }, inputs: { style: { subjectImage: 'current subject', instruction: 'current instruction' } } };
  const project = { id: 'A', jobs: [{ id: 'v2', mode: 'style' }, { id: 'v1', mode: 'style', instruction: 'old instruction' }] };
  const references = { v1: { image: 'historical reference', reenact: { subjectImage: 'historical subject' } } };
  const view = () => resolveCreation(state, selection, project, references, 'style', 'default');
  assert.equal(view().subjectImage, 'historical subject');
  assert.equal(view().instruction, 'old instruction');
  assert.equal(view().image, 'historical reference');
  assert.equal(selection.image, 'current reference');
  state = creationContext(state, { type: 'select', key: 'A:style', version: 'v2' });
  assert.equal(view().subjectImage, 'edited latest subject');
  assert.equal(view().image, undefined, 'missing historical snapshot must not use current reference');
  state = creationContext(state, { type: 'adopt', selection, savedMode: 'style' });
  assert.equal(view().subjectImage, 'current subject');
  assert.equal(view().instruction, 'current instruction');
  selection.inputs.style.subjectImage = '';
  assert.equal(view().subjectImage, '', 'removal cannot resurrect history');
  state = creationContext(state, { type: 'select', key: 'A:style', version: 'new' });
  assert.equal(view().draftKey, 'A:style:new');
  assert.equal(view().image, 'current reference');
});

test('multi input order, roles, details and instruction changes invalidate only that prompt', () => {
  const subjects = [{ id: 'a', subjectImage: 'image-a', role: '人物', detail: '帽子' }, { id: 'b', subjectImage: 'image-b', role: '场景', detail: '' }];
  const selection = { projectId: 'A', inputVersions: { 'multi-reenact': 'v1' }, inputs: { 'multi-reenact': { subjects, instruction: 'task' } } };
  const project = { id: 'A', jobs: [{ id: 'v1', mode: 'multi-reenact', instruction: 'task', result: {} }] };
  const references = { v1: { reenact: { subjects } } };
  const view = state => resolveCreation(state, selection, project, references, 'multi-reenact', 'default');
  assert.equal(view(emptyCreationState).multiStale, false);
  for (const changed of [[...subjects].reverse(), [{ ...subjects[0], role: '物品' }, subjects[1]], [{ ...subjects[0], detail: '鞋' }, subjects[1]]]) {
    const state = creationContext(emptyCreationState, { type: 'restore', draft: { multiSubjectDrafts: { 'A:multi-reenact:v1': changed } } });
    assert.equal(view(state).multiStale, true);
  }
  const edited = creationContext(emptyCreationState, { type: 'edit', key: 'A:multi-reenact', version: 'v1', instruction: 'new task' });
  assert.equal(view(edited).instructionStale, true);
  assert.equal(view(edited).multiStale, true);
  assert.equal(view(emptyCreationState).instruction, 'task');
});

test('stale quick drafts cannot replace durable inputs or saved views; prompt edits survive', () => {
  const draft = { instructions: { 'A:style:v1': 'stale', 'B:style:new': 'keep' }, subjectDrafts: { 'A:style:new': 'stale' },
    multiSubjectDrafts: {}, promptDrafts: { v1: { promptZh: 'edited' } }, versions: { 'A:style': 'v1', 'B:style': 'new' } };
  const restored = restoredQuickDraft(draft, 'A', true, { B: { versions: { style: 'v2' } } });
  assert.deepEqual(restored.instructions, { 'B:style:new': 'keep' });
  assert.deepEqual(restored.subjectDrafts, {});
  assert.deepEqual(restored.versions, {});
  assert.deepEqual(restored.promptDrafts, draft.promptDrafts);
  assert.equal(draft.instructions['A:style:v1'], 'stale');
});

test('deleting a project clears its drafts and revisions without touching another project', () => {
  const state = creationContext({ ...emptyCreationState, inputRevisions: { A: 2, B: 1 }, instructions: { 'A:style:new': 'gone', 'B:style:new': 'keep' } }, { type: 'delete', projectIds: ['A'] });
  assert.deepEqual(state.inputRevisions, { B: 1 });
  assert.deepEqual(state.instructions, { 'B:style:new': 'keep' });
});

test('complete recreation loads its historical reference and ignores a late snapshot after navigation', async () => {
  const tick = () => new Promise(resolve => setImmediate(resolve));
  for (const cancel of [false, true]) {
    // Given a recreate project whose shown version has no loaded reference yet.
    const requests = [];
    let finish;
    const store = createSurfaceStore({ selection: { id: 'input', projectId: 'P' }, projectModes: { P: 'recreate' },
      project: { id: 'P', jobs: [{ id: 'recreate-old', mode: 'recreate', status: 'completed' }] } });
    const cleanup = restoreJobReference(store, { request: message => { requests.push(message); return new Promise(resolve => { finish = resolve; }); } });
    assert.equal(requests[0].type, 'alchemy:reference');
    assert.equal(requests[0].id, 'recreate-old');
    // When the user navigates away (cleanup) before the snapshot arrives, or stays.
    if (cancel) cleanup();
    finish({ image: 'historical recreate reference' }); await tick();
    // Then only a snapshot for the still-shown version is kept.
    assert.equal(store.getState().references['recreate-old']?.image, cancel ? undefined : 'historical recreate reference');
    assert.deepEqual(store.getState().referenceErrors, {});
  }
});

function hydrationFixture({ request, inputRevisions = {}, ...viewOverrides } = {}) {
  const requests = [], selections = [];
  const next = { id: 'input-8', projectId: 'A', inputRevision: 8, inputVersions: { style: 'new' }, inputs: { style: { subjectImage: 'durable subject' } } };
  const view = { project: { id: 'A', inputRevision: 8, jobs: [] }, selection: { id: 'input-7', projectId: 'A', inputRevision: 7 }, ...viewOverrides };
  const store = createSurfaceStore({ viewsReady: true, selection: view.selection, project: view.project, projectModes: { A: 'style' },
    creation: { ...emptyCreationState, inputRevisions, versions: { 'A:style': 'v1', 'B:style': 'B-old' },
      subjectDrafts: { 'A:style:v1': 'old draft', 'B:style:new': 'other draft' }, instructions: { 'A:style:v1': 'old instruction' } } });
  store.subscribe(() => { const { selection } = store.getState(); if (selection !== selections.at(-1) && selection !== view.selection) selections.push(selection); });
  const io = { request: request || (async message => { requests.push(message); return next; }) };
  const state = {
    get error() { return store.getState().error; },
    get versions() { return store.getState().creation.versions; },
    get subjects() { return store.getState().creation.subjectDrafts; },
    get instructions() { return store.getState().creation.instructions; },
    get inputRevisions() { return store.getState().creation.inputRevisions; },
    selections, requests,
  };
  return { inputConflict: inputConflict(view.selection, view.project), hydrateInput: () => hydrateProjectInput(store, io), state, next, selectionRevision: store.selectionRevision };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('first input hydration restores durable images and current lane while keeping other projects intact', async () => {
  const ui = hydrationFixture();
  ui.hydrateInput(); await tick();
  assert.equal(ui.state.requests.length, 1);
  assert.equal(ui.state.requests[0].type, 'alchemy:project-reference');
  assert.equal(ui.state.requests[0].id, 'A');
  assert.equal(ui.state.selections[0].inputs.style.subjectImage, 'durable subject');
  assert.equal(ui.state.inputRevisions.A, 8);
  assert.equal(ui.state.versions['A:style'], 'new');
  assert.equal(ui.state.versions['B:style'], 'B-old');
  assert.equal(ui.state.subjects['A:style:v1'], undefined);
  assert.equal(ui.state.subjects['B:style:new'], 'other draft');
  assert.equal(ui.state.instructions['A:style:v1'], undefined);
});

test('remote input changes block editing instead of silently replacing a loaded working input', async () => {
  const ui = hydrationFixture({ selection: { id: 'input-7', projectId: 'A', inputRevision: 7, inputs: { style: { subjectImage: 'local subject' } } }, inputRevisions: { A: 7 } });
  assert.equal(ui.inputConflict, true);
  ui.hydrateInput(); await tick();
  assert.match(ui.state.error, /其他窗口更新/);
  assert.equal(ui.state.requests.length, 0);
  assert.equal(ui.state.selections.length, 0);
  assert.equal(ui.state.versions['A:style'], 'v1');
  assert.equal(ui.state.subjects['A:style:v1'], 'old draft');
});

test('explicit historical navigation keeps its selected version when hydrating the same input revision', async () => {
  const ui = hydrationFixture({ selection: { id: 'history-navigation', projectId: 'A', inputRevision: 8 }, inputRevisions: { A: 8 } });
  ui.hydrateInput(); await tick();
  assert.equal(ui.state.selections[0].inputs.style.subjectImage, 'durable subject');
  assert.equal(ui.state.versions['A:style'], 'v1');
  assert.equal(ui.state.subjects['A:style:v1'], 'old draft');
});

test('input hydration cannot replace a selection after cleanup or a newer user action', async () => {
  for (const change of ['cleanup', 'revision']) {
    let finish;
    const ui = hydrationFixture({ request: () => new Promise(resolve => { finish = resolve; }) });
    const cleanup = ui.hydrateInput();
    if (change === 'cleanup') cleanup(); else ui.selectionRevision.current++;
    finish(ui.next); await tick();
    assert.equal(ui.state.selections.length, 0, change);
    assert.equal(ui.state.versions['A:style'], 'v1', change);
    assert.equal(ui.state.subjects['A:style:v1'], 'old draft', change);
  }
});

for (const entry of ['project list', 'sidebar', 'sidebar during hydration']) test(`reopening the same project from ${entry} reloads durable inputs without changing history`, async () => {
  const durable = { id: 'input-8', projectId: 'A', inputRevision: 8, inputVersions: { style: 'new' }, inputs: { style: { subjectImage: 'saved subject' } } };
  const requests = [];
  let finishPending;
  const store = createSurfaceStore({ workspace: true, viewsReady: true, selection: durable, project: { id: 'A', inputRevision: 8, jobs: [] },
    projectModes: { A: 'style' }, view: entry === 'project list' ? 'history' : 'editor',
    creation: { ...emptyCreationState, versions: { 'A:style': 'v1' }, inputRevisions: { A: 8 } } });
  const io = {
    request: async message => {
      requests.push(message.type);
      if (entry === 'sidebar during hydration' && message.type === 'alchemy:project-reference' && !finishPending)
        return new Promise(resolve => { finishPending = resolve; });
      return durable;
    },
  };
  const sync = createSurfaceSync(store, io);
  const state = {
    get view() { return store.getState().view; },
    get selection() { return store.getState().selection; },
    get versions() { return store.getState().creation.versions; },
  };
  // Each render reads the store as App does: its hydration dependencies, and the effect body it would run.
  const render = () => ({ hydrateInput: () => hydrateProjectInput(store, io), hydrateInputDependencies: hydrationDependencies(store.getState(), store.derived()),
    openProject: item => sync.openProject(item.id) });
  let previous = render();
  previous.hydrateInput();
  assert.equal(requests.length, 0, 'already hydrated input needs no request');
  for (let attempt = 0; attempt < 2; attempt++) {
    await previous.openProject({ id: 'A' });
    const next = render();
    assert.equal(state.view, 'editor');
    assert.ok(next.hydrateInputDependencies.some((value, index) => !Object.is(value, previous.hydrateInputDependencies[index])), 'same id and revision still schedule hydration on every explicit open');
    const cleanup = next.hydrateInput();
    if (entry === 'sidebar during hydration' && attempt === 0) {
      await next.openProject({ id: 'A' });
      const reopened = render();
      assert.ok(reopened.hydrateInputDependencies.some((value, index) => !Object.is(value, next.hydrateInputDependencies[index])), 'reopen while inputs are still absent must restart hydration');
      cleanup(); reopened.hydrateInput();
      finishPending({ ...durable, inputs: { style: { subjectImage: 'obsolete response' } } });
    }
    await tick();
    assert.equal(state.selection.inputs.style.subjectImage, 'saved subject');
    assert.equal(state.versions['A:style'], 'v1', 'explicit historical choice remains unchanged');
    previous = render();
    previous.hydrateInput();
  }
  assert.equal(requests.filter(type => type === 'alchemy:project-reference').length, entry === 'sidebar during hydration' ? 3 : 2, 'one hydration per reopen, no loop after restoration');
  assert.equal(store.getState().error, '');
});
