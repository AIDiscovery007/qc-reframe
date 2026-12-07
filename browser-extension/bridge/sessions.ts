import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withCodex } from "./codex-rpc.ts";
import { readSessionMetadata as readMetadata, readSessionContent, sessionSummary as summary } from "./session-content.ts";
import { createSessionSearch } from "./session-search.ts";
import { LIMITS } from "../lib/creation-modes.ts";
import type { CodexRequest } from "./codex-rpc.ts";
import type { SessionMessage } from "./session-content.ts";
import type { SessionSource } from "./types.ts";

/** A captured, private copy of the selected sessions' text that a session task reverses from. */
export type SessionSnapshot = {
  version: 1; jobId: string; sources: SessionSource[]; capturedAt: string; messageCount: number; attachmentCount: number; messages: SessionMessage[]; hash?: string;
};
type Run = <T>(options: { cwd?: string; signal?: AbortSignal; timeoutMs: number; maxResponseBytes: number }, action: (request: CodexRequest) => Promise<T>) => Promise<T>;
export type SessionStore = ReturnType<typeof createSessionStore>;

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
const isSessionId = (id: unknown): id is string => typeof id === "string" && uuid.test(id);
export function sessionIds(value: unknown, required = false): string[] {
  if (!Array.isArray(value) || value.length > LIMITS.sessions || !value.every(isSessionId))
    throw fail(`请选择最多 ${LIMITS.sessions} 个有效的本机会话`);
  const ids = [...new Set(value.map(id => id.toLowerCase()))];
  if (required && !ids.length) throw fail("请先选择对话会话");
  return ids;
}

export function createSessionStore({ cwd, dataDir, run = withCodex }: { cwd?: string; dataDir: string; run?: Run }) {
  const operate = <T>(signal: AbortSignal | undefined, action: (request: CodexRequest) => Promise<T>) => run({ cwd, signal, timeoutMs: 120_000, maxResponseBytes: 24 * 1024 * 1024 }, request => {
    let responseBytes = 0;
    return action(async (method: string, params: object) => {
      const response: unknown = await request(method, params);
      responseBytes += Buffer.byteLength(JSON.stringify(response));
      if (responseBytes > 24 * 1024 * 1024) throw fail("所选会话读取数据超过 24 MB，未截断正文；请减少选择的会话后重试", 413);
      return response;
    });
  });
  const search = createSessionSearch({ cwd, directory: join(dataDir, "..", "cache", "session-search"),
    ...(run !== withCodex ? { reader: { request: (method: string, params: object, signal?: AbortSignal) => operate(signal, request => request(method, params)), close() {}, busy: false } } : {}) });
  return {
    list: (options: unknown, signal?: AbortSignal) => search.list(options, signal),
    index: (action: unknown) => search.index(action),
    get busy() { return search.busy; },
    close: () => search.close(),
    resetReader: () => search.resetReader(),
    metadata(ids: unknown, signal?: AbortSignal) {
      return operate(signal, async request => {
        const sources: SessionSource[] = [];
        for (const id of sessionIds(ids)) sources.push(summary(await readMetadata(request, id)));
        return sources;
      });
    },
    capture(sources: SessionSource[], { jobId, signal }: { jobId: string; signal?: AbortSignal }) {
      if (!uuid.test(jobId)) throw fail("无效任务编号");
      sessionIds(sources.map(source => source.id), true);
      return operate(signal, async request => {
        const messages: SessionMessage[] = [];
        let attachmentCount = 0;
        const budget = { characters: 0, pages: 0 };
        for (const source of sources) {
          const content = await readSessionContent(request, source, { signal, budget });
          messages.push(...content.messages);
          attachmentCount += content.attachmentCount;
        }
        if (!messages.length) throw fail("所选会话没有可用于创作的文字正文");
        signal?.throwIfAborted();
        const snapshot: SessionSnapshot = { version: 1, jobId, sources, capturedAt: new Date().toISOString(), messageCount: messages.length, attachmentCount, messages };
        snapshot.hash = createHash("sha256").update(JSON.stringify({ sources, messages, attachmentCount })).digest("hex");
        await writeFile(join(dataDir, `${jobId}-session-context.json`), JSON.stringify(snapshot), { flag: "wx", mode: 0o600 });
        signal?.throwIfAborted();
        return snapshot;
      });
    },
  };
}
