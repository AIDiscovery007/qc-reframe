import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { defaultBoardSettings } from "../lib/boards.mjs";

// records/boards.json: [{ id, name, createdAt, updatedAt, revision, projectIds, settings, subjects }]
// `subjects` maps a path that takes a subject (style, reenact) to the stored subject image's asset.
async function readBoards(path) {
  let boards = [];
  try { boards = JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (!Array.isArray(boards) || boards.some(board => typeof board?.id !== "string" || typeof board.name !== "string" || !Number.isSafeInteger(board.revision)
    || !Array.isArray(board.projectIds) || !board.settings || typeof board.settings !== "object")) throw new Error("灵感板记录损坏，请保留数据并检查");
  return boards;
}

async function writeBoards(path, boards) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, JSON.stringify(boards), { mode: 0o600 }); await rename(temporary, path); }
  finally { await rm(temporary, { force: true }).catch(() => {}); }
}

// Part of the project-deletion journal, before deleting any project files: deleted projects leave every board.
export async function removeBoardProjects(path, ids) {
  const deleted = new Set(ids), boards = await readBoards(path);
  if (!boards.some(board => board.projectIds.some(id => deleted.has(id)))) return;
  await writeBoards(path, boards.map(board => board.projectIds.some(id => deleted.has(id))
    ? { ...board, projectIds: board.projectIds.filter(id => !deleted.has(id)), revision: board.revision + 1 } : board));
}

/**
 * The board store. Call mutations under the bridge mutation lock; each write is atomic and bumps the board's revision,
 * so a client holding an older revision is refused (the route compares `expectedRevision`).
 */
export async function createBoardStore(path) {
  let boards = await readBoards(path);
  const write = async next => { await writeBoards(path, next); boards = next; };
  return {
    get all() { return boards; },
    get(id) { return boards.find(board => board.id === id); },
    /** Subject images the boards keep, protected from image collection. */
    get assets() { return boards.flatMap(board => Object.values(board.subjects || {})); },
    async create({ name, projectIds = [] }) {
      const now = new Date().toISOString();
      const board = { id: randomUUID(), name, createdAt: now, updatedAt: now, revision: 1, projectIds, settings: defaultBoardSettings(), subjects: {} };
      await write([...boards, board]);
      return board;
    },
    /** Save a changed copy of a board as its next revision. */
    async put(board) {
      const previous = boards.find(item => item.id === board.id);
      const next = { ...structuredClone(board), revision: (previous?.revision ?? 0) + 1, updatedAt: new Date().toISOString() };
      await write([...boards.filter(item => item.id !== board.id), next]);
      return next;
    },
    async remove(id) { await write(boards.filter(board => board.id !== id)); },
    async reload() { boards = await readBoards(path); },
  };
}
