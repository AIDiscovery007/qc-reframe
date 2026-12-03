import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { AGENTS } from "./agent-catalog.mjs";
import { createAgentGate } from "./agent-gate.mjs";

/** Records and batches created before Agent selection existed were reversed by Codex. */
export const LEGACY_AGENT = "codex";
export const AGENT_ID = /^[a-z][a-z0-9-]{0,31}$/;

const unsupported = () => Object.assign(new Error("请选择支持的 Agent。"), { status: 400 });

/**
 * The reverse Agent adapters of every Agent in agent-catalog.mjs, in its order. Each adapter is
 *   { id, label, models, cli?, run, compatibility? }
 * - models: model store ({ busy, selectedModel, list, refresh, start, selection, invalidate, reset, close })
 * - cli: optional CLI manager ({ busy, peek, status, detect, check, update?, install?, close }); `detect` inspects locally only
 * - run: runner described in agent.mjs (`runAgent`); a failure the user fixes in settings carries `recovery`
 * - compatibility: true when the Agent runs through the Codex app-server and is gated by its compatibility report.
 * `overrides[id]` replaces an Agent's `models` or `cli`, for tests.
 */
export async function builtinAgents({ cwd, dataDir, configDir, compatibility, resetSessions = () => {}, overrides = {} }) {
  return Promise.all(AGENTS.map(async ({ id, label, load }) => {
    const { createAgent } = await load();
    return { id, label, ...await createAgent({ cwd, dataDir, configDir, compatibility, resetSessions }, overrides[id]) };
  }));
}

/**
 * Selected reverse Agent plus lookup by id; the selection persists in agent-settings.json. Each Agent has one gate
 * (bridge/agent-gate.mjs) that every model session on its account waits in: reverses, and Codex built-in generation.
 */
export async function createAgentRegistry({ dataDir, adapters, gateOptions = {} }) {
  if (!adapters.length || adapters.some(adapter => !AGENT_ID.test(adapter.id) || typeof adapter.run !== "function" || !adapter.models))
    throw new Error("Agent 适配器无效");
  const byId = new Map(adapters.map(adapter => [adapter.id, adapter]));
  if (byId.size !== adapters.length) throw new Error("Agent 适配器 ID 重复");
  const gates = new Map(adapters.map(({ id, label }) => [id, createAgentGate({ label, ...gateOptions })]));
  const path = join(dataDir, "agent-settings.json");
  let selected = adapters[0].id;
  try {
    const saved = JSON.parse(await readFile(path, "utf8"));
    if (!byId.has(saved.selected)) throw new Error("逆向 Agent 配置无效，请检查 agent-settings.json；原文件已保留。");
    selected = saved.selected;
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  const get = (id = selected) => {
    const adapter = typeof id === "string" ? byId.get(id) : undefined;
    if (!adapter) throw unsupported();
    return adapter;
  };
  // `cli: null` means not detected yet (or detection failed), never "missing"; only installation facts leave the manager.
  const installation = cli => {
    const state = cli?.peek?.();
    return state ? { installed: !!state.installed, version: state.version || null, source: state.source } : null;
  };
  const view = () => ({ selected, agents: adapters.map(({ id, label, models, cli }) => ({
    id, label, model: models.selectedModel, installable: typeof cli?.install === "function", cli: installation(cli),
  })) });
  return {
    get, view,
    /** The gate of an Agent's model sessions. */
    gate: id => gates.get(get(id).id),
    /** Inspects every Agent CLI on this machine without update checks; one failure leaves only that Agent unknown. */
    async detect() {
      await Promise.allSettled(adapters.map(adapter => adapter.cli?.detect?.()));
      return view();
    },
    /** Adapter that owns a frozen snapshot; snapshots without `agent` keep the legacy Codex meaning. */
    frozen: settings => get(settings?.agent ?? LEGACY_AGENT),
    get selected() { return selected; },
    get busy() { return adapters.some(adapter => adapter.models.busy); },
    get cliBusy() { return adapters.some(adapter => adapter.cli?.busy); },
    selection() { return { ...get().models.selection(), agent: selected }; },
    async select(id) {
      if (typeof id !== "string") throw unsupported();
      get(id);
      await writeFile(path + ".tmp", JSON.stringify({ selected: id }), { mode: 0o600 });
      await rename(path + ".tmp", path);
      selected = id;
      return view();
    },
    close() {
      for (const adapter of adapters) { adapter.cli?.close?.(); adapter.models.close?.(); }
    },
  };
}
