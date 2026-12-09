import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { errorMessage } from "./errors.ts";

/**
 * Signing an Agent CLI in and out from the plugin, without a terminal. Each Agent module supplies a `LoginDriver` (how its CLI
 * logs in, reports its account and logs out); `createLoginManager` owns the rules every Agent shares:
 * - one login at a time per Agent, started only with a method the driver offers (and a provider it lists, when it lists any);
 * - a login that gives no link or code within `promptLimitMs`, or does not finish within `timeoutMs`, fails explicitly with
 *   the terminal command as guidance; nothing falls back to another method, provider or Agent;
 * - a finished login or logout calls `onChanged("login" | "logout")`: a login re-reads the Agent's models under the new
 *   account (a selection verified under another account no longer applies); a logout clears the selection.
 * Login state lives in memory: a service restart ends a waiting login, which the CLI itself abandons with its process.
 */

/** How a login is offered: `browser` opens a link, `device` shows a code to enter on a page, `apiKey` saves a key at once. */
export type LoginMethod = { id: string; kind: "browser" | "device" | "apiKey"; label: string };
export type LoginProvider = { id: string; label: string };
/** What the CLI says about its sign-in; `providers` lists the signed-in providers of an Agent that has several. */
export type LoginAccount = { signedIn: boolean; email?: string | null; label?: string | null; providers?: string[] };
/** What the user acts on: an https link to open, or a code to enter at `verificationUrl`. */
export type LoginPrompt = { authUrl?: string; userCode?: string; verificationUrl?: string };
export type LoginRequest = { method: string; provider?: string; apiKey?: string };
export type LoginContext = {
  signal: AbortSignal;
  /** Shows the user what to do; later calls add to what was shown. */
  prompt(prompt: LoginPrompt): void;
  /** Receives a code the user pastes back, for CLIs that ask for one. */
  accept(handler: (code: string) => void): void;
};
export type LoginDriver = {
  methods: LoginMethod[];
  providers?: LoginProvider[];
  account(signal: AbortSignal): Promise<LoginAccount>;
  /** Resolves once the CLI has saved the login; rejects with the reason it did not. */
  login(request: LoginRequest, context: LoginContext): Promise<void>;
  logout(request: { provider?: string }, signal: AbortSignal): Promise<void>;
  /** The terminal command for the same login, shown when the plugin cannot finish it. */
  terminal(request: LoginRequest): string;
};
export type LoginState = LoginPrompt & {
  id: string; method: string; provider?: string; status: "waiting" | "completed" | "failed" | "cancelled";
  startedAt: string; finishedAt?: string; error?: string; acceptsCode?: boolean;
};
export type LoginManager = ReturnType<typeof createLoginManager>;

/** Why a login stopped when the user cancelled it; any other abort reason is a failure. */
class Cancelled extends Error {}
const toError = (reason: unknown) => reason instanceof Error ? reason : new Error(errorMessage(reason));
const fail = (message: string, status: number) => Object.assign(new Error(message), { status });
const httpsUrl = (value: unknown) => {
  if (typeof value !== "string" || value.length > 4096) return undefined;
  try { return new URL(value).protocol === "https:" ? value : undefined; } catch { return undefined; }
};
const userCode = (value: unknown) => typeof value === "string" && /^[\w-]{4,64}$/.test(value) ? value : undefined;

export function createLoginManager({ label, driver, onChanged = async () => {}, now = Date.now, timeoutMs = 10 * 60_000, promptLimitMs = 30_000, accountTtlMs = 10_000 }: {
  label: string; driver: LoginDriver; onChanged?: (event: "login" | "logout") => Promise<unknown>; now?: () => number; timeoutMs?: number; promptLimitMs?: number; accountTtlMs?: number;
}) {
  let login: LoginState | undefined, controller: AbortController | undefined, codeHandler: ((code: string) => void) | undefined;
  let account: LoginAccount | undefined, accountError: string | undefined, accountAt = 0, reading: Promise<void> | undefined, closed = false, changing = false;
  const stamp = () => new Date(now()).toISOString();
  const view = () => ({ methods: driver.methods, ...(driver.providers ? { providers: driver.providers } : {}),
    account: account ?? null, ...(accountError ? { accountError } : {}), login: login && { ...login } });
  const readAccount = async (force = false) => {
    if (!force && accountAt && now() - accountAt < accountTtlMs) return;
    reading ||= driver.account(AbortSignal.timeout(30_000)).then(next => { account = next; accountError = undefined; },
      (error: unknown) => { account = undefined; accountError = errorMessage(error) || `无法读取 ${label} 登录状态。`; })
      .finally(() => { accountAt = now(); reading = undefined; });
    await reading;
  };
  const changed = async (event: "login" | "logout") => {
    accountAt = 0;
    await readAccount(true);
    await onChanged(event);
  };
  return {
    get busy() { return !!controller || changing; },
    async status() {
      if (!controller) await readAccount();
      return view();
    },
    /** Starts a login and answers once it shows a link or code, finishes or fails, whichever comes first. */
    async start(body: unknown) {
      if (closed) throw fail("本机服务已停止，请重新启动后再试。", 409);
      if (controller || changing) throw fail(`${label} 正在登录，请先完成或取消。`, 409);
      const request = typeof body === "object" && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : {};
      if (Object.keys(request).some(key => !["method", "provider", "apiKey"].includes(key))) throw fail("无效登录请求。", 400);
      const method = driver.methods.find(item => item.id === request.method);
      if (!method) throw fail(`${label} 不支持这种登录方式。`, 400);
      const provider = driver.providers ? driver.providers.find(item => item.id === request.provider)?.id : undefined;
      if (driver.providers ? !provider : request.provider !== undefined) throw fail("请选择有效的登录提供方。", 400);
      const apiKey = method.kind === "apiKey" ? request.apiKey : undefined;
      if (method.kind === "apiKey" ? typeof apiKey !== "string" || !apiKey.trim() || apiKey.length > 512 || /\s/.test(apiKey.trim()) : request.apiKey !== undefined)
        throw fail(method.kind === "apiKey" ? "请输入有效的 API Key。" : "无效登录请求。", 400);
      const loginRequest: LoginRequest = { method: method.id, ...(provider ? { provider } : {}), ...(typeof apiKey === "string" ? { apiKey: apiKey.trim() } : {}) };
      const own = controller = new AbortController();
      const current: LoginState = login = { id: randomUUID(), method: method.id, ...(provider ? { provider } : {}), status: "waiting", startedAt: stamp() };
      codeHandler = undefined;
      let shown!: () => void;
      const visible = new Promise<void>(resolve => { shown = resolve; });
      const terminal = () => `请在终端运行 ${driver.terminal(loginRequest)} 完成登录。`;
      const expire = setTimeout(() => own.abort(new Error(`${label} 登录超时。${terminal()}`)), timeoutMs);
      const silent = method.kind === "apiKey" ? undefined
        : setTimeout(() => own.abort(new Error(`${label} 没有给出登录链接或验证码。${terminal()}`)), promptLimitMs);
      const settle = (status: LoginState["status"], error?: string) => {
        if (current.status !== "waiting") return;
        Object.assign(current, { status, finishedAt: stamp(), ...(error ? { error } : {}) });
        delete current.acceptsCode;
      };
      const context: LoginContext = {
        signal: own.signal,
        prompt(prompt) {
          if (own.signal.aborted || current.status !== "waiting") return;
          const authUrl = httpsUrl(prompt.authUrl), verificationUrl = httpsUrl(prompt.verificationUrl), code = userCode(prompt.userCode);
          if (!authUrl && !(code && verificationUrl)) return;
          clearTimeout(silent);
          Object.assign(current, authUrl ? { authUrl } : {}, code && verificationUrl ? { userCode: code, verificationUrl } : {});
          shown();
        },
        accept(handler) { codeHandler = handler; current.acceptsCode = true; },
      };
      const run = (async () => {
        try {
          await driver.login(loginRequest, context);
          own.signal.throwIfAborted();
          settle("completed");
        } catch (error) {
          const reason: unknown = own.signal.aborted ? own.signal.reason : error;
          if (reason instanceof Cancelled) settle("cancelled");
          else settle("failed", errorMessage(reason) || `${label} 登录未完成。`);
        } finally {
          clearTimeout(expire); clearTimeout(silent);
          if (!own.signal.aborted) own.abort(new Error("登录已结束。"));
          codeHandler = undefined;
          changing = current.status === "completed";
          controller = undefined;
          shown();
        }
        if (current.status === "completed") {
          try { await changed("login"); }
          catch (error) { current.error = `已登录，但重新读取模型失败：${errorMessage(error)}`; }
          finally { changing = false; }
        }
      })();
      void run;
      await visible;
      return view();
    },
    /** Passes a code the user copied from the login page back to a CLI that asked for it. */
    submit(body: unknown) {
      const { id, code } = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
      if (!login || login.id !== id || login.status !== "waiting" || !codeHandler) throw fail("这次登录不需要输入授权码。", 409);
      if (typeof code !== "string" || !code.trim() || code.length > 2048 || /\s/.test(code.trim())) throw fail("请输入有效的授权码。", 400);
      codeHandler(code.trim());
      return view();
    },
    cancel(body: unknown) {
      const { id } = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
      if (!login || login.id !== id || login.status !== "waiting" || !controller) throw fail("这次登录已结束。", 409);
      controller.abort(new Cancelled("登录已取消。"));
      return view();
    },
    async logout(body: unknown) {
      if (closed) throw fail("本机服务已停止，请重新启动后再试。", 409);
      if (controller || changing) throw fail(`${label} 正在登录，请先完成或取消。`, 409);
      const { provider, ...rest } = typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
      if (Object.keys(rest).length || (driver.providers ? !driver.providers.some(item => item.id === provider) : provider !== undefined))
        throw fail(driver.providers ? "请选择要退出的提供方。" : "无效退出请求。", 400);
      changing = true;
      try {
        await driver.logout(typeof provider === "string" ? { provider } : {}, AbortSignal.timeout(30_000));
        login = undefined;
        await changed("logout");
      } finally { changing = false; }
      return view();
    },
    close() { closed = true; controller?.abort(new Cancelled("登录已取消。")); },
  };
}

const URL_PATTERN = /https:\/\/[^\s"'<>`]+/;
const CODE_PATTERN = /\bcode\b[^A-Za-z0-9\n]{0,12}([A-Z0-9]{4,8}(?:-[A-Z0-9]{4,8})+)\b/i;

/**
 * Runs a CLI's own login command in the background and reads what it prints: the first https link becomes the link to open
 * (or the verification page, when a device code was printed with it). A pasted code is written to its input. Resolves when
 * the command exits successfully; any other exit rejects with the terminal command, never with the CLI's output, which may
 * hold credentials.
 */
export function runLoginProcess({ file, args, env, cwd, context, label, terminal }: {
  file: string; args: string[]; env: NodeJS.ProcessEnv; cwd?: string; context: LoginContext; label: string; terminal: string;
}): Promise<void> {
  const { signal } = context;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(toError(signal.reason));
    const proc = spawn(file, args, { env, cwd, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let output = "", failure: Error | undefined;
    const kill = () => {
      try {
        if (process.platform === "win32" || proc.pid === undefined) proc.kill("SIGKILL");
        else process.kill(-proc.pid, "SIGKILL");
      } catch { /* Already gone: the close handler settles the promise. */ }
    };
    const abort = () => { failure ||= toError(signal.reason); kill(); };
    signal.addEventListener("abort", abort, { once: true });
    const read = (chunk: string) => {
      output = (output + chunk).slice(-64 * 1024);
      const url = output.match(URL_PATTERN)?.[0].replace(/[).,;:]+$/, "");
      const code = output.match(CODE_PATTERN)?.[1];
      if (url) context.prompt(code ? { userCode: code, verificationUrl: url } : { authUrl: url });
    };
    proc.stdout.setEncoding("utf8"); proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", read); proc.stderr.on("data", read);
    proc.stdin.on("error", () => {});
    context.accept(code => { proc.stdin.write(`${code}\n`); });
    proc.on("error", () => { failure ||= new Error(`无法启动 ${label} CLI，请检查安装。`); });
    proc.on("close", code => {
      signal.removeEventListener("abort", abort);
      if (failure) reject(failure);
      else if (code === 0) resolve();
      else reject(new Error(`${label} 登录未完成（退出码 ${code ?? "无"}）。请在终端运行 ${terminal} 查看原因。`));
    });
  });
}
