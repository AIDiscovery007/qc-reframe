import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { defaultBoardSettings } from "../lib/boards.ts";
import { errorCode } from "./errors.ts";
import type { Board } from "./types.ts";

export type BoardStore = Awaited<ReturnType<typeof createBoardStore>>;

// records/boards.json: [{ id, name, createdAt, updatedAt, revision, projectIds, settings, subjects, subjectList? }]
// `subjects` maps a path that takes a subject (style, reenact) to the stored subject image's asset; `subjectList` is the
// ordered subject images of 「一张参考 · 多个主体」 (absent in boards from before it, read as empty).
async function readBoards(path: string): Promise<Board[]> {
  let boards: unknown = [];
  try { boards = JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if (errorCode(error) !== "ENOENT") throw error; }
  if (!Array.isArray(boards) || boards.some((board: Board | null) => typeof board?.id !== "string" || typeof board.name !== "string" || !Number.isSafeInteger(board.revision)
    || !Array.isArray(board.projectIds) || !board.settings || typeof board.settings !== "object")) throw new Error("灵感板记录损坏，请保留数据并检查");
  // A board from before runs had a direction runs one subject over its references; nothing is rewritten until it is edited.
  return boards.map((board: Board) => board.settings.direction ? board : { ...board, settings: { ...board.settings, direction: "references" } });
}

async function writeBoards(path: string, boards: Board[]) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, JSON.stringify(boards), { mode: 0o600 }); await rename(temporary, path); }
  finally { await rm(temporary, { force: true }).catch(() => {}); }
}

/** A board without the given references; a removed reference that a run of one reference had chosen is no longer chosen. */
export function withoutProjects(board: Board, removed: (id: string) => boolean): Board {
  const { reference, ...settings } = board.settings;
  return { ...board, projectIds: board.projectIds.filter(id => !removed(id)), settings: reference === undefined || removed(reference) ? settings : { ...settings, reference } };
}

// Part of the project-deletion journal, before deleting any project files: deleted projects leave every board.
export async function removeBoardProjects(path: string, ids: Iterable<string>): Promise<void> {
  const deleted = new Set(ids), boards = await readBoards(path);
  if (!boards.some(board => board.projectIds.some(id => deleted.has(id)))) return;
  await writeBoards(path, boards.map(board => board.projectIds.some(id => deleted.has(id))
    ? { ...withoutProjects(board, id => deleted.has(id)), revision: board.revision + 1 } : board));
}

/**
 * The board store. Call mutations under the bridge mutation lock; each write is atomic and bumps the board's revision,
 * so a client holding an older revision is refused (the route compares `expectedRevision`).
 */
export async function createBoardStore(path: string) {
  let boards = await readBoards(path);
  const write = async (next: Board[]) => { await writeBoards(path, next); boards = next; };
  return {
    get all() { return boards; },
    get(id: string): Board | undefined { return boards.find(board => board.id === id); },
    /** Subject images the boards keep, protected from image collection. */
    get assets() { return boards.flatMap(board => [...Object.values(board.subjects || {}), ...board.subjectList ?? []]); },
    async create({ name, projectIds = [] }: { name: string; projectIds?: string[] }): Promise<Board> {
      const now = new Date().toISOString();
      const board: Board = { id: randomUUID(), name, createdAt: now, updatedAt: now, revision: 1, projectIds, settings: defaultBoardSettings(), subjects: {} };
      await write([...boards, board]);
      return board;
    },
    /** Save a changed copy of a board as its next revision. */
    async put(board: Board): Promise<Board> {
      const previous = boards.find(item => item.id === board.id);
      const next = { ...structuredClone(board), revision: (previous?.revision ?? 0) + 1, updatedAt: new Date().toISOString() };
      await write([...boards.filter(item => item.id !== board.id), next]);
      return next;
    },
    async remove(id: string) { await write(boards.filter(board => board.id !== id)); },
    async reload() { boards = await readBoards(path); },
  };
}
