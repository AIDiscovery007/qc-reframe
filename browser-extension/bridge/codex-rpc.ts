import { codexRpcError, errorCode, errorMessage } from "./errors.ts";
import { codexBinary } from "./cli.ts";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { readFile } from "node:fs/promises";
import { isRecord, parseJson } from "../lib/unknown-value.ts";

const packageJson = parseJson(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const version = isRecord(packageJson) ? packageJson.version : undefined;

/**
 * One app-server request. Results are Codex protocol data, which differs between CLI versions; each caller reads only the
 * fields it relies on and treats any other shape as a Codex failure.
 */
export type CodexRequest = (method: string, params: object) => Promise<unknown>;
/** A server notification or request as received; every field is protocol data the reader narrows before use. */
export type CodexMessage = { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown };
/** Fields of protocol data that should be an object, each still unknown; any other value has none. */
export const fields = (value: unknown): Record<string, unknown> => isRecord(value) ? value : {};
/** A protocol field that should be a string, or undefined when it is anything else. */
export const text = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;
/** A protocol field that should be an array, with its entries still unknown; empty when it is anything else. */
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
/** A dynamic tool a reverse thread may call: its spec as Codex receives it and the handler that answers it. */
export type DynamicTool = { spec: { name: string; [key: string]: unknown }; call(args: unknown, options: { signal: AbortSignal }): Promise<unknown> };

// Names of the dynamic tools a `thread/start` request registered; its params come from this module's callers.
function registeredToolNames(params: object): Set<string> {
  const tools = isRecord(params) ? params.dynamicTools : undefined;
  return new Set(Array.isArray(tools) ? tools.flatMap((tool: unknown) => isRecord(tool) && typeof tool.name === "string" ? [tool.name] : []) : []);
}

// One child per operation, using the same local login and provider as inference.
export async function withCodex<T>({ cwd, signal, onNotification = () => {}, timeoutMs = 600_000, dynamicTools = [], maxResponseBytes = Infinity }: {
  cwd?: string; signal?: AbortSignal; onNotification?: (message: CodexMessage) => void; timeoutMs?: number; dynamicTools?: DynamicTool[]; maxResponseBytes?: number;
}, action: (request: CodexRequest) => Promise<T>): Promise<T> {
  if (signal?.aborted) throw new Error("任务已取消");
  const proc = spawn(codexBinary(), ["app-server"], { cwd, stdio: ["pipe", "pipe", "pipe"] });
  type Waiting = { resolve(value: unknown): void; reject(error: unknown): void; timer: NodeJS.Timeout; method: string; params: object };
  const pending = new Map<number, Waiting>();
  const handlers = new Map(dynamicTools.map(tool => [tool.spec.name, tool.call]));
  const registered = new Map<unknown, Set<string>>();
  const toolController = new AbortController();
  let nextId = 0;
  let failure: unknown;
  let rejectFailure: (error: unknown) => void = () => {};
  const failed = new Promise<never>((_, reject) => { rejectFailure = reject; });
  failed.catch(() => {});
  const send = (message: object) => proc.stdin.write(JSON.stringify(message) + "\n");
  const stop = (error: unknown) => {
    failure ||= error;
    toolController.abort(failure);
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); }
    pending.clear();
    rejectFailure(error);
  };
  const request: CodexRequest = (method, params) => new Promise((resolve, reject) => {
    if (failure) return reject(failure instanceof Error ? failure : new Error(errorMessage(failure)));
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Codex 接口超时：${method}`));
    }, 30_000);
    pending.set(id, { resolve, reject, timer, method, params });
    send({ id, method, params });
  });
  const abort = () => stop(new Error("任务已取消"));
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(() => stop(new Error("Codex 请求超时，请重试")), timeoutMs);
  proc.on("error", (error) => stop(Object.assign(new Error("无法启动 Codex CLI，请在设置中心检查安装路径与执行权限。"), { code: errorCode(error), recovery: "cli" })));
  proc.stdin.on("error", stop);
  // Do not forward stderr: third-party providers may include credentials in logs.
  proc.stderr.resume();
  proc.on("exit", (code) => stop(new Error(`Codex 进程结束（${code}），请检查 CLI 登录与配置。`)));
  createInterface({ input: proc.stdout }).on("line", (line) => {
    if (failure) return;
    if (Buffer.byteLength(line) > maxResponseBytes) { stop(new Error("Codex 会话响应过大，无法完整读取")); return; }
    let parsed: unknown;
    try { parsed = parseJson(line); } catch { return; }
    // Codex writes one JSON object per line; any other value is not a protocol message.
    if (!isRecord(parsed)) return;
    const message: CodexMessage = parsed;
    const waiting = typeof message.id === "number" ? pending.get(message.id) : undefined;
    if (waiting && !message.method) {
      clearTimeout(waiting.timer);
      pending.delete(message.id as number);
      if (message.error) waiting.reject(codexRpcError(message.error, waiting.method));
      else {
        const thread = isRecord(message.result) && isRecord(message.result.thread) ? message.result.thread : undefined;
        if (waiting.method === "thread/start" && thread?.id)
          registered.set(thread.id, registeredToolNames(waiting.params));
        waiting.resolve(message.result);
      }
    } else if (message.id !== undefined && message.method) {
      const p = isRecord(message.params) ? message.params : undefined;
      const tool = p?.tool;
      const handler = message.method === "item/tool/call" && p?.namespace == null && typeof tool === "string" && registered.get(p?.threadId)?.has(tool) && handlers.get(tool);
      if (handler) {
        Promise.resolve().then(() => {
          toolController.signal.throwIfAborted();
          return handler(p?.arguments, { signal: toolController.signal });
        }).catch((error: unknown) => ({
          success: false, contentItems: [{ type: "inputText", text: errorMessage(error) || "图片检查失败。" }],
        })).then(result => { if (!failure) send({ id: message.id, result }); }).catch(stop);
        return;
      }
      send({ id: message.id, error: { code: -32601, message: "Interactive approvals are unavailable in QC-Reframe." } });
      stop(new Error("Codex 请求交互式操作，请在 Codex 中检查后重试。"));
    } else {
      try { onNotification(message); } catch (error) { stop(error); }
    }
  });
  try {
    return await Promise.race([failed, (async () => {
      await request("initialize", { clientInfo: { name: "qc_reframe", title: "QC-Reframe", version }, ...(handlers.size ? { capabilities: { experimentalApi: true } } : {}) });
      send({ method: "initialized", params: {} });
      return action(request);
    })()]);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
    stop(new Error("任务已结束"));
    proc.kill();
  }
}

/**
 * As it starts, Codex asks ChatGPT which workspace serves the account; that lookup sometimes gets no answer in time (about
 * 15 s) and the start fails before any input reaches the model. Runs `attempt` once more for that failure only, and only while
 * `attempt` has not called `inputSent`: nothing was sent, so the retry spends no quota and cannot duplicate output.
 */
export async function retryCodexStartup<T>(attempt: (inputSent: () => void) => Promise<T>, { signal, onRetry = () => {} }: { signal?: AbortSignal; onRetry?: () => void } = {}): Promise<T> {
  let sent = false;
  try {
    return await attempt(() => { sent = true; });
  } catch (error) {
    if (sent || signal?.aborted || !/workspace routing discovery timed out/i.test(error instanceof Error ? error.message : "")) throw error;
  }
  onRetry();
  return attempt(() => {});
}
