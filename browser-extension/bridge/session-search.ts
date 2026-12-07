import { createSessionReader } from "./session-rpc.ts";
import { createSessionIndexClient } from "./session-index-client.ts";
import { clearSessionIndexFiles } from "./session-index-files.ts";
import { readSessionContent, sessionSummary, type SessionThread } from "./session-content.ts";
import { errorCode } from "./errors.ts";
import type { SessionIndexClient } from "./session-index-client.ts";
import type { SessionSource } from "./types.ts";
import { isRecord } from "../lib/unknown-value.ts";

/** What session reading needs from a Codex connection; session-rpc.ts is the production reader. Results are Codex protocol data, as with CodexRequest. */
export type SessionReaderLike = { request(method: string, params: object, signal?: AbortSignal): Promise<unknown>; close(): void; reset?: () => void; busy: boolean };
type IndexIssue = { code: string; count: number };
/** The content index's progress as the settings page shows it. */
export type IndexState = {
  state: "empty" | "stale" | "building" | "partial" | "ready"; indexed: number; processed: number; total: number; failed: number;
  issues: IndexIssue[]; updatedAt: number | null; error?: string;
};
type ListPage = { data: SessionSource[]; nextCursor: string | null };
type ListQuery = { searchTerm?: string; cursor?: string; archived?: boolean; scope?: "title" | "content" };
export type SessionSearch = ReturnType<typeof createSessionSearch>;

const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const issueCodes: Record<string, string> = { CONTENT_LIMIT: "content_limit", RESPONSE_TOO_LARGE: "response_limit", PAGE_LIMIT: "page_limit", INDEX_CAPACITY: "index_capacity", SESSION_CHANGED: "changed", TIMEOUT: "timeout" };
const emptyState = (): IndexState => ({ state: "empty", indexed: 0, processed: 0, total: 0, failed: 0, issues: [], updatedAt: null });
const listParams = { limit: 30, sortKey: "updated_at", modelProviders: [], sourceKinds: ["cli", "vscode", "appServer", "exec", "unknown"] };
const incompatibleList = () => fail("Codex 会话列表格式不兼容，请更新 CLI", 503);
/** A listed thread Reframe offers: a persisted main session (no ephemeral, sub-agent or forked-child thread) with a valid id. */
function listedSession(thread: unknown): SessionThread | undefined {
  if (!isRecord(thread)) return undefined;
  const { id, name, preview, updatedAt, source } = thread;
  if (typeof id !== "string" || !uuid.test(id) || thread.ephemeral || thread.parentThreadId || (isRecord(source) && source.subAgent)) return undefined;
  if (typeof updatedAt !== "number") throw incompatibleList();
  return { id, name: typeof name === "string" ? name : null, preview: typeof preview === "string" ? preview : null, updatedAt };
}

export function createSessionSearch({ cwd, directory, reader = createSessionReader({ cwd }), now = Date.now, cacheMs = 15_000, refreshMs = 300_000, maxSessions = 5000, syncTimeoutMs = 600_000 }: {
  cwd?: string; directory: string; reader?: SessionReaderLike; now?: () => number; cacheMs?: number; refreshMs?: number; maxSessions?: number; syncTimeoutMs?: number;
}) {
  const cache = new Map<string, { time: number; page: ListPage }>();
  let database: SessionIndexClient | undefined, opening: Promise<void> | undefined, running: Promise<void> | undefined, controller: AbortController | undefined,
    clearing: Promise<void> | undefined, closed = false, lastAudit = 0;
  let state = emptyState();
  const db = async (): Promise<SessionIndexClient> => {
    if (closed) throw fail("会话搜索已关闭", 503);
    if (clearing) throw fail("正在清除索引，请稍后重试", 409);
    if (!database) {
      const client = database = createSessionIndexClient({ directory });
      opening = client.list().then(items => {
        if (items.length) state = { ...state, state: "stale", indexed: items.length, processed: items.length, total: items.length };
      });
    }
    const client = database;
    await opening;
    if (clearing) throw fail("正在清除索引，请稍后重试", 409);
    if (client.failed) throw fail("本地正文索引不可用，请清除索引后重新建立", 503);
    return client;
  };
  const status = () => structuredClone(state);
  const readList = async (options: object, signal?: AbortSignal): Promise<ListPage> => {
    const result = await reader.request("thread/list", { ...listParams, archived: false, ...options }, signal);
    const data = isRecord(result) ? result.data : undefined, nextCursor = isRecord(result) ? result.nextCursor : undefined;
    if (!Array.isArray(data) || !(nextCursor == null || typeof nextCursor === "string")) throw incompatibleList();
    return { data: data.flatMap(thread => { const session = listedSession(thread); return session ? [sessionSummary(session)] : []; }), nextCursor: nextCursor || null };
  };
  const refresh = async (): Promise<IndexState> => {
    const index = await db();
    if (clearing) throw fail("正在清除索引，请稍后重试", 409);
    if (running) return status();
    controller = new AbortController();
    const activeController = controller;
    const signal = activeController.signal;
    const timer = setTimeout(() => activeController.abort(), syncTimeoutMs);
    timer.unref?.();
    state = { ...state, state: "building", processed: 0, total: 0, failed: 0, issues: [], error: undefined };
    cache.clear();
    running = (async () => {
      const sources = new Map<string, SessionSource & { archived: boolean }>();
      // Do not prune until both active and archived inventories completed.
      for (const archived of [false, true]) {
        let cursor: string | null | undefined;
        const seen = new Set<string>();
        do {
          const page = await readList({ archived, ...(cursor ? { cursor } : {}) }, signal);
          signal.throwIfAborted();
          for (const item of page.data) sources.set(item.id, { ...item, archived });
          if (sources.size > maxSessions) throw fail("会话数量超过本地索引上限，尚未完成同步", 413);
          cursor = page.nextCursor;
          if (cursor && (seen.has(cursor) || seen.size >= 400)) throw fail("会话列表分页未完成，请重试", 503);
          if (cursor) seen.add(cursor);
        } while (cursor);
      }
      signal.throwIfAborted();
      const existing = new Map<string, { id: string; title: string; updatedAt: number; archived: boolean }>((await index.list()).map(item => [item.id, item]));
      const removed = [...existing.keys()].filter(id => !sources.has(id));
      await index.remove(removed);
      for (const id of removed) existing.delete(id);
      state.total = sources.size;
      state.indexed = existing.size;
      const audit = now() - lastAudit >= 86_400_000 || !lastAudit;
      for (const source of [...sources.values()].sort((a, b) => b.updatedAt - a.updatedAt)) {
        signal.throwIfAborted();
        const old = existing.get(source.id);
        if (!audit && old && old.updatedAt === source.updatedAt && old.title === source.title && old.archived === source.archived && source.updatedAt * 1000 < (state.updatedAt || 0) - 2000) { state.processed++; continue; }
        try {
          const deadline = AbortSignal.timeout(120_000);
          const readSignal = AbortSignal.any([signal, deadline]);
          const content = await readSessionContent((method, params) => reader.request(method, params, readSignal), source,
            { signal: readSignal, maxCharacters: 1_000_000, allowEmpty: true, adaptivePageSize: true });
          signal.throwIfAborted();
          await index.put(source, content.messages);
          existing.set(source.id, source);
        } catch (error) {
          signal.throwIfAborted();
          // A changed, unreadable source must not keep searchable obsolete text.
          await index.remove([source.id]);
          existing.delete(source.id);
          state.failed++;
          const code = issueCodes[String(errorCode(error))] || ((error as Error)?.name === "TimeoutError" || errorCode(error) === "ABORT_ERR" ? "timeout" : "read_failed");
          const issue = state.issues.find(item => item.code === code);
          if (issue) issue.count++; else state.issues.push({ code, count: 1 });
        }
        state.processed++;
        state.indexed = existing.size;
        // Yield between sessions so searches/cancellation remain responsive.
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      state = { ...state, indexed: existing.size, state: state.failed ? "partial" : "ready", updatedAt: now() };
      if (audit && !state.failed) lastAudit = now();
    })().catch(() => {
      if (!closed) state = { ...state, state: "partial", error: "索引同步未完成，当前结果仅覆盖已读取的会话；可重新更新。" };
    }).finally(() => { clearTimeout(timer); running = undefined; controller = undefined; cache.clear(); });
    return status();
  };
  return {
    get busy() { return !!running || !!clearing || !!database?.busy || reader.busy; },
    resetReader() { cache.clear(); reader.reset?.(); },
    async index(action: unknown): Promise<IndexState> {
      if (typeof action !== "string" || !["refresh", "clear", "status"].includes(action)) throw fail("无效的索引操作");
      if (closed) throw fail("会话搜索已关闭", 503);
      if (action === "clear") {
        clearing ||= Promise.resolve().then(async () => {
          controller?.abort();
          await database?.terminate();
          await Promise.allSettled([running, opening]);
          database = undefined; opening = undefined;
          clearSessionIndexFiles(directory);
          cache.clear(); lastAudit = 0;
          state = emptyState();
        }).catch(error => {
          state = { ...state, state: "partial", error: "本地索引清除失败，请检查索引目录后重试。" };
          throw error;
        }).finally(() => { clearing = undefined; });
        await clearing;
        return status();
      }
      if (action === "refresh") return refresh();
      await db();
      return status();
    },
    list(input: unknown = {}, signal?: AbortSignal) {
      // Checked field by field below before it is read as a query.
      const options = input as ListQuery;
      if (!options || typeof options !== "object" || Array.isArray(options) || Object.keys(options).some(key => !["searchTerm", "cursor", "archived", "scope"].includes(key)) ||
        (options.searchTerm !== undefined && (typeof options.searchTerm !== "string" || options.searchTerm.length > 200)) ||
        (options.cursor !== undefined && (typeof options.cursor !== "string" || !options.cursor || options.cursor.length > 4096)) ||
        (options.archived !== undefined && typeof options.archived !== "boolean") || (options.scope !== undefined && !["title", "content"].includes(options.scope))) throw fail("无效的会话查询");
      signal?.throwIfAborted();
      if (closed) throw fail("会话搜索已关闭", 503);
      return (async () => {
        const { scope, ...query } = options;
        if (scope === "content") {
          const index = await db();
          if (state.state === "stale" || (state.state === "ready" && now() - (state.updatedAt ?? 0) > refreshMs)) await refresh();
          const page = await index.search({ query: query.searchTerm || "", archived: query.archived || false, cursor: query.cursor });
          signal?.throwIfAborted();
          return { ...page, index: status() };
        }
        const key = JSON.stringify([query.searchTerm?.trim() || "", !!query.archived, query.cursor || ""]);
        let value = cache.get(key);
        if (!value || now() - value.time >= cacheMs) {
          const page = await readList({ ...query, searchTerm: query.searchTerm?.trim() || undefined }, signal);
          signal?.throwIfAborted();
          value = { time: now(), page }; cache.set(key, value);
          const oldest = cache.keys().next().value;
          if (cache.size > 64 && oldest !== undefined) cache.delete(oldest);
        }
        if (scope) {
          try { await db(); }
          catch { if (!clearing && !closed) state = { ...state, state: "partial", error: "本地正文索引不可用，请清除索引后重新建立；标题搜索仍可使用。" }; }
        }
        signal?.throwIfAborted();
        return { ...structuredClone(value.page), ...(scope ? { index: status() } : {}) };
      })();
    },
    async close() {
      closed = true; controller?.abort(); reader.close();
      await Promise.allSettled([running, clearing, opening]);
      await database?.close(); cache.clear();
    },
  };
}
