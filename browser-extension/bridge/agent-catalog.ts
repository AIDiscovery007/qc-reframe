/**
 * Every reverse Agent this service knows, in display order: the one place an Agent is defined. Adding an Agent is an entry
 * here and an adapter module whose `createAgent(context, override)` returns `{ models, cli?, login?, run, compatibility? }`;
 * routes, admission, setup and the browser launcher read this list (see agents.ts).
 * - bin: the environment variable naming the CLI executable; setup saves it and every way of starting the service passes it on.
 * - config: environment variables naming where the CLI keeps its login and settings; the browser launcher passes them on,
 *   setup does not save them.
 * - load: imports the adapter only when the service builds its Agents, so scripts that need only names and settings stay light.
 */
import type { CliManager } from "./cli.ts";
import type { LoginManager } from "./agent-login.ts";
import type { CompatibilityChecker } from "./compatibility.ts";
import type { ModelStore } from "./models.ts";
import type { AgentRun } from "./types.ts";

/** What the service gives every adapter's `createAgent`; each adapter uses the parts it needs. */
export type AgentContext = {
  cwd: string;
  dataDir: string;
  configDir: string;
  compatibility: Pick<CompatibilityChecker, "getCompatibility">;
  resetSessions?: () => void;
};
/** Replaces an Agent's model store, CLI manager or login, for tests. */
export type AgentOverride = { models?: ModelStore; cli?: CliManager; login?: LoginManager };
/** What an adapter's `createAgent` returns; agents.ts adds its id and label. */
export type AgentParts = { models: ModelStore; cli?: CliManager; login?: LoginManager; run: AgentRun; compatibility?: boolean };
type AgentModule = { createAgent(context: AgentContext, override?: AgentOverride): Promise<AgentParts> };
type AgentDefinition = { id: string; label: string; bin: string; config: string[]; load(): Promise<AgentModule> };

export const AGENTS = Object.freeze(([
  { id: "codex", label: "Codex", bin: "CODEX_BIN", config: ["CODEX_HOME"], load: () => import("./codex-agent.ts") },
  { id: "pi", label: "Pi", bin: "PI_BIN", config: ["PI_CODING_AGENT_DIR"], load: () => import("./pi-agent.ts") },
  { id: "claude", label: "Claude Code", bin: "CLAUDE_BIN", config: ["CLAUDE_CONFIG_DIR"], load: () => import("./claude-agent.ts") },
] satisfies AgentDefinition[]).map(agent => Object.freeze({ ...agent, config: Object.freeze(agent.config) })));

export const agentBinKeys = AGENTS.map(agent => agent.bin);
export const agentConfigKeys = AGENTS.flatMap(agent => agent.config);
