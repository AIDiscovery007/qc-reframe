import { batchActive } from "./batches.mjs";
import { LEGACY_AGENT } from "./agents.mjs";

/** Batch items that may reverse at once, each in its own Agent CLI process. Manual reverses neither count nor wait. */
export const MAX_BATCH_REVERSES = 8;

/**
 * Batch view and scheduler.
 * `kick()` coalesces calls into one pass under the mutation lock: it first reconciles running items with their
 * committed jobs, then, only while the service is idle, starts queued items in the order their batches were accepted:
 * at most `MAX_BATCH_REVERSES` items reversing, and one task per project for a batch from the project library. An item's
 * reverse place frees as soon as its reverse settles; its image then waits in the service's generation queue
 * (bridge/generation-queue.mjs) at batch priority. Each item is admitted from what its batch froze at acceptance
 * (bridge/job-admission.mjs) and launched like a manual start.
 */
export function createBatchScheduler({ batches, jobs, projects, runtime, batchGenerationSettings, jobAdmission, launchJob, acquireMutation, stopped, idle }) {
  const batchItems = batch => batch.items.map(({ snapshot, ...item }) => {
    const job = item.jobId && jobs.get(item.jobId);
    if (!job) { delete item.jobId; return item; }
    if (item.status !== 'running') return item;
    const generation = job.generations?.find(value => value.id === job.autoGeneration?.generationId);
    return { ...item, stage: generation?.stage || (job.status === 'completed' && job.autoGeneration?.status === 'pending' ? '正在准备自动生图…' : job.stage), ...(generation ? { generationId: generation.id } : {}) };
  });
  const view = (batch, visible = () => true) => ({ id: batch.id, createdAt: batch.createdAt, language: batch.language,
    ...(batch.aspectRatio ? { aspectRatio: batch.aspectRatio } : {}), ...(batch.imageSize ? { imageSize: batch.imageSize } : {}), ...(batch.sizeRule ? { submittedImageSize: batch.submittedImageSize, sizeRule: batch.sizeRule } : {}), provider: batch.generationModelSettings?.imageProvider || "codex", agent: batch.modelSettings.agent ?? LEGACY_AGENT, model: batch.modelSettings.model,
    items: batchItems(batch).filter(item => visible(item.projectId)) });
  // A running item reverses until its job settles; an item whose job is not created yet is starting its reverse.
  const reversing = () => batches.active.filter(item => item.status === 'running' && (!jobs.get(item.jobId) || runtime.has(item.jobId))).length;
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
            const job = jobs.get(item.jobId);
            const generation = job?.generations?.find(value => value.id === job.autoGeneration?.generationId);
            if (item.status !== 'running' && !(item.status === 'failed' && generation?.status === 'completed')) continue;
            if (runtime.has(item.jobId)) continue;
            if (!job) {
              Object.assign(item, { status: 'failed', stage: '启动失败', error: '任务未能创建，请重新发起' });
              changed = true; continue;
            }
            if (job.generations?.some(generation => runtime.has(generation.id))) continue;
            item.status = generation?.status || (job.autoGeneration?.status === 'cancelled' ? 'cancelled' : 'failed');
            item.stage = generation?.stage || (job.status === 'completed' ? item.status === 'cancelled' ? '已取消' : '自动生图失败' : job.stage);
            item.error = generation?.error || job.autoGeneration?.error || job.error;
            if (generation) item.generationId = generation.id;
            changed = true;
          }
          if (changed) await batches.put(next);
          if (!next.items.some(batchActive)) batchGenerationSettings.delete(next.id);
        }
        if (!idle()) return;
        for (const batch of [...batches.all].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
          for (const candidate of batch.items) {
            if (candidate.status !== 'queued') continue;
            if (projects.get(candidate.projectId)?.jobs.some(job => runtime.has(job.id) || job.generations?.some(generation => runtime.has(generation.id)))) continue;
            if (reversing() >= MAX_BATCH_REVERSES) return;
            const next = structuredClone(batches.all.find(value => value.id === batch.id));
            const item = next.items.find(value => value.projectId === candidate.projectId);
            item.status = 'running'; item.stage = '正在准备完整复刻…';
            await batches.put(next);
            try {
              await launchJob(await jobAdmission.fromBatchItem(next, item));
            } catch (error) {
              item.status = 'failed'; item.stage = '启动失败'; item.error = error.message;
              await batches.put(next);
            }
          }
        }
      } catch (error) { console.error('批量任务调度失败:', error.message); }
      finally {
        pending = false; release();
        if (again) { again = false; kick(); }
      }
    });
  };
  return { view, kick, close() { closed = true; } };
}
