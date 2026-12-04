import { errorMessage } from "./errors.ts";

// Startup calls collect after recovery; HTTP mutations already hold the mutation
// lock. Only idle cleanup acquires it here. Strict callers retain their failures.
type Collection = {
  images: { collect(extra: Iterable<string>): Promise<unknown> };
  thumbnails: { collect(): Promise<unknown> };
  runtime: { count: number };
  records: { canCollect: boolean };
  batches: { assets: Iterable<string> };
  boards: { assets: Iterable<string> };
  generationOutputs: { assets: Iterable<string>; prune(jobs: unknown): Promise<unknown> };
  jobs: unknown;
  acquireMutation(): Promise<() => void>;
};

export type ImageCollection = ReturnType<typeof createImageCollection>;

export function createImageCollection({ images, thumbnails, runtime, records, batches, boards, generationOutputs, jobs, acquireMutation }: Collection) {
  let pending = false;
  const collect = async () => {
    pending = true;
    if (runtime.count || !records.canCollect) return;
    // The image store scans durable project/task references and protects damaged
    // records. These additional roots cover accepted work, mood board subjects and uncommitted output.
    await images.collect([...batches.assets, ...boards.assets, ...generationOutputs.assets]);
    await thumbnails.collect();
    pending = false;
  };
  return {
    collect,
    async afterInputCommit() {
      try { await collect(); }
      catch (error) { console.error("回收图片失败:", errorMessage(error)); }
    },
    async onIdle() {
      await generationOutputs.prune(jobs);
      if (!pending) return;
      const release = await acquireMutation();
      try { await collect(); }
      catch (error) { console.error("回收图片失败:", errorMessage(error)); }
      finally { release(); }
    },
  };
}
