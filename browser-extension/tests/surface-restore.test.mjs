import test from 'node:test';
import assert from 'node:assert/strict';
import { createCreationSurface } from '../lib/creation-surface.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));
const health = { version: '0.9.1', ready: true, serviceReady: true, skill: 'alchemy', active: 0, visibleActive: 0, hiddenProjectIds: [],
  model: 'gpt-image', agent: 'codex', projectsRevision: 'r1', generationProvider: 'codex', generationReady: true, generationModel: null };
const selection = { id: 'ref-A', projectId: 'A', image: 'A-image' };
const project = { id: 'A', inputRevision: 0, jobs: [{ id: 'a1', projectId: 'A', mode: 'style', status: 'completed', createdAt: '2026-12-01T10:00:00Z',
  result: { promptZh: '提示词', promptEn: 'prompt', negativePrompt: '' } }] };

// A freshly loaded surface. Background answers come from `answers` by message type, health rounds answer from `healthAnswers`
// in order, and the state read returns the stored selection. Polls run only when the test calls them: `poll` runs the latest
// registered one, and `readSelection` starts the surface and runs its first state read.
function refreshed({ healthAnswers, answers = {} }) {
  const rounds = [];
  const surface = createCreationSurface({
    request: async message => {
      if (message.type === 'alchemy:project-views') return {};
      if (!answers[message.type]) assert.fail(`Unexpected ${message.type}`);
      return answers[message.type](message);
    },
    query: async () => { const next = healthAnswers.shift(); if (next instanceof Error) throw next; return next; },
    readState: async () => ({ preferences: { paired: true, mode: 'style' }, selection }),
    pollWhileVisible: callback => { rounds.push(callback); return () => { rounds.splice(rounds.indexOf(callback), 1); }; },
    location: { search: '', hash: '', pathname: '/' }, history: { replaceState() {} },
    window: { addEventListener() {}, removeEventListener() {} }, extensionVersion: '0.9.1',
  });
  return {
    surface, poll: () => rounds.at(-1)(),
    async readSelection() { surface.start(); await tick(); await rounds.at(-1)(); },
    get state() { return surface.store.getState(); }, get facts() { return surface.store.derived(); },
  };
}

// Scenario: user refreshes the workspace on an open project
//   Given a refresh that restores project A on version a1
//   When the stored selection, a health round, the project and the version's reference arrive one after another
//   Then the editor is shown only once all have arrived, so the empty and loading layouts in between are never painted
//   And opening another project later keeps the editor shown with its own loading state
test('user refreshing the workspace sees the editor only once the project, its version and reference are restored', async () => {
  const f = refreshed({ healthAnswers: [health, health], answers: {
    'alchemy:project': async () => project, 'alchemy:reference': async () => ({ ...selection, id: 'a1-ref' }) } });
  assert.equal(f.state.restored, false);
  // When a health round for the not yet read selection finishes, Then the surface still waits for the selection.
  const stopEmpty = f.surface.pollHealth(); await f.poll(); stopEmpty();
  assert.equal(f.state.restored, false, 'no selection read yet');
  // When the first state read applies the stored selection, Then its project's health round is still awaited.
  await f.readSelection();
  assert.equal(f.state.restored, false, 'the finished round was for no project');
  // When the round for A reads the project, Then the shown version's reference is still awaited.
  f.surface.pollHealth('A'); await f.poll();
  assert.equal(f.facts.job.id, 'a1'); assert.equal(f.facts.restoring, true); assert.equal(f.state.restored, false);
  // When the reference arrives, Then the editor is shown.
  f.surface.restoreReference(); await tick();
  assert.equal(f.state.restored, true);
  // When the user opens another project that is still loading, Then the editor stays shown.
  f.surface.store.update({ selection: { id: 'ref-B', projectId: 'B', image: 'B-image' } });
  assert.equal(f.facts.loadingProject, true); assert.equal(f.state.restored, true);
});

// Scenario: user refreshes while the service is down or the version's reference is gone
//   Given a refresh whose health round fails, or whose reference cannot be read
//   When that failure arrives
//   Then the editor is shown with the failure, never left blank
test('user refreshing without a reachable service or a readable reference sees the editor with the failure, not a blank page', async () => {
  const offline = refreshed({ healthAnswers: [new Error('本机服务未启动')] });
  await offline.readSelection();
  offline.surface.pollHealth('A'); await offline.poll();
  assert.equal(offline.state.restored, true); assert.equal(offline.state.service.connectionText, '本机服务未启动');

  const unreadable = refreshed({ healthAnswers: [health], answers: {
    'alchemy:project': async () => project, 'alchemy:reference': async () => { throw new Error('参考图已丢失'); } } });
  await unreadable.readSelection();
  unreadable.surface.pollHealth('A'); await unreadable.poll();
  assert.equal(unreadable.state.restored, false);
  unreadable.surface.restoreReference(); await tick();
  assert.equal(unreadable.state.restored, true); assert.equal(unreadable.facts.referenceError, '参考图已丢失');
});
