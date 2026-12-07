import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { errorCode } from './errors.ts';
import type { Batch, BatchItem } from './types.ts';
import { isRecord, parseJson } from '../lib/unknown-value.ts';

export type BatchStore = Awaited<ReturnType<typeof createBatchStore>>;

export const batchActive = (item: Pick<BatchItem, 'status'>): boolean => item.status === 'queued' || item.status === 'running';

// The fields every reader relies on; the rest is this service's own record format.
const isBatch = (value: unknown): value is Batch => isRecord(value) && typeof value.id === 'string' && typeof value.requestId === 'string'
  && typeof value.requestHash === 'string' && /^[a-f0-9]{64}$/.test(value.requestHash) && Array.isArray(value.items);

async function readBatches(path: string): Promise<Batch[]> {
  let batches: unknown = [];
  try { batches = parseJson(await readFile(path, 'utf8')); }
  catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  if (!Array.isArray(batches) || !batches.every(isBatch)) throw new Error('批量任务记录损坏，请保留数据并检查');
  return batches;
}

async function writeBatches(path: string, batches: Batch[]) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, JSON.stringify(batches), { mode: 0o600 }); await rename(temporary, path); }
  finally { await rm(temporary, { force: true }).catch(() => {}); }
}

// Part of the existing project-deletion journal, before deleting any project files.
export async function removeBatchProjects(path: string, ids: Iterable<string>): Promise<void> {
  const deleted = new Set(ids), batches = await readBatches(path);
  if (!batches.some(batch => batch.items.some(item => deleted.has(item.projectId)))) return;
  await writeBatches(path, batches.map(batch => ({ ...batch, items: batch.items.filter(item => !deleted.has(item.projectId)) })));
}

// Call mutations under the bridge mutation lock. Publish only durable snapshots.
export async function createBatchStore(path: string, onChange: (projectIds: string[]) => void) {
  let batches = await readBatches(path);
  const write = async (next: Batch[], ids: string[]) => {
    await writeBatches(path, next);
    batches = next; onChange(ids);
  };
  const recovered = structuredClone(batches);
  let interrupted = false;
  for (const batch of recovered) for (const item of batch.items) if (batchActive(item)) {
    Object.assign(item, { status: 'failed', stage: '批量任务中断', error: '本机服务已重启，请重新发起任务' });
    interrupted = true;
  }
  if (interrupted) await write(recovered, recovered.flatMap(batch => batch.items.map(item => item.projectId)));
  return {
    get all() { return batches; },
    get active() { return batches.flatMap(batch => batch.items).filter(batchActive); },
    // Accepted work keeps its reference and, for a mood board run, the subject it froze (each item's own in a run of many subjects).
    get assets() {
      return batches.filter(batch => batch.items.some(batchActive))
        .flatMap(batch => [batch.subject?.asset, ...batch.items.filter(batchActive).flatMap(item => [item.snapshot?.imageAsset, item.subject?.asset])])
        .filter((asset): asset is string => Boolean(asset));
    },
    hasProject(id: string): boolean { return batches.flatMap(batch => batch.items).filter(batchActive).some(item => item.projectId === id); },
    async put(batch: Batch) { await write([...batches.filter(item => item.id !== batch.id), structuredClone(batch)], batch.items.map(item => item.projectId)); },
    async reload() {
      const ids = batches.flatMap(batch => batch.items.map(item => item.projectId));
      batches = await readBatches(path);
      onChange(ids);
    },
  };
}
