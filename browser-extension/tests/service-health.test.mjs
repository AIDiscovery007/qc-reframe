import test from 'node:test';
import assert from 'node:assert/strict';
import { initialServiceStatus, pollServiceHealth } from '../lib/service-health.ts';
import { createSurfaceStore } from '../lib/surface-store.ts';

// A surface store the poller writes to; `health` and `project` answers are scripted per poll. `state` reads back what the surface shows.
function fixture({ projectId, health = [], projects = [], token = { current: 1 } } = {}) {
  const store = createSurfaceStore(), requests = [];
  let poll, applied;
  const stop = pollServiceHealth(store, {
    query: async path => { assert.equal(path, '/health'); const next = health.shift(); if (next instanceof Error) throw next; return typeof next === 'function' ? next() : next; },
    request: async message => { requests.push(message); const next = projects.shift(); return typeof next === 'function' ? next() : next; },
    pollWhileVisible: callback => { poll = callback; return () => { poll = undefined; }; },
    extensionVersion: '0.9.1',
    generation: { token: () => token.current, apply: (_health, seen) => { applied = true; return seen === token.current; }, current: seen => seen === token.current },
  }, projectId);
  const state = {
    get status() { return store.getState().service; },
    get paired() { return store.getState().preferences.paired; },
    get activity() { const { serviceBusy, activeCount, hiddenProjectIds } = store.getState(); return { busy: serviceBusy, active: activeCount, hiddenProjectIds }; },
    get dataRevision() { return store.getState().dataRevision; },
    get project() { return store.getState().project; },
    get applied() { return applied; },
    requests,
  };
  const refs = { projectRevision: store.projectRevision, deletingProjects: store.deletingProjects };
  return { state, refs, token, stop, poll: () => poll() };
}
const idle = { busy: false, active: 0, hiddenProjectIds: [] };
const ready = { version: '0.9.1', ready: true, serviceReady: true, skill: 'alchemy', active: 0, visibleActive: 0, hiddenProjectIds: [], model: 'gpt-image', agent: 'pi', projectsRevision: 'r1' };

test('user sees the reverse Agent name and effort the service reports, without a stale effort once the model is cleared', async () => {
  // Given Pi verified at high effort, When the surface polls, Then its name and effort are shown;
  // When the service later reports no verified model, Then neither model nor effort remains.
  const f = fixture({ health: [{ ...ready, agentLabel: 'Pi', reasoningEffort: 'high' }, { ...ready, agentLabel: 'Pi', model: null, reasoningEffort: null }] });
  await f.poll();
  assert.deepEqual([f.state.status.reverseAgentLabel, f.state.status.selectedModel, f.state.status.reasoningEffort], ['Pi', 'gpt-image', 'high']);
  await f.poll();
  assert.deepEqual([f.state.status.reverseAgentLabel, f.state.status.selectedModel, f.state.status.reasoningEffort], ['Pi', null, null]);
});

test('user sees the connected service version, Agent and model, with fast polling only while the service is busy', async () => {
  // Given a paired service that is idle, then running one visible task.
  const f = fixture({ health: [ready, { ...ready, active: 2, visibleActive: 1, hiddenProjectIds: ['hidden'] }, { ...ready, cliBusy: true }] });
  // When the surface polls.
  assert.equal(await f.poll(), 10_000);
  // Then status, pairing and the idle delay are shown.
  assert.deepEqual(f.state.status, { ...initialServiceStatus, connected: true, connectionText: '已连接 · alchemy', cliBusy: false, cliStatus: undefined, modelBusy: false, reverseAgent: 'pi', reverseAgentLabel: 'pi', selectedModel: 'gpt-image', reasoningEffort: null, serviceVersion: '0.9.1' });
  assert.equal(f.state.paired, true);
  assert.equal(await f.poll(), 2000);
  assert.deepEqual(f.state.activity, { busy: true, active: 1, hiddenProjectIds: ['hidden'] });
  assert.equal(await f.poll(), 2000, 'a busy CLI also keeps the fast cadence');
});

// Scenario: user runs the extension against an older local service
//   Given a service older than the extension, whose health lacks the fields this extension reads
//   When the surface polls
//   Then it is shown as connected with its version, so the upgrade notice appears, and nothing else is read from it
test('user with an older local service is shown its version for the upgrade notice, not a disconnected or broken surface', async () => {
  const f = fixture({ projectId: 'A', health: [{ version: '0.3.3', ready: true, skill: 'alchemy', active: 0, model: 'gpt-image' }] });
  assert.equal(await f.poll(), 10_000);
  assert.deepEqual(f.state.status, { ...initialServiceStatus, connected: true, connectionText: '已连接 · 本机服务需升级', serviceVersion: '0.3.3' });
  assert.equal(f.state.paired, true);
  assert.deepEqual([f.state.applied, f.state.activity, f.state.dataRevision, f.state.requests.length], [undefined, idle, '', 0]);
});

test('user without the reverse skill sees it named, not an empty library', async () => {
  // Given health that lacks the skill.
  const f = fixture({ health: [{ ...ready, ready: false, skill: '' }] });
  // When it polls.
  await f.poll();
  // Then the missing skill is reported.
  assert.equal(f.state.status.connectionText, '未找到图片逆向技能');
});

test('user keeps the open project until the bridge project revision moves', async () => {
  // Given an open project and a bridge revision that stays, then moves with an unchanged answer.
  const f = fixture({ projectId: 'A', health: [ready, ready, { ...ready, projectsRevision: 'r2' }], projects: [{ id: 'A', revision: 'p1' }, { unchanged: true, revision: 'p1' }] });
  await f.poll(); await f.poll();
  assert.equal(f.state.requests.length, 1, 'an unchanged bridge revision does not refetch');
  // When the revision moves but the project itself is unchanged.
  await f.poll();
  // Then the project is asked with its saved revision and kept.
  assert.deepEqual(f.state.requests.map(item => item.revision), [undefined, 'p1']);
  assert.equal(f.state.project.revision, 'p1');
});

test('user mutations started during a poll are not overwritten by that older poll', async () => {
  // Given a health read that resolves after a local project mutation began.
  let f;
  f = fixture({ projectId: 'A', health: [() => { f.refs.projectRevision.current++; return { ...ready, active: 1 }; }, ready],
    projects: [{ id: 'A', revision: 'before-mutation' }, { id: 'A', revision: 'after-mutation' }] });
  // When the poll completes.
  await f.poll();
  // Then status still updates, but activity and the project answer are left to the newer mutation.
  assert.equal(f.state.status.connected, true);
  assert.deepEqual(f.state.activity, idle, 'the busy count read before the mutation is not shown');
  assert.equal(f.state.project, undefined);
  // And the next poll at the same bridge revision still refetches, because the dropped answer was never adopted.
  await f.poll();
  assert.equal(f.state.requests.length, 2);
  assert.equal(f.state.project.revision, 'after-mutation');
  assert.deepEqual(f.state.activity, idle);
});

test('user deleting projects sees neither revision nor project refreshes until deletion settles', async () => {
  // Given a deletion in progress.
  const f = fixture({ projectId: 'A', health: [ready] });
  f.refs.deletingProjects.current = true;
  // When health arrives.
  await f.poll();
  // Then neither the library revision nor the open project is reloaded mid-deletion.
  assert.equal(f.state.dataRevision, '');
  assert.deepEqual(f.state.requests, []);
});

test('user sees the service as disconnected on failure, except for reads made under superseded settings or after leaving', async () => {
  // Given three failing health reads, the last still in flight when the surface leaves.
  let rejectLate;
  const f = fixture({ health: [new Error('本机服务未启动'), () => { f.token.current++; throw new Error('stale failure'); },
    () => new Promise((_resolve, reject) => { rejectLate = reject; })] });
  // When the first fails under current settings.
  assert.equal(await f.poll(), 10_000);
  // Then the error is shown as disconnected.
  assert.equal(f.state.status.connected, false); assert.equal(f.state.status.connectionText, '本机服务未启动');
  // When image settings change while the second read is pending, its failure is dropped.
  await f.poll();
  assert.equal(f.state.status.connectionText, '本机服务未启动');
  // When the surface leaves while a read is in flight, its failure changes nothing.
  const pending = f.poll(); f.stop();
  rejectLate(new Error('late failure')); await pending;
  assert.equal(f.state.status.connectionText, '本机服务未启动');
});

test('user leaving a project discards a project answer that arrives afterwards', async () => {
  // Given a project request that resolves after the surface cleaned up.
  let f, release;
  f = fixture({ projectId: 'A', health: [ready], projects: [() => new Promise(resolve => { release = resolve; })] });
  const pending = f.poll();
  await new Promise(resolve => setImmediate(resolve));
  // When the surface stops, then the late project arrives.
  f.stop(); release({ id: 'A', revision: 'late' }); await pending;
  // Then the late project is not shown.
  assert.equal(f.state.project, undefined);
});
