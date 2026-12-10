import { removeBatchProjects } from "./batches.ts";
import { removeBoardProjects } from "./boards.ts";
import { CREATION_MODES, isCreationMode, readSnapshot, sameSpriteSettings } from "../lib/creation-modes.ts";
import { isProjectId } from "../lib/ids.ts";
import { createHash, randomUUID } from "node:crypto";
import { readFile, readdir, writeFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "./errors.ts";
import type { ImageStore } from "./images.ts";
import type { SaveJob } from "./task-records.ts";
import type { Capture, ImageBytes, Job, Mode, Project, ProjectInput } from "./types.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";
import { isDeleted } from "../lib/generation-groups.ts";

export type ProjectSummary = {
  id: string; hidden: boolean; title: string; createdAt: string; updatedAt: string; sourceUrl: string; capture: Capture; jobCount: number; busy: boolean;
  modes: Partial<Record<Mode, { status: string; hasImage: boolean }>>; revision: string; inputRevision: number; inputVersions: Partial<Record<Mode, string>>;
  imageAsset?: string; cover?: { jobId: string; generationId: string; imageAsset?: string };
};
/** A mode's input as the extension edits it: subjects travel as data URLs, and a missing one says so. */
type RestoredInput = Omit<ProjectInput, "subjectAsset" | "subjects"> & {
  referenceIndex: number; subjectImage?: string; subjectError?: string;
  subjects?: { id: string; role: string; detail: string; subjectImage: string }[];
};
export type ProjectStore = Awaited<ReturnType<typeof createProjectStore>>;

export const projectIdFor = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");
const newestFirst = (a: { createdAt: string; id: string }, b: { createdAt: string; id: string }) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
const inputFor = (job: Job): ProjectInput => {
  const { instruction, variant } = readSnapshot(job);
  const generation = job.generations?.findLast((generation) => generation.subjectAsset || generation.subjects);
  const subjectAsset = generation?.subjectAsset || job.subjectAsset;
  const subjects = generation?.subjects || job.reenact?.subjects;
  return { referenceIndex: readSnapshot(generation || job).referenceIndex, ...(instruction !== undefined ? { instruction } : {}), ...(subjectAsset ? { subjectAsset } : {}), ...(subjects ? { subjects } : {}), ...(job.sessionContext ? { sessions: job.sessionContext.sources } : {}),
    ...(variant ? { variant } : {}), ...(job.sprite ? { sprite: structuredClone(job.sprite) } : {}) };
};

// Finish interrupted deletions before legacy jobs can recreate their projects.
export async function recoverProjectDeletion(dataDir: string, legacyDir = dataDir, onBatchCleanup?: () => Promise<void> | void): Promise<void> {
  const path = join(dataDir, ".project-deletion.json");
  let files: unknown;
  try { files = JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if (errorCode(error) === "ENOENT") return; throw error; }
  if (!Array.isArray(files) || files.some((file: unknown) => typeof file !== "string" ||
    !/^(?:project-[a-f0-9]{64}|[a-f0-9-]{36}(?:-subject|-session-context)?|[\w-]+-generated)[.](?:json|png|jpeg|webp)$/.test(file)))
    throw new Error("项目删除记录无效，已停止清理");
  const deleted = (files as string[]).filter(file => /^project-[a-f0-9]{64}\.json$/.test(file)).map(file => file.slice(8, -5));
  await removeBatchProjects(join(dataDir, "batches.json"), deleted);
  await removeBoardProjects(join(dataDir, "boards.json"), deleted);
  await onBatchCleanup?.();
  for (const file of files as string[]) await rm(join(file.endsWith(".json") ? dataDir : legacyDir, file), { force: true });
  await rm(path);
}

export async function createProjectStore({ dataDir, legacyDir = dataDir, jobs, readReference, images, saveJob, batchBusy = () => false, onBatchCleanup }: {
  dataDir: string;
  legacyDir?: string;
  jobs: Map<string, Job>;
  readReference(jobId: string): Promise<ImageBytes>;
  images: Pick<ImageStore, "put" | "read">;
  saveJob?: SaveJob;
  batchBusy?(projectId: string): boolean;
  onBatchCleanup?(): Promise<void> | void;
}) {
  const records = new Map<string, Project>();
  const pending = new Map<string, Promise<Project>>();
  const indexedJobs = new Map<string, Map<string, Job>>();
  const jobProjects = new Map<string, string>();
  const summaries = new Map<string, ProjectSummary>();
  const revisions = new Map<string, string>();
  const epoch = randomUUID();
  let sequence = 0;
  let ordered: ProjectSummary[] | undefined;
  let visibleOrdered: ProjectSummary[] | undefined;
  const revision = () => `${epoch}:${sequence}`;
  const invalidate = (id: string) => {
    sequence++;
    revisions.set(id, revision());
    summaries.delete(id);
    ordered = undefined;
    visibleOrdered = undefined;
  };
  const updateJob = (job: Job) => {
    const previous = jobProjects.get(job.id);
    if (previous && previous !== job.projectId) {
      indexedJobs.get(previous)?.delete(job.id);
      invalidate(previous);
    }
    jobs.set(job.id, job);
    const projectJobs = indexedJobs.get(job.projectId) ?? new Map<string, Job>();
    indexedJobs.set(job.projectId, projectJobs);
    projectJobs.set(job.id, job);
    jobProjects.set(job.id, job.projectId);
    invalidate(job.projectId);
  };
  let editTail: Promise<unknown> = Promise.resolve();
  const edit = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = editTail.catch(() => {}).then(operation);
    editTail = next;
    return next;
  };
  let saveTail = Promise.resolve();
  const save = (project: Project) => {
    saveTail = saveTail.catch(() => {}).then(async () => {
      const path = join(dataDir, `project-${project.id}.json`);
      const temporary = `${path}.${randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify(project), { mode: 0o600 });
      await rename(temporary, path);
    });
    return saveTail;
  };
  for (const file of await readdir(dataDir)) {
    const match = /^project-([a-f0-9]{64})\.json$/.exec(file);
    if (!match) continue;
    try {
      const project = parseJson(await readFile(join(dataDir, file), "utf8"));
      // Checked here for what the summary relies on; the rest is this service's own record format.
      if (isRecord(project) && typeof project.id === "string" && project.id === match[1] && typeof project.createdAt === "string" && typeof project.updatedAt === "string")
        records.set(project.id, { ...project, hidden: project.hidden === true } as Project);
    } catch { /* A damaged project must not hide its recoverable job records. */ }
  }

  async function register({ bytes, extension }: ImageBytes, meta: { createdAt?: string; sourceUrl?: string; capture?: string } = {}): Promise<Project> {
    const id = projectIdFor(bytes);
    const running = pending.get(id);
    if (running) return running;
    const operation = (async () => {
      const existing = records.get(id);
      if (existing) return existing;
      const createdAt = meta.createdAt || new Date().toISOString();
      const project: Project = { id, hidden: false, createdAt, updatedAt: createdAt, sourceUrl: meta.sourceUrl || "", capture: meta.capture === "screenshot" ? "screenshot" : "original" };
      project.extension = extension;
      project.imageAsset = await images.put({ bytes, extension });
      await save(project);
      records.set(id, project);
      invalidate(id);
      return project;
    })();
    pending.set(id, operation);
    try { return await operation; } finally { pending.delete(id); }
  }

  const recoveredProjects = new Set<string>();
  for (const job of [...jobs.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    let project = records.get(job.projectId);
    if (isProjectId(job.projectId) && (!project || recoveredProjects.has(job.projectId))) {
      project = { ...(project || { id: job.projectId, hidden: false, createdAt: job.createdAt, sourceUrl: job.sourceUrl || "", capture: job.capture === "screenshot" ? "screenshot" : "original" }), updatedAt: job.createdAt };
      try {
        const reference = await readReference(job.id);
        project.imageAsset = await images.put(reference);
        project.extension = reference.extension;
      } catch { /* Recover identity even when every historical image is missing. */ }
      await save(project);
      records.set(project.id, project);
      recoveredProjects.add(project.id);
    }
    try {
      project ||= await register(await readReference(job.id), job);
    } catch {
      // Preserve incomplete legacy records even when their source image was removed.
      const id = isProjectId(job.projectId) && records.has(job.projectId)
        ? job.projectId : projectIdFor(`missing-reference:${job.id}`);
      project = records.get(id) || { id, hidden: false, createdAt: job.createdAt, updatedAt: job.createdAt, sourceUrl: job.sourceUrl || "", capture: job.capture === "screenshot" ? "screenshot" : "original" };
      await save(project);
      records.set(id, project);
    }
    if (job.projectId !== project.id) {
      job.projectId = project.id;
      if (saveJob) await saveJob(job, { touch: false });
      else {
        const path = join(dataDir, `${job.id}.json`), temporary = `${path}.${randomUUID()}.tmp`;
        await writeFile(temporary, JSON.stringify(job), { mode: 0o600 });
        await rename(temporary, path);
      }
    }
    updateJob(job);
  }

  const projectJobs = (id: string): Job[] => [...(indexedJobs.get(id)?.values() || [])].sort(newestFirst);
  function summary(project: Project): ProjectSummary {
    const known = summaries.get(project.id);
    if (known) return known;
    const history = projectJobs(project.id);
    const modes: ProjectSummary["modes"] = {};
    let cover: ProjectSummary["cover"], coverDate = "";
    let updatedAt = project.updatedAt;
    for (const job of history) {
      if (isCreationMode(job.mode) && !modes[job.mode]) {
        modes[job.mode] = { status: job.status, hasImage: Boolean(job.generations?.some((generation) => generation.status === "completed")) };
      }
      if ((job.updatedAt || job.createdAt) > updatedAt) updatedAt = job.updatedAt || job.createdAt;
      for (const generation of job.generations || []) {
        if (generation.createdAt > updatedAt) updatedAt = generation.createdAt;
        // A deleted result is never the cover; undoing the delete makes it eligible again.
        if (generation.status === "completed" && !isDeleted(generation) && (!cover || generation.createdAt > coverDate ||
          (generation.createdAt === coverDate && generation.id < cover.generationId))) {
          cover = { jobId: job.id, generationId: generation.id, ...(generation.imageAsset ? { imageAsset: generation.imageAsset } : {}) };
          coverDate = generation.createdAt;
        }
      }
    }
    const item: ProjectSummary = { id: project.id, hidden: project.hidden, title: history.find((job) => job.result?.title)?.result?.title || "未命名模板项目", createdAt: project.createdAt, updatedAt, sourceUrl: project.sourceUrl, capture: project.capture, jobCount: history.length,
      busy: batchBusy(project.id) || history.some((job) => job.status === "running" || job.generations?.some((item) => item.status === "running")), modes,
      revision: revisions.get(project.id) || `${epoch}:0`, inputRevision: project.inputRevision || 0, inputVersions: project.inputVersions || {}, ...(project.imageAsset ? { imageAsset: project.imageAsset } : {}), ...(cover ? { cover } : {}) };
    summaries.set(project.id, item);
    return item;
  }
  const list = ({ includeHidden = false } = {}): ProjectSummary[] => {
    ordered ||= [...records.values()].map(summary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    return includeHidden ? ordered : visibleOrdered ||= ordered.filter((item) => !item.hidden);
  };
  return {
    register,
    saveInput(id: string, { image, mode, input, referenceJobId, expectedRevision }: { image?: ImageBytes; mode: Mode; input: ProjectInput; referenceJobId?: string; expectedRevision?: number }) { return edit(async () => {
      const previous = records.get(id);
      if (!previous) throw Object.assign(new Error("项目不存在"), { status: 404 });
      if (expectedRevision !== undefined && expectedRevision !== (previous.inputRevision || 0))
        throw Object.assign(new Error("项目输入已在其他窗口更新，请重新打开项目"), { status: 409 });
      const imageAsset = image ? await images.put(image) : previous.imageAsset;
      const referenceChanged = imageAsset !== previous.imageAsset;
      const history = projectJobs(id);
      const currentJob = (mode: Mode) => history.find((job) => job.mode === mode && (previous.inputVersions?.[mode] === undefined || job.id === previous.inputVersions[mode]));
      const inputs: Partial<Record<Mode, ProjectInput>> = { ...previous.inputs };
      for (const mode of CREATION_MODES) {
        const job = currentJob(mode);
        if (!Object.hasOwn(inputs, mode) && job) inputs[mode] = inputFor(job);
      }
      const previousInput = inputs[mode];
      const orderChanged = previousInput && (input.referenceIndex ?? 0) !== readSnapshot(previousInput).referenceIndex;
      const arrangementChanged = orderChanged || (mode === "multi-reenact" && JSON.stringify(input.subjects || []) !== JSON.stringify(inputs[mode]?.subjects || [])) ||
        (mode === "session" && JSON.stringify(input.sessions || []) !== JSON.stringify(inputs[mode]?.sessions || []));
      const methodChanged = (mode === "reenact" && input.variant !== inputs[mode]?.variant) || (mode === "sprite" && !sameSpriteSettings(input.sprite, inputs[mode]?.sprite));
      const previousJob = currentJob(mode);
      const historical = referenceJobId !== undefined && referenceJobId !== (previous.inputVersions?.[mode] ?? previousJob?.id);
      const instruction = inputs[mode]?.instruction;
      const inputVersions: Partial<Record<Mode, string>> = { ...previous.inputVersions };
      if (referenceChanged) for (const mode of CREATION_MODES) inputVersions[mode] = "new";
      else if (historical || arrangementChanged || methodChanged || (instruction !== undefined && input.instruction !== instruction)) inputVersions[mode] = "new";
      else inputVersions[mode] ??= previousJob?.id || "new";
      const project: Project = { ...previous, imageAsset, extension: image?.extension || previous.extension,
        inputs: { ...inputs, [mode]: input }, inputVersions, inputRevision: (previous.inputRevision || 0) + 1, updatedAt: new Date().toISOString() };
      await save(project);
      records.set(id, project);
      invalidate(id);
      return project;
    }); },
    selectInputVersion(id: string, job: Job) { return edit(async () => {
      const previous = records.get(id);
      if (!previous) throw Object.assign(new Error("项目不存在"), { status: 404 });
      const input = inputFor(job);
      const project: Project = { ...previous, inputs: { ...previous.inputs, [job.mode]: input }, inputRevision: (previous.inputRevision || 0) + 1, inputVersions: { ...previous.inputVersions, [job.mode]: job.id } };
      await save(project);
      records.set(id, project);
      invalidate(id);
    }); },
    /** Record `version` (a job ID, or "new" for none) as the mode's current version, leaving the project's input as it is. */
    pinInputVersion(id: string, mode: Mode, version: string) { return edit(async () => {
      const previous = records.get(id);
      if (!previous) throw Object.assign(new Error("项目不存在"), { status: 404 });
      const project: Project = { ...previous, inputVersions: { ...previous.inputVersions, [mode]: version } };
      await save(project);
      records.set(id, project);
      invalidate(id);
    }); },
    updateJob,
    get revision() { return revision(); },
    isHidden(id: string): boolean { return records.get(id)?.hidden === true; },
    get hiddenProjectIds() { return [...records.values()].filter((project) => project.hidden).map((project) => project.id); },
    setHidden(ids: string[], hidden: boolean) {
      // Check state inside the queue so concurrent windows cannot claim the same change.
      return edit(async () => {
        const updatedIds: string[] = [];
        for (const id of ids) {
          const project = records.get(id);
          if (!project || project.hidden === hidden) continue;
          await save({ ...project, hidden });
          project.hidden = hidden;
          invalidate(id);
          updatedIds.push(id);
        }
        return updatedIds;
      });
    },
    async remove(ids: string[]) {
      const history = ids.flatMap(id => projectJobs(id));
      const images = (prefix: string) => ["png", "jpeg", "webp"].map((extension) => `${prefix}.${extension}`);
      const files = ids.flatMap((id) => [`project-${id}.json`, ...images(`project-${id}`)]);
      for (const job of history) {
        files.push(`${job.id}.json`, `${job.id}-session-context.json`, ...images(job.id), ...images(`${job.id}-subject`));
        for (const generation of job.generations || []) {
          if (/^[\w-]+$/.test(generation.id)) files.push(...images(`${generation.id}-generated`));
          if (/^[a-f0-9-]{36}$/.test(generation.id)) files.push(...images(`${generation.id}-subject`));
        }
      }
      const journal = join(dataDir, ".project-deletion.json");
      await writeFile(`${journal}.tmp`, JSON.stringify(files), { mode: 0o600 });
      await rename(`${journal}.tmp`, journal);
      await recoverProjectDeletion(dataDir, legacyDir, onBatchCleanup);
      for (const job of history) { jobs.delete(job.id); jobProjects.delete(job.id); }
      for (const id of ids) {
        records.delete(id);
        indexedJobs.delete(id);
        invalidate(id);
        revisions.delete(id);
      }
      return ids;
    },
    list,
    page({ page = 1, limit = 24, q = "", status, includeHidden = false }: { page?: number; limit?: number; q?: string; status?: string; includeHidden?: boolean }) {
      const query = q.trim().toLocaleLowerCase();
      const matching = list({ includeHidden }).filter((item) => (status !== "unstarted" || item.jobCount === 0) &&
        (!query || `${item.title} ${item.sourceUrl}`.toLocaleLowerCase().includes(query)));
      page = Math.min(page, Math.max(1, Math.ceil(matching.length / limit)));
      return { items: matching.slice((page - 1) * limit, page * limit), total: matching.length, page, pageSize: limit, revision: revision() };
    },
    touch(ids: Iterable<string>) { for (const id of ids) if (records.has(id)) invalidate(id); },
    input(id: string, mode: Mode): ProjectInput | undefined {
      const project = records.get(id);
      if (!project) return;
      const job = projectJobs(id).find(job => job.mode === mode && (project.inputVersions?.[mode] === undefined || job.id === project.inputVersions[mode]));
      return structuredClone(project.inputs?.[mode] || (job ? inputFor(job) : {}));
    },
    summary(id: string) {
      const project = records.get(id);
      return project && summary(project);
    },
    get(id: string) {
      const project = records.get(id);
      if (!project) return;
      const history = projectJobs(id);
      return { ...summary(project), jobs: history };
    },
    async reference(id: string) {
      const project = records.get(id);
      if (!project || !["png", "jpeg", "webp"].includes(project.extension ?? "")) return;
      try {
        const bytes = project.imageAsset ? await images.read(project.imageAsset)
          : await readFile(join(legacyDir, `project-${id}.${project.extension}`));
        const imageFor = async (asset: string) => `data:image/${asset.split(".")[1]};base64,${(await images.read(asset)).toString("base64")}`;
        const inputs: Partial<Record<Mode, RestoredInput>> = {};
        for (const [mode, input] of Object.entries(project.inputs || {})) {
          if (!isCreationMode(mode) || !input) continue;
          const { subjectAsset, subjects, ...rest } = input;
          const restored: RestoredInput = { ...rest, referenceIndex: readSnapshot(input).referenceIndex };
          const subjectImage = async (asset: string) => {
            try { return await imageFor(asset); }
            catch { restored.subjectError = "主体图已不存在或损坏，请重新上传主体图。"; return ""; }
          };
          if (subjectAsset) restored.subjectImage = await subjectImage(subjectAsset);
          if (subjects) restored.subjects = await Promise.all(subjects.map(async ({ subjectAsset, ...subject }) => ({ ...subject, subjectImage: await subjectImage(subjectAsset) })));
          inputs[mode] = restored;
        }
        return { id: project.inputRevision ? `${id}:${project.inputRevision}` : id, projectId: id, image: `data:image/${project.extension};base64,${bytes.toString("base64")}`, sourceUrl: project.sourceUrl, capture: project.capture,
          inputRevision: project.inputRevision || 0, inputVersions: project.inputVersions || {}, ...(project.inputs ? { inputs } : {}) };
      } catch (error) { if (errorCode(error) !== "ENOENT") throw error; }
      return undefined;
    },
  };
}
