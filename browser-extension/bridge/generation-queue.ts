import { asError } from "./errors.ts";

/** Image generation calls the service runs at once, across every project, manual or batch. */
export const MAX_GENERATION_CALLS = 8;
export type GenerationPriority = "interactive" | "batch";
const PRIORITIES: GenerationPriority[] = ["interactive", "batch"];

/**
 * The service's generation queue. Every image call holds one of `limit` slots while it talks to the model; the rest wait.
 * `interactive` images (the user's own generations and the automatic one after their reverse) are granted before `batch`
 * images (batch and mood-board runs); each priority is first in, first out. A running call is never stopped for another.
 */
export function createGenerationQueue(limit = MAX_GENERATION_CALLS) {
  const waiting = Object.fromEntries(PRIORITIES.map(priority => [priority, [] as (() => void)[]])) as Record<GenerationPriority, (() => void)[]>;
  let running = 0;
  const grant = () => {
    while (running < limit) {
      const start = waiting.interactive.shift() ?? waiting.batch.shift();
      if (!start) return;
      running++;
      start();
    }
  };
  const ahead = (priority: GenerationPriority) => priority === "interactive" ? waiting.interactive.length : waiting.interactive.length + waiting.batch.length;
  return {
    get running() { return running; },
    get waiting() { return ahead("batch"); },
    /** Slots an image asked for now at this priority would get without waiting. */
    free(priority: GenerationPriority): number { return Math.max(0, limit - running - ahead(priority)); },
    /**
     * Wait for a slot. Resolves to a release that frees it once; rejects with the signal's reason when cancelled while
     * waiting, and the image leaves the queue.
     */
    acquire(priority: string, signal?: AbortSignal): Promise<() => void> {
      const list = Object.hasOwn(waiting, priority) ? waiting[priority as GenerationPriority] : undefined;
      if (!list) throw new Error(`未知的生图优先级：${priority}`);
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(asError(signal.reason));
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          running--;
          grant();
        };
        const abort = () => {
          const index = list.indexOf(start);
          if (index >= 0) list.splice(index, 1);
          reject(asError(signal?.reason));
        };
        function start() {
          signal?.removeEventListener("abort", abort);
          resolve(release);
        }
        signal?.addEventListener("abort", abort, { once: true });
        list.push(start);
        grant();
      });
    },
  };
}
