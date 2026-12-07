import { browser } from "wxt/browser";
import type { Mode, Selection } from "./types";
import { operationFor, UI_RESPONSE_TIMEOUT } from "./operation-policy";
// The same check as lib/unknown-value.ts; message tests load this module with only its other imports.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type UiState = {
  preferences: { paired: boolean; mode: Mode; showHiddenProjects?: boolean };
  selection?: Selection;
};

// The bridge owns the deadline for slow reads and writes. A UI-side race could
// discard a successful write while the background request is still running.
function connectedRequest(message: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  const port = browser.runtime.connect({ name: "alchemy:request" });
  return new Promise<unknown>((resolve, reject) => {
    const finish = (response?: unknown, error?: Error) => {
      port.onMessage.removeListener(receive);
      port.onDisconnect.removeListener(disconnect);
      signal?.removeEventListener("abort", abort);
      port.disconnect();
      if (error) reject(error); else resolve(response);
    };
    const receive = (response: unknown) => { if (!isRecord(response) || !response.pending) finish(response); };
    const disconnect = () => finish(undefined, new Error(browser.runtime.lastError?.message || "扩展连接中断，结果尚未确认，请重新打开项目或任务中心检查。"));
    // UI callers abort without a reason, so the signal's reason is the browser's AbortError.
    const abort = () => {
      const reason: unknown = signal?.reason;
      finish(undefined, reason instanceof Error ? reason : new DOMException("已取消", "AbortError"));
    };
    port.onMessage.addListener(receive);
    port.onDisconnect.addListener(disconnect);
    signal?.addEventListener("abort", abort, { once: true });
    try { port.postMessage(message); } catch (error) { finish(undefined, error instanceof Error ? error : new Error(String(error))); }
  });
}

export async function request<T>(message: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    const response: unknown = operationFor(message.type)?.transport === "port"
      ? await connectedRequest(message, signal) : await Promise.race([
      browser.runtime.sendMessage(message),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("扩展响应超时，请重新加载扩展并刷新网页。")), UI_RESPONSE_TIMEOUT);
      }),
    ]);
    if (!response) throw new Error("扩展未响应，请重新加载扩展并刷新网页。");
    const { error, value }: Record<string, unknown> = isRecord(response) ? response : {};
    if (error) throw new Error(typeof error === "string" ? error : "扩展响应无效，请重新加载扩展并刷新网页。");
    return value as T;
  } catch (error) {
    if (/context invalidated|receiving end does not exist/i.test(String(error)))
      throw new Error("扩展已更新或连接已失效，请刷新当前网页后重试。", { cause: error });
    throw error;
  } finally {
    clearTimeout(timer!);
  }
}

export const readState = (selectionId?: string, selectionJobId?: string) =>
  request<UiState>({ type: "alchemy:state", selectionId, selectionJobId });

export const query = <T>(path: string) =>
  request<T>({ type: "alchemy:query", path });
