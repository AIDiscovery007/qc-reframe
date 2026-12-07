import { DatabaseSync } from "node:sqlite";
import { mkdirSync, lstatSync, chmodSync, openSync, closeSync, constants } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

import { errorCode, errorStatus } from "./errors.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";

// Rows come from this module's own schema (below), so each query result is read as its row type.
type SourceRow = { id: string; title: string; updatedAt: number; archived: number; characters: number };
type MatchRow = { paragraphId: number; position: number; normalized: string; sourceId: string; kind: string; title: string; updatedAt: number };
type State = { epoch: string; revision: number };
export type IndexedSession = { id: string; title: string; updatedAt: number; archived: boolean };
export type SessionMeta = IndexedSession;
export type SearchHit = { id: string; title: string; updatedAt: number; match: "title" | "content"; snippet?: string };
type Match = { id: string; title: string; updatedAt: number; terms: Set<number>; titles: Set<number>; paragraphs: Map<number, Set<number>>; best: { id: number; hits: number; offset: number } | null };

const fail = (message: string, status = 400, code?: string) => Object.assign(new Error(message), { status, code });
const normalize = (text: string) => text.normalize("NFKC").toLowerCase();
const validId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{1,100}$/.test(id);
const summary = (row: Pick<SourceRow, "id" | "title" | "updatedAt"> & { archived: unknown } | undefined): IndexedSession | undefined =>
  row && ({ id: row.id, title: row.title, updatedAt: row.updatedAt, archived: !!row.archived });
const grams = (text: string) => {
  const chars = Array.from(text, char => (char.codePointAt(0) ?? 0).toString(16)), tokens = new Set<string>();
  for (let i = 0; i < chars.length; i++) {
    tokens.add(`u${chars[i]}`);
    if (i) tokens.add(`b${chars[i - 1]}x${chars[i]}`);
  }
  return [...tokens];
};
const protect = <T>(action: () => T): T => {
  try { return action(); }
  catch (error) { if (errorStatus(error)) throw error; throw fail("本机会话检索索引不可用，请重建索引后重试", 503); }
};
function snippet(text: string, offset: number) {
  let normalized = 0, position = 0;
  for (const part of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
    if (normalized >= offset) break;
    position = part.index + part.segment.length;
    normalized += normalize(part.segment).length;
  }
  const chars = Array.from(text), start = Math.max(0, Array.from(text.slice(0, position)).length - 35);
  return (start ? "…" : "") + chars.slice(start, start + 178).join("") + (start + 178 < chars.length ? "…" : "");
}

// Own private index only; this module never opens Codex's databases or session files.
export type SessionSearchIndex = ReturnType<typeof createSessionSearchIndex>;

export function createSessionSearchIndex({ directory, limits = {} }: { directory: unknown; limits?: Partial<Record<"maxSessions" | "maxCharacters" | "maxSessionCharacters", number>> }) {
  return protect(() => {
    const bounds = { maxSessions: 5000, maxCharacters: 20_000_000, maxSessionCharacters: 1_000_000, ...limits };
    if (typeof directory !== "string" || !directory || Object.keys(limits).some(key => !["maxSessions", "maxCharacters", "maxSessionCharacters"].includes(key))
      || Object.values(bounds).some(value => !Number.isSafeInteger(value) || value < 1)) throw fail("无效的检索索引配置");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) throw fail("检索索引目录必须是本机独立目录");
    chmodSync(directory, 0o700);
    const path = join(directory, "sessions.sqlite");
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      try {
        const stat = lstatSync(path + suffix);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw fail("检索索引文件必须是独立普通文件");
        chmodSync(path + suffix, 0o600);
      } catch (error) { if (errorCode(error) !== "ENOENT") throw error; }
    }
    const file = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
    closeSync(file);
    const db = new DatabaseSync(path);
    try {
      db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; PRAGMA busy_timeout=1000;
        CREATE TABLE IF NOT EXISTS state (key INTEGER PRIMARY KEY CHECK(key=1), epoch TEXT NOT NULL, revision INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, title TEXT NOT NULL, updatedAt REAL NOT NULL, archived INTEGER NOT NULL, characters INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS paragraphs (id INTEGER PRIMARY KEY, sourceId TEXT REFERENCES sources(id) ON DELETE CASCADE, kind TEXT NOT NULL, text TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS paragraphs_source ON paragraphs(sourceId);
        CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY, paragraphId INTEGER REFERENCES paragraphs(id) ON DELETE CASCADE, position INTEGER NOT NULL, normalized TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS chunks_paragraph ON chunks(paragraphId);
        CREATE TABLE IF NOT EXISTS terms (token TEXT NOT NULL, chunkId INTEGER REFERENCES chunks(id) ON DELETE CASCADE, PRIMARY KEY(token,chunkId)) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS terms_chunk ON terms(chunkId);`);
      db.prepare("INSERT OR IGNORE INTO state VALUES (1, ?, 0)").run(randomUUID());
    } catch (error) { db.close(); throw error; }
    const atomic = <T>(action: () => T): T => {
      db.exec("BEGIN IMMEDIATE");
      try { const result = action(); if (result !== false) db.exec("UPDATE state SET revision=revision+1 WHERE key=1"); db.exec("COMMIT"); return result; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    };
    const insertParagraph = db.prepare("INSERT INTO paragraphs(sourceId,kind,text) VALUES (?,?,?)");
    const insertChunk = db.prepare("INSERT INTO chunks(paragraphId,position,normalized) VALUES (?,?,?)");
    const insertTerms = db.prepare("INSERT INTO terms(token,chunkId) VALUES (?,?)");
    const remove = (ids: unknown) => {
      if (!Array.isArray(ids) || ids.length > bounds.maxSessions || !ids.every(validId)) throw fail("无效的会话索引编号");
      atomic(() => { const statement = db.prepare("DELETE FROM sources WHERE id=?"); let changes = 0; for (const id of new Set(ids)) changes += Number(statement.run(id).changes); return changes > 0; });
    };
    return {
      get: (id: unknown) => protect(() => { if (!validId(id)) throw fail("无效的会话索引编号"); return summary(db.prepare("SELECT * FROM sources WHERE id=?").get(id) as SourceRow | undefined); }),
      list: () => protect(() => (db.prepare("SELECT * FROM sources ORDER BY updatedAt DESC,id").all() as SourceRow[]).map(row => summary(row) as IndexedSession)),
      // Arguments may arrive from the worker thread as data; each is checked before use.
      put: (input: unknown, messages: unknown) => protect(() => {
        const meta = input as Partial<SessionMeta> | null;
        if (!meta || !validId(meta.id) || typeof meta.title !== "string" || meta.title.length > 1000 || typeof meta.updatedAt !== "number" || !Number.isFinite(meta.updatedAt) || meta.updatedAt < 0
          || typeof meta.archived !== "boolean" || !Array.isArray(messages) || messages.length > 100_000) throw fail("无效的会话索引内容");
        const { id: sourceId, title, updatedAt, archived } = meta as SessionMeta;
        const paragraphs = [{ kind: "title", text: title }];
        let characters = Math.max(title.length, normalize(title).length);
        for (const message of messages) {
          const text = typeof message === "string" ? message : isRecord(message) ? message.text : undefined;
          if (typeof text !== "string") throw fail("会话索引只接受已筛选的文字正文");
          characters += Math.max(text.length, normalize(text).length);
          if (characters > bounds.maxSessionCharacters) throw fail("单个会话超过本机检索索引容量，未截断正文", 413, "CONTENT_LIMIT");
          for (const part of text.split(/\r?\n/)) if (part.trim()) paragraphs.push({ kind: "content", text: part });
        }
        if (characters > bounds.maxSessionCharacters || paragraphs.length > 100_000) throw fail("单个会话超过本机检索索引容量，未截断正文", 413, "CONTENT_LIMIT");
        atomic(() => {
          const previous = db.prepare("SELECT characters FROM sources WHERE id=?").get(sourceId) as Pick<SourceRow, "characters"> | undefined;
          const total = db.prepare("SELECT count(*) count,coalesce(sum(characters),0) characters FROM sources").get() as { count: number; characters: number };
          if (total.count + (previous ? 0 : 1) > bounds.maxSessions || total.characters - (previous?.characters || 0) + characters > bounds.maxCharacters)
            throw fail("本机会话检索索引容量已满，未截断正文；已建立的索引仍可搜索", 413, "INDEX_CAPACITY");
          db.prepare("DELETE FROM sources WHERE id=?").run(sourceId);
          db.prepare("INSERT INTO sources VALUES (?,?,?,?,?)").run(sourceId, title, updatedAt, Number(archived), characters);
          for (const paragraph of paragraphs) {
            const id = insertParagraph.run(sourceId, paragraph.kind, paragraph.text).lastInsertRowid;
            const normalized = normalize(paragraph.text);
            // Normalize before chunking. 200 UTF-16 overlap covers every accepted query term, including compatibility expansions.
            for (let position = 0; position < normalized.length; position += 1848) {
              const chunk = normalized.slice(position, position + 2048);
              const rowid = insertChunk.run(id, position, chunk).lastInsertRowid;
              for (const token of grams(chunk)) insertTerms.run(token, rowid);
            }
          }
        });
        return summary({ id: sourceId, title, updatedAt, archived }) as IndexedSession;
      }),
      remove: (ids: unknown) => protect(() => remove(ids)),
      search: (options: unknown = {}) => protect(() => {
        if (!options || typeof options !== "object" || Object.keys(options).some(key => !["query", "archived", "cursor", "limit"].includes(key))) throw fail("无效的会话搜索参数");
        const { query = "", archived = false, cursor, limit = 30 } = options as { query?: unknown; archived?: unknown; cursor?: unknown; limit?: unknown };
        if (typeof query !== "string" || query.length > 200 || normalize(query).length > 200 || typeof archived !== "boolean"
          || typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100 || (cursor !== undefined && (typeof cursor !== "string" || !cursor || cursor.length > 1024))) throw fail("搜索内容最多 200 字符，请检查分页参数");
        const normalized = normalize(query).trim(), keywords = [...new Set(normalized.split(/\s+/).filter(Boolean))];
        const state = db.prepare("SELECT epoch,revision FROM state WHERE key=1").get() as State;
        const fingerprint = createHash("sha256").update(JSON.stringify([normalized, archived])).digest("hex");
        let offset = 0;
        if (typeof cursor === "string" && cursor) {
          let page: unknown;
          try { page = parseJson(Buffer.from(cursor, "base64url").toString()); } catch { throw fail("无效的会话搜索游标"); }
          if (!isRecord(page) || typeof page.offset !== "number" || !Number.isSafeInteger(page.offset) || page.offset < 0 || page.offset > bounds.maxSessions || page.fingerprint !== fingerprint) throw fail("无效的会话搜索游标");
          if (page.epoch !== state.epoch || page.revision !== state.revision) throw fail("会话索引已更新，请重新搜索", 409);
          offset = page.offset;
        }
        const matches = new Map<string, Match>();
        if (keywords.length) {
          // Node 22.15 has no FTS5. A gram posting lookup plus exact verification avoids both LIKE scans and costly common-gram intersections.
          const parameters = keywords.map(word => { const tokens = grams(word); return tokens.find(token => token.startsWith("b")) || tokens[0] || ""; });
          const candidates = parameters.map(() => "SELECT chunkId FROM terms WHERE token=?").join(" UNION ");
          const rows = db.prepare(`WITH candidates AS (${candidates}) SELECT c.paragraphId,c.position,c.normalized,p.sourceId,p.kind,s.title,s.updatedAt
            FROM candidates JOIN chunks c ON c.id=candidates.chunkId JOIN paragraphs p ON p.id=c.paragraphId JOIN sources s ON s.id=p.sourceId
            WHERE s.archived=?`);
          for (const row of rows.iterate(...parameters, Number(archived)) as Iterable<MatchRow>) {
            const hits = keywords.flatMap((word, index) => row.normalized.includes(word) ? [index] : []);
            if (!hits.length) continue;
            let item = matches.get(row.sourceId);
            if (!item) matches.set(row.sourceId, item = { id: row.sourceId, title: row.title, updatedAt: row.updatedAt, terms: new Set(), titles: new Set(), paragraphs: new Map(), best: null });
            for (const hit of hits) { item.terms.add(hit); if (row.kind === "title") item.titles.add(hit); }
            if (row.kind === "content") {
              const previous = item.paragraphs.get(row.paragraphId) || new Set();
              for (const hit of hits) previous.add(hit);
              item.paragraphs.set(row.paragraphId, previous);
              if (!item.best || hits.length > item.best.hits) item.best = { id: row.paragraphId, hits: hits.length, offset: row.position + row.normalized.indexOf(keywords[hits[0] ?? 0] ?? "") };
            }
          }
        }
        const sorted: (Pick<Match, "id" | "title" | "updatedAt"> & Partial<Pick<Match, "titles" | "best">>)[] = keywords.length ? [...matches.values()].filter(item => item.terms.size === keywords.length).sort((a, b) =>
          Number(b.titles.size > 0) - Number(a.titles.size > 0) || b.titles.size - a.titles.size ||
          [...b.paragraphs.values()].reduce((sum, hits) => sum + hits.size, 0) - [...a.paragraphs.values()].reduce((sum, hits) => sum + hits.size, 0) ||
          b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          : db.prepare("SELECT id,title,updatedAt FROM sources WHERE archived=? ORDER BY updatedAt DESC,id").all(Number(archived)) as Pick<SourceRow, "id" | "title" | "updatedAt">[];
        const data = sorted.slice(offset, offset + limit).map((item): SearchHit => ({ id: item.id, title: item.title, updatedAt: item.updatedAt,
          match: item.titles?.size || !keywords.length ? "title" : "content",
          ...(item.best ? { snippet: snippet((db.prepare("SELECT text FROM paragraphs WHERE id=?").get(item.best.id) as { text: string }).text, item.best.offset) } : {}),
        }));
        return { data, nextCursor: offset + limit < sorted.length ? Buffer.from(JSON.stringify({ ...state, fingerprint, offset: offset + limit })).toString("base64url") : null };
      }),
      clear: () => protect(() => { atomic(() => db.exec("DELETE FROM sources")); db.exec("VACUUM"); }),
      close: () => protect(() => { if (db.isOpen) db.close(); }),
    };
  });
}
