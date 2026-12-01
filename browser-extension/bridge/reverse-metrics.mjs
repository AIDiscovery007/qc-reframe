import { appendFile, rename, stat } from "node:fs/promises";

/**
 * Reverse timing record: one JSON line per finished reverse in `logs/reverse-metrics.jsonl`.
 * It holds timings, counts, token usage and image sizes only: never prompt text, instructions, paths or image bytes.
 * Times are milliseconds from acceptance (launchJob). Adapters report what their CLI exposes; missing fields stay absent.
 *   marks  first time each named point was reached: started (execute began), process (CLI spawned), thread, turn,
 *          firstOutput (first final-answer text), turnEnd
 *   tools  [{ name, start, end, ok?, regions?, whole?, sample?, path? }] one entry per tool call
 *   calls  [{ at, input, cached, output, reasoning }] one entry per model call the CLI reported, in order
 *   usage  the CLI's last cumulative token total
 */
export const NO_METRICS = Object.freeze({ mark() {}, tool: () => () => {}, call() {}, usage() {}, set() {} });

export function createReverseMetrics(base = {}, { now = () => performance.now() } = {}) {
  const t0 = now(), at = () => Math.round(now() - t0);
  const fields = { ...base }, marks = {}, tools = [], calls = [];
  let usage;
  return {
    mark(name) { marks[name] ??= at(); },
    tool(name, detail = {}) {
      const entry = { name, start: at(), ...detail };
      tools.push(entry);
      return (ok = true) => { entry.end ??= at(); if (!ok) entry.ok = false; };
    },
    call(tokens = {}) { calls.push({ at: at(), ...tokens }); },
    usage(total) { usage = total; },
    set(values) { Object.assign(fields, values); },
    record(status) {
      return { ...fields, status, at: new Date().toISOString(), totalMs: at(), marks, tools, calls, ...(usage ? { usage } : {}) };
    },
  };
}

/** Tool-call detail without image bytes or user text: which image, how many regions, whether it sampled. */
export function toolDetail(name, args) {
  if (!args || typeof args !== "object") return {};
  if (name === "alchemy_read_reference") return typeof args.path === "string" ? { path: args.path.slice(0, 80) } : {};
  const regions = Array.isArray(args.regions) ? args.regions.length : args.bbox ? 1 : 0;
  return { ...(Number.isInteger(args.image) ? { image: args.image } : {}), regions, ...(regions ? {} : { whole: true }),
    ...(args.sample || args.regions?.some?.(region => region?.sample) ? { sample: true } : {}) };
}

/** Wraps a dynamic tool so every call is timed, whichever path (direct or code-mode exec) the CLI used to reach it. */
export function timedTool(tool, metrics) {
  if (metrics === NO_METRICS) return tool;
  return { ...tool, async call(args, context) {
    const done = metrics.tool(tool.spec.name, toolDetail(tool.spec.name, args));
    try { const result = await tool.call(args, context); done(true); return result; }
    catch (error) { done(false); throw error; }
  } };
}

/** Appends one record; the file rolls over to `.1` past `maxBytes` so it never grows without bound. */
export async function appendReverseMetrics(file, record, { maxBytes = 5_000_000 } = {}) {
  const size = await stat(file).then(info => info.size, () => 0);
  if (size > maxBytes) await rename(file, `${file}.1`);
  await appendFile(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
}
