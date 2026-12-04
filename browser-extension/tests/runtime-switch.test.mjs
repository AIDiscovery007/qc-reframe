import test from 'node:test';
import assert from 'node:assert/strict';
import { channelOptions, runtimeSummary, switchRuntime } from '../lib/runtime-switch.ts';
import { initialServiceStatus } from '../lib/service-health.ts';
import { initialGenerationChannel } from '../lib/generation-settings.ts';

const service = { ...initialServiceStatus, connected: true, reverseAgent: 'codex', reverseAgentLabel: 'Codex', selectedModel: 'gpt-5.5', reasoningEffort: 'high' };
const channel = provider => ({ ...initialGenerationChannel, provider, magpie: provider === 'magpie', ready: true });

test('user sees the reverse Agent, model and effort, and the image channel, as the switcher labels', () => {
  // Given a connected service with Codex at high effort and each image channel, Then the reverse label names Agent,
  // model and effort and the channel label names only the channel.
  assert.deepEqual(runtimeSummary(service, channel('codex')), { reverse: 'Codex · gpt-5.5 · high', generation: 'Codex 内置' });
  assert.equal(runtimeSummary(service, channel('magpie')).generation, 'Magpie');
  assert.equal(runtimeSummary({ ...service, reasoningEffort: null }, channel('codex')).reverse, 'Codex · gpt-5.5');
  assert.equal(runtimeSummary({ ...service, selectedModel: null, reasoningEffort: null }, channel('codex')).reverse, 'Codex · 未选择模型');
  // Given the service offline or no accepted health snapshot, Then nothing stale or guessed is shown.
  assert.equal(runtimeSummary({ ...service, connected: false }, channel('codex')), null);
  assert.equal(runtimeSummary(service, initialGenerationChannel), null);
});

test('user can pick only image channels that are configured, and Codex always', () => {
  // Given Magpie with a model, OpenAI without a key and Gemini fully configured, Then only unconfigured OpenAI is unavailable.
  const settings = { provider: 'codex', configs: { magpie: { baseUrl: 'http://127.0.0.1:3425', model: 'src/img' }, openai: { baseUrl: 'https://api.example', model: 'gpt-image', hasApiKey: false }, gemini: { baseUrl: 'https://g.example', model: 'imagen', hasApiKey: true } } };
  assert.deepEqual(channelOptions(settings).map(({ id, label, ready }) => [id, label, ready]),
    [['codex', 'Codex 内置', true], ['magpie', 'Magpie', true], ['openai', 'OpenAI 兼容', false], ['gemini', 'Gemini', true]]);
  // Given Magpie without a chosen model, Then it is unavailable too.
  assert.equal(channelOptions({ ...settings, configs: { ...settings.configs, magpie: { baseUrl: 'http://127.0.0.1:3425', model: '' } } })[1].ready, false);
});

// A bridge double: each Agent keeps its own verified model; verification runs for `polls` reads, then completes or fails.
function bridge({ agent = 'codex', catalogs, fail = false, polls = 1 } = {}) {
  const calls = [], state = { agent, catalogs: structuredClone(catalogs) };
  const catalog = id => structuredClone(state.catalogs[id]);
  let remaining = 0, pending;
  const settle = id => {
    if (!pending || --remaining > 0) return;
    const value = state.catalogs[id];
    value.verification = { ...pending, status: fail ? 'failed' : 'completed', ...(fail ? { error: '模型不可用' } : {}) };
    if (!fail) Object.assign(value, { selected: pending.model, reasoningEffort: pending.reasoningEffort });
    pending = undefined;
  };
  return {
    calls, state,
    query: async path => { calls.push(['query', path]); const id = new URLSearchParams(path.split('?')[1]).get('agent') || 'codex'; settle(id); return catalog(id); },
    request: async message => {
      calls.push([message.type, message.agent, message.model, message.reasoningEffort].filter(Boolean));
      if (message.type === 'alchemy:agent-select') { state.agent = message.agent; return { selected: message.agent, agents: [] }; }
      pending = { model: message.model, reasoningEffort: message.reasoningEffort }; remaining = polls;
      state.catalogs[message.agent].verification = { ...pending, status: 'running' };
      return catalog(message.agent);
    },
    wait: async () => {},
  };
}
const catalogs = { codex: { selected: 'gpt-5.5', reasoningEffort: 'high', models: [] }, pi: { selected: 'anthropic/opus', reasoningEffort: 'medium', models: [] } };

test('user switches to another Agent at its verified model and effort without a new verification', async () => {
  // Given Pi already verified at anthropic/opus · medium, When the user picks exactly that, Then only the Agent changes.
  const b = bridge({ catalogs });
  await switchRuntime(b, { agent: 'pi', model: 'anthropic/opus', reasoningEffort: 'medium' }, 'codex');
  assert.equal(b.state.agent, 'pi');
  assert.deepEqual(b.calls.filter(call => call[0] !== 'query'), [['alchemy:agent-select', 'pi']]);
});

test('user switches Agent and model: the new model is verified first, then the Agent is selected', async () => {
  // Given Pi verified at opus · medium, When the user picks Pi · sonnet · high, Then it is verified and only then selected.
  const b = bridge({ catalogs, polls: 2 });
  await switchRuntime(b, { agent: 'pi', model: 'anthropic/sonnet', reasoningEffort: 'high' }, 'codex');
  assert.deepEqual(b.calls.filter(call => call[0] !== 'query'), [['alchemy:model-verify', 'pi', 'anthropic/sonnet', 'high'], ['alchemy:agent-select', 'pi']]);
  assert.deepEqual([b.state.agent, b.state.catalogs.pi.selected, b.state.catalogs.pi.reasoningEffort], ['pi', 'anthropic/sonnet', 'high']);
});

test('user changes only the effort of the current Agent without selecting it again', async () => {
  const b = bridge({ catalogs });
  await switchRuntime(b, { agent: 'codex', model: 'gpt-5.5', reasoningEffort: 'low' }, 'codex');
  assert.deepEqual(b.calls.filter(call => call[0] !== 'query'), [['alchemy:model-verify', 'codex', 'gpt-5.5', 'low']]);
  assert.equal(b.state.catalogs.codex.reasoningEffort, 'low');
});

test('user whose new model fails verification keeps the original Agent and configuration', async () => {
  // Given Codex is current, When Pi · sonnet fails verification, Then the error is reported and Codex stays selected.
  const b = bridge({ catalogs, fail: true });
  await assert.rejects(switchRuntime(b, { agent: 'pi', model: 'anthropic/sonnet', reasoningEffort: 'high' }, 'codex'), /模型不可用/);
  assert.equal(b.state.agent, 'codex');
  assert.ok(!b.calls.some(call => call[0] === 'alchemy:agent-select'));
});

test('user picks a model that offers no effort levels: its default applies and the switch still completes', async () => {
  // Given a model without effort choices, When picked, Then verification sends no effort and the default it reports is accepted.
  const b = bridge({ catalogs });
  const verify = b.request;
  b.request = async message => { const value = await verify(message); if (message.type === 'alchemy:model-verify') b.state.catalogs.pi.verification.reasoningEffort = undefined; return value; };
  const settled = b.query;
  b.query = async path => { const value = await settled(path); if (value.selected === 'pi/plain') { value.reasoningEffort = 'off'; b.state.catalogs.pi.reasoningEffort = 'off'; } return value; };
  await switchRuntime(b, { agent: 'pi', model: 'pi/plain' }, 'codex');
  assert.equal(b.state.agent, 'pi');
});
