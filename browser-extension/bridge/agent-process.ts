import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord, parseJson } from "../lib/unknown-value.ts";
import { asError } from "./errors.ts";

const MAX_OUTPUT = 128 * 1024 * 1024;
const STDERR_TAIL = 16_384;
const KILL_AFTER = 1500;
const MAX_RESULT = 1024 * 1024;

/** A failure fixed in the Agent's CLI management (`recovery: "cli"`). */
export type CliFailure = Error & { recovery: "cli" };
export type AgentChild = ChildProcessWithoutNullStreams;
/** A parsed stdout line; each adapter reads the fields of its own CLI's event stream. */
// Event shapes belong to each CLI and its version, so they stay untyped here; adapters check what they use.
export type AgentEvent = Record<string, unknown>;

/**
 * One run of a local Agent CLI (Pi, Claude Code) from start until its process has exited, so callers may remove private files
 * or release task occupancy as soon as it settles. Cancellation, timeout, an output limit, an unreadable line, or an event or
 * error-output callback that throws all stop the CLI: SIGTERM, then SIGKILL after 1.5 s; the first failure is the one reported.
 *
 * - `onEvent(event, child)` receives each non-empty stdout line as parsed JSON, including a last line without a newline;
 *   without `onEvent` stdout is returned as text.
 * - `onStderr(tail, child)` sees the newest 16 KB of error output whenever more arrives.
 * - `input` is written to stdin, which is then closed unless `endInput` is false; a CLI that exits before reading it is not a failure.
 * - `label` names the Agent in errors; `missing()` builds the error for a CLI that does not exist.
 * - A CLI that is missing, cannot start or prints unreadable output fails with `recovery: "cli"`, leading to its CLI management.
 * - Resolves `{ code, stdout, stderr }` with the exit code (null when a signal ended it); what the code means is the caller's to decide.
 */
export async function runAgentProcess({ command, args, cwd, env, input, endInput = true, signal, timeoutMs, maxOutput = MAX_OUTPUT, onEvent, onStderr, label, missing }: {
  command: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv; input: string; endInput?: boolean; signal?: AbortSignal; timeoutMs: number;
  maxOutput?: number; onEvent?: (event: AgentEvent, child: AgentChild) => void; onStderr?: (tail: string, child: AgentChild) => void;
  label: string; missing: () => Error;
}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  signal?.throwIfAborted();
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let failure: unknown, buffer = "", stdout = "", stderr = "", bytes = 0, killTimer: NodeJS.Timeout | undefined;
    const stop = (error: unknown) => {
      failure ||= error;
      child.kill("SIGTERM");
      killTimer ||= setTimeout(() => child.kill("SIGKILL"), KILL_AFTER);
    };
    const abort = () => stop(new Error(`${label} 任务已取消。`));
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => stop(new Error(`${label} 响应超时，请重试。`)), timeoutMs);
    // Returns the error that should stop the CLI, if any.
    const deliver = (text: string): unknown => {
      if (!text.trim()) return undefined;
      let event: unknown;
      try { event = parseJson(text); } catch { return cliFailure(`${label} 输出格式无法识别，请更新 CLI 后重试。`); }
      if (!isRecord(event)) return cliFailure(`${label} 输出格式无法识别，请更新 CLI 后重试。`);
      try { onEvent?.(event, child); } catch (error) { return error; }
      return undefined;
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (failure) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxOutput) return stop(new Error(`${label} 输出超过限制。`));
      if (!onEvent) { stdout += chunk; return; }
      buffer += chunk;
      let newline;
      while (!failure && (newline = buffer.indexOf("\n")) >= 0) {
        const error = deliver(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (error) stop(error);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL);
      if (onStderr && !failure) { try { onStderr(stderr, child); } catch (error) { stop(error); } }
    });
    child.stdin.on("error", (error: NodeJS.ErrnoException) => { if (error.code !== "EPIPE") stop(error); });
    child.on("error", (error: NodeJS.ErrnoException) => { failure ||= error.code === "ENOENT" ? cliFailure(missing()) : cliFailure(`${label} CLI 无法启动，请检查安装与执行权限。`); });
    child.on("close", code => {
      clearTimeout(timer); clearTimeout(killTimer);
      signal?.removeEventListener("abort", abort);
      if (!failure && onEvent) failure = deliver(buffer);
      if (failure) reject(asError(failure));
      else resolvePromise({ code, stdout, stderr: stderr.trim() });
    });
    if (endInput) child.stdin.end(input); else child.stdin.write(input);
  });
}

/** A failure fixed in the Agent's CLI management: a message, or an error to mark. */
export const cliFailure = (failure: string | Error): CliFailure => Object.assign(typeof failure === "string" ? new Error(failure) : failure, { recovery: "cli" as const });

/** Runs `action(dir)` in a fresh empty folder outside any project, so an Agent finds no project instructions, skills or settings; removed once it settles. */
export async function withPrivateFolder<T>(prefix: string, action: (dir: string) => Promise<T>): Promise<T> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  try { return await action(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

/** The final text an Agent returned: refused when empty or over 1 MB. */
export function finalText(text: unknown, label: string): string {
  if (typeof text !== "string" || !text || Buffer.byteLength(text) > MAX_RESULT) throw new Error(`${label} 未返回有效文本，或结果超过大小限制。`);
  return text;
}
