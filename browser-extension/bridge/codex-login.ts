import { withCodex, fields, text, type CodexMessage, type CodexRequest } from "./codex-rpc.ts";
import { codexBinary } from "./cli.ts";
import type { LoginAccount, LoginDriver } from "./agent-login.ts";

/** Opens one app-server session; `withCodex` in the service, a synthetic server in tests. */
export type CodexSession = <T>(options: { onNotification?: (message: CodexMessage) => void; timeoutMs?: number }, action: (request: CodexRequest) => Promise<T>) => Promise<T>;

const START = { chatgpt: { type: "chatgpt" }, device: { type: "chatgptDeviceCode" }, apiKey: { type: "apiKey" } } as const;

/**
 * Codex signs in through its app-server (`account/login/start`), which runs the ChatGPT browser or device-code flow itself
 * and reports `account/login/completed`; cancelling sends `account/login/cancel`. An API key is saved by the same request.
 */
export function codexLoginDriver({ session = withCodex, executable = () => codexBinary() }: { session?: CodexSession; executable?: () => string } = {}): LoginDriver {
  return {
    methods: [{ id: "chatgpt", kind: "browser", label: "用 ChatGPT 登录" }, { id: "device", kind: "device", label: "设备码登录" }, { id: "apiKey", kind: "apiKey", label: "使用 API Key" }],
    terminal: ({ method }) => `${executable()} login${method === "device" ? " --device-auth" : method === "apiKey" ? " --with-api-key" : ""}`,
    account: () => session({ timeoutMs: 30_000 }, async request => {
      const { account, requiresOpenaiAuth } = fields(await request("account/read", { refreshToken: false }));
      if (!account) return { signedIn: !requiresOpenaiAuth, email: null, label: requiresOpenaiAuth ? null : "自定义提供方" } satisfies LoginAccount;
      const { type, email, planType } = fields(account);
      return { signedIn: true, email: text(email) ?? null, label: type === "chatgpt" ? `ChatGPT${text(planType) ? ` · ${text(planType)}` : ""}` : type === "apiKey" ? "API Key" : text(type) ?? null };
    }),
    async login({ method, apiKey }, { signal, prompt }) {
      const results: Record<string, unknown>[] = [];
      let loginId: string | undefined, notify: () => void = () => {};
      const finished = () => results.find(result => !loginId || result.loginId == null || result.loginId === loginId);
      await session({ timeoutMs: 15 * 60_000, onNotification: message => {
        if (message.method !== "account/login/completed") return;
        results.push(fields(message.params));
        notify();
      } }, async request => {
        const start = START[method as keyof typeof START];
        const result = fields(await request("account/login/start", method === "apiKey" ? { ...start, apiKey } : start));
        if (method === "apiKey") return;
        loginId = text(result.loginId);
        if (!loginId) throw new Error("Codex 没有返回登录编号，请更新 Codex CLI 后重试。");
        prompt({ authUrl: text(result.authUrl), userCode: text(result.userCode), verificationUrl: text(result.verificationUrl) });
        const outcome = await new Promise<Record<string, unknown> | undefined>(resolve => {
          notify = () => { const done = finished(); if (done) resolve(done); };
          notify();
          signal.addEventListener("abort", () => resolve(undefined), { once: true });
        });
        if (!outcome) {
          await request("account/login/cancel", { loginId }).catch(() => {});
          throw signal.reason instanceof Error ? signal.reason : new Error("登录已停止。");
        }
        if (outcome.success !== true) throw new Error(`Codex 登录未完成${text(outcome.error) ? `：${text(outcome.error)}` : "。"}`);
      });
    },
    async logout() { await session({ timeoutMs: 30_000 }, request => request("account/logout", {})); },
  };
}
