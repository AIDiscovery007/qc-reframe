import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { promisify } from "node:util";

/** Runs a tool and rejects when it fails; the CLI managers' `run` has this shape, so their tests see every call. */
export type RunTool = (file: string, args: string[], options?: { signal?: AbortSignal }) => Promise<unknown>;

export const XATTR = "/usr/bin/xattr";
export const QUARANTINE = "com.apple.quarantine";
const execTool = promisify(execFile);
const runTool: RunTool = (file, args, options) => execTool(file, args, { signal: options?.signal });
const within = (path: string, parent: string) => path === parent || path.startsWith(parent + sep);
const reason = (error: unknown) => {
  const stderr = error && typeof error === "object" && "stderr" in error ? String(error.stderr).trim() : "";
  return stderr || (error instanceof Error ? error.message : String(error));
};

/**
 * macOS tags every file written by a process Chrome started with `com.apple.quarantine`: the native launcher, the service it
 * starts, and everything that service runs (the installer of an in-app upgrade, npm installing an Agent CLI) all write tagged
 * files. Gatekeeper then refuses to load native code that lacks a notarized Developer ID signature from them (sharp's `.node`
 * shows "Not Opened"), so the new service or CLI cannot start. What Reframe installed at the user's request would carry no
 * tag had the user run the same command in a terminal, so Reframe clears it from exactly those files, without following
 * links. A failure is reported, never ignored: the files would stay blocked.
 */
export async function clearQuarantine(paths: string[], { platform = process.platform, run = runTool, signal }: { platform?: NodeJS.Platform; run?: RunTool; signal?: AbortSignal } = {}) {
  if (platform !== "darwin" || !paths.length) return;
  // Recursive removal succeeds where the tag is absent; only a file it cannot change fails it.
  try { await run(XATTR, ["-s", "-d", "-r", QUARANTINE, ...paths], { signal }); }
  catch (error) {
    signal?.throwIfAborted();
    throw new Error(`无法解除 macOS 隔离标记（${paths.join("、")}）：${reason(error)}。macOS 会拦截其中的原生程序；请在终端对这些路径运行 xattr -s -d -r ${QUARANTINE} 后重试。`, { cause: error });
  }
}

/** A release installation's own program files: everything in it except the data folder, which keeps whatever tags its files carry. */
export async function clearInstallationQuarantine({ root, dataDir, ...options }: { root: string; dataDir: string; platform?: NodeJS.Platform; run?: RunTool }) {
  if ((options.platform ?? process.platform) !== "darwin") return;
  const data = resolve(dataDir);
  await clearQuarantine((await readdir(root)).sort().map(name => join(root, name)).filter(path => !within(data, path)), options);
}
