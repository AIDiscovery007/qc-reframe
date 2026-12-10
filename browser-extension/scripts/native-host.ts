import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { endianness, homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { connectionOrigins } from "../bridge/connection.ts";
import { channels, type Channel } from "../lib/channel.ts";
import { errorCode, errorMessage } from "../bridge/errors.ts";
import { launcherKeys } from "./service-control.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";

/**
 * The shell's PATH without what `npm run` prepends (every `node_modules/.bin` and its node-gyp-bin), once each. Setup runs under
 * npm, and an in-app upgrade runs it again from a service whose PATH a previous setup recorded, so the prefix would pile up.
 */
const shellPath = (path: string) => [...new Set(path.split(delimiter).filter(dir => dir && !/[\\/]node_modules[\\/]\.bin$|[\\/]node-gyp-bin$/.test(dir)))].join(delimiter);
const quote = (value: string) => `'${value.replaceAll("'", "'\"'\"'")}'`;

async function existingFile(path: string): Promise<string | undefined> {
  try {
    if (!(await lstat(path)).isFile()) throw new Error(`启动器路径冲突，保留原文件：${path}`);
    return await readFile(path, "utf8");
  } catch (error) { if (errorCode(error) !== "ENOENT") throw error; }
}

async function writeRegistration(path: string, content: string, previous: string | undefined, mode: number) {
  if (content === previous) return;
  if (previous === undefined) return writeFile(path, content, { mode, flag: "wx" });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { mode, flag: "wx" });
    await rename(temporary, path);
  } catch (error) {
    // An exclusive-create collision is not our file to remove.
    if (errorCode(error) !== "EEXIST") await unlink(temporary).catch(cleanupError => {
      if (errorCode(cleanupError) !== "ENOENT") throw new AggregateError([error, cleanupError], "Native launcher update and temporary-file cleanup failed");
    });
    throw error;
  }
}

// Per-browser Native Messaging folders under the macOS application-support root.
export type LauncherBrowser = "chrome" | "codex";
export const launcherBrowsers: Record<LauncherBrowser, { label: string; profile: string }> = { chrome: { label: "Chrome", profile: "Google/Chrome" }, codex: { label: "Codex", profile: "OpenAI/Codex" } };
// ALCHEMY_APP_SUPPORT_DIR stands in for ~/Library/Application Support, only for isolated tests.
const supportRoot = () => resolve(process.env.ALCHEMY_APP_SUPPORT_DIR || join(homedir(), "Library/Application Support"));
const supported = () => process.platform !== "win32" && (!!process.env.ALCHEMY_APP_SUPPORT_DIR || process.platform === "darwin");
// Each channel registers under its own host name, so the release and dev launchers never replace each other.
const isLauncherBrowser = (value: unknown): value is LauncherBrowser => typeof value === "string" && Object.hasOwn(launcherBrowsers, value);
const registrationPath = (browser: LauncherBrowser, { hostName }: Channel) => join(supportRoot(), launcherBrowsers[browser].profile, "NativeMessagingHosts", `${hostName}.json`);

// A QC-Reframe registration whose launcher file is gone belongs to a deleted or moved installation
// and can start nothing, so registering this installation may replace it.
type Registration = { name?: unknown; type?: unknown; path?: unknown };
async function abandonedRegistration(manifest: Registration | undefined, { hostName }: Channel) {
  if (manifest?.name !== hostName || manifest.type !== "stdio" || typeof manifest.path !== "string" || !isAbsolute(manifest.path)) return false;
  try { await lstat(manifest.path); return false; }
  catch (error) { if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return true; throw error; }
}

async function ownedRegistration(path: string, executable: string, { hostName }: Channel) {
  const text = await existingFile(path);
  if (text === undefined) return false;
  try { const manifest = parseJson(text); return isRecord(manifest) && manifest.name === hostName && manifest.type === "stdio" && manifest.path === executable; }
  catch { return false; }
}

export type LauncherOptions = { root: string; dataDir: string; port: number; env: NodeJS.ProcessEnv; channel?: Channel };
export async function registerLauncher({ root, dataDir, port, env, uninstall, browser, channel = channels.release }: LauncherOptions & { uninstall: boolean; browser: unknown }) {
  if (!isLauncherBrowser(browser) || !supported())
    throw new Error(`此平台或浏览器尚不支持按需启动器；请手动运行 ${channel.commands.start}。目前支持 macOS 的 Chrome 与 Codex。`);
  const { hostName } = channel;
  const manifestPath = registrationPath(browser, channel);
  const directory = dirname(manifestPath);
  const executable = join(dataDir, "runtime", channel.launcherFile);
  const owner = `# QC-Reframe installation: ${JSON.stringify(root)}\n`;
  const current = await existingFile(manifestPath);
  const launcher = await existingFile(executable);
  if (current !== undefined) {
    let manifest: Registration | undefined;
    try { const parsed = parseJson(current); if (isRecord(parsed)) manifest = parsed; } catch { /* Invalid registrations belong to someone else. */ }
    const owned = manifest?.name === hostName && manifest.type === "stdio" && manifest.path === executable && launcher?.startsWith(`#!/bin/sh\n${owner}`);
    // Uninstall removes only this installation's own registration; an abandoned foreign one stays.
    if (!owned && (uninstall || !await abandonedRegistration(manifest, channel)))
      throw new Error("本机启动器注册属于另一份安装或存在冲突，未覆盖或删除。请从原安装目录撤销。");
  }
  if (launcher !== undefined && !launcher.startsWith(`#!/bin/sh\n${owner}`))
    throw new Error("本机启动器文件属于其他安装，未覆盖或删除。");
  if (uninstall) {
    if (current !== undefined) await unlink(manifestPath);
    // The executable is shared; keep it while another browser's registration still points to it.
    const others = await Promise.all(Object.keys(launcherBrowsers).filter(isLauncherBrowser).filter(other => other !== browser).map(other => ownedRegistration(registrationPath(other, channel), executable, channel)));
    if (launcher !== undefined && !others.includes(true)) await unlink(executable);
    return;
  }
  const manifest = parseJson(await readFile(join(root, channel.outputDir, "manifest.json"), "utf8"));
  const packageJson = parseJson(await readFile(join(root, "package.json"), "utf8"));
  if (!isRecord(manifest) || manifest.version !== (isRecord(packageJson) ? packageJson.version : undefined)) throw new Error(`扩展构建与当前版本不同，请先运行 ${channel.commands.setup}。`);
  const origins = [...connectionOrigins(env.ALCHEMY_EXTENSION_ID, channel)].map(origin => `${origin}/`);
  const kept = Object.fromEntries(launcherKeys.filter(key => typeof env[key] === "string").map(key => [key, env[key]]));
  if (typeof env.PATH === "string") kept.PATH = shellPath(env.PATH);
  const fixed = { ...kept, ALCHEMY_DATA_DIR: dataDir, ALCHEMY_PORT: String(port),
    // Only the dev launcher names its channel; the release launcher keeps its earlier form.
    ...(channel.name === "release" ? {} : { ALCHEMY_CHANNEL: channel.name }) };
  const command = ["/usr/bin/env", "-i", ...Object.entries(fixed).map(([key, value]) => `${key}=${value}`), process.execPath, join(root, "scripts/manage.ts"), "native-host", JSON.stringify(origins)];
  const script = `#!/bin/sh\n${owner}exec ${command.map(quote).join(" ")} "$@"\n`;
  const registration = JSON.stringify({ name: hostName, description: `Start this ${channel.shortName} installation on demand`, path: executable, type: "stdio", allowed_origins: origins }, null, 2) + "\n";
  await mkdir(join(dataDir, "runtime"), { recursive: true, mode: 0o700 });
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // Exclusive creation prevents a conflicting installation from being overwritten.
  // Owned updates replace each file atomically after both ownership checks above.
  await writeRegistration(executable, script, launcher, 0o700);
  await writeRegistration(manifestPath, registration, current, 0o600);
}

function readRequest(signal: AbortSignal) {
  return new Promise<{ action: "ensure-start" }>((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const finish = (error: unknown, value?: { action: "ensure-start" }) => {
      process.stdin.off("data", data);
      process.stdin.off("end", end);
      process.stdin.off("error", fail);
      process.stdin.pause();
      signal.removeEventListener("abort", abort);
      if (error || !value) reject(error instanceof Error ? error : new Error(errorMessage(error))); else resolve(value);
    };
    const fail = (error: unknown) => finish(error);
    const end = () => fail(new Error("启动器请求不完整，未启动服务。"));
    const abort = () => fail(signal.reason);
    const data = (chunk: Buffer) => {
      if (buffer.length + chunk.length > 1028) return fail(new Error("启动器请求过大，未启动服务。"));
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 4) return;
      const size = buffer[endianness() === "LE" ? "readUInt32LE" : "readUInt32BE"](0);
      if (!size || size > 1024 || buffer.length > size + 4) return fail(new Error("启动器帧长度无效，未启动服务。"));
      if (buffer.length < size + 4) return;
      try {
        const value = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(4)));
        if (!isRecord(value) || Object.keys(value).length !== 1 || value.action !== "ensure-start")
          throw new Error("启动器只接受 ensure-start 请求，未启动服务。");
        finish(undefined, { action: value.action });
      } catch (error) { fail(new Error(`启动器请求无效：${error instanceof SyntaxError || error instanceof TypeError ? "需要有效 UTF-8 JSON。" : errorMessage(error)}`)); }
    };
    process.stdin.on("data", data);
    process.stdin.once("end", end);
    process.stdin.once("error", fail);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

export async function serveNative(start: (signal: AbortSignal) => Promise<unknown>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("本机启动器超时，请检查启动锁或手动运行 npm start。")), 9000);
  let response: { ok: true } | { ok: false; error: string };
  try {
    const origins: unknown = JSON.parse(process.argv[3] ?? "");
    if (!Array.isArray(origins) || origins.some(origin => typeof origin !== "string" || !/^chrome-extension:\/\/[a-p]{32}\/$/.test(origin))
      || process.argv.length !== 5 || !origins.includes(process.argv[4])) throw new Error("本机启动器拒绝未批准的扩展来源。");
    await readRequest(controller.signal);
    controller.signal.throwIfAborted();
    await start(controller.signal);
    response = { ok: true };
  } catch (error) { response = { ok: false, error: errorMessage(controller.signal.aborted ? controller.signal.reason : error) }; }
  finally { clearTimeout(timer); }
  const body = Buffer.from(JSON.stringify(response));
  const header = Buffer.alloc(4);
  header[endianness() === "LE" ? "writeUInt32LE" : "writeUInt32BE"](body.length);
  await new Promise(resolve => process.stdout.write(Buffer.concat([header, body]), resolve));
  process.stdin.destroy();
}

/** Setup's default: register every supported browser that has a profile here; report, never fail setup. */
export async function registerInstalledLaunchers(options: LauncherOptions) {
  if (!supported()) return [];
  const results: ({ browser: LauncherBrowser; label: string; ok: true } | { browser: LauncherBrowser; label: string; ok: false; error: string })[] = [];
  // Object.entries widens the keys to string; they are launcherBrowsers' own keys.
  for (const [browser, { label, profile }] of Object.entries(launcherBrowsers) as [LauncherBrowser, { label: string; profile: string }][]) {
    try { if (!(await stat(join(supportRoot(), profile))).isDirectory()) continue; }
    catch (error) { if (errorCode(error) === "ENOENT") continue; throw error; }
    try { await registerLauncher({ ...options, browser, uninstall: false }); results.push({ browser, label, ok: true }); }
    catch (error) { results.push({ browser, label, ok: false, error: errorMessage(error) }); }
  }
  return results;
}
