import { spawn } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MAX_OUTPUT = 128 * 1024 * 1024;
const STDERR_TAIL = 16_384;
const KILL_AFTER = 1500;
const MAX_RESULT = 1024 * 1024;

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
 * - Arguments longer than the system lets a program start with (E2BIG) fail as a task that is too long, not as a broken CLI.
 * - Resolves `{ code, stdout, stderr }` with the exit code (null when a signal ended it); what the code means is the caller's to decide.
 */
export async function runAgentProcess({ command, args, cwd, env, input, endInput = true, signal, timeoutMs, maxOutput = MAX_OUTPUT, onEvent, onStderr, label, missing }) {
  signal?.throwIfAborted();
  return new Promise((resolvePromise, reject) => {
    let child;
    // Node throws E2BIG at once instead of emitting "error".
    try { child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] }); }
    catch (error) { return reject(error.code === "E2BIG" ? new Error(`任务说明与技能资料过长，${label} 无法在一次调用中接收。`) : error); }
    let failure, buffer = "", stdout = "", stderr = "", bytes = 0, killTimer;
    const stop = error => {
      failure ||= error;
      child.kill("SIGTERM");
      killTimer ||= setTimeout(() => child.kill("SIGKILL"), KILL_AFTER);
    };
    const abort = () => stop(new Error(`${label} 任务已取消。`));
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => stop(new Error(`${label} 响应超时，请重试。`)), timeoutMs);
    // Returns the error that should stop the CLI, if any.
    const deliver = text => {
      if (!text.trim()) return;
      let event;
      try { event = JSON.parse(text); } catch { return cliFailure(`${label} 输出格式无法识别，请更新 CLI 后重试。`); }
      try { onEvent(event, child); } catch (error) { return error; }
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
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
    child.stderr.on("data", chunk => {
      stderr = (stderr + chunk).slice(-STDERR_TAIL);
      if (onStderr && !failure) { try { onStderr(stderr, child); } catch (error) { stop(error); } }
    });
    child.stdin.on("error", error => { if (error.code !== "EPIPE") stop(error); });
    child.on("error", error => { failure ||= error.code === "ENOENT" ? cliFailure(missing()) : cliFailure(`${label} CLI 无法启动，请检查安装与执行权限。`); });
    child.on("close", code => {
      clearTimeout(timer); clearTimeout(killTimer);
      signal?.removeEventListener("abort", abort);
      if (!failure && onEvent) failure = deliver(buffer);
      if (failure) reject(failure);
      else resolvePromise({ code, stdout, stderr: stderr.trim() });
    });
    if (endInput) child.stdin.end(input); else child.stdin.write(input);
  });
}

/** A failure fixed in the Agent's CLI management: a message, or an error to mark. */
export const cliFailure = failure => Object.assign(typeof failure === "string" ? new Error(failure) : failure, { recovery: "cli" });

/** Runs `action(dir)` in a fresh empty folder outside any project, so an Agent finds no project instructions, skills or settings; removed once it settles. */
export async function withPrivateFolder(prefix, action) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  try { return await action(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

/** The final text an Agent returned: refused when empty or over 1 MB. */
export function finalText(text, label) {
  if (!text || Buffer.byteLength(text) > MAX_RESULT) throw new Error(`${label} 未返回有效文本，或结果超过大小限制。`);
  return text;
}
