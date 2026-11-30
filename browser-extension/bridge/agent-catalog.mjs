/**
 * Every reverse Agent this service knows, in display order: the one place an Agent is defined. Adding an Agent is an entry
 * here and an adapter module whose `createAgent(context, override)` returns `{ models, cli?, run, compatibility? }`;
 * routes, admission, setup and the browser launcher read this list (see agents.mjs).
 * - bin: the environment variable naming the CLI executable; setup saves it and every way of starting the service passes it on.
 * - config: environment variables naming where the CLI keeps its login and settings; the browser launcher passes them on,
 *   setup does not save them.
 * - load: imports the adapter only when the service builds its Agents, so scripts that need only names and settings stay light.
 */
export const AGENTS = Object.freeze([
  { id: "codex", label: "Codex", bin: "CODEX_BIN", config: ["CODEX_HOME"], load: () => import("./codex-agent.mjs") },
  { id: "pi", label: "Pi", bin: "PI_BIN", config: ["PI_CODING_AGENT_DIR"], load: () => import("./pi-agent.mjs") },
  { id: "claude", label: "Claude Code", bin: "CLAUDE_BIN", config: ["CLAUDE_CONFIG_DIR"], load: () => import("./claude-agent.mjs") },
  { id: "cursor", label: "Cursor", bin: "CURSOR_BIN", config: ["CURSOR_CONFIG_DIR"], load: () => import("./cursor-agent.mjs") },
].map(agent => Object.freeze({ ...agent, config: Object.freeze(agent.config) })));

export const agentBinKeys = AGENTS.map(agent => agent.bin);
export const agentConfigKeys = AGENTS.flatMap(agent => agent.config);
