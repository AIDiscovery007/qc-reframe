import { Worker } from "node:worker_threads";
import type { SessionSearchIndex } from "./session-search-index.ts";

const fail = (message: string, status = 503) => Object.assign(new Error(message), { status });
const methods = ["get", "list", "put", "remove", "clear", "search"] as const;
type Method = (typeof methods)[number];
/** Each index method, answered by the worker thread. */
type Remote = { [K in Method]: (...args: Parameters<SessionSearchIndex[K]>) => Promise<ReturnType<SessionSearchIndex[K]>> };
type WorkerReply = { id?: number; fatal?: boolean; result?: unknown; error?: { message: string; status?: number; code?: unknown } };
export type SessionIndexClient = ReturnType<typeof createSessionIndexClient>;

export function createSessionIndexClient({ directory }: { directory: string }) {
  let worker: Worker | undefined, failure: Error | undefined, termination: Promise<number> | undefined, closing = false, closePromise: Promise<void> | undefined, nextId = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void }>();
  const stop = (error: Error) => {
    failure ||= error;
    for (const item of pending.values()) item.reject(failure);
    pending.clear();
    termination ||= worker?.terminate();
    void termination?.catch(() => {});
  };
  const start = () => {
    if (worker) return;
    const thread = worker = new Worker(new URL("./session-index-worker.ts", import.meta.url), {
      workerData: { directory }, stdout: true, stderr: true,
    });
    // Index errors never forward worker stacks, private paths or content to logs.
    thread.stdout.resume(); thread.stderr.resume();
    thread.on("error", () => stop(fail("本机会话检索进程异常，请重试")));
    thread.on("exit", () => {
      if (!closing || pending.size) stop(fail("本机会话检索进程已退出，请重试"));
    });
    thread.on("message", (message: WorkerReply) => {
      if (message.fatal) { stop(fail("本机会话检索索引初始化失败，请重建索引后重试")); return; }
      const item = message.id === undefined ? undefined : pending.get(message.id);
      if (!item || message.id === undefined) return;
      pending.delete(message.id);
      if (message.error) item.reject(Object.assign(fail(message.error.message, message.error.status), { code: message.error.code }));
      else item.resolve(message.result);
    });
  };
  const request = (method: Method | "close", args: unknown[]): Promise<unknown> => {
    if (failure) return Promise.reject(failure);
    if (closing && method !== "close") return Promise.reject(fail("会话索引已关闭"));
    if (pending.size >= 64 && method !== "close") return Promise.reject(fail("会话索引请求过多，请稍后重试", 429));
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      try { start(); worker?.postMessage({ id, method, args }); }
      catch { stop(fail("无法提交本机会话索引请求")); }
    });
  };
  const remote = Object.fromEntries(methods.map(method => [method, (...args: unknown[]) => request(method, args)])) as Remote;
  return {
    ...remote,
    get busy() { return pending.size > 0; },
    get failed() { return !!failure; },
    terminate() {
      closing = true;
      stop(fail("会话索引已停止"));
      return termination;
    },
    close() {
      if (closePromise) return closePromise;
      closing = true;
      closePromise = (worker && !failure ? request("close", []) : Promise.resolve()).then(() => {}).finally(async () => {
        termination ||= worker?.terminate();
        await termination;
      });
      return closePromise;
    },
  };
}
