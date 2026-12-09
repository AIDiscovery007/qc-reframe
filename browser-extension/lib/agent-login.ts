import type { CliStatus } from "./agent-cli";

/** Mirrors the service's `/cli/account` view (bridge/agent-login.ts); the extension only reads it. */
export type LoginMethod = { id: string; kind: "browser" | "device" | "apiKey"; label: string };
export type LoginState = {
  id: string; method: string; provider?: string; status: "waiting" | "completed" | "failed" | "cancelled";
  startedAt: string; finishedAt?: string; error?: string; acceptsCode?: boolean;
  authUrl?: string; userCode?: string; verificationUrl?: string;
};
export type AgentAccount = {
  methods: LoginMethod[];
  providers?: { id: string; label: string }[];
  account: { signedIn: boolean; email?: string | null; label?: string | null; providers?: string[] } | null;
  accountError?: string;
  login?: LoginState;
};
export type SetupStep = "checking" | "install" | "login" | "ready";

/**
 * The one step the Models page asks for: install a missing CLI, then sign in, then pick a model.
 * `account` is `null` when the service has no in-app login (an older service): models stay usable then,
 * as they do when the account cannot be read, so the user is never told they are signed out without proof.
 */
export function agentSetupStep(cli: CliStatus | undefined, account: AgentAccount | null | undefined): SetupStep {
  if (!cli) return "checking";
  if (!cli.installed) return "install";
  if (account === undefined) return "checking";
  if (account === null) return "ready";
  if (account.login?.status === "waiting" || account.account?.signedIn === false) return "login";
  return "ready";
}

export function accountSummary(account: AgentAccount) {
  const value = account.account;
  if (value?.email) return value.email;
  if (value?.label) return value.label;
  const providers = (value?.providers || []).map(id => account.providers?.find(item => item.id === id)?.label ?? id);
  return providers.length ? providers.join("、") : "已登录";
}

const https = (value?: string) => {
  try { return value && new URL(value).protocol === "https:" ? value : undefined; } catch { return undefined; }
};
/** What a waiting sign-in shows: an https page to open and, for device sign-in, the code to enter there. */
export function loginPrompt(login: LoginState) {
  return {
    link: https(login.userCode ? login.verificationUrl : login.authUrl) ?? https(login.authUrl),
    code: login.userCode && /^[\w-]{4,64}$/.test(login.userCode) ? login.userCode : undefined,
    acceptsCode: !!login.acceptsCode,
  };
}
