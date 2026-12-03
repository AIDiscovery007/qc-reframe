import type { Batch, Generation, Job } from "./types";

/**
 * What the task center lists from the batch list, and which task rows those batches already stand for.
 * A 批量完整复刻 lists only its items of shown projects; a mood board run is one row whatever the hidden-projects switch says.
 * A deleted board's run is not listed but still stands for the reverses and images it asked for, so they never come back
 * as separate tasks; a generation the user asked for separately on one of those versions stays its own row.
 */
export function taskCoverage(batches: readonly Batch[], showHidden: boolean, hiddenProjectIds: readonly string[]) {
  const boardRuns = batches.filter(batch => batch.boardId);
  const runs = boardRuns.filter(batch => !batch.boardDeleted && batch.items.some(item => item.status !== "rejected"));
  const projectBatches = batches.filter(batch => !batch.boardId)
    .map(batch => ({ ...batch, items: batch.items.filter(item => showHidden || !hiddenProjectIds.includes(item.projectId)) }))
    .filter(batch => batch.items.length);
  const covering = [...projectBatches, ...boardRuns];
  const jobs = new Set(covering.flatMap(batch => batch.items.filter(item => !item.generateOnly).map(item => item.jobId)));
  const generations = new Set(covering.flatMap(batch => batch.items.flatMap(item => [item.generationId, ...(item.images ?? []).map(image => image.id)])));
  /** Whether a batch already stands for this job's reverse or, given one, for this generation of it. */
  const covers = (job: Job, generation?: Generation) => generation
    ? generations.has(generation.id) || jobs.has(job.id) && job.autoGeneration?.generationId === generation.id
    : jobs.has(job.id);
  return { runs, batches: projectBatches, covers };
}
