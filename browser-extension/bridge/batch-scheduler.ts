import { batchActive } from "./batches.ts";
import { LEGACY_AGENT } from "./agents.ts";
import { generationGroupId, groupMembers, groupProgress } from "../lib/generation-groups.ts";
import { runProgress } from "../lib/boards.ts";
import { errorMessage } from "./errors.ts";
import type { BatchStore } from "./batches.ts";
import type { JobAdmission, JobRecord } from "./job-admission.ts";
import type { ProjectStore } from "./projects.ts";
import type { TaskRuntime } from "./task-runtime.ts";
import type { FeedTask } from "./task-feed.ts";
import type { Batch, BatchItem, Generation, GenerationSettings, Job } from "./types.ts";

type ItemView = Omit<BatchItem, "snapshot">;
export type BatchScheduler = ReturnType<typeof createBatchScheduler>;

/** Batch items that may reverse at once, each in its own Agent CLI process. Manual reverses neither count nor wait. */
export const MAX_BATCH_REVERSES = 4;

/** What a batch item shows once its reverse completed while other items of its batch still reverse. */
export const HELD_STAGE = "逆向完成，等待本批其余逆向完成后生图…";
/** What a queued item shows while an earlier batch is still running. */
export const BATCH_WAITING_STAGE = "等待前面的批次完成…";

/**
 * Batch view and scheduler.
 * `kick()` coalesces calls into one pass under the mutation lock: it first reconciles running items with their
 * committed jobs, then, only while the service is idle, starts queued items of one batch at a time: batches run in the
 * order they were accepted, and a batch starts only once every earlier batch has settled, its images included. Within
 * it, at most `MAX_BATCH_REVERSES` items reverse at once, and a batch from the project library runs one task per project.
 * An item's reverse place frees as soon as its reverse settles.
 * A batch runs in two phases so its reverses and images never draw on the model at once: while any of its items still waits
 * to reverse or reverses, an item whose reverse completed holds its images (`releaseHeldGeneration`, owned by server.ts);
 * once none is left, every held item and every item that only generates again starts its images, which wait in the
 * service's generation queue (bridge/generation-queue.ts) at batch priority. Each item is admitted from what its batch
 * froze at acceptance (bridge/job-admission.ts) and launched like a manual start. An item that only generates again (a
 * retried mood board item whose reverse succeeded) takes no reverse place: `generateItem` starts its images on its existing
 * prompt version. An item settles once its reverse and every image it asked for have ended.
 */
export function createBatchScheduler({ batches, jobs, projects, runtime, batchGenerationSettings, jobAdmission, launchJob, generateItem, releaseHeldGeneration, acquireMutation, stopped, idle, boardName = () => undefined }: {
  batches: Pick<BatchStore, "all" | "active" | "put">; jobs: Map<string, Job>; projects: Pick<ProjectStore, "get">;
  runtime: Pick<TaskRuntime, "has" | "cancelAll" | "cancelJob">; batchGenerationSettings: Map<string, GenerationSettings>;
  jobAdmission: Pick<JobAdmission, "fromBatchItem">; launchJob: (record: JobRecord) => Promise<unknown>; generateItem: (batch: Batch, item: BatchItem) => Promise<string>;
  releaseHeldGeneration: (job: Job) => Promise<void>; acquireMutation: () => Promise<() => void>; stopped: () => boolean; idle: () => boolean;
  boardName?: (id: string) => string | undefined;
}) {
  const jobOf = (id: string | undefined) => id === undefined ? undefined : jobs.get(id);
  // The same item in another copy of its batch: a run of one reference over many subjects has one project for every item,
  // so an item is its project and the job it was given at acceptance.
  const sameItem = (a: BatchItem) => (b: BatchItem) => b.projectId === a.projectId && b.jobId === a.jobId;
  // The images an item made: the group of the first image it launched. An item that only generates again never reads
  // its job's automatic generation, which belongs to an earlier run.
  // An item whose reverse completed and whose images wait for the rest of its batch to reverse.
  const held = (item: BatchItem, job: Job | undefined) => !item.generateOnly && job?.status === 'completed' && job.autoGeneration?.status === 'pending' && !runtime.has(job.id);
  const itemImages = (item: BatchItem, job: Job | undefined): Generation[] => {
    const id = item.generationId ?? (item.generateOnly ? undefined : job?.autoGeneration?.generationId);
    const first = id && job?.generations?.find(value => value.id === id);
    return first ? groupMembers(job?.generations, first) : [];
  };
  // Batches in the order they were accepted; the first one with active items is the only one that runs.
  const ordered = () => [...batches.all].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const runningBatch = () => ordered().find(batch => batch.items.some(batchActive));
  const itemView = (batch: Batch, { snapshot: _snapshot, ...item }: BatchItem): ItemView => {
    const job = jobOf(item.jobId);
    if (!job) { delete item.jobId; return item; }
    const images = itemImages(item, job);
    const view: ItemView = { ...item, ...(images[0] ? { generationId: images[0].id } : {}),
      // A mood board run shows each reference's reverse and every image it asked for.
      ...(batch.boardId ? { reversed: job.status === "completed", images: images.map(({ id, status, stage }) => ({ id, status, stage })) } : {}) };
    if (item.status !== 'running') return view;
    const running = images.find(value => value.status === 'running');
    return { ...view, stage: running?.stage || (images.length ? item.stage : held(item, job) ? HELD_STAGE : job.stage) };
  };
  const batchItems = (batch: Batch) => {
    const waiting = runningBatch()?.id !== batch.id;
    return batch.items.map(item => {
      const shown = itemView(batch, item);
      return waiting && shown.status === 'queued' ? { ...shown, stage: BATCH_WAITING_STAGE } : shown;
    });
  };
  /** A run's board name; a deleted board's run says so and is marked, so the task center keeps it only to cover its tasks. */
  const boardLabel = (id: string): { boardName: string; boardDeleted?: true } => { const name = boardName(id); return name === undefined ? { boardName: "已删除的灵感板", boardDeleted: true } : { boardName: name }; };
  const view = (batch: Batch, visible: (projectId: string) => boolean = () => true) => ({ id: batch.id, createdAt: batch.createdAt, language: batch.language,
    ...(batch.aspectRatio ? { aspectRatio: batch.aspectRatio } : {}), ...(batch.imageSize ? { imageSize: batch.imageSize } : {}), ...(batch.sizeRule ? { submittedImageSize: batch.submittedImageSize, sizeRule: batch.sizeRule } : {}), provider: batch.generationModelSettings?.imageProvider || "codex", agent: batch.modelSettings.agent ?? LEGACY_AGENT, model: batch.modelSettings.model,
    ...(batch.boardId ? { boardId: batch.boardId, ...boardLabel(batch.boardId), mode: batch.mode, ...(batch.direction ? { direction: batch.direction } : {}), count: batch.count, generates: batch.generates !== false, hasSubject: !!batch.subject || batch.direction === "subjects",
      ...(batch.variant ? { variant: batch.variant } : {}), ...(batch.sizeMode ? { sizeMode: batch.sizeMode } : {}), ...(batch.retryOf ? { retryOf: batch.retryOf } : {}) } : {}),
    // The hidden-projects switch does not apply to a mood board run.
    items: batchItems(batch).filter(item => batch.boardId || visible(item.projectId)) });
  // What an item's finished images make it. A mood board reference missing any image it asked for failed, so 重试失败项
  // makes the missing ones; a 批量完整复刻 item is done once one image completes.
  const imagesStatus = (batch: Batch, images: Generation[]) => {
    const progress = groupProgress(images);
    return batch.boardId && progress.status === 'completed' && progress.failed ? 'failed' : progress.status;
  };
  // A running item reverses until its job settles; an item whose job is not created yet is starting its reverse.
  const reversingItem = (item: BatchItem) => item.status === 'running' && !item.generateOnly && (!jobOf(item.jobId) || (item.jobId !== undefined && runtime.has(item.jobId)));
  const reversing = () => batches.active.filter(reversingItem).length;
  // A batch generates only once none of its items waits to reverse or reverses.
  const reversesLeft = (batch: Batch) => batch.items.some(item => item.status === 'queued' && !item.generateOnly || reversingItem(item));
  // Settle a running item from its committed job: its reverse alone when the run does not generate, else the group of images it made.
  const settle = (batch: Batch, item: BatchItem, job: Job) => {
    if (batch.generates === false) {
      Object.assign(item, { status: job.status, stage: job.stage, error: job.error });
      return;
    }
    const images = itemImages(item, job);
    if (!images.length) {
      item.status = job.autoGeneration?.status === 'cancelled' || job.status === 'cancelled' ? 'cancelled' : 'failed';
      item.stage = job.status === 'completed' ? item.status === 'cancelled' ? '已取消' : item.generateOnly ? '生图未能启动' : '自动生图失败' : job.stage;
      item.error = job.autoGeneration?.error || job.error;
      return;
    }
    const [first] = images;
    if (!first) return;
    const progress = groupProgress(images);
    const failed = images.filter(value => value.status === 'failed');
    item.status = imagesStatus(batch, images);
    item.stage = images.length > 1 ? `${progress.completed}/${images.length} 张已完成` : first.stage;
    item.error = failed[0] ? images.length > 1 ? `${failed.length} 张失败：${failed[0].error || '生图失败'}` : failed[0].error : undefined;
    item.generationId = first.id;
  };
  let pending = false, again = false, closed = false;
  const kick = () => {
    if (closed) return;
    if (pending) { again = true; return; }
    pending = true;
    setImmediate(async () => {
      const release = await acquireMutation();
      try {
        if (closed || stopped()) return;
        for (const batch of [...batches.all]) {
          const next = structuredClone(batch);
          let changed = false;
          for (const item of next.items) {
            const job = jobOf(item.jobId);
            const images = itemImages(item, job);
            if (item.status !== 'running' && !(item.status === 'failed' && images.length && imagesStatus(next, images) === 'completed')) continue;
            if (item.jobId !== undefined && runtime.has(item.jobId) && !item.generateOnly) continue;
            if (!job) {
              Object.assign(item, { status: 'failed', stage: '启动失败', error: '任务未能创建，请重新发起' });
              changed = true; continue;
            }
            // An item waits for every image of its own job; one that only generates again waits for its own images.
            if ((item.generateOnly ? images : job.generations || []).some(generation => runtime.has(generation.id))) continue;
            if (held(item, job)) continue;
            if (!item.generateOnly) await releaseHeldGeneration(job);
            settle(next, item, job);
            if (item.error === undefined) delete item.error;
            changed = true;
          }
          if (changed) await batches.put(next);
          if (!next.items.some(batchActive)) batchGenerationSettings.delete(next.id);
        }
        if (!idle()) return;
        const batch = runningBatch();
        if (batch) {
          const generating = !reversesLeft(batch);
          // A start that fails leaves no task to call back when it settles, so the pass runs again to settle it and go on.
          if (generating) for (const item of batch.items) {
            const job = item.status === 'running' ? jobOf(item.jobId) : undefined;
            if (!job || !held(item, job)) continue;
            await releaseHeldGeneration(job);
            if (job.autoGeneration?.status !== 'started') again = true;
          }
          for (const candidate of batch.items) {
            if (candidate.status !== 'queued' || candidate.generateOnly && !generating) continue;
            // A 完整复刻 batch runs one task per project at a time; a mood board run only adds history and runs alongside.
            if (!batch.boardId && projects.get(candidate.projectId)?.jobs.some(job => runtime.has(job.id) || job.generations?.some(generation => runtime.has(generation.id)))) continue;
            if (!candidate.generateOnly && reversing() >= MAX_BATCH_REVERSES) continue;
            const stored = batches.all.find(value => value.id === batch.id);
            const next = stored && structuredClone(stored);
            const item = next?.items.find(sameItem(candidate));
            if (!next || !item) continue;
            item.status = 'running'; item.stage = item.generateOnly ? '正在准备生图…' : batch.boardId ? '正在准备逆向…' : '正在准备完整复刻…';
            await batches.put(next);
            try {
              if (item.generateOnly) {
                item.generationId = await generateItem(next, item);
                await batches.put(next);
              } else await launchJob(await jobAdmission.fromBatchItem(next, item));
            } catch (error) {
              item.status = 'failed'; item.stage = '启动失败'; item.error = errorMessage(error);
              await batches.put(next);
              again = true;
            }
          }
        }
      } catch (error) { console.error('批量任务调度失败:', errorMessage(error)); }
      finally {
        pending = false; release();
        if (again) { again = false; kick(); }
      }
    });
  };
  /** Cancel one active item now: a queued one, its reverse (and the generation waiting on it), or the images it is making. */
  const cancelItem = async (item: BatchItem) => {
    if (item.status === 'queued') return Object.assign(item, { status: 'cancelled', stage: '已取消' });
    const job = jobOf(item.jobId);
    const images = itemImages(item, job);
    if (!job || item.generateOnly && !images.length) Object.assign(item, { status: 'cancelled', stage: '已取消' });
    else if (images.length) await runtime.cancelAll(job, images);
    else await runtime.cancelJob(job);
  };
  /**
   * Mood board runs for the task feed: one task per run, and the reverse and image tasks each run covers.
   * A run task's `run` counts the references that took part and how many of them completed or failed.
   * A deleted board's runs show no task but still cover theirs, so those never turn up as new tasks to remind of.
   */
  const runFeed = () => {
    const covered = new Set<string>(), tasks: FeedTask[] = [];
    for (const batch of batches.all) {
      if (!batch.boardId) continue;
      for (const item of batch.items) {
        const job = jobOf(item.jobId);
        if (!job) continue;
        if (!item.generateOnly) covered.add(job.id);
        const [first] = itemImages(item, job);
        if (first) covered.add(generationGroupId(first));
      }
      const name = boardName(batch.boardId);
      if (name === undefined) continue;
      const { status, size, completed, failed } = runProgress(batch.items);
      if (size) tasks.push({ id: batch.id, jobId: batch.id, projectId: '', mode: batch.mode, status, run: { boardId: batch.boardId, boardName: name, size, completed, failed }, createdAt: batch.createdAt });
    }
    return { tasks, covered };
  };
  /** Accepted batch items not running a task now: queued ones and those holding their images. */
  const waiting = (visible: (projectId: string) => boolean = () => true) => batches.active.filter(item => visible(item.projectId) && (item.status === 'queued' || held(item, jobOf(item.jobId)))).length;
  return { view, kick, cancelItem, runFeed, waiting, close() { closed = true; } };
}
