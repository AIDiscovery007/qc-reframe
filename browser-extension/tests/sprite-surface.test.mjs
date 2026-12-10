import test from 'node:test';
import assert from 'node:assert/strict';
import { createCreationSurface } from '../lib/creation-surface.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };
const health = { version: '0.9.1', ready: true, serviceReady: true, skill: 'alchemy', active: 0, visibleActive: 0, hiddenProjectIds: [],
  model: 'gpt-image', agent: 'codex', projectsRevision: 'r1', generationProvider: 'codex', generationReady: true, generationModel: null };
const settings = { view: 'platformer', action: '挥手', frameCount: 6 };
const selection = { id: 'ref-S', projectId: 'S', image: 'S-image', inputRevision: 1, inputs: { sprite: { sprite: settings } }, inputVersions: {} };
const project = { id: 'S', inputRevision: 1, jobs: [] };

// A 互动精灵 project open on the canvas. The fake service commits an input save as soon as it receives it but answers
// only when the test says so, and refuses a start made from an older input revision, as the real service does.
async function openSprite(t) {
  const service = { revision: 1, saves: [], starts: [], answerSave: undefined };
  const rounds = [];
  const answers = {
    'alchemy:project-views': async () => ({ S: { mode: 'sprite', inputRevision: 1, versions: {} } }),
    'alchemy:project': async () => project,
    'alchemy:project-reference': async () => selection,
    'alchemy:update-project-input': message => {
      service.saves.push(message); service.revision++;
      return new Promise((resolve, reject) => { service.answerSave = { resolve, reject }; });
    },
    'alchemy:start': async message => {
      service.starts.push(message);
      if (message.inputRevision !== service.revision) throw new Error('项目输入已变化，请重试');
      const job = { id: 'sp1', projectId: 'S', mode: 'sprite', status: 'running', createdAt: '2026-12-11T00:00:00Z', sprite: message.sprite };
      return { selection: { ...selection, id: 'sp1-ref' }, job,
        currentSelection: { ...selection, inputRevision: service.revision + 1, inputs: { sprite: { sprite: message.sprite } }, inputVersions: { sprite: 'sp1' } } };
    },
  };
  const surface = createCreationSurface({
    request: async message => {
      if (!answers[message.type]) assert.fail(`Unexpected ${message.type}`);
      return answers[message.type](message);
    },
    query: async () => health,
    readState: async () => ({ preferences: { paired: true, mode: 'sprite' }, selection }),
    pollWhileVisible: callback => { rounds.push(callback); return () => { rounds.splice(rounds.indexOf(callback), 1); }; },
    location: { search: '', hash: '', pathname: '/' }, history: { replaceState() {} },
    window: { addEventListener() {}, removeEventListener() {} }, extensionVersion: '0.9.1',
  });
  surface.start(); await tick(); await rounds.at(-1)();
  surface.pollHealth('S'); await rounds.at(-1)();
  surface.hydrateInput(); surface.restoreReference(); await settle();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = { surface, service, get state() { return surface.store.getState(); }, get facts() { return surface.store.derived(); } };
  assert.equal(f.facts.mode, 'sprite');
  assert.equal(f.facts.context.sprite.action, '挥手');
  assert.equal(f.facts.reverseAction.reverseDisabled, false, 'the shown settings can start a sprite');
  // The user changes the action; once the edit settles its quiet save goes out and is still unanswered.
  surface.inputs.changeSprite({ action: '原地跳跃' });
  t.mock.timers.tick(400); await settle();
  assert.equal(service.saves.length, 1, 'the settings save is in flight');
  return f;
}

test('user: Given a sprite settings save still in flight, When they start the reverse, Then it waits for that save and starts from the input it saved', async t => {
  const f = await openSprite(t);
  f.surface.reverse(false); await settle();
  assert.equal(f.service.starts.length, 0, 'the reverse does not race the save');
  f.service.answerSave.resolve({ ...selection, inputRevision: 2, inputs: { sprite: { sprite: { ...settings, action: '原地跳跃' } } }, inputVersions: { sprite: 'new' } });
  await settle();
  assert.equal(f.service.starts.length, 1, 'the reverse starts once the save is answered');
  assert.equal(f.service.starts[0].inputRevision, 2);
  assert.equal(f.service.starts[0].sprite.action, '原地跳跃');
  assert.equal(f.state.error, '');
  assert.equal(f.facts.job?.id, 'sp1', 'the started task is opened');
});

test('user: Given a sprite settings save that fails, When they had started the reverse meanwhile, Then nothing starts and the failure is shown', async t => {
  const f = await openSprite(t);
  f.surface.reverse(false); await settle();
  f.service.answerSave.reject(new Error('项目输入保存失败'));
  await settle();
  assert.equal(f.service.starts.length, 0, 'a reverse is not started from an input that failed to save');
  assert.equal(f.state.error, '项目输入保存失败');
  assert.equal(f.state.busy, false, 'the surface is usable again');
});
