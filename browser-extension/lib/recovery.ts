import { isAgentId, LEGACY_AGENT, type AgentId } from "./agents.ts";

/** The settings a failure can be fixed in. */
export type RecoverySection = "cli" | "models" | "generation" | "connection";
/**
 * Where a failure's recovery opens. `agent` names whose CLI or models are meant; without it, the Agent selected
 * when the settings open.
 */
export type RecoveryTarget = { section: RecoverySection; agent?: AgentId };
/** A settings-center page; recovery targets are the subset a failure can point at. */
/** `reminders`, `appearance` and `storage` are older names for parts of the general and connection pages. */
export type SettingsTarget = { section: RecoverySection | "general" | "reminders" | "appearance" | "instructions" | "storage"; agent?: AgentId };
/** What is known about a failure besides its text: the Agent that ran it and the recovery the service recorded. */
export type RecoverySource = { agent?: AgentId; recovery?: unknown };

const sections: readonly RecoverySection[] = ["cli", "models", "generation", "connection"];
const isSection = (value: unknown): value is RecoverySection => sections.includes(value as RecoverySection);
/** Codex alone names itself, its built-in generation, its sessions or its app-server in failures. */
const CODEX = /Codex|app-server|experimentalApi/;

// Errors are persisted as text, so recovery must also work after reload. The rules name no Agent but Codex:
// another Agent's failures come with the Agent of their task, or from the one selected.
function section(message: string): RecoverySection | undefined {
  if (/Codex 内置生图/.test(message)) return "cli";
  if (/生图 API|API Key|生图渠道|Gemini (?:API|生图)/i.test(message)) return "generation";
  if (/本机服务|配对码|图片逆向技能|ALCHEMY_SKILL_PATH/.test(message)) return "connection";
  if (/刷新模型列表|重新验证|请先.*登录|账号|账户|额度|reasoning[._\s-]+effort/i.test(message)) return "models";
  if (/CLI|[A-Z][A-Z_]*_BIN\b|无法运行|无法启动|app-server|experimentalApi|method not found|Codex.*(?:版本|升级|更新|不支持|安装)/i.test(message)) return "cli";
  if (/模型|推理强度|登录|账号|账户|额度/.test(message)) return "models";
  // Frozen wording of failures that carry no recovery, from Pi and Claude Code or from tasks saved before recovery was recorded.
  if (/(?:Claude Code|\bPi\b).*(?:安装|版本|升级|更新|路径)/.test(message)) return "cli";
  if (/Claude Code|Pi|逆向 Agent/.test(message)) return "models";
}

/** The recovery for a failure: the service's recorded recovery first, else its wording; undefined when settings cannot fix it. */
export function recoveryTarget(message = "", { agent, recovery }: RecoverySource = {}): RecoveryTarget | undefined {
  const found = isSection(recovery) ? recovery : section(message);
  if (!found) return;
  const owner = CODEX.test(message) ? LEGACY_AGENT : isAgentId(agent) ? agent : undefined;
  return owner ? { section: found, agent: owner } : { section: found };
}

/** What a failed task's record knows: its Agent, Codex for records from before Agent selection, and the service's recovery. */
export const taskRecovery = (job: { agent?: AgentId; recovery?: unknown }): RecoverySource => ({ agent: job.agent ?? LEGACY_AGENT, recovery: job.recovery });

/** Section ids of links and handoffs from before recovery named its Agent separately. */
const legacyCli: Readonly<Record<string, AgentId>> = { "pi-cli": "pi", "claude-cli": "claude" };

/**
 * A target read from a workspace link or handoff message; anything but a known section and a well-formed Agent is refused.
 * An old per-Agent CLI section opens that Agent's CLI management.
 */
export function recoveryTargetFrom(section: unknown, agent: unknown): RecoveryTarget | undefined {
  if (typeof section === "string" && Object.hasOwn(legacyCli, section)) return agent == null ? { section: "cli", agent: legacyCli[section] } : undefined;
  if (!isSection(section) || (agent != null && !isAgentId(agent))) return;
  return agent == null ? { section } : { section, agent };
}

export function recoveryLabel({ section, agent }: RecoveryTarget) {
  if (section === "cli") return agent === LEGACY_AGENT ? "管理 Codex CLI" : "管理 Agent CLI";
  return ({ models: "检查模型与登录", generation: "配置生图渠道", connection: "检查本机连接" } as const)[section];
}
