import { readFile, readdir, writeFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Job } from "./types.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";

export type SaveJob = (job: Job, options?: { touch?: boolean }) => Promise<void>;
export type TaskRecords = Awaited<ReturnType<typeof createTaskRecords>>;

// Task records are the durable source for both project summaries and the task feed.
// Completion never needs a second write to project metadata.
export async function createTaskRecords({ dataDir, onCommit }: { dataDir: string; onCommit: (job: Job, committed: Job) => void }) {
  const jobs = new Map<string, Job>();
  const uncommitted = new Map<string, symbol>();
  let tail = Promise.resolve();
  const save: SaveJob = (job, { touch = true } = {}) => {
    if (touch) job.updatedAt = new Date().toISOString();
    const snapshot = JSON.stringify(job);
    const revision = Symbol();
    uncommitted.set(job.id, revision);
    const operation = tail.catch(() => {}).then(async () => {
      const path = join(dataDir, `${job.id}.json`);
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, snapshot, { mode: 0o600 });
        await rename(temporary, path);
      } finally { await rm(temporary, { force: true }).catch(() => {}); }
      jobs.set(job.id, job);
      if (uncommitted.get(job.id) === revision) uncommitted.delete(job.id);
      // The committed copy is this job as just written: its own serialization read back.
      onCommit(job, parseJson(snapshot) as Job);
    });
    tail = operation;
    return operation;
  };
  for (const file of await readdir(dataDir)) {
    if (!/^[\da-f-]{36}\.json$/.test(file)) continue;
    let stored: unknown;
    try { stored = parseJson(await readFile(join(dataDir, file), "utf8")); }
    catch { continue; } // A damaged record must not hide unrelated recoverable tasks.
    if (!isRecord(stored) || typeof stored.id !== "string" || `${stored.id}.json` !== file || typeof stored.createdAt !== "string") continue;
    if (stored.generations !== undefined && (!Array.isArray(stored.generations) || stored.generations.some((item: unknown) => !item || typeof item !== "object"))) continue;
    // Checked above for what recovery relies on; the rest is this service's own record format.
    const job = stored as Job;
    let interrupted = false;
    if (job.status === "running") {
      Object.assign(job, { status: "failed", stage: "逆向中断", error: "本机服务已重启，请重新逆向" });
      interrupted = true;
    }
    if (job.autoGeneration?.status === "pending") {
      Object.assign(job.autoGeneration, { status: "failed", error: "本机服务已重启，请重新生成图片" });
      interrupted = true;
    }
    for (const generation of job.generations || []) {
      if (generation.resultSavePending && !generation.imageAsset) {
        delete generation.resultSavePending;
        Object.assign(generation, { status: "failed", stage: "图片保存中断", error: "本机服务已重启，未写入磁盘的图片无法恢复。提示词已保留；重新生成将再次请求模型。" });
        interrupted = true;
      }
      if (generation.status !== "running") continue;
      // A submitted gateway task keeps generating, and is billed, without this service: regenerating would pay again.
      Object.assign(generation, { status: "failed", stage: "生图中断", error: generation.gatewayTaskId
        ? `本机服务已重启，网关任务 ${generation.gatewayTaskId} 可能仍在生成并已计费，请到 API 控制台的创作记录查看结果，勿重复提交`
        : "本机服务已重启，请重新生成图片" });
      interrupted = true;
    }
    // Failed recovery writes abort startup; never advertise an uncommitted recovery.
    if (interrupted) await save(job);
    else { jobs.set(job.id, job); onCommit(job, job); }
  }
  return { jobs, save, get canCollect() { return !uncommitted.size; } };
}
