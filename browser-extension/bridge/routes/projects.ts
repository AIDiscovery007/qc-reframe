import { bad, readBody, decodeImage, decodeSubjects, sourceUrlFor } from "../http.ts";
import { batchActive } from "../batches.ts";
import { projectIdFor } from "../projects.ts";
import { admitInput, admitReference, isCreationMode } from "../../lib/creation-modes.ts";
import { sessionIds } from "../sessions.ts";
import { isProjectId } from "../../lib/ids.ts";
import { errorStatus } from "../errors.ts";
import type { ProjectInput } from "../types.ts";
import type { App, RouteRequest } from "./context.ts";

/** Project, gallery, batch and task-feed routes. Returns true when the request was handled. */
export async function projectRoutes(request: RouteRequest, app: App): Promise<boolean> {
  const { req, res, path, query, json, validateQuery, includeHidden, submission, readSessions, assertSessionRequestActive } = request;
  const { state, gate, sessions, projects, batches, batchAdmission, publicBatch, scheduler, jobs, runtime, images, thumbnails, gallery, generationOutputs, imageCollection, taskFeed } = app;
  if (req.method === "GET" && path === "/gallery") {
    validateQuery(["offset", "limit", "search", "projectId", "ratio", "sort", "includeHidden"]);
    const integer = (key: string, fallback: number, minimum: number, maximum: number) => {
      const value = query.get(key);
      if (value === null) return fallback;
      if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < minimum || Number(value) > maximum) throw bad("无效画廊分页参数");
      return Number(value);
    };
    const search = query.get("search") || "", projectId = query.get("projectId") || undefined;
    const ratio = query.get("ratio") || "all", sort = query.get("sort") || "newest";
    if (search.length > 200 || (projectId && !isProjectId(projectId)) || !["all", "portrait", "landscape", "square"].includes(ratio) || !["newest", "oldest"].includes(sort)) throw bad("无效画廊筛选参数");
    json(200, await gallery.page({ offset: integer("offset", 0, 0, Number.MAX_SAFE_INTEGER), limit: integer("limit", 100, 1, 100), search, projectId, ratio, sort, includeHidden: includeHidden() }));
    return true;
  }
  if (req.method === "GET" && path === "/projects") {
    validateQuery(["page", "limit", "q", "status", "includeHidden"]);
    const showHidden = includeHidden();
    if (!["page", "limit", "q", "status"].some((key) => query.has(key))) json(200, projects.list({ includeHidden: showHidden }));
    else {
      const integer = (key: string, fallback: number, maximum: number) => {
        const value = query.get(key);
        if (value === null) return fallback;
        if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > maximum) throw bad("无效分页参数");
        return Number(value);
      };
      const status = query.get("status");
      if (status !== null && status !== "unstarted") throw bad("无效项目状态");
      const q = query.get("q") || "";
      if (q.length > 200) throw bad("搜索词最多 200 字符");
      json(200, projects.page({ page: integer("page", 1, Number.MAX_SAFE_INTEGER), limit: integer("limit", 24, 100), q, status: status ?? undefined, includeHidden: showHidden }));
    }
    return true;
  }
  if (req.method === 'GET' && path === '/batches') {
    validateQuery(['includeHidden']);
    const showHidden = includeHidden();
    const visible = (id: string) => !!projects.summary(id) && (showHidden || !projects.isHidden(id));
    // A deleted board's runs come marked: the task center lists none of them but still counts their tasks as theirs.
    // They have their own 30 most recent, so they never push a listed batch out.
    const recent = { listed: 0, deleted: 0 };
    json(200, [...batches.all].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(batch => publicBatch(batch, visible))
      .filter(batch => batch.items.length && (batch.items.some(batchActive) || recent[batch.boardDeleted ? "deleted" : "listed"]++ < 30)));
    return true;
  }
  if (req.method === 'POST' && (path === '/batches/preview' || path === '/batches')) {
    const body = await readBody(req);
    if (path.endsWith('/preview')) json(200, await batchAdmission.preview(body, submission.signal));
    else json(202, publicBatch(await batchAdmission.admit(body, submission.signal)));
    return true;
  }
  const batchCancelMatch = /^\/batches\/([\da-f-]{36})\/cancel$/.exec(path);
  if (req.method === 'POST' && batchCancelMatch) {
    const batch = batches.all.find(value => value.id === batchCancelMatch[1]);
    if (!batch) throw bad('批量任务不存在', 404);
    const body = await readBody(req);
    if (Object.keys(body).some(key => key !== 'projectId') || (body.projectId !== undefined && !batch.items.some(item => item.projectId === body.projectId))) throw bad('请选择该批次中的项目');
    const next = structuredClone(batch);
    // Without a project, a 完整复刻 batch stops only what has not started; a mood board run cancels everything left.
    for (const item of next.items) {
      if (body.projectId ? item.projectId !== body.projectId : !(item.status === 'queued' || batch.boardId && item.status === 'running')) continue;
      if (batchActive(item)) await scheduler.cancelItem(item);
    }
    await batches.put(next); json(200, publicBatch(next)); return true;
  }
  if (req.method === "POST" && path === "/projects/visibility") {
    const { ids, hidden } = await readBody(req);
    if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || !ids.every(isProjectId) || typeof hidden !== "boolean")
      throw bad("请选择有效项目和隐藏状态");
    const unique = [...new Set(ids)];
    if (unique.some((id) => !projects.summary(id))) throw bad("项目不存在，请刷新后重试", 404);
    const updatedIds = await projects.setHidden(unique, hidden);
    taskFeed.touch();
    json(200, { updatedIds, hidden, revision: projects.revision });
    return true;
  }
  if (req.method === "POST" && path === "/projects/delete") {
    const { ids } = await readBody(req);
    if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || !ids.every(isProjectId))
      throw bad("请选择有效项目");
    const unique = [...new Set(ids)];
    const history = unique.flatMap((id) => projects.get(id)?.jobs || []);
    if (unique.some(id => batches.hasProject(id)) || history.some((job) => job.status === "running" || runtime.has(job.id) || job.generations?.some((item) => item.status === "running" || runtime.has(item.id))))
      throw bad("所选项目仍在逆向或生图，请完成或取消任务后再删除", 409);
    try {
      const deletedIds = await projects.remove(unique);
      await generationOutputs.prune(jobs);
      taskFeed.touch();
      await imageCollection.collect();
      json(200, { deletedIds });
    }
    catch (error) { state.deletionFailed = true; throw error; }
    return true;
  }
  if (req.method === "POST" && path === "/projects") {
    const body = await readBody(req);
    const decoded = decodeImage(body.image);
    const created = !projects.summary(projectIdFor(decoded.bytes));
    if (created) admitReference(decoded.bytes.length);
    const project = await projects.register(decoded, { sourceUrl: sourceUrlFor(body.sourceUrl), capture: body.capture === "screenshot" ? "screenshot" : "original" });
    json(200, { ...projects.get(project.id), created });
    return true;
  }
  const inputMatch = /^\/projects\/([a-f0-9]{64})\/input$/.exec(path);
  if (req.method === "POST" && inputMatch) {
    const project = projects.summary(inputMatch[1] ?? "");
    if (!project) throw bad("项目不存在", 404);
    const body = await readBody(req);
    const { expectedRevision, referenceJobId, mode } = body;
    if (typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw bad("项目输入版本无效");
    if (expectedRevision !== project.inputRevision) throw bad("项目输入已在其他窗口更新，请重新打开项目", 409);
    const image = body.image === undefined ? undefined : decodeImage(body.image);
    // Only a replacement reference is new; the stored one is never rechecked.
    if (!image && !project.imageAsset) throw bad("这个项目的参考模板已不存在，请回到网页重新选择图片。", 404);
    const admitted = admitInput(mode, body, { stage: "input", reference: { bytes: image?.bytes.length ?? (await images.read(project.imageAsset ?? "")).length, entering: !!image } });
    if (!isCreationMode(mode)) throw bad("无效逆向模式");
    if (referenceJobId !== undefined && (typeof referenceJobId !== "string" || jobs.get(referenceJobId)?.projectId !== project.id)) throw bad("历史参考图不属于当前项目");
    const input: ProjectInput = { instruction: admitted.instruction, ...(admitted.variant ? { variant: admitted.variant } : {}), ...(admitted.sprite ? { sprite: admitted.sprite } : {}) };
    if (mode === "session") {
      gate.assert("agent");
      const ids = sessionIds(body.sessionIds ?? []);
      try { input.sessions = ids.length ? await readSessions(signal => sessions.metadata(ids, signal)) : []; }
      catch (error) { throw errorStatus(error) ? error : bad("无法读取所选会话，请刷新后重试", 503); }
    }
    if (admitted.subjects) input.subjects = await images.putSubjects(decodeSubjects(admitted.subjects));
    else if (admitted.subjectImage !== undefined) input.subjectAsset = await images.put(decodeImage(admitted.subjectImage));
    input.referenceIndex = admitted.referenceIndex;
    if (projects.summary(project.id)?.inputRevision !== expectedRevision) throw bad("项目输入已在其他窗口更新，请重新打开项目", 409);
    if (mode === "session") assertSessionRequestActive();
    await projects.saveInput(project.id, { image, mode, input, referenceJobId, expectedRevision });
    await imageCollection.afterInputCommit();
    taskFeed.touch();
    json(200, await projects.reference(project.id));
    return true;
  }
  const projectMatch = /^\/projects\/([a-f0-9]{64})(\/(?:reference|thumbnail))?$/.exec(path);
  if (req.method === "GET" && projectMatch) {
    validateQuery(projectMatch[2] === "/thumbnail" ? ["reference"] : projectMatch[2] ? [] : ["revision"]);
    if (query.has("reference") && query.get("reference") !== "1") throw bad("无效缩略图参数");
    const revision = query.get("revision");
    if (revision !== null && (!revision || revision.length > 100)) throw bad("无效版本参数");
    const project = projects.summary(projectMatch[1] ?? "");
    if (!project) throw bad("项目不存在", 404);
    if (projectMatch[2] === "/thumbnail") {
      if (!query.has("reference") && project.cover?.imageAsset) {
        try {
          json(200, { ...await thumbnails.read(project.cover.imageAsset), source: { kind: "generation", jobId: project.cover.jobId, generationId: project.cover.generationId } });
          return true;
        }
        catch { /* A missing generated cover can still show the source template. */ }
      }
      if (!project.imageAsset) throw bad("这个项目的参考模板已不存在，请回到网页重新选择图片。", 404);
      json(200, { ...await thumbnails.read(project.imageAsset), source: { kind: "reference" } });
    } else if (projectMatch[2]) {
      const reference = await projects.reference(project.id);
      if (!reference) throw bad("这个项目的参考模板已不存在，请回到网页重新选择图片。", 404);
      decodeImage(reference.image);
      json(200, reference);
    } else json(200, query.get("revision") === project.revision ? { unchanged: true, revision: project.revision } : projects.get(project.id));
    return true;
  }
  if (req.method === "GET" && path === "/task-feed") {
    validateQuery(["revision"]);
    const cursor = query.get("revision") || "";
    if (cursor.length > 100) throw bad("无效版本参数");
    await taskFeed.wait(cursor, res);
    if (!res.destroyed) {
      const snapshot = taskFeed.snapshot(jobs, projects, scheduler.runFeed());
      json(200, cursor === snapshot.revision ? { revision: cursor, unchanged: true } : snapshot);
    }
    return true;
  }
  return false;
}
