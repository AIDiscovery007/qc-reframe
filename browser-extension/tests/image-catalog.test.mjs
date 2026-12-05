import test from 'node:test';
import assert from 'node:assert/strict';
import { readImageCatalog } from '../bridge/image-catalog.ts';

const json = (value, init) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' }, ...init });

test('user adding an OpenAI-compatible key reads every model the key lists, with a bearer token and no redirects', async () => {
  // Given a relay listing image models, When the catalog is read, Then all listed IDs return sorted and unfiltered.
  const calls = [];
  const models = await readImageCatalog({ provider: 'openai', baseUrl: 'https://relay.example/v1', apiKey: 'synthetic-key',
    fetchImpl: async (url, init) => { calls.push({ url, init }); return json({ data: [{ id: 'gpt-image-2.5' }, { id: 'gpt-image-2' }, { id: 'gpt-image-2' }, { id: 'chat-model' }] }); } });
  assert.deepEqual(models, ['chat-model', 'gpt-image-2', 'gpt-image-2.5']);
  assert.equal(calls[0].url, 'https://relay.example/v1/models');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer synthetic-key');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(calls[0].init.method, 'GET');
});

test('user adding a key whose catalog pads or blanks IDs gets them trimmed, deduplicated and the blanks dropped', async () => {
  // Given IDs that differ only by surrounding spaces, or are only spaces, When read, Then they match what the settings file accepts on reload.
  const models = await readImageCatalog({ provider: 'openai', baseUrl: 'https://relay.example/v1', apiKey: 'synthetic-key',
    fetchImpl: async () => json({ data: [{ id: ' image-model ' }, { id: 'image-model' }, { id: '   ' }, { id: 'other\u3000' }] }) });
  assert.deepEqual(models, ['image-model', 'other']);
});

test('user adding a Gemini key reads only generateContent models across pages', async () => {
  // Given a paged Gemini catalog, When it is read, Then models that cannot generateContent are skipped and the models/ prefix removed.
  const calls = [];
  const pages = [
    { models: [{ name: 'models/nano-banana-pro', supportedGenerationMethods: ['generateContent'] }, { name: 'models/text-embedding', supportedGenerationMethods: ['embedContent'] }], nextPageToken: 'p2' },
    { models: [{ name: 'models/gemini-3.1-flash-image', supportedGenerationMethods: ['generateContent', 'streamGenerateContent'] }] },
  ];
  const models = await readImageCatalog({ provider: 'gemini', baseUrl: 'https://relay.example/v1beta', apiKey: 'synthetic-key',
    fetchImpl: async (url, init) => { calls.push({ url, init }); return json(pages[calls.length - 1]); } });
  assert.deepEqual(models, ['gemini-3.1-flash-image', 'nano-banana-pro']);
  assert.equal(calls[0].url, 'https://relay.example/v1beta/models?pageSize=1000');
  assert.equal(calls[1].url, 'https://relay.example/v1beta/models?pageSize=1000&pageToken=p2');
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'synthetic-key');
  assert.equal(calls[0].init.headers.Authorization, undefined);
});

for (const [status, pattern] of [[401, /API Key 无效或无权读取模型列表（HTTP 401）/], [403, /HTTP 403/], [400, /HTTP 400/], [404, /没有模型列表接口/], [429, /HTTP 429/], [500, /HTTP 500/], [302, /HTTP 302/]])
  test(`user adding a key the service answers with HTTP ${status} sees why, without vendor text or the key`, async () => {
    // Given a failing catalog request, When the key is added, Then the error names the status only.
    await assert.rejects(readImageCatalog({ provider: 'gemini', baseUrl: 'https://relay.example/v1beta', apiKey: 'synthetic-key',
      fetchImpl: async () => new Response('vendor says synthetic-key is bad', { status }) }),
    error => error.status === 400 && pattern.test(error.message) && !error.message.includes('synthetic-key') && !error.message.includes('vendor'));
  });

for (const [label, body] of [['an empty list', { data: [] }], ['no data array', { object: 'list' }], ['invalid IDs', { data: [{ id: 'bad\nid' }, { id: 7 }] }], ['broken JSON', null]])
  test(`user adding a key whose catalog has ${label} is refused with a useful message`, async () => {
    // Given an unusable catalog, When the key is added, Then it is refused instead of saved with no model.
    await assert.rejects(readImageCatalog({ provider: 'openai', baseUrl: 'https://relay.example/v1', apiKey: 'synthetic-key',
      fetchImpl: async () => body === null ? new Response('{ not json') : json(body) }), { status: 400 });
  });

test('user adding a key is refused before any request for unsafe addresses, and a network failure says so', async () => {
  // Given unsafe addresses or an unreachable host, When the catalog is read, Then nothing is fetched or the failure names the connection.
  let fetched = 0;
  for (const baseUrl of ['http://relay.example/v1', 'https://user:pass@relay.example/v1', 'https://relay.example/v1?x=1'])
    await assert.rejects(readImageCatalog({ provider: 'openai', baseUrl, apiKey: 'k', fetchImpl: async () => { fetched++; return json({ data: [{ id: 'm' }] }); } }), { status: 400 });
  assert.equal(fetched, 0);
  await assert.rejects(readImageCatalog({ provider: 'openai', baseUrl: 'https://relay.example/v1', apiKey: 'synthetic-key', fetchImpl: async () => { throw new TypeError('fetch failed synthetic-key'); } }),
    error => /无法连接/.test(error.message) && !error.message.includes('synthetic-key'));
});

test('user cancelling or waiting too long on a catalog read stops it', async () => {
  // Given a stalled catalog, When the request is cancelled or times out, Then reading stops with the matching error.
  const stalled = async (_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
  const controller = new AbortController();
  const cancelled = readImageCatalog({ provider: 'openai', baseUrl: 'https://relay.example/v1', apiKey: 'k', signal: controller.signal, fetchImpl: stalled });
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  await assert.rejects(readImageCatalog({ provider: 'openai', baseUrl: 'https://relay.example/v1', apiKey: 'k', timeoutMs: 20, fetchImpl: stalled }), /超时/);
});

test('user adding a key whose catalog response is oversized is refused without reading it all', async () => {
  // Given a response larger than the catalog limit, When it streams in, Then reading stops at the limit.
  let pulled = 0;
  const body = new ReadableStream({ pull(controller) { pulled++; controller.enqueue(new Uint8Array(1024 * 1024)); } });
  await assert.rejects(readImageCatalog({ provider: 'openai', baseUrl: 'https://relay.example/v1', apiKey: 'k', fetchImpl: async () => new Response(body) }), /超过大小限制/);
  assert.ok(pulled < 10);
});
