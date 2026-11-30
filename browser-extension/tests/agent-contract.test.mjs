import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, agentConfigKeys } from "../bridge/agent-catalog.mjs";
import { AGENT_ID, builtinAgents } from "../bridge/agents.mjs";
import { runtimeKeys, launcherKeys } from "../scripts/service-control.mjs";

// The contract every reverse Agent meets, so adding one is a definition and its adapter, checked here without real CLIs.
const store = id => ({ selectedModel: `${id}-model`, busy: false, selection: () => ({ model: `${id}-model` }), reset: async () => {}, close() {} });
const manager = () => ({ busy: false, peek: () => null, close() {} });
const replacements = () => Object.fromEntries(AGENTS.map(({ id }) => [id, { models: store(id), cli: manager() }]));
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), "reframe-agent-contract-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const build = (dir, overrides = replacements()) => builtinAgents({ cwd: dir, dataDir: dir, configDir: dir, overrides,
  compatibility: { getCompatibility: async () => ({}) } });

test("user's reverse Agents are each defined once, with their own CLI and login settings", () => {
  // Given the Agents this service knows.
  const ids = AGENTS.map(agent => agent.id), bins = AGENTS.map(agent => agent.bin);
  // Then each has a well-formed id, a name and its own executable and login settings.
  assert.ok(ids.length && ids.every(id => AGENT_ID.test(id)), ids.join());
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(AGENTS.every(agent => agent.label && /^[A-Z][A-Z0-9_]*_BIN$/.test(agent.bin) && Array.isArray(agent.config)));
  assert.equal(new Set([...bins, ...agentConfigKeys]).size, bins.length + agentConfigKeys.length);
  // Then setup saves every executable setting, and the browser launcher also passes on every login setting.
  for (const bin of bins) assert.ok(runtimeKeys.includes(bin), bin);
  for (const key of [...runtimeKeys, ...agentConfigKeys]) assert.ok(launcherKeys.includes(key), key);
  assert.ok(launcherKeys.includes("PI_CODING_AGENT_DIR"));
});

test("user's local service builds every defined Agent in order, with the stores it was given", async t => {
  // Given replacement model stores and CLI managers for every Agent.
  const dir = await folder(t), overrides = replacements();
  // When the service builds its Agents.
  const adapters = await build(dir, overrides);
  // Then each keeps its defined id and name, uses what it was given and can run.
  assert.deepEqual(adapters.map(({ id, label }) => [id, label]), AGENTS.map(({ id, label }) => [id, label]));
  for (const adapter of adapters) {
    assert.equal(adapter.models, overrides[adapter.id].models, adapter.id);
    assert.equal(adapter.cli, overrides[adapter.id].cli, adapter.id);
    assert.equal(typeof adapter.run, "function", adapter.id);
  }
});

for (const { id, label, bin } of AGENTS) test(`user without the ${label} CLI is sent to its CLI management`, async t => {
  // Given the Agent's executable setting names a file that does not exist.
  const dir = await folder(t), previous = process.env[bin];
  process.env[bin] = join(dir, "missing-cli");
  t.after(() => { if (previous === undefined) delete process.env[bin]; else process.env[bin] = previous; });
  const adapter = (await build(dir)).find(agent => agent.id === id);
  // When a model check runs on that Agent.
  const check = adapter.run({ input: [{ type: "text", text: "仅回复 OK。" }], probe: true, instructions: "仅回复 OK。",
    modelSettings: { model: `${id}-model` }, cwd: dir, dataDir: dir });
  // Then the failure names the Agent and leads to its CLI management.
  await assert.rejects(check, error => {
    assert.equal(error.recovery, "cli", error.message);
    assert.match(error.message, new RegExp(label));
    return true;
  });
});
