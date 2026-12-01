import test from 'node:test';
import assert from 'node:assert/strict';
import { createInputWriter } from '../lib/creation-context.ts';
import { LIMITS } from '../lib/creation-modes.mjs';
import { projectInputActions } from '../lib/project-inputs.ts';
import { submitReverse } from '../lib/reverse-action.ts';
import { initialServiceStatus } from '../lib/service-health.ts';
import { createSurfaceStore } from '../lib/surface-store.ts';
import { numberedDefaultInstruction } from '../lib/task-instruction.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));
const file = (type = 'image/png', size = 1024) => ({ type, size });
const projectA = { id: 'sel-A', projectId: 'A', inputRevision: 1, image: 'reference-A' };

// A surface ready for input: connected, model chosen, drafts restored, the project loaded. `contexts` are each path's durable working input.
function readySurface({ mode, selection, workspace = false, busy = false, contexts = {}, jobs = [], ...state }) {
  const inputs = Object.fromEntries(Object.entries({ [mode]: {}, ...contexts }).map(([value, input]) => [value, { instruction: '保留我写的指令', referenceIndex: 0, ...input }]));
  const shown = selection && { ...selection, inputs };
  const store = createSurfaceStore({ workspace, busy, draftReady: true, view: 'history', newProjectOpen: true,
    service: { ...initialServiceStatus, connected: true, selectedModel: 'model' }, preferences: { paired: true, mode },
    projectModes: selection?.projectId ? { [selection.projectId]: mode } : {}, selection: shown, project: { id: 'A', inputRevision: 1, jobs }, ...state });
  store.selectionRevision.current = 3;
  const errors = [];
  store.subscribe(() => { const { error } = store.getState(); if (error && error !== errors.at(-1)) errors.push(error); });
  // The user switching the creation path changes what is shown while the project stays open.
  const switchAway = () => store.setMode(selection?.projectId, mode === 'recreate' ? 'style' : 'recreate');
  return { store, shown, errors, switchAway };
}

// Project input actions on a real surface store: every write goes through the real input writer.
function inputFixture({ mode = 'recreate', contexts = {}, selection = projectA, workspace = false, blocked = false, request, readImage } = {}) {
  const { store, shown, errors, switchAway } = readySurface({ mode, selection, workspace, busy: blocked, contexts });
  const requests = [];
  const send = request ?? (async message => message.type === 'alchemy:upload-reference'
    ? { id: 'sel-new', projectId: 'N', inputRevision: 0, image: message.image }
    : { ...selection, id: 'saved', inputRevision: 2 });
  const io = {
    request: message => { requests.push(message); return send(message); },
    normalizeImage: async (_, maxBytes) => `normalized-${maxBytes}`,
    readImage: readImage ?? (async () => ({ size: 1024 })),
  };
  io.inputWriter = createInputWriter(message => io.request(message), () => ({ context: store.context, revision: store.selectionRevision.current }));
  const actions = projectInputActions(store, io);
  const state = {
    get selection() { return store.getState().selection; },
    get view() { return store.getState().view; },
    get reloads() { return store.getState().refreshNonce; },
    get creation() { return store.getState().creation; },
    get modes() { return store.getState().projectModes; },
    get newProjectOpen() { return store.getState().newProjectOpen; },
    errors, requests,
  };
  return { state, shown, switchAway, selectionRevision: store.selectionRevision, actions: () => actions };
}

test('user replacing the reference saves the normalized image as the working reference', async () => {
  // Given project A at input revision 1, When the user picks a new reference file, Then the normalized image is saved against revision 1
  // and the editor shows the saved input.
  const ui = inputFixture();
  await ui.actions().replaceReference(file());
  assert.equal(ui.state.requests.length, 1);
  const [message] = ui.state.requests;
  assert.equal(message.type, 'alchemy:update-project-input');
  assert.equal(message.image, `normalized-${LIMITS.referenceBytes}`);
  assert.equal(message.expectedRevision, 1);
  assert.equal(message.instruction, '保留我写的指令');
  assert.equal(ui.state.selection.id, 'saved');
  assert.equal(ui.selectionRevision.current, 4);
  assert.equal(ui.state.view, 'editor');
  assert.equal(ui.state.reloads, 1);
  assert.equal(ui.state.creation.inputRevisions.A, 2, 'the saved revision is adopted');
  assert.deepEqual(ui.state.errors, []);

  // Given an unsupported file, When it is picked, Then the user is told which images work and nothing is sent.
  for (const bad of [file('image/gif'), file('image/png', 20 * 1024 * 1024 + 1)]) {
    const refused = inputFixture();
    await refused.actions().replaceReference(bad);
    assert.deepEqual(refused.state.errors, ['请上传不超过 20 MB 的 PNG、JPEG 或 WebP 图片']);
    assert.equal(refused.state.requests.length, 0);
  }
});

test('user does not see a replaced reference failing once the quick panel shows another image', async () => {
  // Given the quick panel on project A, When the user replaces the reference and the save fails,
  // Then the failure is reported once while A is shown, and never after the panel switched to image B.
  for (const switched of [false, true]) {
    let fail;
    const ui = inputFixture({ request: () => new Promise((_, reject) => { fail = reject; }) });
    const pending = ui.actions().replaceReference(file());
    await tick();
    assert.equal(ui.state.requests.length, 1);
    if (switched) ui.switchAway();
    fail(new Error('项目 A 的输入未保存'));
    await pending;
    assert.deepEqual(ui.state.errors, switched ? [] : ['项目 A 的输入未保存'], switched ? 'switched' : 'shown');
    assert.equal(ui.state.selection, ui.shown);
  }
});

test('user changing an input while it is locked is refused without a request', async () => {
  // Given a locked input (busy, running or loading), When the user changes the subject, Then the change is refused and nothing is sent.
  const ui = inputFixture({ mode: 'style', blocked: true });
  await assert.rejects(ui.actions().save('style', { subjectImage: 'subject' }), /当前无法修改图片，请稍后重试/);
  assert.equal(ui.state.requests.length, 0);
});

test('user removing the only subject saves the reference as image 1 with a renumbered default instruction', async () => {
  // Given reenact with the subject as image 1 and the default instruction numbered for it, When the subject is removed,
  // Then the reference becomes image 1 and the default instruction no longer numbers a subject; a typed instruction is kept.
  for (const [mode, typed] of [['reenact', false], ['style', false], ['reenact', true]]) {
    const instruction = typed ? '我的指令：图 2 是参考' : numberedDefaultInstruction(mode, 1, 1);
    const ui = inputFixture({ mode, contexts: { [mode]: { subjectImage: 'subject', referenceIndex: 1, instruction } } });
    await ui.actions().save(mode, { subjectImage: '' });
    const [message] = ui.state.requests;
    assert.equal(message.referenceIndex, 0, mode);
    assert.equal(message.instruction, typed ? instruction : numberedDefaultInstruction(mode, 0, 0), mode);
  }
  // Given complete recreation, Then its reference stays image 1 whatever subject a draft left behind.
  const recreate = inputFixture({ contexts: { recreate: { subjectImage: 'left over', referenceIndex: 1 } } });
  await recreate.actions().save('recreate');
  assert.equal(recreate.state.requests[0].referenceIndex, 0);
});

test('user removing a multi-reenact subject keeps the reference after the subjects that remain before it', async () => {
  // Given subjects 1 and 2 before the reference and subject 3 after it, When one subject is removed, Then the reference stays behind the remaining earlier subjects.
  const subject = id => ({ id, subjectImage: `image-${id}`, role: '自动', detail: '' });
  for (const [removed, referenceIndex] of [['s1', 1], ['s3', 2]]) {
    const all = [subject('s1'), subject('s2'), subject('s3')];
    const ui = inputFixture({ mode: 'multi-reenact', contexts: { 'multi-reenact': { subjects: all, referenceIndex: 2 } } });
    const remaining = all.filter(item => item.id !== removed);
    await ui.actions().changeSubjects(remaining);
    const [message] = ui.state.requests;
    assert.deepEqual(message.subjects, remaining, removed);
    assert.equal(message.referenceIndex, referenceIndex, removed);
  }
});

test('user choosing conversation sessions keeps the project reference', async () => {
  // Given session creation, When the user confirms sessions, Then only the sessions and instruction are saved and the reference is untouched.
  const ui = inputFixture({ mode: 'session' });
  await ui.actions().chooseSessions(['session-1', 'session-2']);
  const [message] = ui.state.requests;
  assert.equal(message.mode, 'session');
  assert.deepEqual(message.sessionIds, ['session-1', 'session-2']);
  assert.equal(message.image, undefined);
  assert.equal(message.referenceIndex, 0);
});

test('user swapping images makes the subject the reference and fits the old reference into the subject limit', async () => {
  // Given style with a subject, When the user swaps, Then the subject becomes the reference and the reference becomes the subject,
  // shrunk only when it exceeds the subject limit.
  for (const size of [LIMITS.subjectBytes, LIMITS.subjectBytes + 1]) {
    const ui = inputFixture({ mode: 'style', contexts: { style: { subjectImage: 'subject-A' } }, readImage: async () => ({ size }) });
    await ui.actions().swapImages();
    const [message] = ui.state.requests;
    assert.equal(message.image, 'subject-A');
    assert.equal(message.subjectImage, size > LIMITS.subjectBytes ? `normalized-${LIMITS.subjectBytes}` : 'reference-A');
  }
  // Given multi-reenact, When one subject is swapped, Then only that subject takes the reference and its role resets.
  const subjects = [{ id: 's1', subjectImage: 'image-s1', role: '服装', detail: '红色' }, { id: 's2', subjectImage: 'image-s2', role: '自动', detail: '' }];
  const multi = inputFixture({ mode: 'multi-reenact', contexts: { 'multi-reenact': { subjects } } });
  await multi.actions().swapImages('s1');
  assert.equal(multi.state.requests[0].image, 'image-s1');
  assert.deepEqual(multi.state.requests[0].subjects, [{ id: 's1', subjectImage: 'reference-A', role: '自动', detail: '' }, subjects[1]]);
  // Given a path without subjects, When swap is pressed, Then nothing is sent.
  for (const mode of ['recreate', 'session']) {
    const none = inputFixture({ mode, contexts: { [mode]: { subjectImage: 'left over' } } });
    await none.actions().swapImages();
    assert.equal(none.state.requests.length, 0, mode);
  }
});

test('user does not see a swap failure once another image is shown', async () => {
  // Given a swap reading the reference, When reading fails, Then the error shows while the input is shown and not after switching mode or project.
  for (const switched of [false, true]) {
    let fail;
    const ui = inputFixture({ mode: 'style', contexts: { style: { subjectImage: 'subject-A' } }, readImage: () => new Promise((_, reject) => { fail = reject; }) });
    const pending = ui.actions().swapImages();
    if (switched) ui.switchAway();
    fail(new Error(''));
    await pending;
    assert.deepEqual(ui.state.errors, switched ? [] : ['无法互换图片，请重试']);
    assert.equal(ui.state.requests.length, 0);
  }
});

test('user replacing the reference or swapping images while another change is saving is told to retry', async () => {
  // Given another input change still saving, When the user replaces the reference or swaps images,
  // Then nothing more is sent and the user is told once to retry.
  for (const action of ['replace', 'swap']) {
    const ui = inputFixture({ mode: 'style', contexts: { style: { subjectImage: 'subject-A' } }, request: () => new Promise(() => {}) });
    const actions = ui.actions();
    void actions.save('style', { instruction: '另一项修改' }).catch(() => {});
    await (action === 'replace' ? actions.replaceReference(file()) : actions.swapImages());
    assert.equal(ui.state.requests.length, 1, action);
    assert.deepEqual(ui.state.errors, ['当前无法修改图片，请稍后重试'], action);
  }
});

test('user uploading a reference opens it as a new project', async () => {
  // Given the workspace, When the user uploads a reference, Then a new project opens in the editor with the current path.
  const workspace = inputFixture({ workspace: true, mode: 'style' });
  await workspace.actions().uploadReference(file());
  assert.deepEqual(workspace.state.requests, [{ type: 'alchemy:upload-reference', image: `normalized-${LIMITS.referenceBytes}` }]);
  assert.equal(workspace.state.selection.projectId, 'N');
  assert.equal(workspace.selectionRevision.current, 4);
  assert.equal(workspace.state.modes.N, 'style');
  assert.equal(workspace.state.view, 'editor');
  assert.equal(workspace.state.newProjectOpen, false);
  assert.deepEqual([workspace.state.creation.instructions, workspace.state.creation.subjectDrafts], [{}, {}], 'the workspace carries no quick-panel draft over');

  // Given the quick panel with a typed instruction and a subject, When the reference is replaced while no project is open,
  // Then the new project starts with the same instruction and subject.
  const quick = inputFixture({ mode: 'style', selection: { id: 'sel-page', image: 'page image' }, contexts: { style: { subjectImage: 'subject-A' } } });
  await quick.actions().replaceReference(file());
  assert.equal(quick.state.requests[0].type, 'alchemy:upload-reference');
  assert.deepEqual([quick.state.creation.instructions, quick.state.creation.subjectDrafts], [{ 'N:style:new': '保留我写的指令' }, { 'N:style:new': 'subject-A' }]);

  // Given an upload in flight, When the user switches to another image, Then the new image stays and the user learns the upload was not applied.
  let finish;
  const switched = inputFixture({ workspace: true, request: () => new Promise(resolve => { finish = resolve; }) });
  const pending = switched.actions().uploadReference(file());
  await tick();
  switched.switchAway();
  finish({ id: 'sel-new', projectId: 'N' });
  await pending;
  assert.equal(switched.state.selection, switched.shown);
  assert.deepEqual(switched.state.errors, ['当前输入已切换，请重新选择图片']);
});

// The reverse submission on a real surface store: style with a subject, the input taken over from version job-old.
function reverseFixture({ generate = false, pixelSize = false, request, disabled = false } = {}) {
  const job = { id: 'job-new', projectId: 'A', mode: 'style', status: 'running', createdAt: '2026-12-01T10:00:00Z', ...(generate ? { autoGeneration: { status: 'pending' } } : {}) };
  const old = { id: 'job-old', projectId: 'A', mode: 'style', status: 'completed', createdAt: '2026-12-01T09:00:00Z' };
  const { store, shown, errors, switchAway } = readySurface({ mode: 'style', workspace: true, selection: { ...projectA, inputVersions: { style: 'job-old' } }, jobs: [old],
    contexts: { style: { subjectImage: 'subject-A', instruction: disabled ? ' ' : '指令', referenceIndex: 1 } },
    references: { 'job-old': { id: 'frozen-old', image: 'reference-A' } }, lang: 'en',
    channel: { magpie: pixelSize, ready: true, pending: false, error: '', revision: 0 },
    chainSize: { key: 'A:style:job-old', pixelSize, size: { width: 3, height: 2 } } });
  const requests = [];
  const send = request ?? (async () => ({ selection: { id: 'frozen' }, currentSelection: { ...projectA, inputRevision: 2 }, job }));
  const state = {
    get selection() { return store.getState().selection; },
    get references() { return store.getState().references; },
    get creation() { return store.getState().creation; },
    get continuous() { return store.getState().continuousJobId; },
    get jobs() { return store.getState().project.jobs.filter(item => item.id !== 'job-old'); },
    errors, requests,
  };
  return { state, shown, switchAway, selectionRevision: store.selectionRevision, job,
    submit: () => submitReverse(store, { request: message => { requests.push(message); return send(message); } }, generate) };
}

test('user starting a reverse submits the shown input and opens the new version', async () => {
  // Given style with a subject at input revision 1, When the user reverses, Then the shown input is submitted and the new version opens.
  const ui = reverseFixture();
  await ui.submit();
  // And the reverse asks for the one prompt language the user generates in
  assert.deepEqual(ui.state.requests, [{ type: 'alchemy:start', referenceIndex: 1, id: 'sel-A', projectId: 'A', mode: 'style', language: 'en',
    reenact: { subjectImage: 'subject-A', basePrompt: '指令' }, instruction: '指令', inputRevision: 1, referenceJobId: 'job-old' }]);
  assert.deepEqual(ui.state.jobs, [ui.job]);
  assert.deepEqual(ui.state.references['job-new'], { id: 'frozen' });
  assert.equal(ui.state.selection.inputRevision, 2);
  assert.equal(ui.selectionRevision.current, 4);
  assert.deepEqual([ui.state.creation.inputRevisions.A, ui.state.creation.versions['A:style']], [2, 'job-new']);
  assert.equal(ui.state.continuous, '');

  // Given reverse and generate, Then the language and size go with it: a ratio for ordinary channels, pixels for Magpie.
  for (const pixelSize of [false, true]) {
    const chain = reverseFixture({ generate: true, pixelSize });
    await chain.submit();
    assert.deepEqual(chain.state.requests[0].generation, { language: 'en', ...(pixelSize ? { imageSize: { width: 3, height: 2 } } : { aspectRatio: { width: 3, height: 2 } }) });
    assert.equal(chain.state.continuous, 'job-new');
    assert.deepEqual(chain.state.errors, []);
  }
});

test('user starting a reverse twice or while it is disabled sends one request at most', async () => {
  // Given a pending submission, When the user clicks again, Then no second request is sent; Given a disabled action, Then nothing is sent.
  let finish;
  const ui = reverseFixture({ request: () => new Promise(resolve => { finish = resolve; }) });
  const first = ui.submit();
  await ui.submit();
  assert.equal(ui.state.requests.length, 1);
  finish({ selection: {}, currentSelection: projectA, job: ui.job });
  await first;
  const disabled = reverseFixture({ disabled: true });
  await disabled.submit();
  assert.equal(disabled.state.requests.length, 0);
});

test('user switching away during a reverse keeps the new version recorded but not opened, and sees no stale failure', async () => {
  // Given a reverse in flight, When the user switches to another project, Then the job is recorded in its project without changing the shown one,
  // and a failure arriving after the switch is not shown.
  for (const outcome of ['accepted', 'failed']) {
    let finish, fail;
    const ui = reverseFixture({ request: () => new Promise((resolve, reject) => { finish = resolve; fail = reject; }) });
    const pending = ui.submit();
    ui.switchAway();
    if (outcome === 'accepted') finish({ selection: { id: 'frozen' }, currentSelection: { ...projectA, inputRevision: 2 }, job: ui.job });
    else fail(new Error('项目 A 逆向失败'));
    await pending;
    assert.deepEqual(ui.state.jobs, outcome === 'accepted' ? [ui.job] : []);
    assert.equal(ui.state.selection, ui.shown);
    assert.deepEqual([ui.state.creation.inputRevisions, ui.state.creation.versions], [{}, {}]);
    assert.deepEqual(ui.state.errors, []);
  }
});
