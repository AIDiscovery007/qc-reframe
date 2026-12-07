import { parentPort as port, workerData } from "node:worker_threads";
import { errorCode, errorStatus, errorMessage } from "./errors.ts";
import { createSessionSearchIndex, type SessionSearchIndex } from "./session-search-index.ts";
import { isRecord } from "../lib/unknown-value.ts";

if (!port) throw new Error("session-index-worker.ts runs only as a worker thread");
const parentPort = port;
const methods = new Set(["get", "list", "put", "remove", "clear", "search", "close"] as const);
type Method = typeof methods extends Set<infer T> ? T : never;
const isMethod = (value: unknown): value is Method => methods.has(value as Method);
let index: SessionSearchIndex | undefined;
try { index = createSessionSearchIndex({ directory: isRecord(workerData) ? workerData.directory : undefined }); }
catch {
  parentPort.postMessage({ fatal: true, error: { status: 503, message: "本机会话检索索引初始化失败，请重建索引后重试" } });
  parentPort.close();
}
const ready = index;
if (ready) parentPort.on("message", (message: { id?: unknown; method?: unknown; args?: unknown } | null) => {
  const { id, method, args } = message || {};
  if (!Number.isSafeInteger(id) || !isMethod(method) || !Array.isArray(args)) {
    parentPort.postMessage({ id, error: { status: 400, message: "无效的索引操作" } });
    return;
  }
  // Arguments cross the thread boundary as data; each index method checks its own before use.
  const call: (...values: unknown[]) => unknown = ready[method], values: unknown[] = args;
  try { parentPort.postMessage({ id, result: call(...values) }); }
  catch (error) {
    const status = errorStatus(error);
    parentPort.postMessage({ id, error: { status: status || 503, code: errorCode(error),
      message: status ? errorMessage(error) : "本机会话检索索引不可用，请重建索引后重试" } });
  }
  // Synchronous handlers process queued operations in FIFO order before closing.
  if (method === "close") parentPort.close();
});
