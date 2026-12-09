import test from 'node:test';
import assert from 'node:assert/strict';
import { createCreationSurface } from '../lib/creation-surface.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };
const A = 'a'.repeat(64), B = 'b'.repeat(64), BOARD = '0b0a4d00-0000-4000-8000-000000000001';
const reference = id => ({ id: `ref-${id.slice(0, 4)}`, projectId: id, image: `${id.slice(0, 4)}-image` });

// One workspace tab: `url` is its address, kept across reloads; the background's global selection is the last project
// opened anywhere (A), and `projects` lists the ones that still exist. `load` mounts the page at the current address
// and runs its first state read, as a reload does.
function tab({ projects = [A, B], answer = () => undefined } = {}) {
  const url = { search: '', hash: '', pathname: '/workspace.html' };
  const opened = [];
  const load = async () => {
    const rounds = [];
    const surface = createCreationSurface({
      request: async message => {
        if (message.type === 'alchemy:project-views') return {};
        if (message.type === 'alchemy:open-project') {
          opened.push(message.id);
          await answer(message.id);
          if (!projects.includes(message.id)) throw new Error('项目不存在');
          return reference(message.id);
        }
        assert.fail(`Unexpected ${message.type}`);
      },
      query: async () => { throw new Error('not polled'); },
      readState: async () => ({ preferences: { paired: true, mode: 'style' }, selection: reference(A) }),
      pollWhileVisible: callback => { rounds.push(callback); return () => {}; },
      location: url,
      history: { replaceState(_state, _title, next) { const at = new URL(next, 'chrome-extension://x'); url.search = at.search; url.hash = at.hash; } },
      window: { addEventListener() {}, removeEventListener() {} }, extensionVersion: '0.9.1',
    });
    surface.start(); await settle(); await rounds.at(-1)(); await settle();
    return surface;
  };
  return { url, opened, load };
}

// Scenario: user refreshes the workspace on a page other than the last selected project
//   Given a tab that opened project B and then 全部项目, while the last project selected anywhere is A
//   When the tab is refreshed
//   Then it stays on 全部项目 with B behind it, and never shows A
test('user refreshing on 全部项目 stays there with their own project, not the last selected one', async () => {
  const t = tab();
  const first = await t.load();
  assert.equal(first.store.getState().selection.projectId, A, 'a fresh tab shows the last selected project');
  first.openProject(B); await settle();
  first.store.update({ view: 'history' });
  assert.match(t.url.search, /page=history/); assert.match(t.url.search, new RegExp(`project=${B}`));

  const shown = [];
  const reloaded = await t.load();
  reloaded.store.subscribe(() => shown.push(reloaded.store.getState().selection?.projectId));
  assert.equal(reloaded.store.getState().view, 'history');
  assert.equal(reloaded.store.getState().selection.projectId, B);
  assert.ok(!shown.includes(A));
});

// Scenario: user refreshes the editor on a project they navigated to
//   Given a tab showing project B in the editor
//   When it is refreshed
//   Then the editor shows B again
test('user refreshing the editor keeps the project the tab shows', async () => {
  const t = tab();
  (await t.load()).openProject(B); await settle();
  assert.doesNotMatch(t.url.search, /page=/);
  const reloaded = await t.load();
  assert.equal(reloaded.store.getState().view, 'editor');
  assert.equal(reloaded.store.getState().selection.projectId, B);
});

// Scenario: user refreshes inside a mood board
//   Given a tab on 灵感板 with board X open
//   When it is refreshed
//   Then the boards page opens board X again
test('user refreshing inside a mood board returns to that board', async () => {
  const t = tab();
  const first = await t.load();
  first.store.update({ view: 'boards', boardOpen: BOARD });
  const reloaded = await t.load();
  assert.equal(reloaded.store.getState().view, 'boards');
  assert.deepEqual(reloaded.store.getState().boardTarget, { boardId: BOARD });
  // When the user goes back to the board list, Then a refresh shows the list.
  reloaded.store.update({ boardOpen: undefined });
  assert.doesNotMatch(t.url.search, /board=/);
});

// Scenario: user refreshes on a project deleted meanwhile
//   Given a tab showing project B, which another window then deletes
//   When the tab is refreshed
//   Then it says B can no longer be opened and does not jump to the last selected project
test('user refreshing on a deleted project is told so, not moved to another project', async () => {
  const projects = [A, B];
  const t = tab({ projects });
  (await t.load()).openProject(B); await settle();
  projects.splice(projects.indexOf(B), 1);
  const reloaded = await t.load();
  assert.equal(reloaded.store.getState().selection, undefined);
  assert.match(reloaded.store.getState().error, /项目不存在/);
  assert.doesNotMatch(t.url.search, /project=/);
});

// The open-project answer waits until the test lets it go, so the surface can be observed mid-open.
const held = () => {
  let release, fail;
  const pending = new Promise((resolve, reject) => { release = resolve; fail = reject; });
  return { answer: () => pending, release: () => release(), fail: error => fail(error) };
};
const watchBusy = surface => { const seen = []; surface.store.subscribe(() => seen.push(surface.store.getState().busy)); return seen; };

// Scenario: user clicks the project already open in the editor again, as many times as they like
//   Given project A open in the editor
//   When they click A in the sidebar again while its re-read is still on its way
//   Then A is read again, but the workspace never turns busy (no control dims, nothing says 正在提交), and A stays open
test('user re-clicking the open project refreshes it quietly, never turning the workspace busy', async () => {
  const gate = held();
  const t = tab({ answer: id => id === A ? gate.answer() : undefined });
  const surface = await t.load();
  const busy = watchBusy(surface);
  surface.openProject(A); surface.openProject(A); await settle();
  assert.equal(surface.store.getState().busy, false, 'no busy state while the open project is re-read');
  gate.release(); await settle();
  assert.deepEqual(t.opened.filter(id => id === A).length >= 2, true, 'the open project is still read again');
  assert.ok(!busy.includes(true), `busy was ${JSON.stringify(busy)}`);
  assert.equal(surface.store.getState().selection.projectId, A);
});

// Scenario: the quiet re-read of the open project fails
//   Given project A open in the editor
//   When the user clicks A again and the service cannot read it
//   Then the error is shown and A stays open
test('user re-clicking the open project is told when it cannot be read, and keeps it open', async () => {
  const gate = held();
  const t = tab({ answer: id => id === A ? gate.answer() : undefined });
  const surface = await t.load();
  surface.openProject(A); await settle();
  gate.fail(new Error('本机服务暂时不可用')); await settle();
  assert.match(surface.store.getState().error, /本机服务暂时不可用/);
  assert.equal(surface.store.getState().selection.projectId, A);
  assert.equal(surface.store.getState().busy, false);
});

// Scenario: user opens another project
//   Given project A open in the editor
//   When they open B and its read is still on its way
//   Then the workspace waits as opening (busy, marked as opening, so nothing claims a submission), then shows B
test('user opening another project waits as opening, not as a submission', async () => {
  const gate = held();
  const t = tab({ answer: id => id === B ? gate.answer() : undefined });
  const surface = await t.load();
  surface.openProject(B); await settle();
  assert.deepEqual({ busy: surface.store.getState().busy, opening: surface.store.getState().opening }, { busy: true, opening: true });
  gate.release(); await settle();
  assert.deepEqual({ busy: surface.store.getState().busy, opening: surface.store.getState().opening, project: surface.store.getState().selection.projectId },
    { busy: false, opening: false, project: B });
});
