import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { validateGenerationOptions } from "./generation-preparation.ts";
import { admitInput } from "../lib/creation-modes.ts";
import { boardRunCounts, boardRunGenerates, boardRunProblem } from "../lib/boards.ts";
import { isProjectId, isRequestId } from "../lib/ids.ts";
import { groupMembers } from "../lib/generation-groups.ts";
import { bad } from "./http.ts";
import { errorMessage, errorStatus } from "./errors.ts";
import type { BoardMode } from "../lib/boards.ts";
import type { Fields } from "../lib/creation-modes.ts";
import type { AgentRegistry } from "./agents.ts";
import type { BatchStore } from "./batches.ts";
import type { Feature } from "./compatibility.ts";
import type { GenerationPreparation } from "./generation-preparation.ts";
import type { ImageStore } from "./images.ts";
import type { PluginInstructionsStore } from "./plugin-instructions.ts";
import type { ProjectStore } from "./projects.ts";
import type { ServiceGate } from "./service-gate.ts";
import type {
  AspectRatio, Batch, BatchItem, BatchItemSnapshot, Board, GenerationSettings, ImageFormat, ImageSize, Job, ModelSelection, PromptLanguage, ReenactVariant, SizeSnapshot,
} from "./types.ts";

type Selected = { projectId: string; inputRevision: number };
/**
 * A reference a batch would run: what the request named, then whether it can take part and what it froze. In a run of
 * one reference over many subjects every entry names the same project and its own `subject`; a retry entry names the
 * item it retries (`from`), which is never stored on the new item.
 */
type Entry = { projectId: string; inputRevision?: number; generateOnly?: boolean; jobId?: string; count?: number; title?: string; subject?: { asset: string }; from?: BatchItem };
type Inspected = Entry & { title: string; eligible: boolean; snapshot?: BatchItemSnapshot; error?: string };
/** What a mood board run freezes from its board (or a retry from the run it retries). */
type Run = {
  mode?: BoardMode; count?: number; language: PromptLanguage; generates: boolean; subjectImage?: string; subject?: { asset: string; extension?: ImageFormat };
  /** 「一张参考 · 多个主体」: one item per subject of `subjectList`, all on the board's chosen reference. */
  direction?: "subjects"; reference?: string; subjectList?: string[];
  instruction?: string; variant?: ReenactVariant; sizeMode?: "reference"; aspectRatio?: AspectRatio; imageSize?: ImageSize;
};
type BoardRun = Run & { mode: BoardMode; count: number };
type PreparedRun = { modelSettings: ModelSelection & { agent: string }; generationModelSettings?: GenerationSettings; sizeSnapshot?: SizeSnapshot };
export type BatchAdmission = ReturnType<typeof createBatchAdmission>;

// A batch record keeps its generation channel without the API key, which stays in memory only (batchGenerationSettings).
const withoutKey = ({ ...settings }: GenerationSettings): GenerationSettings => { delete settings.apiKey; return settings; };

function validateProjects(body: Fields, allowed: string[]): Selected[] {
  // Each entry is checked below before it is read as a selection.
  const projects = body.projects as { projectId?: unknown; inputRevision?: unknown }[] | undefined;
  if (!Array.isArray(projects) || !projects.length || projects.length > 100 || projects.some(item =>
    !item || !isProjectId(item.projectId) || typeof item.inputRevision !== "number" || !Number.isSafeInteger(item.inputRevision) || item.inputRevision < 0)) throw bad("请选择 1–100 个有效项目和输入版本");
  if (new Set(projects.map(item => item.projectId)).size !== projects.length) throw bad("批量任务包含重复项目");
  const selected = projects.map(({ projectId, inputRevision }) => ({ projectId: String(projectId), inputRevision: Number(inputRevision) }));
  if (Object.keys(body).some(key => !allowed.includes(key))) throw bad("批量启动仅支持完整复刻和自动生图");
  return selected;
}

// Batch admission: a 批量完整复刻 from the project library (`preview`, `admit`) and a mood board run (`previewRun`, `admitRun`, `retry`).
// Every entry point runs under the bridge mutation lock, including the durable commit.
// Generation policies are shared with single tasks; the scheduler owns execution and
// releases batchGenerationSettings on terminal persistence or service shutdown.
// A mood board run freezes `boardId`, `mode`, `subject?` ({ asset }), `instruction?`, `variant?`, `count`, `generates`
// and `sizeMode?` ("reference": each reference's own ratio) on the batch; records without them are 完整复刻 batches.
// A run of one reference over many subjects also freezes `direction: "subjects"`, and each item its own `subject` ({ asset }).
// A retry item that only generates again freezes its prompt as `snapshot.promptResult`, so a later edit of that prompt
// cannot change an accepted retry; an item accepted before that field existed generates on the prompt as it is then.

export function createBatchAdmission({
  batches, projects, jobs, runtime, agents, gate, images, skillPath, requireFeature,
  generation, batchGenerationSettings, pluginInstructions,
}: {
  batches: Pick<BatchStore, "all" | "put" | "hasProject">; projects: Pick<ProjectStore, "summary" | "get" | "input">; jobs: Map<string, Job>; runtime: { has(id: string): boolean };
  agents: Pick<AgentRegistry, "selection" | "get">; gate: Pick<ServiceGate, "assert">; images: Pick<ImageStore, "load" | "stored">; skillPath: string;
  requireFeature: (feature: Feature) => Promise<void>; generation: Pick<GenerationPreparation, "prepare" | "check">;
  batchGenerationSettings: Map<string, GenerationSettings>; pluginInstructions: Pick<PluginInstructionsStore, "snapshot">;
}) {
  const inspectProject = async (item: Selected): Promise<BatchItemSnapshot> => {
    const project = projects.summary(item.projectId);
    if (!project) throw bad("项目不存在", 404);
    if (item.inputRevision !== project.inputRevision) throw bad("项目输入已更新，请重新预检", 409);
    if (batches.hasProject(project.id) || projects.get(project.id)?.jobs.some(job => runtime.has(job.id) || job.status === "running" || job.generations?.some(generation => runtime.has(generation.id) || generation.status === "running"))) throw bad("项目已有任务，请等待完成", 409);
    const input = projects.input(project.id, "recreate");
    await images.load(project);
    // The saved instruction must pass the reverse rules it will start under; dispatch admits it again (bridge/job-admission.ts).
    admitInput("recreate", { instruction: input?.instruction }, { stage: "reverse" });
    return { imageAsset: project.imageAsset, instruction: input?.instruction, referenceIndex: 0, sourceUrl: project.sourceUrl, capture: project.capture, inputRevision: project.inputRevision };
  };

  const prepare = async (body: Fields, selected: Selected[], signal: AbortSignal) => {
    gate.assert("task");
    const modelSettings = agents.selection();
    const { modelSettings: generationModelSettings, sizeSnapshot } = await generation.prepare(body, { signal });
    await Promise.all([...(agents.get().compatibility ? [requireFeature("reverse")] : []), generation.check(generationModelSettings, signal), readFile(skillPath)]);
    const items: Inspected[] = [];
    for (const selectedItem of selected) {
      const title = projects.summary(selectedItem.projectId)?.title || "项目不存在";
      try {
        const snapshot = await inspectProject(selectedItem);
        items.push({ ...selectedItem, title, eligible: true, snapshot });
      } catch (error) { items.push({ ...selectedItem, title, eligible: false, error: errorMessage(error) }); }
    }
    signal.throwIfAborted();
    return { modelSettings, generationModelSettings, sizeSnapshot, items };
  };

  // A mood board run: its path, subject (or subject list and reference), instruction, count and size come from the board as saved at one revision.
  const runSettings = async (board: Board): Promise<BoardRun> => {
    const { mode, paths, count, size, language, direction, reference } = board.settings;
    const { instruction, variant } = paths[mode] || {};
    const many = direction === "subjects", subjectList = board.subjectList ?? [];
    const subjectAsset = many || mode === "recreate" ? undefined : board.subjects?.[mode];
    const hasReference = reference !== undefined && board.projectIds.includes(reference);
    const problem = boardRunProblem(mode, { hasSubject: many ? subjectList.length > 0 : !!subjectAsset, instruction, direction, hasReference });
    if (problem) throw bad(problem);
    const subjectImage = subjectAsset ? await images.stored({ subjectAsset }, true) : undefined;
    return {
      mode, count, language, generates: many || boardRunGenerates(mode, !!subjectAsset), subjectImage,
      ...(many && reference !== undefined ? { direction: "subjects" as const, reference, subjectList } : {}),
      ...(subjectAsset ? { subject: { asset: subjectAsset } } : {}),
      ...(instruction?.trim() ? { instruction: instruction.trim() } : {}), ...(mode === "reenact" && variant ? { variant } : {}),
      ...(size.mode === "reference" ? { sizeMode: "reference" as const } : size.mode === "ratio" ? { aspectRatio: size.aspectRatio } : { imageSize: size.imageSize }),
    };
  };
  // Every reference reverses alone under the run's path (with its own subject in a run of many subjects); the run never
  // makes a version current, so a project may run alongside its own tasks.
  const admitRunReference = (run: Run, reference: { bytes: Buffer }, subjectImage = run.subjectImage) =>
    admitInput(run.mode, { instruction: run.instruction, ...(subjectImage ? { reenact: { subjectImage, ...(run.variant ? { variant: run.variant } : {}) } } : {}) },
      { stage: "reverse", reference: { bytes: reference.bytes.length, entering: false } });
  /** A subject a run of many subjects froze, as a data URL; a collected image cannot run again. */
  const subjectImageOf = async (subject: { asset: string }) => {
    try { return await images.stored({ subjectAsset: subject.asset }, true); }
    catch (error) { if (errorStatus(error) === 404) throw bad("这个主体的图片已不存在，请重新加入主体", 409); throw error; }
  };
  /**
   * The items a run of `board` would make: one per reference, or, for one reference over many subjects, one per subject
   * on that reference, whose image is read once and checked with each subject.
   */
  const boardEntries = async (board: Board, run: Run): Promise<{ entries: Entry[]; inspect: (entry: Entry) => Promise<BatchItemSnapshot> }> => {
    if (run.direction !== "subjects" || run.reference === undefined) return { entries: board.projectIds.map(projectId => ({ projectId })), inspect: ({ projectId }) => inspectRunItem(projectId, run) };
    const projectId = run.reference, project = projects.summary(projectId);
    if (!project) throw bad("参考图项目不存在，请重新选择参考图", 404);
    const reference = await images.load(project);
    return {
      entries: (run.subjectList ?? []).map((asset, index) => ({ projectId, title: `主体 ${index + 1}`, subject: { asset } })),
      inspect: async entry => {
        admitRunReference(run, reference, entry.subject && await subjectImageOf(entry.subject));
        return { imageAsset: project.imageAsset, referenceIndex: 0, sourceUrl: project.sourceUrl, capture: project.capture };
      },
    };
  };
  const inspectRunItem = async (projectId: string, run: Run): Promise<BatchItemSnapshot> => {
    const project = projects.summary(projectId);
    if (!project) throw bad("项目不存在", 404);
    admitRunReference(run, await images.load(project));
    return { imageAsset: project.imageAsset, referenceIndex: 0, sourceUrl: project.sourceUrl, capture: project.capture };
  };
  // A failed reverse retries on the reference its run froze; the project may have replaced its reference since.
  const inspectRetryItem = async (projectId: string, snapshot: BatchItemSnapshot = {}, run: Run, subject?: { asset: string }): Promise<BatchItemSnapshot> => {
    if (!projects.summary(projectId)) throw bad("项目不存在", 404);
    let reference;
    try { reference = await images.load({ imageAsset: snapshot.imageAsset }); }
    catch (error) { if (errorStatus(error) === 404) throw bad("这次运行的参考图已不存在，请重新运行灵感板", 409); throw error; }
    admitRunReference(run, reference, subject ? await subjectImageOf(subject) : run.subjectImage);
    return { imageAsset: snapshot.imageAsset, referenceIndex: snapshot.referenceIndex ?? 0, sourceUrl: snapshot.sourceUrl, capture: snapshot.capture };
  };
  // An item whose reverse succeeded only generates again from its prompt.
  /** Answers the prompt a generation-only retry item generates on, frozen as it is now. */
  const inspectGenerateOnly = (projectId: string, jobId: string | undefined) => {
    if (!projects.summary(projectId)) throw bad("项目不存在", 404);
    const job = jobId === undefined ? undefined : jobs.get(jobId);
    if (job?.status !== "completed" || !job.result) throw bad("提示词版本已不存在，请重新运行", 409);
    return structuredClone(job.result);
  };
  const prepareRun = async (run: Run, signal: AbortSignal): Promise<PreparedRun> => {
    gate.assert("task");
    const modelSettings = agents.selection();
    let generated: Omit<PreparedRun, "modelSettings"> = {};
    if (run.generates) {
      const options = { language: run.language, ...(run.aspectRatio ? { aspectRatio: run.aspectRatio } : {}), ...(run.imageSize ? { imageSize: run.imageSize } : {}) };
      validateGenerationOptions(options);
      const { modelSettings: generationModelSettings, sizeSnapshot } = await generation.prepare(options, { signal });
      await generation.check(generationModelSettings, signal);
      generated = { generationModelSettings, sizeSnapshot };
    }
    await Promise.all([...(agents.get().compatibility ? [requireFeature("reverse")] : []), readFile(skillPath)]);
    signal.throwIfAborted();
    return { modelSettings, ...generated };
  };
  const inspectAll = async (entries: Entry[], inspect: (entry: Entry) => BatchItemSnapshot | Promise<BatchItemSnapshot>) => {
    const items: Inspected[] = [];
    for (const entry of entries) {
      const title = entry.title ?? (projects.summary(entry.projectId)?.title || "项目不存在");
      try { items.push({ ...entry, title, eligible: true, snapshot: await inspect(entry) }); }
      catch (error) { items.push({ ...entry, title, eligible: false, error: errorMessage(error) }); }
    }
    return items;
  };
  // Accept a run once per request: what it froze is durable before dispatch, and the same request ID returns it again.
  const acceptRun = async (body: Fields, requestHash: string, build: () => Promise<{ batch: Batch; generationModelSettings?: GenerationSettings }>): Promise<Batch> => {
    if (!isRequestId(body.requestId)) throw bad("运行请求编号无效");
    const existing = batches.all.find(batch => batch.requestId === body.requestId);
    if (existing) {
      if (existing.requestHash !== requestHash) throw bad("同一运行请求编号不能用于不同输入", 409);
      return existing;
    }
    const { batch, generationModelSettings } = await build();
    if (generationModelSettings) batchGenerationSettings.set(batch.id, generationModelSettings);
    try { await batches.put(batch); }
    catch (error) { batchGenerationSettings.delete(batch.id); throw error; }
    return batch;
  };
  const runRecord = (body: Fields, requestHash: string, run: Run, { modelSettings, generationModelSettings, sizeSnapshot }: PreparedRun, extra: Partial<Batch> & { items: BatchItem[] }): Batch => ({
    id: randomUUID(), requestId: String(body.requestId), requestHash, createdAt: new Date().toISOString(), modelSettings, pluginInstructions: pluginInstructions.snapshot(),
    ...(generationModelSettings ? { generationModelSettings: withoutKey(generationModelSettings) } : {}),
    mode: run.mode, ...(run.direction ? { direction: run.direction } : {}), count: run.count, language: run.language, generates: run.generates,
    ...(run.subject ? { subject: run.subject } : {}), ...(run.instruction ? { instruction: run.instruction } : {}), ...(run.variant ? { variant: run.variant } : {}),
    ...(run.sizeMode ? { sizeMode: run.sizeMode } : {}), ...(run.aspectRatio ? { aspectRatio: run.aspectRatio } : {}), ...(sizeSnapshot || {}),
    ...extra,
  });
  // How many of a reference's images failed in the run it settled in; a retry makes only those again.
  const failedImages = (item: BatchItem, job: Job) => {
    const first = item.generationId && job.generations?.find(value => value.id === item.generationId);
    return first ? groupMembers(job.generations, first).filter(value => value.status === "failed").length : 0;
  };
  const runItems = (items: Inspected[]): BatchItem[] => items.map(({ eligible, generateOnly, jobId, ...item }): BatchItem => {
    delete item.from;
    return eligible
      ? { ...item, title: item.title, status: "queued", stage: generateOnly ? "等待生图" : "等待逆向", jobId: generateOnly ? jobId : randomUUID(), ...(generateOnly ? { generateOnly: true } : {}) }
      : { ...item, status: "rejected", stage: "未受理" };
  });

  return {
    /** What a run of `board` would do now: per reference whether it can take part, and how many reverses and images in all. */
    async previewRun(board: Board, signal: AbortSignal) {
      const run = await runSettings(board);
      const { modelSettings } = await prepareRun(run, signal);
      const { entries, inspect } = await boardEntries(board, run);
      const items = await inspectAll(entries, inspect);
      return { revision: board.revision, mode: run.mode, ...(run.direction ? { direction: run.direction } : {}), model: modelSettings.model,
        ...boardRunCounts(items.filter(item => item.eligible).length, { mode: run.mode, hasSubject: !!run.subject || run.direction === "subjects", count: run.count }),
        items: items.map(({ ...item }) => { delete item.snapshot; delete item.from; return item; }) };
    },
    /**
     * Accept a run of `board` at the revision the user confirmed. The request names that revision, so a run already
     * accepted for it is returned even after a later edit; only a new run needs the board still at that revision.
     */
    async admitRun(board: Board, body: Fields, signal: AbortSignal) {
      const requestHash = createHash("sha256").update(JSON.stringify({ boardId: board.id, revision: body.expectedRevision })).digest("hex");
      return acceptRun(body, requestHash, async () => {
        if (body.expectedRevision !== board.revision) throw bad("灵感板已更新，请重新预检", 409);
        const run = await runSettings(board);
        const prepared = await prepareRun(run, signal);
        const { entries, inspect } = await boardEntries(board, run);
        const items = await inspectAll(entries, inspect);
        if (!items.some(item => item.eligible)) throw bad(run.direction === "subjects" ? "没有可以运行的主体" : "没有可以运行的参考图", 409);
        return { batch: runRecord(body, requestHash, run, prepared, { boardId: board.id, items: runItems(items) }), generationModelSettings: prepared.generationModelSettings };
      });
    },
    /**
     * Run a mood board run's failed items again as a new run: the same frozen path, subject, instruction, count, size
     * and references, under the current Agent and channel. An item whose reverse succeeded only generates again, as
     * many images as failed (`count`), so a reference that made some of its images gets only the missing ones.
     */
    async retry(source: Batch, body: Fields, signal: AbortSignal) {
      if (!source.boardId) throw bad("只有灵感板运行可以重试失败项");
      const failed = source.items.filter(item => item.status === "failed");
      if (!failed.length) throw bad("这次运行没有失败项", 409);
      // A run of many subjects has one project for every item, so its items are told apart by their subject too.
      const requestHash = createHash("sha256").update(JSON.stringify({ retryOf: source.id, projects: failed.map(item => item.subject ? `${item.projectId}:${item.subject.asset}` : item.projectId) })).digest("hex");
      return acceptRun(body, requestHash, async () => {
        const run: Run = { mode: source.mode, ...(source.direction ? { direction: source.direction } : {}), count: source.count, language: source.language, generates: source.generates !== false,
          ...(source.subject ? { subject: source.subject, subjectImage: await images.stored({ subjectAsset: source.subject.asset }, true) } : {}),
          ...(source.instruction ? { instruction: source.instruction } : {}), ...(source.variant ? { variant: source.variant } : {}),
          ...(source.sizeMode ? { sizeMode: source.sizeMode } : {}), ...(source.aspectRatio ? { aspectRatio: source.aspectRatio } : {}), ...(source.imageSize ? { imageSize: source.imageSize } : {}) };
        const prepared = await prepareRun(run, signal);
        const items = await inspectAll(failed.map((item): Entry => {
          const job = item.jobId ? jobs.get(item.jobId) : undefined;
          const same = { projectId: item.projectId, from: item, ...(item.subject ? { title: item.title, subject: item.subject } : {}) };
          if (!(run.generates && job?.status === "completed" && job.result)) return same;
          // A retry whose image never started has no group to count from: it is still missing what it asked for.
          const missing = failedImages(item, job) || item.count;
          return { ...same, generateOnly: true, jobId: job.id, ...(missing ? { count: missing } : {}) };
        }), entry => entry.generateOnly ? { ...entry.from?.snapshot, promptResult: inspectGenerateOnly(entry.projectId, entry.jobId) }
          : inspectRetryItem(entry.projectId, entry.from?.snapshot, run, entry.subject));
        if (!items.some(item => item.eligible)) throw bad("失败项都已无法重试", 409);
        return { batch: runRecord(body, requestHash, run, prepared, { boardId: source.boardId, retryOf: source.id, items: runItems(items) }), generationModelSettings: prepared.generationModelSettings };
      });
    },
    async preview(body: Fields, signal: AbortSignal) {
      const selected = validateProjects(body, ["projects"]);
      const { modelSettings, items } = await prepare(body, selected, signal);
      return { model: modelSettings.model, items: items.map(({ ...item }) => { delete item.snapshot; return item; }) };
    },
    async admit(body: Fields, signal: AbortSignal): Promise<Batch> {
      const selected = validateProjects(body, ["projects", "requestId", "language", "aspectRatio", "imageSize"]);
      const requestId = body.requestId;
      if (!isRequestId(requestId)) throw bad("批量请求编号无效");
      const { language, aspectRatio, imageSize } = validateGenerationOptions(body);
      const requestHash = createHash("sha256").update(JSON.stringify({ projects: selected, language,
        ...(aspectRatio ? { aspectRatio: { width: aspectRatio.width, height: aspectRatio.height } } : {}),
        ...(imageSize ? { imageSize: { width: imageSize.width, height: imageSize.height } } : {}),
      })).digest("hex");
      // Recovery must not depend on current CLI/model readiness or project eligibility.
      const existing = batches.all.find(batch => batch.requestId === requestId);
      if (existing) {
        if (existing.requestHash !== requestHash) throw bad("同一批量请求编号不能用于不同输入或选项", 409);
        return existing;
      }
      const { modelSettings, generationModelSettings, sizeSnapshot, items } = await prepare(body, selected, signal);
      const batch: Batch = { id: randomUUID(), requestId, requestHash, createdAt: new Date().toISOString(), modelSettings,
        pluginInstructions: pluginInstructions.snapshot(),
        generationModelSettings: withoutKey(generationModelSettings),
        language, ...(aspectRatio ? { aspectRatio } : {}), ...sizeSnapshot,
        items: items.map(({ eligible, ...item }): BatchItem => { delete item.inputRevision; return { ...item, status: eligible ? "queued" : "rejected", stage: eligible ? "等待启动" : "未受理", ...(eligible ? { jobId: randomUUID() } : {}) }; }),
      };
      batchGenerationSettings.set(batch.id, generationModelSettings);
      // Once persistence begins, request cancellation cannot undo durable acceptance.
      // Dispatch remains with the server after it releases the mutation lock.
      try { await batches.put(batch); }
      catch (error) { batchGenerationSettings.delete(batch.id); throw error; }
      return batch;
    },
  };
}
