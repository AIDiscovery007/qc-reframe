import { readFile, lstat } from "node:fs/promises";
import sharp from "sharp";
import { bad, readBody } from "../http.ts";
import { readSnapshot } from "../../lib/creation-modes.ts";
import { groupMembers, removalProblem } from "../../lib/generation-groups.ts";
import { errorCode, errorMessage, errorStatus } from "../errors.ts";
import { confirmSpriteAnchor, packSpriteJob } from "../sprite-generation.ts";
import type { Job } from "../types.ts";
import type { App, RouteRequest } from "./context.ts";

/** Reverse task and generation routes; POST /jobs itself stays with the request preamble because it is probed before the mutation lock. Returns true when the request was handled. */
export async function jobRoutes(request: RouteRequest, app: App): Promise<boolean> {
  const { req, path, json, validateQuery, includeHidden, submission } = request;
  const { jobs, save, projects, runtime, images, thumbnails, startGeneration, generationOutputs, imageAction } = app;
  if (req.method === "GET" && path === "/jobs") {
    validateQuery(["includeHidden"]);
    const showHidden = includeHidden();
    const activity = (job: Job) => [job.createdAt, ...(job.generations || []).map(item => item.createdAt)].filter(value => typeof value === "string").sort().at(-1) || "";
    const recent = [...jobs.values()].filter((job) => showHidden || job.projectId === undefined || !projects.isHidden(job.projectId)).sort((a, b) => activity(b).localeCompare(activity(a)));
    let completed = 0;
    json(200, recent.filter(job => job.status === "running" || job.generations?.some(item => item.status === "running") || completed++ < 30));
    return true;
  }
  const promptMatch = /^\/jobs\/([\da-f-]{36})\/prompt$/.exec(path);
  if (req.method === "POST" && promptMatch) {
    const body = await readBody(req);
    const job = jobs.get(promptMatch[1] ?? "");
    if (!job) throw bad("任务不存在", 404);
    if (job.status !== "completed" || !job.result) throw bad("请先完成提示词逆向", 409);
    const edits: Partial<Record<"promptZh" | "promptEn" | "negativePrompt", string>> = {};
    for (const key of ["promptZh", "promptEn", "negativePrompt"] as const) {
      const value = body[key];
      if (typeof value !== "string" || value.length > 20000 || (key !== "negativePrompt" && !value.trim()))
        throw bad("中英文提示词不能为空，每项最多 20000 字符");
      edits[key] = value;
    }
    job.result = { ...job.result, ...edits };
    await save(job);
    json(200, job);
    return true;
  }
  const generationMatch = /^\/jobs\/([\da-f-]{36})\/generations(?:\/([\da-f-]{36})\/(image|thumbnail|cancel|open|reveal|save|delete|restore))?$/.exec(path);
  if (generationMatch) {
    const [, jobId = "", generationId, action] = generationMatch;
    const job = jobs.get(jobId);
    if (!job) throw bad("任务不存在", 404);
    const generation = job.generations?.find((item) => item.id === generationId);
    if (generationId && !generation) throw bad("生图记录不存在", 404);
    // An action always names a generation (the pattern requires both), so `generation` exists inside this block.
    if (action && generation) {
      if (req.method === "GET" && action === "thumbnail") {
        validateQuery([]);
        if (generation.status !== "completed") throw bad("图片尚未生成", 409);
        try {
          json(200, { ...await thumbnails.readGeneration(generation), source: { kind: "generation", jobId: job.id, generationId: generation.id } });
        } catch (error) { if (errorCode(error) === "ENOENT") throw bad("生成图片已不存在，请重新生成", 404); throw error; }
        return true;
      }
      const fileAction = req.method === "POST" && ["open", "reveal"].includes(action);
      if (fileAction || (req.method === "GET" && action === "image")) {
        if (fileAction && Object.keys(await readBody(req)).length) throw bad("图片操作不接受路径或命令参数");
        if (generation.status !== "completed" || !generation.extension || !["png", "jpeg", "webp"].includes(generation.extension)) throw bad("图片尚未生成", 409);
        const imagePath = images.generationPath(generation);
        let bytes: Buffer;
        try {
          if (generation.imageAsset !== undefined) bytes = await images.read(generation.imageAsset);
          else {
            if (!(await lstat(imagePath)).isFile()) throw bad("图片文件无效");
            bytes = await readFile(imagePath);
          }
        }
        catch (error) { if (errorCode(error) === "ENOENT") throw bad("生成图片已不存在，请重新生成", 404); throw error; }
        const metadata = await sharp(bytes).metadata().catch(() => { throw bad("图片内容无效，请重新生成"); });
        if (metadata.format !== generation.extension) throw bad("图片内容与格式不匹配");
        if (fileAction) {
          try { await imageAction(imagePath, action); }
          catch (error) { throw bad(errorMessage(error), 503); }
          json(200, { ok: true });
        } else json(200, { image: `data:image/${generation.extension};base64,${bytes.toString("base64")}`, path: imagePath, width: metadata.autoOrient.width, height: metadata.autoOrient.height });
        return true;
      }
      if (req.method === "POST" && action === "save") {
        if (Object.keys(await readBody(req)).length) throw bad("重试保存不接受模型或图片参数");
        if (!generation.resultSavePending || generation.status !== "failed" || runtime.has(generation.id)) throw bad("此图片没有待恢复的保存任务", 409);
        runtime.reserve(generation.id, job.projectId);
        try { await generationOutputs.retry(job, generation, save); }
        finally { runtime.release(generation.id); }
        json(200, job);
        return true;
      }
      if (req.method === "POST" && (action === "delete" || action === "restore")) {
        // Deleting or restoring any image of a group acts on the whole group; the image files stay on disk.
        if (Object.keys(await readBody(req)).length) throw bad("删除与撤销不接受其他参数");
        const members = groupMembers(job.generations, generation);
        if (action === "delete") {
          const problem = removalProblem(members, { saving: members.some(item => runtime.has(item.id)), spriteAnchor: job.spriteAnchor, spriteBackAnchor: job.spriteBackAnchor });
          if (problem) throw bad(problem, 409);
        }
        const before = members.map(item => item.deletedAt), deletedAt = new Date().toISOString();
        for (const item of members) { if (action === "delete") item.deletedAt ||= deletedAt; else delete item.deletedAt; }
        try { await save(job); }
        catch (error) {
          members.forEach((item, index) => { const value = before[index]; if (value === undefined) delete item.deletedAt; else item.deletedAt = value; });
          throw error;
        }
        json(200, job);
        return true;
      }
      if (req.method === "POST" && action === "cancel") {
        // Cancelling any image of a group cancels the rest of that group; finished images stay.
        await runtime.cancelAll(job, groupMembers(job.generations, generation));
        json(200, job);
        return true;
      }
    }
    if (req.method !== "POST" || generationId) throw bad("Not found", 404);
    await startGeneration(job, await readBody(req), { signal: submission.signal });
    json(202, job);
    return true;
  }
  // 互动精灵: confirm the anchor every frame of its facing starts from; pack the confirmed anchors and finished frames into a sheet.
  const spriteMatch = /^\/jobs\/([\da-f-]{36})\/sprite\/(anchor|sheet)$/.exec(path);
  if (spriteMatch) {
    const job = jobs.get(spriteMatch[1] ?? "");
    if (!job) throw bad("任务不存在", 404);
    if (req.method === "POST" && spriteMatch[2] === "anchor") {
      json(200, await confirmSpriteAnchor(job, (await readBody(req)).generationId, save));
      return true;
    }
    if (req.method === "GET" && spriteMatch[2] === "sheet") {
      validateQuery([]);
      json(200, await packSpriteJob(job, images));
      return true;
    }
    throw bad("Not found", 404);
  }
  const idMatch = /^\/jobs\/([\da-f-]{36})(\/(?:cancel|reference))?$/.exec(path);
  if (idMatch) {
    const job = jobs.get(idMatch[1] ?? "");
    if (!job) throw bad("任务不存在", 404);
    if (req.method === "GET" && idMatch[2] === "/reference") {
      const image = await images.stored(job);
      let reenact: Record<string, unknown> | undefined, subjectError: string | undefined, generationSubjectImage: string | undefined;
      const latestSubjects = job.generations?.findLast((item) => item.subjects);
      if (job.mode === "multi-reenact") {
        const subjects = latestSubjects?.subjects || job.reenact?.subjects;
        const view = { ...job.reenact, subjects: (subjects || []).map(({ id, role, detail }) => ({ id, role, detail, subjectImage: "" })) };
        reenact = view;
        try { view.subjects = await images.storedSubjects(subjects); }
        catch (error) {
          if (errorStatus(error) !== 404) throw error;
          subjectError = errorMessage(error);
        }
      } else if (job.reenact) {
        const view = { ...job.reenact, subjectImage: "" };
        reenact = view;
        try {
          view.subjectImage = await images.stored(job, true);
        } catch (error) {
          if (errorStatus(error) !== 404) throw error;
          subjectError = errorMessage(error);
        }
      }
      const latestSubject = job.generations?.findLast((item) => /^[\da-f-]{36}$/.test(item.id) && !!item.subjectExtension && ["png", "jpeg", "webp"].includes(item.subjectExtension));
      if (latestSubject) {
        try { generationSubjectImage = await images.stored(latestSubject, true); }
        catch (error) {
          if (errorStatus(error) !== 404) throw error;
          generationSubjectImage = "";
          subjectError = errorMessage(error);
        }
      }
      json(200, { id: job.id, jobId: job.id, projectId: job.projectId, referenceIndex: readSnapshot(latestSubjects || latestSubject || job).referenceIndex, image, sourceUrl: job.sourceUrl, capture: job.capture, instruction: readSnapshot(job).instruction, ...(job.sessionContext ? { sessions: job.sessionContext.sources } : {}), ...(job.sprite ? { sprite: job.sprite } : {}), reenact, subjectError, generationSubjectImage });
      return true;
    }
    if (req.method === "POST" && idMatch[2] === "/cancel") {
      await runtime.cancelJob(job);
      json(200, job);
      return true;
    }
    if (req.method === "GET" && !idMatch[2]) {
      json(200, job);
      return true;
    }
  }
  return false;
}
