import type { AgentProgress } from "./types.ts";

/**
 * Model sessions one Agent runs at once: its reverses and, for Codex, its built-in generations, manual or batch. Every
 * session is a new conversation on the same account: 8 Codex sessions started together drew HTTP 429 for 3 of them twice,
 * 5 did not.
 */
export const MAX_AGENT_SESSIONS = 4;
/** While another session of the Agent runs, a new one starts at least this long after the previous start. */
export const AGENT_START_SPACING_MS = 2_000;
/**
 * A session the Agent has said nothing about for this long is stalled. Healthy Codex turns went at most 54 s between events;
 * Codex waiting out a 429 says nothing for about 10 minutes.
 */
export const AGENT_SILENCE_MS = 120_000;
const PRIORITIES = ["interactive", "batch"] as const;
export type AgentPriority = (typeof PRIORITIES)[number];
export type WaitReason = "full" | "stalled";
/** A granted place: `heard()` on every sign of life, `release()` once when the session ends. */
export type GateSession = { heard(): void; release(): void };
export type AgentGate = ReturnType<typeof createAgentGate>;
type Entry = { report(reason: WaitReason): void; start(): void };

/**
 * One Agent's gate in front of its model sessions. A session holds one of `limit` places from before its CLI starts until it
 * ends. `interactive` sessions (the user's own reverses and generations) are granted before `batch` ones (batch and
 * mood-board runs); each priority is first in, first out. A running session is never stopped for another.
 *
 * The adapter calls `heard()` once its input is sent and on every event from the Agent. A session not heard from for
 * `silenceMs` is stalled until it is heard again or ends; while any is stalled no new session starts, since a start would land
 * in the same rate-limit window.
 */
export function createAgentGate({ label, limit = MAX_AGENT_SESSIONS, spacingMs = AGENT_START_SPACING_MS, silenceMs = AGENT_SILENCE_MS, now = Date.now }: {
  label: string; limit?: number; spacingMs?: number; silenceMs?: number; now?: () => number;
}) {
  const waiting: Record<AgentPriority, Entry[]> = { interactive: [], batch: [] };
  const stalled = new Set<object>();
  let running = 0, lastStart = -Infinity, timer: NodeJS.Timeout | undefined;
  const pump = () => {
    clearTimeout(timer);
    timer = undefined;
    while (!stalled.size && running < limit) {
      const list = waiting.interactive.length ? waiting.interactive : waiting.batch;
      if (!list.length) break;
      const wait = running ? lastStart + spacingMs - now() : 0;
      if (wait > 0) { timer = setTimeout(pump, wait); break; }
      running++;
      lastStart = now();
      list.shift()?.start();
    }
    // A wait for the spacing alone is too short to report.
    const reason = stalled.size ? "stalled" : running >= limit ? "full" : undefined;
    if (reason) for (const entry of [...waiting.interactive, ...waiting.batch]) entry.report(reason);
  };
  return {
    label,
    /**
     * Wait for a place. `onWait(reason)` is called when the wait has a reason worth showing and whenever it changes:
     * "full" (every place is taken) or "stalled" (a running session went silent). Resolves to the session's
     * `{ heard, release }`; `onStall()` and `onResume()` follow its silence. Rejects with the signal's reason when cancelled
     * while waiting, and the session leaves the queue.
     */
    acquire(priority: string = "interactive", { signal, onWait = () => {}, onStall = () => {}, onResume = () => {} }: {
      signal?: AbortSignal; onWait?: (reason: WaitReason) => void; onStall?: () => void; onResume?: () => void;
    } = {}): Promise<GateSession> {
      const queue = Object.hasOwn(waiting, priority) ? waiting[priority as AgentPriority] : undefined;
      if (!queue) throw new Error(`未知的 Agent 优先级：${priority}`);
      const list = queue;
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        let reported: WaitReason | undefined;
        const entry: Entry = {
          report(reason) { if (reason !== reported) { reported = reason; onWait(reason); } },
          start() {
            signal?.removeEventListener("abort", abort);
            const token = {};
            let released = false, silence: NodeJS.Timeout | undefined;
            resolve({
              heard() {
                if (released) return;
                clearTimeout(silence);
                if (stalled.delete(token)) { onResume(); pump(); }
                silence = setTimeout(() => { stalled.add(token); onStall(); pump(); }, silenceMs);
              },
              /** Frees the place once. */
              release() {
                if (released) return;
                released = true;
                clearTimeout(silence);
                stalled.delete(token);
                running--;
                pump();
              },
            });
          },
        };
        function abort() {
          const index = list.indexOf(entry);
          if (index >= 0) list.splice(index, 1);
          reject(signal?.reason);
        }
        signal?.addEventListener("abort", abort, { once: true });
        list.push(entry);
        pump();
      });
    },
  };
}

/**
 * Runs `action({ session, onProgress })` holding a place in `gate`; without a gate (model probes) it runs at once with no
 * session. Stages: while waiting, `waiting(reason)`; once granted after a reported wait, `connecting`; while the session is
 * stalled, that the Agent has not answered for a long time; when it answers again, its last stage before the silence.
 */
export async function withAgentSession<T>({ gate, priority, signal, onProgress = () => {}, waiting, connecting }: {
  gate?: AgentGate; priority?: string; signal?: AbortSignal; onProgress?: (progress: AgentProgress) => void;
  waiting: (reason: WaitReason) => string; connecting: string;
}, action: (context: { session?: GateSession; onProgress: (progress: AgentProgress) => void }) => Promise<T>): Promise<T> {
  if (!gate) return action({ onProgress });
  let stage: string | undefined, waited = false;
  const report = (update: AgentProgress) => {
    if (update.stage) stage = update.stage;
    onProgress(update);
  };
  const session = await gate.acquire(priority, {
    signal,
    onWait: reason => { waited = true; onProgress({ stage: waiting(reason) }); },
    onStall: () => onProgress({ stage: `${gate.label} 长时间没有响应，可能被限流，正在等它自动重试…` }),
    onResume: () => { if (stage) onProgress({ stage }); },
  });
  try {
    if (waited) report({ stage: connecting });
    return await action({ session, onProgress: report });
  } finally { session.release(); }
}
