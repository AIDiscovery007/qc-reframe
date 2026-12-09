import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as unknownValue from '../lib/unknown-value.ts';

const compile = async path => ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const tones = {};
runInNewContext(await compile('../lib/task-reminders.ts'), { exports: tones });
const audioCode = await compile('../entrypoints/reminder-audio/main.ts');
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness() {
  let listener, mode = 'success';
  const players = [], timers = new Set();
  class Audio {
    constructor(url) { this.url = url; players.push(this); }
    async play() {
      if (mode === 'blocked') throw new Error('autoplay');
      if (mode === 'error') queueMicrotask(() => this.onerror?.());
      if (mode === 'success') queueMicrotask(() => this.onended?.());
    }
    pause() { this.paused = true; }
    removeAttribute(name) { if (name === 'src') this.url = ''; }
    load() { this.released = true; }
  }
  const browser = { runtime: { id: 'test', getURL: path => `chrome-extension://test${path}`, onMessage: { addListener(fn) { listener = fn; } } } };
  runInNewContext(audioCode, { Audio, exports: {}, setTimeout: fn => { timers.add(fn); return fn; }, clearTimeout: fn => timers.delete(fn),
    require: name => name === 'wxt/browser' ? { browser } : name === '../../lib/unknown-value.ts' ? unknownValue : tones });
  return { players, timers, setMode(next) { mode = next; }, listener: (...args) => listener(...args),
    send: (volume = 30, extra = {}) => new Promise((resolve, reject) => listener({ type: 'alchemy:reminder-audio', preferences: { volume, ...extra } }, { id: 'test' }, value => value.error ? reject(new Error(value.error)) : resolve(value))),
  };
}

test('the one completion sound ships unchanged in the build, alone, with bounded playback gain', async () => {
  const sound = tones.REMINDER_SOUND;
  assert.equal(sound.file, 'Calm.ogg');
  const source = await readFile(new URL(`../public/sounds/akx/${sound.file}`, import.meta.url));
  assert.equal(source.subarray(0, 4).toString(), 'OggS');
  assert.deepEqual(await readFile(new URL(`../.output/chrome-mv3/sounds/akx/${sound.file}`, import.meta.url)), source);
  assert.ok(sound.gain > 0 && sound.gain <= 1);
  const bundled = (await readdir(new URL('../.output/chrome-mv3/sounds/akx/', import.meta.url))).filter(name => name.endsWith('.ogg'));
  assert.deepEqual(bundled, [sound.file]);
});

test('user: Given sound is on When a reminder or preview plays Then the completion sound plays at user volume, whatever tone an old page sends, and its player is released', async () => {
  const h = harness();
  for (const extra of [{}, { tone: 'koto' }, { tone: '../../private' }]) {
    h.setMode('hold');
    const pending = h.send(60, extra), player = h.players.at(-1);
    assert.equal(player.url, `chrome-extension://test/sounds/akx/${tones.REMINDER_SOUND.file}`);
    assert.equal(player.volume, .6 * tones.REMINDER_SOUND.gain);
    player.onended(); await pending;
    assert.equal(player.paused, true); assert.equal(player.released, true);
    assert.equal(player.onended, null); assert.equal(player.onerror, null);
    assert.equal(h.timers.size, 0);
  }
});

test('invalid inputs fail before any audio resource is created; foreign messages are ignored', async () => {
  const h = harness();
  for (const volume of [-1, 101, NaN, '30', 2.5, null]) await assert.rejects(h.send(volume), /无效/);
  assert.equal(h.players.length, 0);
  assert.equal(h.listener({ type: 'alchemy:reminder-audio' }, { id: 'foreign' }, () => assert.fail()), undefined);
});

test('zero volume and concurrent requests stay silent without unlocking the active sound', async () => {
  const h = harness(); await h.send(0); assert.equal(h.players.length, 0);
  h.setMode('hold');
  const first = h.send(); await h.send(60); await h.send(100);
  assert.equal(h.players.length, 1);
  h.players[0].onended(); await first;
  h.setMode('success'); await h.send(); assert.equal(h.players.length, 2);
});

for (const mode of ['blocked', 'error', 'timeout']) test(`${mode} releases resources and allows retry`, async () => {
  const h = harness(); h.setMode(mode);
  const pending = assert.rejects(h.send(), /阻止|读取失败|超时/);
  if (mode === 'timeout') { await tick(); for (const timer of h.timers) timer(); }
  await pending;
  assert.equal(h.players[0].released, true); assert.equal(h.timers.size, 0);
  h.setMode('success'); await h.send(); assert.equal(h.players.length, 2);
});
