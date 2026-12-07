import { fields, type CodexRequest } from "./codex-rpc.ts";
import { errorCode } from "./errors.ts";
import type { SessionSource } from "./types.ts";
import { isRecord } from "../lib/unknown-value.ts";

/** A Codex thread as `thread/read` returns it, once readSessionMetadata has checked its identity and timestamp. */
export type SessionThread = { id: string; name?: string | null; preview?: string | null; updatedAt: number; historyMode?: string; turns?: unknown };
/** One text message taken from a session, in the order Codex holds it. */
export type SessionMessage = { threadId: string; turnId: string; itemId: string; role: "user" | "assistant"; text: string };
export type ReadBudget = { characters: number; pages: number };
// Turn and item fields are Codex's protocol; a turn's identity is checked here, every other field below before it is read.
type Turn = { id: string; items?: unknown; itemsView?: unknown };

const fail = (message: string, status = 400, code?: string) => Object.assign(new Error(message), { status, code });
function turnOf(value: unknown): Turn {
  const turn = fields(value);
  if (typeof turn.id !== "string") throw fail("会话正文格式不兼容", 503);
  return { id: turn.id, items: turn.items, itemsView: turn.itemsView };
}
const textOrNull = (value: unknown) => typeof value === "string" ? value : null;
export const sessionSummary = (thread: SessionThread): SessionSource => ({ id: thread.id, title: (thread.name || thread.preview || "未命名会话").slice(0, 300), updatedAt: thread.updatedAt });
export async function readSessionMetadata(request: CodexRequest, id: string): Promise<SessionThread> {
  const { thread } = fields(await request("thread/read", { threadId: id, includeTurns: false }));
  if (!isRecord(thread) || thread.id !== id || typeof thread.updatedAt !== "number" || !Number.isFinite(thread.updatedAt) || thread.ephemeral)
    throw fail("会话不可读取，请刷新列表后重新选择", 409);
  if (thread.parentThreadId || (isRecord(thread.source) && thread.source.subAgent))
    throw fail("请选择完整的主会话，不支持子代理会话");
  return { id, name: textOrNull(thread.name), preview: textOrNull(thread.preview), updatedAt: thread.updatedAt,
    ...(typeof thread.historyMode === "string" ? { historyMode: thread.historyMode } : {}) };
}
// Shared text policy for creative snapshots and the private search index.
export async function readSessionContent(request: CodexRequest, source: Pick<SessionSource, "id" | "updatedAt">, { signal, budget = { characters: 0, pages: 0 }, maxCharacters = 120_000, maxPages = 200, allowEmpty = false, adaptivePageSize = false }: {
  signal?: AbortSignal; budget?: ReadBudget; maxCharacters?: number; maxPages?: number; allowEmpty?: boolean; adaptivePageSize?: boolean;
} = {}): Promise<{ messages: SessionMessage[]; attachmentCount: number }> {
  const messages: SessionMessage[] = [];
  let attachmentCount = 0;
  const append = (turns: Turn[], paginated: boolean) => {
    for (const turn of turns) {
      if (!Array.isArray(turn.items) || (turn.itemsView !== undefined && turn.itemsView !== "full") || (paginated && turn.itemsView !== "full")) throw fail("会话正文未完整读取，请更新 CLI 后重试", 503);
      for (const item of turn.items.map(fields)) {
        let text: unknown;
        if (item.type === "userMessage") {
          if (!Array.isArray(item.content)) throw fail("会话正文格式不兼容", 503);
          const parts = item.content.map(fields);
          attachmentCount += parts.filter(part => part.type !== "text").length;
          text = parts.filter(part => part.type === "text").map(part => part.text).join("\n");
        } else if (item.type === "agentMessage" && (item.phase == null || item.phase === "final_answer")) text = item.text;
        if (typeof text !== "string" || !text.trim()) continue;
        if (typeof item.id !== "string") throw fail("会话正文格式不兼容", 503);
        budget.characters += text.length;
        if (budget.characters > maxCharacters) throw fail(`所选会话正文超过 ${maxCharacters} 字符，尚未读取完整；请减少选择的会话后重试`, 413, "CONTENT_LIMIT");
        messages.push({ threadId: source.id, turnId: turn.id, itemId: item.id, role: item.type === "userMessage" ? "user" : "assistant", text });
      }
    }
  };
  signal?.throwIfAborted();
  const metadata = await readSessionMetadata(request, source.id);
  if (metadata.updatedAt !== source.updatedAt) throw fail("所选会话已更新，请重新选择后重试", 409, "SESSION_CHANGED");
  if (metadata.historyMode === "paginated") {
    let cursor: string | null | undefined, pageSize = 50;
    const seen = new Set<string | null | undefined>(), turnIds = new Set<string>();
    do {
      if (++budget.pages > maxPages) throw fail(`所选会话超过 ${maxPages} 页，未截断正文；请减少选择的会话后重试`, 413, "PAGE_LIMIT");
      signal?.throwIfAborted();
      let page: { data?: unknown; nextCursor?: unknown };
      for (;;) {
        try {
          page = fields(await request("thread/turns/list", { threadId: source.id, limit: pageSize, sortDirection: "asc", itemsView: "full", ...(cursor ? { cursor } : {}) }));
          break;
        } catch (error) {
          signal?.throwIfAborted();
          if (!adaptivePageSize || errorCode(error) !== "RESPONSE_TOO_LARGE" || pageSize === 1) throw error;
          // Retry the same cursor with fewer turns; never index a truncated response.
          pageSize = Math.max(1, Math.floor(pageSize / 2));
        }
      }
      const { data, nextCursor } = page;
      if (!Array.isArray(data) || !(nextCursor === null || (typeof nextCursor === "string" && nextCursor.length))) throw fail("会话分页格式不兼容", 503);
      const turns = data.map(turnOf);
      for (const turn of turns) {
        if (turnIds.has(turn.id)) throw fail("会话分页发生变化，请重新选择后重试", 409, "SESSION_CHANGED");
        turnIds.add(turn.id);
      }
      append(turns, true);
      cursor = nextCursor;
      if (cursor && seen.has(cursor)) throw fail("会话分页游标无效", 503);
      seen.add(cursor);
    } while (cursor);
  } else {
    const { turns } = fields(fields(await request("thread/read", { threadId: source.id, includeTurns: true })).thread);
    if (!Array.isArray(turns)) throw fail("会话正文格式不兼容", 503);
    append(turns.map(turnOf), false);
  }
  if (!allowEmpty && !messages.length) throw fail("所选会话中有会话没有可用于创作的文字正文，请重新选择");
  if ((await readSessionMetadata(request, source.id)).updatedAt !== source.updatedAt) throw fail("会话在读取期间已更新，请重新选择后重试", 409, "SESSION_CHANGED");
  signal?.throwIfAborted();
  return { messages, attachmentCount };
}
