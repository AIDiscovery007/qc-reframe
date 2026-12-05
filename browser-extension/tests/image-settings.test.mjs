import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createImageSettingsStore } from '../bridge/image-settings.ts';

const OPENAI = 'https://api.openai.com/v1', GEMINI = 'https://generativelanguage.googleapis.com/v1beta';

/** A catalog keyed by API key: each fixture key lists its own models, an unknown key is refused like a 401. */
function fakeCatalog(catalogs = { 'synthetic-gpt-key': ['gpt-image-2', 'gpt-image-2.5'], 'synthetic-gemini-key': ['gemini-3.1-flash-image', 'nano-banana-pro'], 'synthetic-second-key': ['gpt-image-2.6-flare'] }) {
  const calls = [];
  const read = async ({ provider, baseUrl, apiKey, signal }) => {
    calls.push({ provider, baseUrl, apiKey });
    signal?.throwIfAborted();
    if (!Object.hasOwn(catalogs, apiKey)) throw Object.assign(new Error('API Key 无效或无权读取模型列表（HTTP 401），未保存。'), { status: 400 });
    return [...catalogs[apiKey]];
  };
  return { read, calls, catalogs };
}

async function setup(t, catalog = fakeCatalog()) {
  const dataDir = await mkdtemp(join(tmpdir(), 'reframe-image-settings-test-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  return { dataDir, path: join(dataDir, 'image-settings.json'), readCatalog: catalog.read, catalog };
}

const add = (store, provider, apiKey, extra = {}) => store.updateKeys({ action: 'add', provider, label: extra.label ?? apiKey, baseUrl: extra.baseUrl ?? (provider === 'openai' ? OPENAI : GEMINI), apiKey });
const keyOf = (view, provider, label) => view.configs[provider].keys.find(key => key.label === label);

test('user defaults to Codex with empty key lists and no file', async t => {
  // Given no settings, When settings open, Then Codex stays selected, both API channels list no keys, and nothing is written.
  const options = await setup(t);
  const store = await createImageSettingsStore(options);
  assert.deepEqual(store.selection(), { provider: 'codex' });
  assert.deepEqual(store.view(), { provider: 'codex', configs: {
    magpie: { baseUrl: 'http://127.0.0.1:3425/v1', model: '' },
    openai: { defaultBaseUrl: OPENAI, keys: [], selected: null },
    gemini: { defaultBaseUrl: GEMINI, keys: [], selected: null },
  } });
  assert.deepEqual(await readdir(options.dataDir), []);
});

test('user adds a key and sees its models while the key itself is never returned', async t => {
  // Given the Gemini channel, When a valid key is added, Then it lists its catalog models with only a masked hint, privately stored.
  const options = await setup(t);
  const store = await createImageSettingsStore(options);
  const view = await add(store, 'gemini', 'synthetic-gemini-key', { label: 'Gemini 组', baseUrl: 'https://relay.example/v1beta/' });
  const key = keyOf(view, 'gemini', 'Gemini 组');
  assert.deepEqual({ ...key, id: undefined, checkedAt: undefined }, { id: undefined, checkedAt: undefined, label: 'Gemini 组', baseUrl: 'https://relay.example/v1beta', keyHint: '••••-key',
    models: [{ id: 'gemini-3.1-flash-image', source: 'catalog' }, { id: 'nano-banana-pro', source: 'catalog' }] });
  assert.match(key.checkedAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(options.catalog.calls, [{ provider: 'gemini', baseUrl: 'https://relay.example/v1beta', apiKey: 'synthetic-gemini-key' }]);
  assert.equal(JSON.stringify(view).includes('synthetic-gemini-key'), false);
  assert.equal(view.configs.gemini.selected, null, 'adding a key does not choose a model for the user');
  assert.equal((await stat(options.path)).mode & 0o777, 0o600);
  assert.deepEqual((await createImageSettingsStore(options)).view(), store.view());
});

test('user adding an invalid key keeps everything as it was', async t => {
  // Given a saved key, When a key the service refuses is added, Then the error is shown and nothing is written.
  const options = await setup(t);
  const store = await createImageSettingsStore(options);
  await add(store, 'openai', 'synthetic-gpt-key');
  const before = await readFile(options.path, 'utf8');
  await assert.rejects(add(store, 'openai', 'synthetic-refused-key'), error => /HTTP 401/.test(error.message) && !error.message.includes('synthetic-refused-key'));
  await assert.rejects(add(store, 'openai', 'synthetic-gpt-key'), { status: 409 }, 'the same key at the same address is added once');
  assert.equal(await readFile(options.path, 'utf8'), before);
  assert.equal(store.view().configs.openai.keys.length, 1);
});

test('user picks a model under a second key and generation follows that key', async t => {
  // Given two OpenAI-compatible keys, When a model under the second key is chosen, Then the selection carries that key's address and secret.
  const store = await createImageSettingsStore(await setup(t));
  await add(store, 'openai', 'synthetic-gpt-key', { label: 'A' });
  const view = await add(store, 'openai', 'synthetic-second-key', { label: 'B', baseUrl: 'https://relay.example/v1' });
  const b = keyOf(view, 'openai', 'B');
  await assert.rejects(store.save({ provider: 'openai', keyId: b.id, model: 'gpt-image-2' }), { status: 400 }, 'a model is chosen only under the key that lists it');
  const saved = await store.save({ provider: 'openai', keyId: b.id, model: 'gpt-image-2.6-flare' });
  assert.deepEqual(saved.configs.openai.selected, { keyId: b.id, model: 'gpt-image-2.6-flare' });
  assert.deepEqual(store.selection(), { provider: 'openai', keyId: b.id, keyLabel: 'B', baseUrl: 'https://relay.example/v1', model: 'gpt-image-2.6-flare', apiKey: 'synthetic-second-key' });
  assert.equal(store.ready(), true);
  await store.save({ provider: 'codex' });
  await store.save({ provider: 'openai' });
  assert.equal(store.selection().keyLabel, 'B', 'switching channels keeps each channel\'s key and model');
});

test('user removing the selected key clears the choice but not earlier snapshots', async t => {
  // Given a selected key, When it is removed, Then the channel has no selection and generation is refused, while a taken snapshot is unchanged.
  const store = await createImageSettingsStore(await setup(t));
  const id = keyOf(await add(store, 'gemini', 'synthetic-gemini-key', { label: 'G' }), 'gemini', 'G').id;
  await store.save({ provider: 'gemini', keyId: id, model: 'nano-banana-pro' });
  const snapshot = store.selection();
  const view = await store.updateKeys({ action: 'remove', provider: 'gemini', keyId: id });
  assert.deepEqual(view.configs.gemini, { defaultBaseUrl: GEMINI, keys: [], selected: null });
  assert.equal(store.ready(), false);
  assert.throws(() => store.selection(), error => error.status === 409 && /添加 API Key/.test(error.message));
  assert.equal(snapshot.apiKey, 'synthetic-gemini-key');
  await assert.rejects(store.updateKeys({ action: 'remove', provider: 'gemini', keyId: id }), { status: 404 });
});

test('user refreshing a key keeps manual models and flags a selected model that vanished', async t => {
  // Given a selected catalog model and a manual model, When the catalog drops the selected one, Then the choice stays but generation is refused.
  const options = await setup(t), store = await createImageSettingsStore(options);
  const id = keyOf(await add(store, 'openai', 'synthetic-gpt-key', { label: 'A' }), 'openai', 'A').id;
  await store.updateKeys({ action: 'add-model', provider: 'openai', keyId: id, model: 'my-private-image' });
  await assert.rejects(store.updateKeys({ action: 'add-model', provider: 'openai', keyId: id, model: 'gpt-image-2' }), { status: 409 });
  await store.save({ provider: 'openai', keyId: id, model: 'gpt-image-2.5' });
  options.catalog.catalogs['synthetic-gpt-key'] = ['gpt-image-2', 'my-private-image'];
  const view = await store.updateKeys({ action: 'refresh', provider: 'openai', keyId: id });
  assert.deepEqual(keyOf(view, 'openai', 'A').models, [{ id: 'gpt-image-2', source: 'catalog' }, { id: 'my-private-image', source: 'manual' }], 'a model added by hand stays manual when the catalog lists it too');
  assert.deepEqual(view.configs.openai.selected, { keyId: id, model: 'gpt-image-2.5' });
  assert.equal(store.ready(), false);
  assert.throws(() => store.selection(), error => error.status === 409 && /已不在「A」的模型列表中/.test(error.message));
  await store.updateKeys({ action: 'add-model', provider: 'openai', keyId: id, model: 'gpt-image-2.5' });
  assert.equal(store.selection().model, 'gpt-image-2.5', 'adding the model back by hand makes the choice usable again');
  const removed = await store.updateKeys({ action: 'remove-model', provider: 'openai', keyId: id, model: 'gpt-image-2.5' });
  assert.equal(keyOf(removed, 'openai', 'A').models.some(model => model.id === 'gpt-image-2.5'), false);
  await assert.rejects(store.updateKeys({ action: 'remove-model', provider: 'openai', keyId: id, model: 'gpt-image-2' }), { status: 400 }, 'catalog models leave only by refreshing');
  const renamed = await store.updateKeys({ action: 'rename', provider: 'openai', keyId: id, label: 'GPT 组' });
  assert.equal(renamed.configs.openai.keys[0].label, 'GPT 组');
});

test('user keeps a model added by hand after the catalog lists it and then drops it again', async t => {
  // Given a manual model, When one refresh lists it and the next omits it, Then it is still there, still manual and still usable.
  const options = await setup(t), store = await createImageSettingsStore(options);
  const id = keyOf(await add(store, 'openai', 'synthetic-gpt-key', { label: 'A' }), 'openai', 'A').id;
  await store.updateKeys({ action: 'add-model', provider: 'openai', keyId: id, model: 'my-private-image' });
  await store.save({ provider: 'openai', keyId: id, model: 'my-private-image' });
  options.catalog.catalogs['synthetic-gpt-key'] = ['gpt-image-2', 'my-private-image'];
  await store.updateKeys({ action: 'refresh', provider: 'openai', keyId: id });
  options.catalog.catalogs['synthetic-gpt-key'] = ['gpt-image-2'];
  const view = await store.updateKeys({ action: 'refresh', provider: 'openai', keyId: id });
  assert.deepEqual(keyOf(view, 'openai', 'A').models.find(model => model.id === 'my-private-image'), { id: 'my-private-image', source: 'manual' });
  assert.equal(store.selection().model, 'my-private-image');
});

test('user keeps models added by hand when a refresh lists as many models as a key may hold', async t => {
  // Given a selected manual model, When the catalog alone fills the limit, Then catalog entries give way and the manual model stays usable.
  const options = await setup(t), store = await createImageSettingsStore(options);
  const id = keyOf(await add(store, 'openai', 'synthetic-gpt-key', { label: 'A' }), 'openai', 'A').id;
  await store.updateKeys({ action: 'add-model', provider: 'openai', keyId: id, model: 'my-private-image' });
  await store.save({ provider: 'openai', keyId: id, model: 'my-private-image' });
  options.catalog.catalogs['synthetic-gpt-key'] = Array.from({ length: 500 }, (_, index) => `catalog-model-${String(index).padStart(3, '0')}`);
  const models = keyOf(await store.updateKeys({ action: 'refresh', provider: 'openai', keyId: id }), 'openai', 'A').models;
  assert.equal(models.length, 500);
  assert.deepEqual(models.at(-1), { id: 'my-private-image', source: 'manual' });
  assert.equal(store.ready(), true);
  assert.equal((await createImageSettingsStore({ dataDir: options.dataDir })).ready(), true);
});

test('user adding models from two windows at once cannot pass the per-key limit', async t => {
  // Given a key one model short of the limit, When two windows each add a different model at once, Then one is refused and the file still loads.
  const full = Array.from({ length: 499 }, (_, index) => `catalog-model-${String(index).padStart(3, '0')}`);
  const options = await setup(t, fakeCatalog({ 'synthetic-full-key': full })), store = await createImageSettingsStore(options);
  const id = keyOf(await add(store, 'openai', 'synthetic-full-key', { label: 'Full' }), 'openai', 'Full').id;
  const results = await Promise.allSettled(['manual-a', 'manual-b'].map(model => store.updateKeys({ action: 'add-model', provider: 'openai', keyId: id, model })));
  assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(results.find(result => result.status === 'rejected').reason.status, 409);
  const reopened = await createImageSettingsStore({ dataDir: options.dataDir });
  assert.equal(keyOf(reopened.view(), 'openai', 'Full').models.length, 500);
});

test('user refreshing a key that was removed meanwhile changes nothing', async t => {
  // Given a refresh whose catalog read is still running, When the key is removed first, Then the late catalog is discarded.
  let release;
  const catalog = fakeCatalog();
  const options = await setup(t, { ...catalog, read: async args => { if (release === undefined) return catalog.read(args); await release; return catalog.read(args); } });
  const store = await createImageSettingsStore(options);
  const id = keyOf(await add(store, 'openai', 'synthetic-gpt-key', { label: 'A' }), 'openai', 'A').id;
  let open; release = new Promise(resolve => { open = resolve; });
  const refresh = store.updateKeys({ action: 'refresh', provider: 'openai', keyId: id });
  await store.updateKeys({ action: 'remove', provider: 'openai', keyId: id });
  open();
  await assert.rejects(refresh, { status: 404 });
  assert.deepEqual(store.view().configs.openai.keys, []);
});

test('user upgrading with a legacy single-key config sees it as the default key, still selected', async t => {
  // Given settings saved by an earlier version, When they load, Then the key becomes 默认 Key with its model chosen, and the file changes only on the next save.
  const options = await setup(t);
  const legacy = JSON.stringify({ provider: 'gemini', configs: {
    openai: { baseUrl: OPENAI, model: 'draft-only', apiKey: '' },
    gemini: { baseUrl: 'https://relay.example/v1beta', model: 'gemini-3.1-flash-image', apiKey: 'synthetic-legacy-key' },
    magpie: { baseUrl: 'http://127.0.0.1:3425/v1', model: '' } } });
  await writeFile(options.path, legacy, { mode: 0o600 });
  const store = await createImageSettingsStore(options);
  assert.deepEqual(store.view().configs.gemini, { defaultBaseUrl: GEMINI, selected: { keyId: 'legacy', model: 'gemini-3.1-flash-image' }, keys: [
    { id: 'legacy', label: '默认 Key', baseUrl: 'https://relay.example/v1beta', keyHint: '••••-key', models: [{ id: 'gemini-3.1-flash-image', source: 'manual' }], checkedAt: null }] });
  assert.deepEqual(store.view().configs.openai, { defaultBaseUrl: OPENAI, keys: [], selected: null }, 'a legacy draft without a key has nothing to keep');
  assert.deepEqual(store.selection(), { provider: 'gemini', keyId: 'legacy', keyLabel: '默认 Key', baseUrl: 'https://relay.example/v1beta', model: 'gemini-3.1-flash-image', apiKey: 'synthetic-legacy-key' });
  assert.equal(await readFile(options.path, 'utf8'), legacy);
  await store.save({ provider: 'gemini' });
  const written = JSON.parse(await readFile(options.path, 'utf8'));
  assert.equal(written.version, 2);
  assert.deepEqual((await createImageSettingsStore(options)).selection(), store.selection());
});

test('user requests with malformed fields leave saved settings untouched', async t => {
  // Given a saved key, When invalid selections or key operations are submitted, Then each fails before any catalog read or write.
  const options = await setup(t), store = await createImageSettingsStore(options);
  const id = keyOf(await add(store, 'openai', 'synthetic-gpt-key', { label: 'A' }), 'openai', 'A').id;
  await store.save({ provider: 'openai', keyId: id, model: 'gpt-image-2' });
  const oldBytes = await readFile(options.path, 'utf8'), reads = options.catalog.calls.length;
  for (const request of [null, [], 'openai', {}, { provider: 'unknown' }, { provider: 'toString' },
    { provider: 'codex', model: 'ignored' }, { provider: 'openai', extra: true }, { provider: 'openai', apiKey: 'synthetic-gpt-key' },
    { provider: 'openai', keyId: id }, { provider: 'openai', model: 'gpt-image-2' }, { provider: 'openai', keyId: 'missing', model: 'gpt-image-2' },
    { provider: 'openai', keyId: id, model: 'bad\nmodel' }, { provider: 'openai', baseUrl: OPENAI }])
    await assert.rejects(store.save(request), error => error.status === 400 || error.status === 404);
  for (const request of [null, { action: 'add' }, { action: 'explode', provider: 'openai' }, { action: 'add', provider: 'magpie', label: 'x', baseUrl: OPENAI, apiKey: 'k' },
    ...['file:///tmp/api', 'http://example.test', 'https://user:pass@example.test', 'https://example.test/?key=x', 'https://example.test/#hash', 'https://example.test/space path', 'not-a-url', '', null]
      .map(baseUrl => ({ action: 'add', provider: 'openai', label: 'x', baseUrl, apiKey: 'synthetic-new-key' })),
    ...['bad\r\nkey', 'has space', '', 12, null].map(apiKey => ({ action: 'add', provider: 'openai', label: 'x', baseUrl: OPENAI, apiKey })),
    ...['', ' ', 'x'.repeat(61), 'bad\nlabel', 3].map(label => ({ action: 'add', provider: 'openai', label, baseUrl: OPENAI, apiKey: 'synthetic-new-key' })),
    { action: 'add', provider: 'openai', label: 'x', baseUrl: OPENAI, apiKey: 'synthetic-new-key', extra: 1 },
    { action: 'rename', provider: 'openai', keyId: id, label: '' }, { action: 'add-model', provider: 'openai', keyId: id, model: 'x'.repeat(257) },
    { action: 'refresh', provider: 'openai', keyId: id, apiKey: 'swap' }])
    await assert.rejects(store.updateKeys(request), { status: 400 });
  assert.equal(options.catalog.calls.length, reads);
  assert.equal(await readFile(options.path, 'utf8'), oldBytes);
  assert.equal(store.selection().apiKey, 'synthetic-gpt-key');
});

test('user can add keys for loopback HTTP gateways with custom endpoint paths', async t => {
  // Given a local gateway, When its HTTP address is used for a key, Then generation uses the complete configured endpoint path.
  const catalog = fakeCatalog({ 'synthetic-local-key': ['local-image'] });
  const store = await createImageSettingsStore(await setup(t, catalog));
  for (const [index, baseUrl] of ['http://localhost:43199/gateway/v1', 'http://127.0.0.1:43199/v1', 'http://127.1.2.3/v1', 'http://[::1]:43199/v1'].entries()) {
    const view = await add(store, 'openai', 'synthetic-local-key', { label: `L${index}`, baseUrl });
    await store.save({ provider: 'openai', keyId: keyOf(view, 'openai', `L${index}`).id, model: 'local-image' });
    assert.equal(store.selection().baseUrl, baseUrl);
  }
});

test('user overlapping writes land in submission order without partial files', async t => {
  // Given several overlapping writes, When a submitted request is edited afterwards, Then the original requests persist in order.
  const options = await setup(t), store = await createImageSettingsStore(options);
  const id = keyOf(await add(store, 'openai', 'synthetic-gpt-key', { label: 'A' }), 'openai', 'A').id;
  const request = { provider: 'openai', keyId: id, model: 'gpt-image-2' };
  const first = store.save(request);
  request.model = 'changed-after-submission';
  const second = store.updateKeys({ action: 'rename', provider: 'openai', keyId: id, label: 'renamed' });
  const third = store.save({ provider: 'openai', keyId: id, model: 'gpt-image-2.5' });
  await Promise.all([first, second, third]);
  assert.equal(store.selection().model, 'gpt-image-2.5');
  assert.equal(store.selection().keyLabel, 'renamed');
  assert.deepEqual((await createImageSettingsStore(options)).view(), store.view());
  assert.deepEqual(await readdir(options.dataDir), ['image-settings.json']);
});

test('user retains previous settings after a failed write and can retry saving', async t => {
  // Given saved settings, When atomic replacement fails and storage is restored, Then previous settings survive and a later save succeeds.
  const options = await setup(t), store = await createImageSettingsStore(options);
  const id = keyOf(await add(store, 'openai', 'synthetic-gpt-key', { label: 'A' }), 'openai', 'A').id;
  await store.save({ provider: 'openai', keyId: id, model: 'gpt-image-2' });
  const oldBytes = await readFile(options.path, 'utf8');
  await rename(options.path, options.path + '.backup');
  await mkdir(options.path);
  await assert.rejects(store.save({ provider: 'openai', keyId: id, model: 'gpt-image-2.5' }));
  await assert.rejects(add(store, 'gemini', 'synthetic-gemini-key'));
  await assert.rejects(store.save({ provider: 'magpie', model: 'fixture/image' }));
  assert.equal(store.selection().model, 'gpt-image-2');
  assert.equal(store.view().configs.gemini.keys.length, 0);
  assert.equal(await readFile(options.path + '.backup', 'utf8'), oldBytes);
  await rm(options.path, { recursive: true });
  await rename(options.path + '.backup', options.path);
  await store.save({ provider: 'openai', keyId: id, model: 'gpt-image-2.5' });
  assert.equal((await createImageSettingsStore(options)).selection().model, 'gpt-image-2.5');
});

test('user receives a safe error for corrupt settings while the original file is preserved', async t => {
  // Given a corrupt settings file, When settings load, Then loading fails without exposing secrets or changing the original bytes.
  const options = await setup(t);
  const channel = { keys: [], selected: null };
  const key = { id: 'k', label: 'K', baseUrl: OPENAI, apiKey: 'synthetic-secret', models: [], checkedAt: null };
  for (const bytes of ['{ synthetic-secret', 'null', JSON.stringify({ provider: 'openai', configs: {} }),
    JSON.stringify({ version: 2, provider: 'openai', configs: { openai: channel, gemini: channel, magpie: { baseUrl: 'http://127.0.0.1:3425/v1', model: '' } }, surprise: 'synthetic-secret' }),
    JSON.stringify({ version: 2, provider: 'openai', configs: { openai: { keys: [{ ...key, apiKey: 42 }], selected: null }, gemini: channel, magpie: { baseUrl: 'http://127.0.0.1:3425/v1', model: '' } } }),
    JSON.stringify({ version: 2, provider: 'openai', configs: { openai: { keys: [key, key], selected: null }, gemini: channel, magpie: { baseUrl: 'http://127.0.0.1:3425/v1', model: '' } } }),
    JSON.stringify({ version: 3, provider: 'codex', configs: {} })]) {
    await writeFile(options.path, bytes);
    await assert.rejects(createImageSettingsStore(options), error => /原文件已保留/.test(error.message) && !error.message.includes('synthetic-secret'));
    assert.equal(await readFile(options.path, 'utf8'), bytes);
  }
});

test('user saves Magpie without a supplier key while API keys stay on their channels', async t => {
  // Given an API key, When Magpie is configured and the app reopens, Then no key moves and an incomplete Magpie model stays blocked.
  const options = await setup(t), store = await createImageSettingsStore(options);
  const id = keyOf(await add(store, 'openai', 'synthetic-gpt-key', { label: 'A' }), 'openai', 'A').id;
  await store.save({ provider: 'openai', keyId: id, model: 'gpt-image-2' });
  await store.save({ provider: 'magpie', baseUrl: 'http://127.0.0.1:3425', model: '' });
  assert.equal(store.ready(), false); assert.throws(() => store.selection(), { status: 409 });
  await store.save({ provider: 'magpie', model: 'source/image-model' });
  assert.equal(store.ready(), true);
  assert.deepEqual(store.selection(), { provider: 'magpie', baseUrl: 'http://127.0.0.1:3425/v1', model: 'source/image-model' });
  const reloaded = await createImageSettingsStore(options);
  assert.deepEqual(reloaded.selection(), store.selection());
  await reloaded.save({ provider: 'openai' }); assert.equal(reloaded.selection().apiKey, 'synthetic-gpt-key');
  for (const patch of [{ apiKey: 'fake-key' }, { keyId: id }, { model: 'bare-model' }, { baseUrl: 'https://remote.example/v1' }])
    await assert.rejects(store.save({ provider: 'magpie', ...patch }), { status: 400 });
});
