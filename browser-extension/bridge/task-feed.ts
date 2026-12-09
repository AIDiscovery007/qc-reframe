import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { groupProgress, shownGroups } from '../lib/generation-groups.ts';
import type { Job, TaskStatus } from './types.ts';

/** One reminder-bearing task as the feed publishes it. */
export type FeedTask = {
  // `mode` and `status` are a Mode and a TaskStatus, or a run's own kind and state.
  id: string; jobId?: string; projectId?: string; mode?: string; generationId?: string; status: string;
  autoGeneration?: boolean; group?: { size: number; completed: number; failed: number }; createdAt?: string; [key: string]: unknown;
};
export type FeedRuns = { tasks: FeedTask[]; covered: Set<string> };
export type TaskFeed = ReturnType<typeof createTaskFeed>;

const autoStatus: Record<string, TaskStatus> = { pending: "running", failed: "failed", cancelled: "cancelled" };

// Only committed task metadata enters this feed; no prompts, paths or image bytes.
export function createTaskFeed() {
  const records = new Map<string, FeedTask[]>(), listeners = new Set<() => void>();
  const epoch = randomUUID();
  let revision = 0;
  const touch = () => { revision++; for (const resolve of [...listeners]) resolve(); };
  return {
    update(job: Job) {
      const reverse = job.autoGeneration?.status === "started" ? [] : [{ id: job.id, jobId: job.id, projectId: job.projectId, mode: job.mode, generationId: undefined,
        status: job.autoGeneration ? (autoStatus[job.autoGeneration.status] || job.status) : job.status,
        ...(job.autoGeneration ? { autoGeneration: true } : {}), createdAt: job.createdAt }];
      // A group of images is one task: it ends, and reminds, once every image has ended. Its ID opens the whole group.
      const images = shownGroups(job.generations).map(({ group: { id, size, items } }) => {
        const { status, completed, failed } = groupProgress(items);
        return { id, jobId: job.id, projectId: job.projectId, mode: job.mode, generationId: id, status,
          ...(size > 1 ? { group: { size, completed, failed } } : {}), createdAt: items[0]?.createdAt };
      });
      const tasks = [...reverse, ...images];
      if (JSON.stringify(records.get(job.id)) === JSON.stringify(tasks)) return;
      records.set(job.id, tasks); touch();
    },
    touch,
    /**
     * Every task now. A mood board run is one task (`runs.tasks`, never hidden) that stands in for the reverses and images
     * it made (`runs.covered`), so the run reminds once when it ends.
     */
    snapshot(jobs: { has(id: string): boolean }, projects: { isHidden(id?: string): boolean }, runs: FeedRuns = { tasks: [], covered: new Set() }) {
      return { revision: `${epoch}:${revision}`, tasks: [...[...records.entries()]
        .filter(([id]) => jobs.has(id)).flatMap(([, tasks]) => tasks.filter(task => !runs.covered.has(task.id)).map(task => ({ ...task, hidden: projects.isHidden(task.projectId) }))),
      ...runs.tasks.map(task => ({ ...task, hidden: false }))] };
    },
    async wait(cursor: unknown, response: ServerResponse, timeout = 10_000) {
      if (cursor !== `${epoch}:${revision}` || response.destroyed) return;
      await new Promise<void>(resolve => {
        const finish = () => { clearTimeout(timer); listeners.delete(finish); response.off('close', finish); resolve(); };
        const timer = setTimeout(finish, timeout);
        listeners.add(finish); response.once('close', finish);
      });
    },
    close() { for (const resolve of [...listeners]) resolve(); },
  };
}
