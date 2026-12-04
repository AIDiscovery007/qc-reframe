// 灵感板页面 Board Session：灵感板列表、打开的灵感板、它的运行设置与运行记录。
// 页面只订阅这里的状态并调用动作。每个请求在开始时记下打开的灵感板与轮次，响应只在两者都未变时应用。
import type { Batch, BatchItem, Board, BoardDetail, BoardRunPreview } from "./types";
import { boardRunProblem, runProgress, type BoardDirection, type BoardMode, type BoardSettings } from "./boards.ts";
import { isQueued } from "./generation-groups.ts";
import { adaptDefaultInstruction, numberedDefaultInstruction } from "./task-instruction.ts";

export type BoardIO = {
  request<T>(message: Record<string, unknown>): Promise<T>;
  pollWhileVisible(refresh: () => Promise<number>): () => void;
  randomId(): string;
};

/** The one action under way besides edits; a second click while one runs does nothing. */
export type BoardPending = "" | "create" | "delete" | "preview" | "run" | "cancel" | "retry";

export type BoardPageState = {
  boards: Board[];
  listLoaded: boolean;
  listError: string;
  openId?: string;
  detail?: BoardDetail;
  detailError: string;
  pending: BoardPending;
  /** Edits waiting or being saved, and images waiting or being uploaded. */
  saving: number;
  uploading: number;
  actionError: string;
  /** The confirmed check before a run, for the revision it was made on, and the request ID its run will reuse. */
  preview?: BoardRunPreview & { requestId: string };
  /** The run whose results are shown. */
  runId?: string;
};

const initial = (): BoardPageState => ({ boards: [], listLoaded: false, listError: "", detailError: "", pending: "", saving: 0, uploading: 0, actionError: "" });

/** The subject a path keeps in a board; a full recreation takes none. */
export const boardSubjectMode = (mode: BoardMode) => mode === "recreate" ? undefined : mode;
/** Whether a run of the board pairs one reference with each subject of its list (「一张参考 · 多个主体」). */
export const boardManySubjects = (board: Pick<Board, "settings">) => board.settings.direction === "subjects";
// A run of many subjects always reverses with a subject, so its instruction is numbered for one.
const boardHasSubject = (board: Pick<Board, "settings" | "subjects">, mode = board.settings.mode) => {
  const subject = boardSubjectMode(mode);
  return !!subject && (boardManySubjects(board) || !!board.subjects[subject]);
};
/** The reference a run of many subjects uses: the chosen one while it is still on the board. */
export const boardReference = (board: Pick<Board, "settings" | "projectIds">) => {
  const { reference } = board.settings;
  return reference !== undefined && board.projectIds.includes(reference) ? reference : undefined;
};

/** The task instruction a path starts from: the built-in default, numbered with the reference as image 1. */
export const boardDefaultInstruction = (mode: BoardMode, hasSubject: boolean, variant?: "figure") =>
  numberedDefaultInstruction(mode, hasSubject ? 1 : 0, 0, variant);

/**
 * The instruction shown for the board's path: what the user saved, else the path's default. A saved built-in default is
 * numbered for the subject the board has now, as the workspace's is; text the user wrote stays as written.
 */
export function boardInstruction(board: Pick<Board, "settings" | "subjects">, mode = board.settings.mode) {
  const path = board.settings.paths[mode], hasSubject = boardHasSubject(board, mode);
  return path.instruction === undefined ? boardDefaultInstruction(mode, hasSubject, path.variant)
    : adaptDefaultInstruction(path.instruction, mode, hasSubject ? 1 : 0, 0, path.variant);
}

/** Why the board cannot run now, or an empty string. */
export function boardRunBlocked(board: Pick<Board, "settings" | "subjects" | "projectIds" | "subjectList">) {
  if (!board.projectIds.length) return "先加入参考图";
  if (boardManySubjects(board)) return boardRunProblem(board.settings.mode, { hasSubject: board.subjectList.length > 0, instruction: boardInstruction(board),
    direction: "subjects", hasReference: boardReference(board) !== undefined });
  return boardRunProblem(board.settings.mode, { hasSubject: boardHasSubject(board), instruction: boardInstruction(board) });
}

/** One reference's place in a run, in the words its cell shows. */
export function runCellPhase(item: BatchItem): string {
  if (item.status === "running") {
    if (!item.reversed && !item.generateOnly) return "逆向中";
    const running = (item.images ?? []).filter(image => image.status === "running");
    return running.length && running.every(isQueued) ? "排队中" : "生图中";
  }
  return { queued: "排队中", completed: "已完成", failed: "失败", cancelled: "已取消", rejected: "未受理" }[item.status];
}

/** A run as one task: references reversed, images made, and its overall state. */
export function runSummary(run: Batch) {
  const items = run.items.filter(item => item.status !== "rejected");
  return {
    ...runProgress(run.items),
    reversed: items.filter(item => item.reversed).length,
    images: items.reduce((total, item) => total + (item.images?.filter(image => image.status === "completed").length ?? 0), 0),
    // A retried reference asks only for the images it was missing (`count`).
    imageTotal: run.generates === false ? 0 : items.reduce((total, item) => total + (item.count ?? run.count ?? 1), 0),
  };
}

export const runActive = (run: Pick<Batch, "items">) => run.items.some(item => item.status === "queued" || item.status === "running");

/**
 * The board page's single owner. `open` and `close` start a new round; a response from an earlier round, or for another
 * board, is dropped. Edits run one after another, each built from the board as the previous edit saved it, and name
 * that revision: an edit from another window is refused and the saved board reloaded instead of overwritten.
 */
export function createBoardSession(io: BoardIO) {
  let state = initial();
  const listeners = new Set<() => void>();
  // `failures` counts edits that did not save, so an action waiting on the queue can tell its inputs did not land.
  let round = 0, writes = 0, failures = 0, busy = false;
  // Each path's subject choices, counted as the user makes them, so a later choice outranks an image still decoding.
  const subjectEdits = { reenact: 0, style: 0 };
  let queue: Promise<unknown> = Promise.resolve();
  const update = (patch: Partial<BoardPageState> | ((current: BoardPageState) => Partial<BoardPageState>)) => {
    state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
    for (const listener of [...listeners]) listener();
  };
  const current = (ticket: number, id = state.openId) => ticket === round && !!id && state.openId === id;
  const applyDetail = (detail: BoardDetail) => update(current => ({ detail, detailError: "",
    // The run shown stays the one the user picked while it exists; otherwise the newest.
    runId: detail.runs.some(run => run.id === current.runId) ? current.runId : detail.runs[0]?.id,
    // A preview stands only for the revision it checked.
    preview: current.preview?.revision === detail.revision ? current.preview : undefined,
    boards: current.boards.map(board => board.id === detail.id ? detail : board) }));
  const refused = (message: string) => /已在其他窗口更新|已更新/.test(message);

  const loadList = async () => {
    const ticket = round;
    try {
      const boards = await io.request<Board[]>({ type: "alchemy:boards" });
      if (ticket === round) update({ boards, listLoaded: true, listError: "" });
    } catch (error) { if (ticket === round) update({ listLoaded: true, listError: (error as Error).message }); }
  };
  const loadDetail = async () => {
    const id = state.openId, ticket = round, written = writes;
    if (!id) return;
    try {
      // The shown run is asked for by name, so an older one past the newest twenty still comes back.
      const detail = await io.request<BoardDetail>({ type: "alchemy:board", id, ...(state.runId ? { run: state.runId } : {}) });
      // A read that overlapped a write may describe the board before it; the write's own answer wins.
      if (current(ticket, id) && written === writes) applyDetail(detail);
    } catch (error) { if (current(ticket, id)) update({ detailError: (error as Error).message }); }
  };

  /** The board and round an edit belongs to, taken when the user starts it. */
  const capture = () => ({ ticket: round, id: state.openId });
  /**
   * Queue an edit of the board open when the user started it (`target`). `message` is built when its turn comes;
   * returning nothing skips it, and so does leaving that board first. Answers whether the board saved this edit.
   */
  const write = (message: (detail: BoardDetail) => Record<string, unknown> | undefined, counter: "saving" | "uploading" = "saving", target = capture()) => {
    const { ticket, id } = target;
    update(current => ({ [counter]: current[counter] + 1, actionError: "" }));
    const step = queue.then(async () => {
      const detail = state.detail;
      if (!current(ticket, id) || !detail) return false;
      const body = message(detail);
      if (!body) return false;
      writes++;
      try {
        const saved = await io.request<BoardDetail>(body);
        if (!current(ticket, id)) return false;
        applyDetail(saved);
        return true;
      } catch (error) {
        failures++;
        if (!current(ticket, id)) return false;
        const text = (error as Error).message;
        update({ actionError: text });
        writes++;
        if (refused(text)) await loadDetail();
        return false;
      } finally { writes++; }
    }).finally(() => update(current => ({ [counter]: current[counter] - 1 })));
    queue = step;
    return step;
  };
  const edit = (patch: (detail: BoardDetail) => Record<string, unknown> | undefined, target = capture()) =>
    write(detail => { const body = patch(detail); return body && { type: "alchemy:board-update", id: detail.id, expectedRevision: detail.revision, ...body }; }, "saving", target);
  /**
   * Images take a while to decode. The upload belongs to the board open when it started; finishing after the user
   * left that board saves nothing anywhere. Decoding already counts as uploading.
   */
  const prepared = async <T>(value: T | Promise<T>, save: (value: T, target: ReturnType<typeof capture>) => Promise<unknown>) => {
    const target = capture();
    update(count => ({ uploading: count.uploading + 1 }));
    let ready: T;
    // Saving counts itself, so the decoding count ends just before the save starts (in the same synchronous step).
    try { ready = await value; } finally { update(count => ({ uploading: count.uploading - 1 })); }
    if (current(target.ticket, target.id)) await save(ready, target);
  };
  const editSettings = (change: (settings: BoardSettings, detail: BoardDetail) => BoardSettings) =>
    edit(detail => ({ settings: change(detail.settings, detail) }));
  const setReferences = (change: (ids: string[]) => string[] | undefined) =>
    edit(detail => { const projectIds = change([...detail.projectIds]); return projectIds && { projectIds }; });
  const setSubjectList = (change: (assets: string[]) => string[] | undefined) =>
    edit(detail => { const subjectList = change([...detail.subjectList]); return subjectList && { subjectList }; });
  /** Move `item` in `list` by `delta` places, or answer nothing when it cannot move. */
  const moved = (list: string[], item: string, delta: number) => {
    const index = list.indexOf(item), target = index + delta;
    if (index < 0 || target < 0 || target >= list.length) return;
    list.splice(target, 0, ...list.splice(index, 1));
    return list;
  };

  // One action at a time: the synchronous flag stops a repeated click before the next render disables the button.
  // `pending` always belongs to the one running action, so it ends with that action even after a round change
  // (creating or deleting a board opens another page); only the action's other results are dropped as stale.
  const act = async <T>(pending: BoardPending, action: (ticket: number) => Promise<T>): Promise<T | undefined> => {
    if (busy) return;
    busy = true;
    const ticket = round;
    update({ pending, actionError: "" });
    try { return await action(ticket); }
    catch (error) {
      if (ticket !== round) return;
      const message = (error as Error).message;
      update({ actionError: message });
      if (refused(message)) await loadDetail();
    } finally { busy = false; update({ pending: "" }); }
  };

  return {
    getState: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /** Keep the list, or the open board, current while the page is visible: every 2 s while a run is active. */
    watch: () => io.pollWhileVisible(async () => {
      if (state.openId) await loadDetail(); else await loadList();
      return state.openId && state.detail?.runs.some(runActive) ? 2000 : 10_000;
    }),
    refresh: () => state.openId ? loadDetail() : loadList(),
    open(id: string, runId?: string) {
      round++;
      update(current => ({ openId: id, detail: current.detail?.id === id ? current.detail : undefined, detailError: "", actionError: "", preview: undefined, runId }));
      return loadDetail();
    },
    close() {
      round++;
      update({ openId: undefined, detail: undefined, detailError: "", actionError: "", preview: undefined, runId: undefined });
      return loadList();
    },
    create: (name: string, projectIds: string[] = []) => act("create", async ticket => {
      const detail = await io.request<BoardDetail>({ type: "alchemy:board-create", name, projectIds });
      if (ticket !== round) return detail;
      round++;
      update(current => ({ boards: [detail, ...current.boards], openId: detail.id, detail, runId: undefined, preview: undefined }));
      return detail;
    }),
    rename: (name: string) => edit(detail => name === detail.name ? undefined : { name }),
    setMode: (mode: BoardMode) => editSettings(settings => ({ ...settings, mode })),
    /** Switch the run direction; a run of many subjects cannot be a 完整复刻, so it moves to 主体重演. */
    setDirection: (direction: BoardDirection) => editSettings(settings => ({ ...settings, direction, ...(direction === "subjects" && settings.mode === "recreate" ? { mode: "reenact" as const } : {}) })),
    /** Choose the reference a run of many subjects uses, or none. */
    setReference: (projectId?: string) => editSettings(settings => { const { reference: _reference, ...rest } = settings; return projectId ? { ...rest, reference: projectId } : rest; }),
    /**
     * Save a path's instruction: `mode` is the path shown when the user wrote it, taken now, so a path switch queued
     * before this save cannot move it to another path. Saving the text the path would show anyway changes nothing.
     */
    setInstruction: (instruction: string, mode = state.detail?.settings.mode) => editSettings((settings, detail) =>
      !mode || instruction === boardInstruction(detail, mode) ? settings
        : { ...settings, paths: { ...settings.paths, [mode]: { ...settings.paths[mode], instruction } } }),
    setVariant: (variant?: "figure") => editSettings((settings, detail) => {
      const path = settings.paths.reenact;
      // An instruction left at its default follows the generation method it describes.
      const edited = path.instruction !== undefined && path.instruction !== boardDefaultInstruction("reenact", !!detail.subjects.reenact, path.variant);
      return { ...settings, paths: { ...settings.paths, reenact: { ...(edited ? { instruction: path.instruction } : {}), ...(variant ? { variant } : {}) } } };
    }),
    setCount: (count: number) => editSettings(settings => ({ ...settings, count })),
    setSize: (size: BoardSettings["size"]) => editSettings(settings => ({ ...settings, size })),
    setLanguage: (language: "zh" | "en") => editSettings(settings => ({ ...settings, language })),
    /**
     * Set a path's subject. An image still decoding is saved only if its board is still open and the user made no
     * later subject choice for that path meanwhile (removing it, picking a reference or another image).
     */
    setSubject: (mode: "reenact" | "style", subject: { image: string } | { projectId: string } | { clear: true } | Promise<{ image: string }>) => {
      const made = ++subjectEdits[mode];
      return subject instanceof Promise
        ? prepared(subject, (value, target) => made === subjectEdits[mode] ? edit(() => ({ subject: { mode, ...value } }), target) : Promise.resolve())
        : edit(() => ({ subject: { mode, ...subject } }));
    },
    /** Move one reference by `delta` places; the order is the order a run reverses and shows them. */
    move: (projectId: string, delta: number) => setReferences(ids => moved(ids, projectId, delta)),
    removeReference: (projectId: string) => setReferences(ids => ids.includes(projectId) ? ids.filter(id => id !== projectId) : undefined),
    /** Add projects at the end; adding needs no revision, so it never conflicts with an edit. */
    add: (projectIds: string[]) => write(detail => ({ type: "alchemy:board-add", id: detail.id, projectIds })),
    /** Move one subject of the list by `delta` places; a run of many subjects reverses and shows them in this order. */
    moveSubject: (asset: string, delta: number) => setSubjectList(list => moved(list, asset, delta)),
    removeSubject: (asset: string) => setSubjectList(list => list.includes(asset) ? list.filter(item => item !== asset) : undefined),
    /** Add images projects lend (their references or saved subjects) to the subject list, in the order picked; needs no revision. */
    pickSubjects: (picks: { projectId: string; asset: string }[]) => write(detail => ({ type: "alchemy:board-subjects-add", id: detail.id, subjects: picks })),
    /** Upload images as subjects, one at a time, to the board the upload started on. */
    uploadSubjects: (images: string[] | Promise<string[]>) => prepared(images, (list, target) =>
      Promise.all(list.map(image => write(detail => ({ type: "alchemy:board-subjects-add", id: detail.id, subjects: [{ image }] }), "uploading", target)))),
    /** Upload images as references, one at a time; each becomes (or reuses) its project and joins the board it started on. */
    upload: (images: string[] | Promise<string[]>) => prepared(images, (list, target) =>
      Promise.all(list.map(image => write(detail => ({ type: "alchemy:board-upload", id: detail.id, image }), "uploading", target)))),
    remove: () => act("delete", async ticket => {
      const id = state.openId;
      if (!id) return;
      await queue;
      await io.request({ type: "alchemy:board-delete", id });
      if (ticket !== round) return;
      round++;
      update(current => ({ boards: current.boards.filter(board => board.id !== id), openId: undefined, detail: undefined, runId: undefined, preview: undefined }));
      await loadList();
    }),
    /**
     * Check a run before it starts, after every edit already made. A path whose instruction was never edited, or keeps a
     * built-in default numbered for another subject, saves the text shown first, so the run freezes the text the user saw.
     */
    preview: () => act("preview", async ticket => {
      const id = state.openId, failed = failures;
      await queue;
      // An edit queued before this (the instruction just typed) did not save: checking now would run other inputs.
      if (failures !== failed) return;
      let detail = state.detail;
      if (!current(ticket, id) || !detail) return;
      const { mode, paths } = detail.settings;
      if (boardSubjectMode(mode) && paths[mode].instruction !== boardInstruction(detail)) {
        writes++;
        try {
          detail = await io.request<BoardDetail>({ type: "alchemy:board-update", id: detail.id, expectedRevision: detail.revision,
            settings: { ...detail.settings, paths: { ...paths, [mode]: { ...paths[mode], instruction: boardInstruction(detail) } } } });
        } finally { writes++; }
        if (!current(ticket, id)) return;
        applyDetail(detail);
      }
      const preview = await io.request<BoardRunPreview>({ type: "alchemy:board-run-preview", id: detail.id, expectedRevision: detail.revision });
      if (current(ticket, id) && state.detail?.revision === preview.revision) update({ preview: { ...preview, requestId: io.randomId() } });
    }),
    dismissPreview: () => update({ preview: undefined }),
    /** Start the run the user confirmed; repeating the same confirmation returns the same run. */
    run: () => act("run", async ticket => {
      const { openId: id, preview } = state;
      if (!id || !preview) return;
      const run = await io.request<Batch>({ type: "alchemy:board-run", id, expectedRevision: preview.revision, requestId: preview.requestId });
      if (!current(ticket, id)) return;
      update({ preview: undefined, runId: run.id });
      await loadDetail();
    }),
    showRun: (runId: string) => update({ runId }),
    /** Cancel every reference of a run that has not finished. */
    cancelRun: (runId: string) => act("cancel", async ticket => {
      const id = state.openId;
      await io.request({ type: "alchemy:batch-cancel", id: runId });
      if (current(ticket, id)) await loadDetail();
    }),
    /** Run a run's failed references again under the current Agent and channel; a reverse that succeeded is kept. */
    retry: (runId: string) => act("retry", async ticket => {
      const id = state.openId;
      const run = await io.request<Batch>({ type: "alchemy:batch-retry", id: runId, requestId: io.randomId() });
      if (!current(ticket, id)) return;
      update({ runId: run.id });
      await loadDetail();
    }),
    dismissError: () => update({ actionError: "" }),
  };
}
export type BoardSession = ReturnType<typeof createBoardSession>;
