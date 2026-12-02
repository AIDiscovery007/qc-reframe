import { randomUUID } from 'node:crypto';
import { generationGroups, groupProgress } from '../lib/generation-groups.mjs';

// Only committed task metadata enters this feed; no prompts, paths or image bytes.
export function createTaskFeed() {
  const records = new Map(), listeners = new Set();
  const epoch = randomUUID();
  let revision = 0;
  const touch = () => { revision++; for (const resolve of [...listeners]) resolve(); };
  return {
    update(job) {
      const reverse = job.autoGeneration?.status === "started" ? [] : [{ id: job.id, jobId: job.id, projectId: job.projectId, mode: job.mode, generationId: undefined,
        status: job.autoGeneration ? ({ pending: "running", failed: "failed", cancelled: "cancelled" }[job.autoGeneration.status] || job.status) : job.status,
        ...(job.autoGeneration ? { autoGeneration: true } : {}), createdAt: job.createdAt }];
      // A group of images is one task: it ends, and reminds, once every image has ended. Its ID opens the whole group.
      const images = generationGroups(job.generations).map(({ id, size, items }) => {
        const { status, completed, failed } = groupProgress(items);
        return { id, jobId: job.id, projectId: job.projectId, mode: job.mode, generationId: id, status,
          ...(size > 1 ? { group: { size, completed, failed } } : {}), createdAt: items[0].createdAt };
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
    snapshot(jobs, projects, runs = { tasks: [], covered: new Set() }) {
      return { revision: `${epoch}:${revision}`, tasks: [...[...records.entries()]
        .filter(([id]) => jobs.has(id)).flatMap(([, tasks]) => tasks.filter(task => !runs.covered.has(task.id)).map(task => ({ ...task, hidden: projects.isHidden(task.projectId) }))),
      ...runs.tasks.map(task => ({ ...task, hidden: false }))] };
    },
    async wait(cursor, response, timeout = 10_000) {
      if (cursor !== `${epoch}:${revision}` || response.destroyed) return;
      await new Promise(resolve => {
        const finish = () => { clearTimeout(timer); listeners.delete(finish); response.off('close', finish); resolve(); };
        const timer = setTimeout(finish, timeout);
        listeners.add(finish); response.once('close', finish);
      });
    },
    close() { for (const resolve of [...listeners]) resolve(); },
  };
}
