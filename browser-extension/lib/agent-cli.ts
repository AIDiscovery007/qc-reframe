import type { AgentId } from "./agents";
export type Compatibility = {
  checkedAt?: string | null;
  error?: string;
  features: Record<string, { status: "supported" | "unsupported" | "unknown"; message?: string }>;
};
export type CliStatus = {
  agent?: AgentId; canInstall?: boolean;
  installed: boolean; version: string | null; latestVersion: string | null; executable?: string | null;
  source: "managed" | "npm" | "homebrew" | "standalone" | "app" | "custom" | "missing";
  canUpdate?: boolean; updateAvailable: boolean; checkedAt?: string | null; detectedAt?: string | null;
  checkError?: string | null; reason?: string | null; command?: string | null;
  comparisonReference?: string;
  instructions?: { command?: string; loginCommand?: string; url?: string; message: string };
  compatibility?: Compatibility;
  operation?: { status: "running" | "completed" | "failed"; stage: string; error?: string; startedAt: string; finishedAt?: string } | null;
};

export function cliLabel(cli: CliStatus) {
  if (cli.operation?.status === "running") return cli.operation.stage || "正在更新";
  if (cli.operation?.status === "failed") return cli.operation.stage || "升级未完成";
  if (!cli.installed) return "需要安装 CLI";
  if (!cli.version) return "需要检查安装";
  if (cli.updateAvailable) return cli.comparisonReference ? "有新版可供参考" : "有新版本";
  if (cli.checkError) return "暂时无法检查更新";
  if (cli.operation?.status === "completed") return "升级完成";
  if (cli.comparisonReference) return "已检测安装版本";
  return cli.latestVersion && cli.checkedAt ? "当前渠道无更新" : "已安装";
}

export function compatibilityMessage(value?: Compatibility) {
  if (!value) return "";
  const names: Record<string, string> = { models: "模型列表", reverse: "图片逆向", generation: "生图", sessions: "会话创作" };
  const missing = Object.entries(value.features).filter(([, feature]) => feature.status === "unsupported").map(([key]) => names[key] || key);
  if (missing.length) return `${missing.join("、")}所需接口不受当前 CLI 支持，请更新后重新检测。其他功能可继续使用。`;
  if (Object.values(value.features).some(feature => feature.status === "unknown")) return value.error || "暂时无法确认功能接口，仍可尝试使用；遇到问题可重新检测。";
  return "功能接口检查通过；实际可用性仍取决于登录、模型与账户权限。";
}

/** Where the one-click install puts an Agent's CLI: Pi into Reframe's own directory, Codex and Claude by their vendors' official scripts. */
export const installHint = (agent: string) => agent === "pi" ? "装在 Reframe 自己的目录，不改动系统环境"
  : agent === "claude" ? "使用 Anthropic 官方安装脚本" : "使用 OpenAI 官方安装脚本";
