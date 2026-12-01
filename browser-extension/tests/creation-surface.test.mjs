import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyCreationState } from '../lib/creation-context.ts';
import { createCreationSurface } from '../lib/creation-surface.ts';
import { initialServiceStatus } from '../lib/service-health.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));
const connected = { ...initialServiceStatus, connected: true, selectedModel: 'gpt-image' };
const job = (id, extra = {}) => ({ id, projectId: 'A', mode: 'style', status: 'completed', createdAt: '2026-12-01T10:00:00Z',
  result: { promptZh: '原提示词', promptEn: 'prompt', negativePrompt: '' }, ...extra });
/** Project A open in the style path, showing its version a1. */
const shownVersion = (jobs = [job('a1')]) => ({
  selection: { id: 'ref-A', projectId: 'A', image: 'A-image' }, project: { id: 'A', inputRevision: 0, jobs }, projectModes: { A: 'style' },
});

// One creation surface on fake page io. Background answers come from `answers` by message type, and every request is
// recorded; anything a scenario does not script fails the test. `state` and `facts` read back what the surface shows.
function fixture({ workspace = false, answers = {}, state = {} } = {}) {
  const requests = [];
  const surface = createCreationSurface({
    request: async message => {
      requests.push(message);
      if (!answers[message.type]) assert.fail(`Unexpected ${message.type}`);
      return answers[message.type](message);
    },
    query: async path => assert.fail(`Unexpected ${path}`), readState: async () => assert.fail('Unexpected poll'),
    pollWhileVisible: () => () => {}, location: { search: '', hash: '', pathname: '/' }, history: { replaceState() {} },
    window: { addEventListener() {}, removeEventListener() {} },
  }, workspace);
  surface.store.update(state);
  return { surface, store: surface.store, requests, get state() { return surface.store.getState(); }, get facts() { return surface.store.derived(); } };
}
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

test('user deleting the open project closes it and forgets its modes, drafts and frozen references; other projects keep theirs', async () => {
  // Given project A open with an edited prompt and frozen references, beside project B's drafts and reference.
  const answer = deferred();
  const f = fixture({ answers: { 'alchemy:delete-projects': () => answer.promise }, state: {
    ...shownVersion(), projectModes: { A: 'recreate', B: 'reenact' },
    promptDrafts: { a1: { promptZh: 'A edit' }, b1: { promptZh: 'B edit' } },
    references: { a1: { id: 'a1-ref', projectId: 'A' }, b1: { id: 'b1-ref', projectId: 'B' } }, referenceErrors: { a1: 'unreadable' },
    creation: { ...emptyCreationState, instructions: { 'A:style:new': 'A draft', 'B:style:new': 'B draft' } },
  } });
  // When the user confirms deleting A.
  const deleting = f.surface.deleteProjects(['A']);
  // Then polls are held and the surface is busy until the bridge answers.
  assert.equal(f.store.deletingProjects.current, true); assert.equal(f.state.busy, true);
  answer.resolve({ deletedIds: ['A'] }); await deleting;
  assert.deepEqual(f.requests, [{ type: 'alchemy:delete-projects', ids: ['A'] }]);
  const { selection, project, projectModes, promptDrafts, references, referenceErrors, creation } = f.state;
  assert.equal(selection, undefined); assert.equal(project, undefined);
  assert.deepEqual(projectModes, { B: 'reenact' });
  assert.deepEqual(promptDrafts, { b1: { promptZh: 'B edit' } });
  assert.deepEqual(Object.keys(references), ['b1']); assert.deepEqual(referenceErrors, {});
  assert.deepEqual(creation.instructions, { 'B:style:new': 'B draft' });
  // And the project lists reload once the deletion settles.
  assert.equal(f.state.busy, false); assert.equal(f.state.libraryReload, 1); assert.equal(f.store.deletingProjects.current, false);
});

test('user whose project deletion fails keeps the project open and sees the failure where they confirmed it', async () => {
  // Given project A open. When the bridge refuses the deletion.
  const f = fixture({ answers: { 'alchemy:delete-projects': async () => { throw new Error('项目正在运行任务'); } }, state: shownVersion() });
  // Then the confirm dialog receives the error, and nothing on the surface changes or stays held.
  await assert.rejects(f.surface.deleteProjects(['A']), /项目正在运行任务/);
  assert.equal(f.state.selection.projectId, 'A'); assert.deepEqual(f.state.projectModes, { A: 'style' });
  assert.equal(f.state.busy, false); assert.equal(f.store.deletingProjects.current, false); assert.equal(f.state.libraryReload, 0);
});

test('user saving an edited prompt sends it once, sees the saved version and leaves the editor; a failure keeps the edit', async () => {
  // Given the shown version a1 with its prompt being edited.
  let answer = deferred();
  const f = fixture({ answers: { 'alchemy:save-prompt': () => answer.promise }, state: shownVersion() });
  f.surface.editPrompt(job('a1'));
  assert.equal(f.facts.promptDraft.promptZh, '原提示词');
  const edit = { promptZh: '新提示词', promptEn: 'new', negativePrompt: '' };
  f.surface.draftPrompt('a1', edit);
  // When the user clicks save twice before the bridge answers.
  const first = f.surface.savePrompt(), second = f.surface.savePrompt();
  // Then one request is sent, and the saved job becomes the shown version.
  assert.equal(f.requests.length, 1); assert.equal(f.state.savingPrompt, 'a1');
  answer.resolve(job('a1', { result: edit })); await Promise.all([first, second]);
  assert.deepEqual(f.requests[0], { type: 'alchemy:save-prompt', id: 'a1', ...edit });
  assert.equal(f.facts.job.result.promptZh, '新提示词'); assert.equal(f.facts.promptDraft, undefined); assert.equal(f.state.savingPrompt, '');
  // When a later save fails, Then the error shows and the edit stays for another try.
  answer = deferred();
  f.surface.draftPrompt('a1', { ...edit, promptZh: '再改一次' });
  const failing = f.surface.savePrompt();
  answer.reject(new Error('提示词保存失败')); await failing;
  assert.equal(f.state.error, '提示词保存失败'); assert.equal(f.facts.promptDraft.promptZh, '再改一次'); assert.equal(f.state.savingPrompt, '');
  // When the user discards the edit, Then the saved prompt shows again.
  f.surface.discardPrompt('a1'); assert.equal(f.facts.promptDraft, undefined);
});

test('user fills in the missing prompt language of the shown version once and sees it beside the original; a failure says why', async () => {
  // Given the shown version a1 reversed in Chinese only, while the user generates in English
  let answer = deferred();
  const f = fixture({ answers: { 'alchemy:translate-prompt': () => answer.promise },
    state: { ...shownVersion([job('a1', { result: { promptZh: '原提示词', promptEn: '', negativePrompt: '' } })]), lang: 'en' } });
  // When the user asks for the translation twice before the bridge answers
  const first = f.surface.translatePrompt(), second = f.surface.translatePrompt();
  // Then one request names the version and the language, and the version shows it is being translated
  assert.equal(f.requests.length, 1); assert.equal(f.state.translatingPrompt, 'a1');
  assert.deepEqual(f.requests[0], { type: 'alchemy:translate-prompt', id: 'a1', language: 'en' });
  answer.resolve(job('a1', { result: { promptZh: '原提示词', promptEn: 'original prompt', negativePrompt: '' } })); await Promise.all([first, second]);
  // And the same version now holds both languages
  assert.equal(f.facts.job.result.promptEn, 'original prompt'); assert.equal(f.facts.job.result.promptZh, '原提示词'); assert.equal(f.state.translatingPrompt, '');
  // When a later translation fails, Then its message shows and nothing stays held
  answer = deferred();
  const failing = f.surface.translatePrompt();
  answer.reject(new Error('补译超时，请重试')); await failing;
  assert.equal(f.state.error, '补译超时，请重试'); assert.equal(f.state.translatingPrompt, '');
});

test('user who moves to another version while a translation runs keeps that version\'s own error, and the translation still lands on its version', async () => {
  // Given a Chinese-only version a2 being translated, beside version a1
  const zhOnly = { promptZh: '原提示词', promptEn: '', negativePrompt: '' };
  let answer = deferred();
  const f = fixture({ answers: { 'alchemy:translate-prompt': () => answer.promise },
    state: { ...shownVersion([job('a2', { createdAt: '2026-12-01T11:00:00Z', result: zhOnly }), job('a1')]), lang: 'en' } });
  let pending = f.surface.translatePrompt();
  // When the user moves to a1, which shows its own error, and then a2's translation fails
  f.surface.selectVersion('a1'); f.store.update({ error: 'a1 的错误' });
  answer.reject(new Error('补译超时，请重试')); await pending;
  // Then a1 keeps its own error and nothing stays held
  assert.equal(f.facts.job.id, 'a1'); assert.equal(f.state.error, 'a1 的错误'); assert.equal(f.state.translatingPrompt, '');
  // When a later translation of a2 succeeds after the user moved away, Then a2 still gets its translation
  f.surface.selectVersion('a2'); answer = deferred(); pending = f.surface.translatePrompt(); f.surface.selectVersion('a1');
  answer.resolve(job('a2', { createdAt: '2026-12-01T11:00:00Z', result: { ...zhOnly, promptEn: 'original prompt' } })); await pending;
  assert.equal(f.state.project.jobs.find(item => item.id === 'a2').result.promptEn, 'original prompt');
});

test('user leaving the shown version retires operations started on it, even after returning to it', () => {
  // Given versions a2 (shown, newest) and a1.
  const f = fixture({ state: shownVersion([job('a2', { createdAt: '2026-12-01T11:00:00Z' }), job('a1')]) });
  assert.equal(f.facts.job.id, 'a2');
  const onA2 = f.store.scope();
  // When the user changes unrelated state, Then the operation still belongs to what they see.
  f.store.update({ error: '无关错误' }); assert.equal(onA2(), true);
  // When the user picks a1, Then the operation started on a2 is retired.
  f.surface.selectVersion('a1'); assert.equal(onA2(), false);
  // When the user leaves a1 and returns, Then an operation from the first visit is still retired.
  const onA1 = f.store.scope();
  f.surface.selectVersion('a2'); f.surface.selectVersion('a1');
  assert.equal(f.facts.job.id, 'a1'); assert.equal(onA1(), false, 'returning to a version is a new visit');
  // When a navigation round starts without changing the shown version, Then that retires it too.
  const current = f.store.scope();
  f.store.selectionRevision.current++; assert.equal(current(), false);
});

test('user can start a creation only once drafts are restored, the service is connected with a text model and the project is loaded', () => {
  // Given an image whose project is still loading in a surface still restoring drafts.
  const f = fixture({ state: { selection: { id: 'ref-A', projectId: 'A', image: 'A-image' } } });
  assert.equal(f.facts.blocked, true, 'drafts not restored');
  f.store.update({ draftReady: true });
  assert.equal(f.facts.blocked, true, 'service disconnected');
  f.store.update({ service: { ...initialServiceStatus, connected: true } });
  assert.equal(f.facts.blocked, true, 'no text model');
  f.store.update({ service: connected });
  assert.equal(f.facts.loadingProject, true); assert.equal(f.facts.blocked, true, 'project still loading');
  // When the project arrives, Then the user may start.
  f.store.update({ project: { id: 'A', inputRevision: 0, jobs: [] } });
  assert.equal(f.facts.blocked, false);
  // When the surface is busy, the CLI is updating or a reverse runs, Then starting is blocked again.
  f.store.update({ busy: true }); assert.equal(f.facts.blocked, true); f.store.update({ busy: false });
  f.store.update({ service: { ...connected, cliBusy: true } }); assert.equal(f.facts.blocked, true); f.store.update({ service: connected });
  f.store.recordJob(job('a1', { status: 'running' }));
  assert.equal(f.facts.running, true); assert.equal(f.facts.blocked, true);
});

test('user opening a task reminder before the surface has restored is asked to retry, not silently ignored', async () => {
  // Given a quick panel that has not started restoring.
  const f = fixture({ answers: { 'alchemy:project-views': async () => ({}), 'alchemy:quick-draft': async () => undefined } });
  // When a reminder is opened, Then the user is told to retry.
  f.surface.openNotice(); assert.equal(f.state.error, '正在恢复界面，请稍后重试');
  // When restoration finished, Then the unread reminders open.
  const stop = f.surface.start(); await tick();
  f.surface.openNotice(); await tick();
  assert.equal(f.state.tasksOpen, true);
  // When the surface has been left, Then a reminder is again refused with the same explanation.
  stop(); f.store.update({ error: '' });
  f.surface.openNotice(); assert.equal(f.state.error, '正在恢复界面，请稍后重试');
});

test('user opening an older image without a project has it joined to its template project; a late answer or a failure is handled', async () => {
  // Given a paired surface showing an image collected before projects existed.
  let answer = deferred();
  const f = fixture({ answers: { 'alchemy:ensure-project': () => answer.promise },
    state: { preferences: { paired: true, mode: 'style' }, selection: { id: 'legacy', image: 'image' } } });
  f.surface.ensureProject();
  assert.deepEqual(f.requests, [{ type: 'alchemy:ensure-project', id: 'legacy' }]);
  const revision = f.store.selectionRevision.current;
  // When the bridge answers, Then the image opens in its project as a new navigation round.
  answer.resolve({ id: 'legacy', projectId: 'A', image: 'image' }); await tick();
  assert.equal(f.state.selection.projectId, 'A'); assert.equal(f.store.selectionRevision.current, revision + 1);
  assert.equal(f.surface.ensureProject(), undefined, 'an image with a project needs nothing');
  // When the user leaves before the answer, Then it is discarded.
  answer = deferred();
  f.store.update({ selection: { id: 'legacy-2', image: 'image' } });
  f.surface.ensureProject()(); answer.resolve({ id: 'legacy-2', projectId: 'B' }); await tick();
  assert.equal(f.state.selection.projectId, undefined);
  // When the bridge fails, Then the error is shown.
  answer = deferred();
  f.surface.ensureProject(); answer.reject(new Error('无法创建项目')); await tick();
  assert.equal(f.state.error, '无法创建项目');
  // When the surface is not paired, Then nothing is asked.
  f.store.update({ preferences: { paired: false, mode: 'style' } });
  assert.equal(f.surface.ensureProject(), undefined); assert.equal(f.requests.length, 3);
});

test('user choices for the open project are saved only after views and drafts are restored, and a failed save is reported', async () => {
  // Given project A open on version a1.
  let fail = false;
  const f = fixture({ answers: { 'alchemy:save-project-view': async () => { if (fail) throw new Error('存储不可用'); } }, state: shownVersion() });
  f.surface.selectVersion('a1');
  // When views or drafts are still restoring, Then nothing is saved.
  f.surface.saveProjectView(); f.store.update({ viewsReady: true }); f.surface.saveProjectView();
  assert.equal(f.requests.length, 0);
  // When both are restored, Then the mode, input revision and chosen versions are saved.
  f.store.update({ draftReady: true }); f.surface.saveProjectView(); await tick();
  assert.deepEqual(f.requests, [{ type: 'alchemy:save-project-view', projectId: 'A', view: { mode: 'style', inputRevision: 0, versions: { style: 'a1' } } }]);
  // When saving fails, Then the user is told the choice is not saved yet.
  fail = true; f.surface.saveProjectView(); await tick();
  assert.equal(f.state.error, '项目选择暂未保存：存储不可用');
});

test('user quick panel keeps its unsaved state in the background; the workspace does not, and a failed save shows as a draft error', async () => {
  let fail = false;
  const answers = { 'alchemy:quick-draft': async () => { if (fail) throw new Error('存储已满'); } };
  // Given a workspace, When drafts change, Then nothing is stored for the quick panel.
  const workspace = fixture({ workspace: true, answers, state: { ...shownVersion(), draftReady: true } });
  assert.equal(workspace.surface.saveQuickDraft(), undefined); assert.equal(workspace.requests.length, 0);
  // Given a quick panel still restoring, Then nothing is stored.
  const quick = fixture({ answers, state: shownVersion() });
  assert.equal(quick.surface.saveQuickDraft(), undefined); assert.equal(quick.requests.length, 0);
  // When restored and the user edits the instruction of the shown version, Then that edit is stored with the shown version.
  quick.store.update({ draftReady: true });
  quick.surface.changeInstruction('保留这条指令');
  quick.surface.saveQuickDraft(); await tick();
  const [sent] = quick.requests;
  assert.equal(sent.context.mode, 'style'); assert.equal(sent.context.selection.projectId, 'A');
  assert.equal(sent.draft.instructions['A:style:a1'], '保留这条指令'); assert.equal(sent.draft.versions['A:style'], 'a1');
  // When storing fails, Then the draft error shows; the next successful save clears it.
  fail = true; quick.surface.saveQuickDraft(); await tick();
  assert.equal(quick.state.draftError, '草稿暂未保存：存储已满');
  fail = false; quick.surface.saveQuickDraft(); await tick();
  assert.equal(quick.state.draftError, '');
  // When a save is superseded by a newer one, Then its failure is never shown.
  fail = true; quick.surface.saveQuickDraft()(); await tick();
  assert.equal(quick.state.draftError, '');
});

test('user following a recovery link sees settings open in place in the workspace, while the quick panel hands it to the workspace', async () => {
  // Given a workspace, When a failure points at one Agent's CLI, Then that settings page opens without leaving.
  const workspace = fixture({ workspace: true });
  workspace.surface.openRecovery({ section: 'cli', agent: 'pi' });
  assert.equal(workspace.state.settings, true); assert.deepEqual(workspace.state.settingsTarget, { section: 'cli', agent: 'pi' });
  assert.deepEqual(workspace.requests, []);
  // Given the quick panel, Then the workspace is asked to open on the same page, and the panel stays as it is.
  const quick = fixture({ answers: { 'alchemy:open-workspace': async () => {} } });
  quick.surface.openRecovery({ section: 'cli', agent: 'pi' }); await tick();
  assert.equal(quick.requests.length, 1);
  const [sent] = quick.requests;
  assert.deepEqual([sent.type, sent.view, sent.section, sent.agent], ['alchemy:open-workspace', 'settings', 'cli', 'pi']);
  assert.equal(quick.state.settings, false); assert.equal(quick.state.busy, false);
});

test('user generation result keeps the subjects it was made from on the job frozen reference', () => {
  // Given version a1 with its frozen reference.
  const f = fixture({ state: { ...shownVersion(), references: { a1: { id: 'a1-ref', projectId: 'A', image: 'A-image' } } } });
  const subjects = [{ id: 's1', subjectImage: 'S1', role: '自动', detail: '' }];
  // When a generation returns with the subjects it used, Then they stay on that reference and the job shows the generation.
  f.surface.applyGeneration(job('a1', { generations: [{ id: 'g1', status: 'running' }] }), 'S-image', subjects);
  assert.deepEqual(f.state.references.a1.generationSubjects, subjects);
  assert.equal(f.state.references.a1.generationSubjectImage, 'S-image');
  assert.equal(f.facts.job.generations[0].id, 'g1');
  // When a job without a frozen reference returns, Then no reference is invented for it.
  f.surface.applyGeneration(job('a9'), 'S-image', subjects);
  assert.equal(f.state.references.a9, undefined);
});

test('user saving a subject while a reviewed version is shown follows the save to the working input, and the save reports itself before the view moves', async () => {
  // Given project A showing its reviewed version a1, whose frozen reference is loaded.
  const f = fixture({ answers: { 'alchemy:update-project-input': async () => ({ id: 'ref-A', projectId: 'A', image: 'A-image', inputRevision: 1,
    inputVersions: { style: 'new' }, inputs: { style: { subjectImage: 'subject', instruction: '提取风格', referenceIndex: 1 } } }) },
  state: { ...shownVersion(), references: { a1: { id: 'a1-ref', projectId: 'A', image: 'A-image' } }, draftReady: true, service: connected } });
  assert.equal(f.facts.contextKey, 'A:style:a1');
  // When the user saves a new subject.
  const seen = [];
  let settled = false;
  const saving = f.surface.inputs.save('style', { subjectImage: 'subject', onSaved: () => seen.push([f.facts.contextKey, settled]) }).then(() => { settled = true; });
  await saving;
  // Then the save reports its commit once, synchronously, while its own call is still unsettled; an editor that re-renders
  // for the working input afterwards still owns the operation that moved it there.
  assert.deepEqual(seen, [['A:style:new', false]]);
  // And the surface shows the working input with the saved subject.
  assert.equal(f.facts.context.subjectImage, 'subject'); assert.equal(f.state.busy, false); assert.equal(f.state.error, '');
  assert.equal(f.requests[0].referenceJobId, 'a1');
});
