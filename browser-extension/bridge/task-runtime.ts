import { errorMessage, type ServiceError } from "./errors.ts";
import type { Job, Task } from "./types.ts";

type RunOptions<Settings> = {
  execute(context: { signal: AbortSignal; progress(update: Partial<Task> & Record<string, unknown>): void }): Promise<object | void>;
  modelSettings: Settings;
  completedStage: string;
  failedStage: string;
  onSettled?(context: { signal: AbortSignal }): Promise<void> | void;
  onSaveFailure?(): void;
};
export type TaskRuntime = ReturnType<typeof createTaskRuntime>;

// Own task occupancy until execution and final persistence have actually settled.
export function createTaskRuntime<Settings = unknown>({ save, onProgress, onIdle, onFailure }: {
  save(job: Job): Promise<void>;
  onProgress(job: Job): void;
  onIdle(): Promise<void> | void;
  onFailure(settings: Settings, error: unknown): Promise<void>;
}) {
  const controllers = new Map<string, { controller: AbortController; projectId?: string }>();
  let readers = 0;
  // Cancel every running task given, then save their job once.
  async function cancelAll(job: Job, tasks: Task[]) {
    const running = tasks.filter(task => task.status === "running");
    if (!running.length) return;
    for (const task of running) {
      Object.assign(task, { status: "cancelled", stage: "已取消" });
      controllers.get(task.id)?.controller.abort();
    }
    await save(job);
  }
  const cancel = (job: Job, task: Task = job) => cancelAll(job, [task]);
  return {
    get count() { return controllers.size; },
    get busy() { return controllers.size > 0 || readers > 0; },
    get reading() { return readers > 0; },
    visibleCount(visible: (projectId: string | undefined) => boolean): number { return [...controllers.values()].filter(item => visible(item.projectId)).length; },
    has(id: string): boolean { return controllers.has(id); },
    read() {
      readers++;
      let released = false;
      return () => { if (!released) { released = true; readers--; } };
    },
    reserve(id: string, projectId?: string): AbortController {
      if (controllers.has(id)) throw new Error("任务已经在执行");
      const controller = new AbortController();
      controllers.set(id, { controller, projectId });
      return controller;
    },
    release(id: string) { controllers.delete(id); },
    cancel,
    cancelAll,
    /**
     * Cancel what a job is doing now: its pending automatic generation (and the reverse still running before it),
     * the automatic generation once started, or else the reverse itself.
     */
    async cancelJob(job: Job) {
      const auto = job.autoGeneration;
      if (auto?.status === "pending") {
        auto.status = "cancelled";
        if (job.status === "running") await cancel(job); else await save(job);
      } else if (auto?.status === "started") {
        const generation = job.generations?.find(item => item.id === auto.generationId);
        if (generation) await cancel(job, generation);
      } else await cancel(job);
    },
    async run(job: Job, task: Task, { execute, modelSettings, completedStage, failedStage, onSettled, onSaveFailure }: RunOptions<Settings>) {
      const reserved = controllers.get(task.id);
      if (!reserved) throw new Error("任务未登记就开始执行");
      const { controller } = reserved;
      const progress = (update: Partial<Task> & Record<string, unknown>) => {
        if (task.status !== "running") return;
        Object.assign(task, update);
        onProgress(job);
      };
      try {
        controller.signal.throwIfAborted();
        const result = await execute({ signal: controller.signal, progress });
        if (task.status === "running") Object.assign(task, result, { status: "completed", stage: completedStage });
      } catch (thrown) {
        const error = thrown as ServiceError;
        if (task.status === "running") Object.assign(task, {
          status: "failed", stage: failedStage, error: error.message, recovery: error.recovery, code: error.code,
        });
        await onFailure(modelSettings, error).catch(failure => console.error("保存模型状态失败:", errorMessage(failure)));
      } finally {
        try { await save(job); }
        catch {
          // Never leave a successful-looking result when its record could not commit.
          if (task.status === "completed") Object.assign(task, { status: "failed", stage: "任务保存失败", error: "任务结果未能保存，请检查本机数据目录后重试" });
          onSaveFailure?.();
          onProgress(job);
          await save(job).catch(failure => console.error("保存任务失败:", errorMessage(failure)));
        }
        try { await onSettled?.({ signal: controller.signal }); }
        catch (error) { console.error("后续任务保存失败:", errorMessage(error)); }
        finally { controllers.delete(task.id); await onIdle(); }
      }
    },
    close() { for (const { controller } of controllers.values()) controller.abort(); },
  };
}
