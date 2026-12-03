import test from 'node:test';
import assert from 'node:assert/strict';
import { boardDefaultInstruction, boardInstruction, boardRunBlocked, createBoardSession, runCellPhase, runSummary } from '../lib/board-session.ts';
import { defaultBoardSettings } from '../lib/boards.mjs';

const BOARD = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const board = (patch = {}) => ({ id: BOARD, name: '夏日', createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z', revision: 1,
  projectIds: ['a'.repeat(64), 'b'.repeat(64)], settings: defaultBoardSettings(), subjects: { reenact: 'c'.repeat(64) }, running: false,
  members: [{ projectId: 'a'.repeat(64), title: 'A' }, { projectId: 'b'.repeat(64), title: 'B' }], runs: [], ...patch });

/** A session whose every request waits until the test answers it. */
function fixture() {
  const requests = [];
  let ids = 0;
  const session = createBoardSession({
    request(message) { const pending = deferred(); requests.push({ message, ...pending }); return pending.promise; },
    pollWhileVisible() { return () => {}; },
    randomId: () => `request-${++ids}`,
  });
  return { session, requests };
}
async function opened(detail = board()) {
  const f = fixture();
  const open = f.session.open(detail.id);
  f.requests.shift().resolve(detail);
  await open;
  return f;
}

test('user edits a board twice quickly and the second edit is built on the revision the first one saved', async () => {
  // Given an open board at revision 1, When the path and then the count change before the first save answers,
  // Then only one request is in flight, and the second names revision 2 and keeps the first change.
  const f = await opened();
  const first = f.session.setMode('recreate');
  const second = f.session.setCount(3);
  await tick();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].message.expectedRevision, 1);
  assert.equal(f.session.getState().saving, 2);
  f.requests.shift().resolve(board({ revision: 2, settings: { ...defaultBoardSettings(), mode: 'recreate' } }));
  await first; await tick();
  assert.equal(f.requests[0].message.expectedRevision, 2);
  assert.deepEqual([f.requests[0].message.settings.mode, f.requests[0].message.settings.count], ['recreate', 3]);
  f.requests.shift().resolve(board({ revision: 3, settings: { ...defaultBoardSettings(), mode: 'recreate', count: 3 } }));
  await second;
  assert.equal(f.session.getState().detail.revision, 3);
  assert.equal(f.session.getState().saving, 0);
});

test('user edits a board another window already changed and sees the saved board instead of overwriting it', async () => {
  // Given an open board, When the service refuses the edit's revision, Then the error shows and the saved board reloads.
  const f = await opened();
  const edit = f.session.rename('冬日');
  await tick();
  f.requests.shift().reject(new Error('灵感板已在其他窗口更新，请重新打开'));
  await tick();
  assert.equal(f.requests[0].message.type, 'alchemy:board');
  f.requests.shift().resolve(board({ revision: 5, name: '别处改的' }));
  await edit;
  assert.equal(f.session.getState().detail.name, '别处改的');
  assert.match(f.session.getState().actionError, /其他窗口/);
});

test('user runs a board whose instruction was never edited: the default is saved first and one confirmation starts one run', async () => {
  // Given a reenact board with a subject and no saved instruction,
  // When the run is checked and confirmed twice, Then the default instruction is saved before the check, and one run starts.
  const f = await opened();
  const preview = f.session.preview();
  await tick();
  const save = f.requests.shift();
  assert.equal(save.message.type, 'alchemy:board-update');
  assert.equal(save.message.settings.paths.reenact.instruction, boardInstruction(board()));
  const saved = board({ revision: 2, settings: { ...defaultBoardSettings(), paths: { ...defaultBoardSettings().paths, reenact: { instruction: save.message.settings.paths.reenact.instruction } } } });
  save.resolve(saved);
  await tick();
  assert.deepEqual(f.requests[0].message, { type: 'alchemy:board-run-preview', id: BOARD, expectedRevision: 2 });
  f.requests.shift().resolve({ revision: 2, mode: 'reenact', model: 'gpt', reverses: 2, images: 2, items: [] });
  await preview;
  assert.equal(f.session.getState().preview.requestId, 'request-1');
  const run = f.session.run();
  assert.equal(await f.session.run(), undefined, 'a second click while the first is pending sends nothing');
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.requests[0].message, { type: 'alchemy:board-run', id: BOARD, expectedRevision: 2, requestId: 'request-1' });
  f.requests.shift().resolve({ id: 'run-1', items: [] });
  await tick();
  f.requests.shift().resolve({ ...saved, runs: [{ id: 'run-1', createdAt: saved.createdAt, items: [] }] });
  await run;
  assert.equal(f.session.getState().preview, undefined);
  assert.equal(f.session.getState().runId, 'run-1');
});

test("user removes a board's subject after running it: a saved built-in default drops the subject's image number, a written instruction stays", async () => {
  // Given a style board whose earlier run saved the default numbered with the subject as image 2,
  const numbered = boardDefaultInstruction('style', true);
  assert.match(numbered, /图 2（主体图）/);
  const settings = { ...defaultBoardSettings(), mode: 'style', paths: { ...defaultBoardSettings().paths, style: { instruction: numbered } } };
  // When the subject is removed, Then the path shows and checks the subject-free default, and adding one numbers it again.
  const bare = board({ settings, subjects: {} });
  assert.equal(boardInstruction(bare), boardDefaultInstruction('style', false));
  assert.doesNotMatch(boardInstruction(bare), /图 2/);
  const withoutNumber = { ...settings, paths: { ...settings.paths, style: { instruction: boardDefaultInstruction('style', false) } } };
  assert.equal(boardInstruction(board({ settings: withoutNumber, subjects: { style: 'c'.repeat(64) } })), numbered);
  // When the run is checked, Then the text shown is saved first, so the run freezes no image the run does not send.
  const f = await opened(bare);
  const preview = f.session.preview();
  await tick();
  const save = f.requests.shift();
  assert.equal(save.message.type, 'alchemy:board-update');
  assert.equal(save.message.settings.paths.style.instruction, boardDefaultInstruction('style', false));
  save.resolve(board({ revision: 2, subjects: {}, settings: withoutNumber }));
  await tick();
  assert.deepEqual(f.requests[0].message, { type: 'alchemy:board-run-preview', id: BOARD, expectedRevision: 2 });
  f.requests.shift().resolve({ revision: 2, mode: 'style', model: 'gpt', reverses: 2, images: 0, items: [] });
  await preview;
  // When the user wrote their own instruction naming image 2, Then it stays as written.
  const written = `${numbered}保留笔触。`;
  assert.equal(boardInstruction(board({ subjects: {}, settings: { ...settings, paths: { ...settings.paths, style: { instruction: written } } } })), written);
});

test('user leaves a board before its edit or reload answers and the late answer does not reappear', async () => {
  // Given a board being read, When the user closes it and opens another, Then the first board's answer is dropped.
  const f = fixture();
  const first = f.session.open(BOARD);
  const close = f.session.close();
  const second = f.session.open(OTHER);
  f.requests[0].resolve(board());
  f.requests[1].resolve([]);
  f.requests[2].resolve(board({ id: OTHER, name: '另一个' }));
  await Promise.all([first, close, second]);
  assert.equal(f.session.getState().detail.name, '另一个');
});

test('user creates a board and can run or delete it right away, and deleting it leaves nothing pending', async () => {
  // Given the board list, When a board is created, Then it opens with no action pending, so run and delete are enabled;
  // When it is then deleted, Then the list shows with no action pending either.
  const f = fixture();
  const list = f.session.close();
  f.requests.shift().resolve([]);
  await list;
  const create = f.session.create('冬日');
  f.requests.shift().resolve(board({ name: '冬日', projectIds: [], members: [] }));
  await create;
  assert.equal(f.session.getState().detail.name, '冬日');
  assert.equal(f.session.getState().pending, '');
  const remove = f.session.remove();
  await tick();
  f.requests.shift().resolve({ deletedId: BOARD });
  await tick();
  f.requests.shift().resolve([]);
  await remove;
  assert.equal(f.session.getState().openId, undefined);
  assert.equal(f.session.getState().pending, '');
});

test('user uploads to a board and leaves it before the images are ready: nothing lands on the board opened next', async () => {
  // Given board A open, When references and a subject start uploading and the user opens board B before decoding ends,
  // Then neither A's images nor A's subject are saved into B.
  const f = await opened();
  const images = deferred(), subject = deferred();
  const upload = f.session.upload(images.promise);
  const setSubject = f.session.setSubject('reenact', subject.promise);
  assert.equal(f.session.getState().uploading, 2, 'decoding the references and the subject already counts as uploading');
  const other = f.session.open(OTHER);
  f.requests.shift().resolve(board({ id: OTHER, name: '另一个' }));
  await other;
  images.resolve(['data:image/png;base64,AAAA']);
  subject.resolve({ image: 'data:image/png;base64,BBBB' });
  await Promise.all([upload, setSubject]);
  assert.deepEqual(f.requests.map(item => item.message.type), []);
  assert.equal(f.session.getState().detail.id, OTHER);
  assert.equal(f.session.getState().uploading, 0);
});

test('user starts replacing a subject and changes it again before the image is ready: the later choice stays', async () => {
  // Given a reenact board with a subject, When a new subject image starts decoding and the user removes the subject
  // before it is ready, Then only the removal saves and the late image does not bring a subject back;
  // When two subject images start and the first finishes last, Then only the second one saves.
  const f = await opened();
  const upload = deferred();
  const replacing = f.session.setSubject('reenact', upload.promise);
  const removing = f.session.setSubject('reenact', { clear: true });
  await tick();
  const removal = f.requests.shift();
  assert.deepEqual(removal.message.subject, { mode: 'reenact', clear: true });
  removal.resolve(board({ revision: 2, subjects: {} }));
  await removing;
  upload.resolve({ image: 'data:image/png;base64,AAAA' });
  await tick();
  assert.deepEqual(f.requests.map(item => item.message.type), [], 'the earlier image does not undo the removal');
  await replacing;

  const first = deferred(), second = deferred();
  const older = f.session.setSubject('reenact', first.promise);
  const newer = f.session.setSubject('reenact', second.promise);
  second.resolve({ image: 'data:image/png;base64,BBBB' });
  await tick();
  const save = f.requests.shift();
  assert.equal(save.message.subject.image, 'data:image/png;base64,BBBB');
  save.resolve(board({ revision: 3 }));
  first.resolve({ image: 'data:image/png;base64,CCCC' });
  await tick();
  assert.deepEqual(f.requests.map(item => item.message.type), [], 'the older image does not replace the newer one');
  await Promise.all([older, newer]);
  assert.equal(f.session.getState().uploading, 0);
  assert.equal(f.session.getState().saving, 0);
});

test('user opens an older run from a reminder: the board asks for that run, so it shows even past the newest twenty', async () => {
  // Given a board with many runs, When a reminder opens its first run, Then the read names that run and it stays selected.
  const f = fixture();
  const open = f.session.open(BOARD, 'run-1');
  const read = f.requests.shift();
  assert.deepEqual(read.message, { type: 'alchemy:board', id: BOARD, run: 'run-1' });
  const runs = [...Array.from({ length: 20 }, (_, index) => ({ id: `run-${21 - index}`, createdAt: '', items: [] })), { id: 'run-1', createdAt: '', items: [] }];
  read.resolve(board({ runs }));
  await open;
  assert.equal(f.session.getState().runId, 'run-1');
});

test('user edits an instruction and switches paths twice before it saves: each instruction stays on the path it was written for', async () => {
  // Given a reenact board, When the reenact instruction is saved, the path switches to style, the still-shown reenact
  // instruction is saved again and the path switches to recreate, all before the first save answers,
  // Then both instructions land on reenact and the style path keeps its own.
  const f = await opened();
  const calls = [f.session.setInstruction('重演指令一'), f.session.setMode('style'), f.session.setInstruction('重演指令二'), f.session.setMode('recreate')];
  for (let revision = 2; revision <= 5; revision++) {
    await tick();
    const { message, resolve } = f.requests.shift();
    assert.equal(message.expectedRevision, revision - 1);
    resolve(board({ revision, settings: message.settings }));
  }
  await Promise.all(calls);
  const { paths, mode } = f.session.getState().detail.settings;
  assert.equal(mode, 'recreate');
  assert.equal(paths.reenact.instruction, '重演指令二');
  assert.equal(paths.style.instruction, undefined);
});

test('user edits an instruction and runs the board, but the save is refused: nothing is checked or run on the old instruction', async () => {
  // Given an edited instruction whose save is still in flight, When the user runs the board and the save fails,
  // Then the run is not checked (no preview to confirm) and the save error shows.
  const f = await opened();
  const save = f.session.setInstruction('新指令', 'reenact');
  const preview = f.session.preview();
  await tick();
  assert.equal(f.requests.length, 1);
  f.requests.shift().reject(new Error('保存失败'));
  await Promise.all([save, preview]);
  await tick();
  assert.deepEqual(f.requests.map(item => item.message.type), []);
  assert.equal(f.session.getState().preview, undefined);
  assert.equal(f.session.getState().actionError, '保存失败');
  assert.equal(f.session.getState().pending, '');
});

test('user sees why a board cannot run yet', () => {
  // Given boards missing a reference, a reenact subject or an instruction, Then each says what is missing.
  assert.equal(boardRunBlocked(board({ projectIds: [] })), '先加入参考图');
  assert.match(boardRunBlocked(board({ subjects: {} })), /主体重演需要主体图/);
  const empty = { ...defaultBoardSettings(), paths: { ...defaultBoardSettings().paths, reenact: { instruction: ' ' } } };
  assert.match(boardRunBlocked(board({ settings: empty })), /需要任务指令/);
  assert.equal(boardRunBlocked(board({ settings: { ...defaultBoardSettings(), mode: 'style' }, subjects: {} })), '');
});

test('user reads a run reference by reference: reversing, waiting for a generation place, generating, done', () => {
  // Given run items at each stage, Then each cell names its phase and the run counts references and images.
  const item = (patch) => ({ projectId: 'a', title: 'A', stage: '', status: 'running', ...patch });
  assert.equal(runCellPhase(item({ status: 'queued' })), '排队中');
  assert.equal(runCellPhase(item({ reversed: false })), '逆向中');
  assert.equal(runCellPhase(item({ reversed: true, images: [{ id: 'g', status: 'running', stage: '排队中' }] })), '排队中');
  assert.equal(runCellPhase(item({ reversed: true, images: [{ id: 'g', status: 'running', stage: '正在生成…' }, { id: 'h', status: 'running', stage: '排队中' }] })), '生图中');
  assert.equal(runCellPhase(item({ generateOnly: true, images: [] })), '生图中');
  const run = { id: 'r', createdAt: '', count: 2, generates: true, items: [
    item({ status: 'completed', reversed: true, images: [{ id: 'g1', status: 'completed' }, { id: 'g2', status: 'failed' }] }),
    item({ projectId: 'b', status: 'running', reversed: false, images: [] }),
    item({ projectId: 'c', status: 'rejected' }),
  ] };
  const summary = runSummary(run);
  assert.deepEqual([summary.size, summary.completed, summary.reversed, summary.images, summary.imageTotal, summary.status], [2, 1, 1, 1, 4, 'running']);
  // Given a retry that makes only the one image a reference was missing, Then the run expects that one image, not the run's count.
  const retry = { id: 's', createdAt: '', count: 8, generates: true, items: [
    item({ status: 'completed', generateOnly: true, count: 1, images: [{ id: 'g3', status: 'completed' }] }),
    item({ projectId: 'b', status: 'running', reversed: false, images: [] }),
  ] };
  assert.deepEqual([runSummary(retry).images, runSummary(retry).imageTotal], [1, 9]);
});

test("user adds projects from the board's project picker: the picker learns whether the board saved them", async () => {
  // Given an open board, When two projects are added and the service saves them, Then add answers true and the board lists them.
  // When the service refuses the next add, Then add answers false and the error shows, so the picker can stay open with it.
  const f = await opened();
  const ids = ['d'.repeat(64), 'e'.repeat(64)];
  const added = f.session.add(ids);
  await tick();
  assert.deepEqual(f.requests[0].message, { type: 'alchemy:board-add', id: BOARD, projectIds: ids });
  f.requests.shift().resolve(board({ revision: 2, projectIds: [...board().projectIds, ...ids] }));
  assert.equal(await added, true);
  assert.equal(f.session.getState().detail.projectIds.length, 4);
  const refused = f.session.add(['f'.repeat(64)]);
  await tick();
  f.requests.shift().reject(new Error('一个灵感板最多 100 张参考图'));
  assert.equal(await refused, false);
  assert.equal(f.session.getState().actionError, '一个灵感板最多 100 张参考图');
});
