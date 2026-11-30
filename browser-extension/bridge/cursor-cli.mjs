import { homedir } from "node:os";
import { join } from "node:path";
import { createCliManager, resolveExecutable, runCliCommand, quote } from "./cli.mjs";

// Cursor CLI builds are named `<yyyy.mm.dd>-<commit>`; `newerVersion` compares the date part.
const parseVersion = text => String(text ?? "").trim().match(/^(\d{4}\.\d{1,2}\.\d{1,2}-[0-9a-f]{7,40})$/)?.[1] || null;
const unmanaged = "此安装来源无法安全自动升级，请通过原安装方式更新。";

/** `CURSOR_BIN`, then `cursor-agent` on PATH, then the official installer's launcher. */
export async function resolveCursorExecutable(env = process.env) {
  if (env.CURSOR_BIN) return resolveExecutable(env.CURSOR_BIN, env);
  return await resolveExecutable("cursor-agent", env) || await resolveExecutable(join(env.HOME || homedir(), ".local/bin/cursor-agent"), env);
}

/**
 * Only the official installer's launcher (`~/.local/bin/cursor-agent` → `cursor-agent/versions/<build>/cursor-agent`)
 * is upgraded in place, with the fixed `cursor-agent update`; any other install shows its own update path instead.
 */
export async function inspectCursor({ env = process.env, run = runCliCommand } = {}) {
  const located = await resolveCursorExecutable(env);
  if (!located) return { installed: false, version: null, executable: null, source: "missing",
    reason: env.CURSOR_BIN ? "CURSOR_BIN 指定的 Cursor CLI 不存在，请修正配置后重试。" : "未找到本机 Cursor CLI，请按官方说明安装后重新检测。" };
  const { executable, resolved } = located;
  const info = { installed: true, version: null, executable, source: "custom", reason: unmanaged };
  try { info.version = parseVersion(await run(executable, ["--version"], { env })); } catch {}
  if (!info.version) info.reason = "Cursor CLI 无法运行或版本无法识别，请通过原安装方式检查。";
  const installed = resolved.match(/[\\/]cursor-agent[\\/]versions[\\/]([^\\/]+)[\\/]cursor-agent$/);
  if (!installed || process.platform === "win32" || !info.version || installed[1] !== info.version) return info;
  const detected = { ...info, source: "standalone", reason: "当前使用官方安装器版本，请在终端运行 cursor-agent update 更新。" };
  if (executable === resolved) return { ...detected, reason: "当前固定到某个版本文件，请将 CURSOR_BIN 改为安装器创建的 cursor-agent 入口后更新。" };
  try {
    if (/Usage:\s+(?:cursor-)?agent update\b/.test(await run(executable, ["update", "--help"], { env })))
      return { ...detected, reason: undefined, manager: executable, managerEnv: env };
  } catch {}
  return detected;
}

/**
 * The newest build on the installed CLI's own release channel, as `cursor-agent about` reports it and `cursor-agent update`
 * installs it. It needs the user's login; output is parsed only for the version and never forwarded.
 */
export async function latestCursorRelease(_source, { env = process.env, run = runCliCommand } = {}) {
  const located = await resolveCursorExecutable(env);
  if (!located) throw new Error("未找到本机 Cursor CLI。");
  let about;
  try { about = JSON.parse(await run(located.executable, ["about", "--format", "json"], { env, timeout: 30_000 })); } catch {}
  if (!["up_to_date", "update_available"].includes(about?.latestStatus)) throw new Error("无法确认 Cursor 的最新版本，请登录 Cursor CLI 后重试。");
  const version = parseVersion(about.latestVersion);
  if (!version) throw new Error("版本服务返回了无法识别的版本号。");
  return version;
}

export const cursorProduct = {
  name: "Cursor",
  url: "https://cursor.com/docs/cli/installation",
  command: installation => installation?.manager ? `${quote(installation.executable)} update` : null,
  loginCommand: executable => `${quote(executable)} login`,
  comparisonReference: source => source === "custom" ? "cursor-channel" : undefined,
  message: installation => installation?.reason || "使用当前安装来源升级后，重新检查并验证模型。",
  upgrade: (run, target, options) => run(target.executable, ["update"], options),
};

export function createCursorCliManager(options = {}) {
  return createCliManager({ inspect: inspectCursor, latest: source => latestCursorRelease(source), product: cursorProduct, ...options });
}
