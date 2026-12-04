import { bad, readBody, decodeImage } from "../http.ts";
import { batchActive } from "../batches.ts";
import { withoutProjects } from "../boards.ts";
import { admitBoardName, admitBoardProjects, admitBoardSettings, admitBoardSubjectList, MAX_BOARDS, MAX_BOARD_SUBJECTS } from "../../lib/boards.ts";
import { admitSubject } from "../../lib/creation-modes.ts";
import { isImageAsset, isProjectId, isTaskId } from "../../lib/ids.ts";
import { errorCode } from "../errors.ts";
import type { Fields } from "../../lib/creation-modes.ts";
import type { Board, ImageBytes } from "../types.ts";
import type { App, RouteRequest } from "./context.ts";

const SUBJECT_MODES = ["reenact", "style"] as const;
type SubjectMode = typeof SUBJECT_MODES[number];
const isSubjectMode = (value: unknown): value is SubjectMode => SUBJECT_MODES.some(mode => mode === value);
const RUNS_SHOWN = 20;
const MULTI_SUBJECT_LABEL = "多图重演的主体";

/** Mood board routes, and retrying a run's failed items. Returns true when the request was handled. */
export async function boardRoutes(request: RouteRequest, app: App): Promise<boolean> {
  const { req, path, query, json, validateQuery, submission } = request;
  const { boards, batches, batchAdmission, publicBatch, projects, images, thumbnails, scheduler, batchGenerationSettings, taskFeed } = app;
  const view = (board: Board) => ({ id: board.id, name: board.name, createdAt: board.createdAt, updatedAt: board.updatedAt, revision: board.revision,
    projectIds: board.projectIds, settings: board.settings, subjects: board.subjects || {}, subjectList: board.subjectList ?? [],
    running: batches.all.some(batch => batch.boardId === board.id && batch.items.some(batchActive)),
    // The first four references and their current image, so a page showing an older image reloads it.
    cover: board.projectIds.slice(0, 4).map(projectId => ({ projectId, imageAsset: projects.summary(projectId)?.imageAsset })) });
  // A board's references in order; one whose project is gone (only until deletion cleanup) shows as missing.
  // Runs are the newest twenty plus `shown`, the run the user asked for by name (a reminder can name an older one);
  // each keeps its number (第 N 次) counted from the board's first run, so dropping older ones renumbers nothing.
  const detail = (board: Board, shown?: string | null) => {
    const all = batches.all.filter(batch => batch.boardId === board.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const numbered = all.map((batch, index) => ({ ...publicBatch(batch), ordinal: index + 1 })).reverse();
    const runs = numbered.slice(0, RUNS_SHOWN);
    const asked = shown && !runs.some(run => run.id === shown) && numbered.find(run => run.id === shown);
    return { ...view(board),
      members: board.projectIds.map(projectId => { const project = projects.summary(projectId); return project ? { projectId, title: project.title, imageAsset: project.imageAsset } : { projectId, title: "项目不存在", missing: true }; }),
      runs: asked ? [...runs, asked] : runs };
  };
  const find = (id: string) => {
    const board = boards.get(id);
    if (!board) throw bad("灵感板不存在", 404);
    return board;
  };
  const existing = (ids: unknown) => {
    const projectIds = admitBoardProjects(ids, isProjectId);
    if (projectIds.some(id => !projects.summary(id))) throw bad("项目不存在，请刷新后重试", 404);
    return projectIds;
  };
  const allowed = (body: Fields, keys: string[]) => { if (Object.keys(body).some(key => !keys.includes(key))) throw bad("无效灵感板请求"); };
  // A thumbnail of a stored image the request is entitled to; a collected image says it is gone.
  const thumbnail = async (asset: string, gone: string) => {
    try { json(200, { ...await thumbnails.read(asset), source: { kind: "reference" } }); }
    catch (error) { if (errorCode(error) === "ENOENT") throw bad(gone, 404); throw error; }
  };
  /**
   * The images a project can lend as a subject, each once: its reference, then the subject saved on 主体重演, 提取风格
   * and each of 多图重演's subjects. Picking from a project adds the image itself, so the project may change it later.
   */
  const projectSubjects = (projectId: string) => {
    const project = projects.summary(projectId);
    if (!project) throw bad("项目不存在", 404);
    const found: { asset: string; label: string }[] = [];
    const take = (asset: string | undefined, label: string) => { if (asset && !found.some(item => item.asset === asset)) found.push({ asset, label }); };
    take(project.imageAsset, "参考图");
    take(projects.input(projectId, "reenact")?.subjectAsset, "主体重演的主体");
    take(projects.input(projectId, "style")?.subjectAsset, "提取风格的主体");
    for (const [index, subject] of (projects.input(projectId, "multi-reenact")?.subjects ?? []).entries()) take(subject.subjectAsset, `${MULTI_SUBJECT_LABEL} ${index + 1}`);
    return found;
  };

  if (req.method === "GET" && path === "/boards") {
    validateQuery([]);
    json(200, [...boards.all].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(view));
    return true;
  }
  if (req.method === "POST" && path === "/boards") {
    const body = await readBody(req);
    allowed(body, ["name", "projectIds"]);
    if (boards.all.length >= MAX_BOARDS) throw bad(`最多 ${MAX_BOARDS} 个灵感板`, 409);
    json(201, detail(await boards.create({ name: admitBoardName(body.name), projectIds: existing(body.projectIds ?? []) })));
    return true;
  }
  const projectSubjectsMatch = /^\/projects\/([a-f0-9]{64})\/subjects$/.exec(path);
  if (req.method === "GET" && projectSubjectsMatch) {
    validateQuery([]);
    const found = projectSubjects(projectSubjectsMatch[1] ?? "");
    const listed = [];
    for (const item of found) {
      try { listed.push({ ...item, ...await thumbnails.read(item.asset) }); }
      catch (error) { if (errorCode(error) !== "ENOENT") throw error; }
    }
    json(200, listed);
    return true;
  }
  const subjectMatch = /^\/boards\/([\da-f-]{36})\/subjects\/([a-f0-9]{64}\.(?:png|jpeg|webp))\/thumbnail$/.exec(path);
  if (req.method === "GET" && subjectMatch) {
    validateQuery([]);
    const asset = subjectMatch[2] ?? "";
    if (!(find(subjectMatch[1] ?? "").subjectList ?? []).includes(asset)) throw bad("灵感板没有这个主体", 404);
    await thumbnail(asset, "这个主体的图片已不存在");
    return true;
  }
  const match = /^\/boards\/([\da-f-]{36})(\/add|\/subject|\/subjects\/add|\/delete|\/runs\/preview|\/runs)?$/.exec(path);
  if (match) {
    const [, id = "", action = ""] = match;
    if (req.method === "GET" && !action) {
      validateQuery(["run"]);
      const run = query.get("run");
      if (run !== null && !isTaskId(run)) throw bad("无效运行");
      json(200, detail(find(id), run)); return true;
    }
    if (req.method === "GET" && action === "/subject") {
      validateQuery(["mode"]);
      const mode = query.get("mode");
      const asset = isSubjectMode(mode) ? find(id).subjects?.[mode] : undefined;
      if (!asset) throw bad("这个路径还没有主体图", 404);
      json(200, { image: await images.stored({ subjectAsset: asset }, true) });
      return true;
    }
    if (req.method !== "POST") return false;
    const board = find(id);
    const body = await readBody(req);
    // Adding from the project library or the workspace appends without a revision: nothing the user typed can be lost.
    if (action === "/add") {
      allowed(body, ["projectIds"]);
      const added = existing(body.projectIds).filter(projectId => !board.projectIds.includes(projectId));
      const projectIds = existing([...board.projectIds, ...added]);
      json(200, detail(added.length ? await boards.put({ ...board, projectIds }) : board));
      return true;
    }
    // Adding subjects appends without a revision too. Each is an upload or an image a project lends (its reference or a
    // saved subject), stored once by its content; an image already on the list is refused, so the list never runs a subject twice.
    if (action === "/subjects/add") {
      allowed(body, ["subjects"]);
      const sources = body.subjects;
      if (!Array.isArray(sources) || !sources.length || sources.length > MAX_BOARD_SUBJECTS) throw bad("请提供要加入的主体");
      const list = [...board.subjectList ?? []], added: { asset: string; image?: ImageBytes }[] = [];
      for (const source of sources as unknown[]) {
        const { image, projectId, asset } = (source && typeof source === "object" ? source : {}) as Fields;
        let entry: { asset: string; image?: ImageBytes };
        if (image !== undefined && projectId === undefined && asset === undefined) {
          const decoded = decodeImage(image);
          admitSubject(decoded.bytes.length);
          entry = { asset: images.assetFor(decoded), image: decoded };
        } else if (image === undefined && isProjectId(projectId) && isImageAsset(asset)) {
          if (!projectSubjects(projectId).some(item => item.asset === asset)) throw bad("这张图不属于所选项目，请刷新后重试", 409);
          entry = { asset };
        } else throw bad("请提供一张主体图");
        if (list.includes(entry.asset) || added.some(item => item.asset === entry.asset)) throw bad("这张主体已在列表中", 409);
        added.push(entry);
      }
      if (list.length + added.length > MAX_BOARD_SUBJECTS) throw bad(`最多 ${MAX_BOARD_SUBJECTS} 个主体`, 409);
      for (const entry of added) list.push(entry.image ? await images.put(entry.image) : entry.asset);
      json(200, detail(await boards.put({ ...board, subjectList: list })));
      return true;
    }
    if (action === "/delete") {
      allowed(body, []);
      // Deleting a board cancels its running runs; every task stays in its project's history. The run records stay,
      // unlisted, so their reverses and images stay covered by the run and never come back as new tasks.
      const runs = batches.all.filter(batch => batch.boardId === id);
      for (const run of runs) {
        if (!run.items.some(batchActive)) continue;
        const next = structuredClone(run);
        for (const item of next.items) if (batchActive(item)) await scheduler.cancelItem(item);
        await batches.put(next);
        batchGenerationSettings.delete(run.id);
      }
      await boards.remove(id);
      taskFeed.touch();
      json(200, { deletedId: id });
      return true;
    }
    if (action === "/runs/preview") {
      allowed(body, ["expectedRevision"]);
      if (body.expectedRevision !== board.revision) throw bad("灵感板已更新，请重新打开", 409);
      json(200, await batchAdmission.previewRun(board, submission.signal));
      return true;
    }
    if (action === "/runs") {
      allowed(body, ["expectedRevision", "requestId"]);
      json(202, publicBatch(await batchAdmission.admitRun(board, body, submission.signal)));
      return true;
    }
    // Edits name the revision they were made on, so an edit from another window is refused instead of overwritten.
    allowed(body, ["expectedRevision", "name", "projectIds", "settings", "subject", "subjectList"]);
    if (body.expectedRevision !== board.revision) throw bad("灵感板已在其他窗口更新，请重新打开", 409);
    let next = structuredClone(board);
    if (body.name !== undefined) next.name = admitBoardName(body.name);
    if (body.settings !== undefined) next.settings = admitBoardSettings(body.settings);
    // A reference that leaves the board is no longer the one a run of one reference uses.
    if (body.projectIds !== undefined) { const projectIds = existing(body.projectIds); next = withoutProjects(next, id => !projectIds.includes(id)); next.projectIds = projectIds; }
    if (next.settings.reference !== undefined && !next.projectIds.includes(next.settings.reference)) throw bad("参考图须是这个灵感板里的图片，请刷新后重试", 409);
    // The list is reordered or shortened here; adding goes through /subjects/add.
    if (body.subjectList !== undefined) {
      const list = admitBoardSubjectList(body.subjectList, isImageAsset);
      if (list.some(asset => !(board.subjectList ?? []).includes(asset))) throw bad("主体列表已更新，请刷新后重试", 409);
      next.subjectList = list;
    }
    if (body.subject !== undefined) {
      // Read field by field below; a missing or non-object subject has none of them.
      const { mode, image, projectId, clear } = (body.subject && typeof body.subject === "object" ? body.subject : {}) as Fields;
      if (!isSubjectMode(mode) || [image, projectId, clear].filter(value => value !== undefined).length !== 1) throw bad("请提供一张主体图");
      next.subjects ||= {};
      if (clear === true) delete next.subjects[mode];
      else {
        // A subject is stored once by its content; a project's reference can stand in as the subject.
        const subject: ImageBytes & { asset?: string } = projectId !== undefined ? await subjectFromProject(projectId) : decodeImage(image);
        admitSubject(subject.bytes.length);
        next.subjects[mode] = subject.asset ?? await images.put(subject);
      }
    }
    json(200, detail(await boards.put(next)));
    return true;
  }
  // A run item's subject as the run froze it: removing it from the board's list later changes nothing here.
  const runSubjectMatch = /^\/batches\/([\da-f-]{36})\/subjects\/([a-f0-9]{64}\.(?:png|jpeg|webp))\/thumbnail$/.exec(path);
  if (req.method === "GET" && runSubjectMatch) {
    validateQuery([]);
    const asset = runSubjectMatch[2] ?? "";
    if (!batches.all.find(batch => batch.id === runSubjectMatch[1])?.items.some(item => item.subject?.asset === asset)) throw bad("这次运行没有这个主体", 404);
    await thumbnail(asset, "这次运行的主体图已不存在");
    return true;
  }
  // A run's reference as that run froze it, not the project's current one: replacing or rotating it later changes nothing here.
  // In a run of many subjects every item names the same project, and a subject that was not accepted froze nothing: read an item that did.
  const referenceMatch = /^\/batches\/([\da-f-]{36})\/references\/([a-f0-9]{64})\/thumbnail$/.exec(path);
  if (req.method === "GET" && referenceMatch) {
    validateQuery([]);
    const item = batches.all.find(batch => batch.id === referenceMatch[1])?.items.find(value => value.projectId === referenceMatch[2] && value.snapshot?.imageAsset);
    if (!item?.snapshot?.imageAsset) throw bad("这次运行没有这张参考图", 404);
    await thumbnail(item.snapshot.imageAsset, "这次运行的参考图已不存在");
    return true;
  }
  const retryMatch = /^\/batches\/([\da-f-]{36})\/retry$/.exec(path);
  if (req.method === "POST" && retryMatch) {
    const source = batches.all.find(batch => batch.id === retryMatch[1]);
    if (!source || !isTaskId(source.id) || source.boardId && !boards.get(source.boardId)) throw bad("运行不存在", 404);
    const body = await readBody(req);
    allowed(body, ["requestId"]);
    json(202, publicBatch(await batchAdmission.retry(source, body, submission.signal)));
    return true;
  }
  return false;

  async function subjectFromProject(projectId: unknown) {
    if (!isProjectId(projectId)) throw bad("项目编号无效");
    const project = projects.summary(projectId);
    if (!project) throw bad("项目不存在", 404);
    return images.load(project);
  }
}
