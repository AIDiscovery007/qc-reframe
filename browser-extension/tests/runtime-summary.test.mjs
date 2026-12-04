import test from 'node:test';
import assert from 'node:assert/strict';
import { runtimeSummary } from '../lib/runtime-summary.ts';
import { initialServiceStatus } from '../lib/service-health.ts';
import { initialGenerationChannel } from '../lib/generation-settings.ts';

const service = { ...initialServiceStatus, connected: true, reverseAgent: 'codex', reverseAgentLabel: 'Codex', selectedModel: 'gpt-5.5', reasoningEffort: 'high' };
const channel = provider => ({ ...initialGenerationChannel, provider, magpie: provider === 'magpie', ready: true });

test('user sees the reverse Agent, model and effort with the image channel in one compact summary', () => {
  // Given a connected service with Codex at high effort and each image channel, When the sidebar summarizes it,
  // Then the reverse line names Agent, model and effort, and the image line names only the channel.
  assert.deepEqual(runtimeSummary(service, channel('codex')), { reverse: 'Codex · gpt-5.5 · high', generation: 'Codex 内置' });
  assert.equal(runtimeSummary(service, channel('magpie')).generation, 'Magpie');
  assert.equal(runtimeSummary(service, channel('openai')).generation, 'OpenAI 兼容');
  assert.equal(runtimeSummary(service, channel('gemini')).generation, 'Gemini');
});

test('user sees no effort when the model uses its default, and a prompt to choose when no model is verified', () => {
  // Given no explicit effort, Then only Agent and model; Given no verified model, Then the line asks for a choice without a stale effort.
  assert.equal(runtimeSummary({ ...service, reasoningEffort: null }, channel('codex')).reverse, 'Codex · gpt-5.5');
  assert.equal(runtimeSummary({ ...service, selectedModel: null, reasoningEffort: null }, channel('codex')).reverse, 'Codex · 未选择模型');
});

test('user sees no summary while the service is offline or its channel is not yet known', () => {
  // Given a disconnected service or no accepted health snapshot, Then nothing stale or guessed is shown.
  assert.equal(runtimeSummary({ ...service, connected: false }, channel('codex')), null);
  assert.equal(runtimeSummary(service, initialGenerationChannel), null);
});
