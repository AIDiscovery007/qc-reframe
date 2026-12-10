// Local lifecycle commands. No model calls, browser-profile edits, or global config writes;
// setup only registers this installation's launcher in browsers' NativeMessagingHosts folders.
import { access, mkdir, open, readFile, rmdir, writeFile, rename } from "node:fs/promises";
import { constants } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { storagePaths, ensureStorage, migrateStorage, moveLegacyFile, readStoredConfig, rotateServiceLog } from "../bridge/storage.ts";
import { connectionOrigins } from "../bridge/connection.ts";
import { channels, serviceChannel } from "../lib/channel.ts";
import { createServiceControl, runtimeKeys } from "./service-control.ts";
import { clearInstallationQuarantine } from "../bridge/quarantine.ts";
import { registerInstalledLaunchers, registerLauncher, serveNative } from "./native-host.ts";
import { errorCode, errorMessage } from "../bridge/errors.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";

type Env = NodeJS.ProcessEnv;

// `npm run dev:*` passes --dev; the dev launcher passes ALCHEMY_CHANNEL=dev. Either way the rest of argv keeps its positions.
if (process.argv[2] === "--dev") { process.argv.splice(2, 1); process.env.ALCHEMY_CHANNEL = "dev"; }
const channel = serviceChannel(process.env.ALCHEMY_CHANNEL);
const { commands } = channel;

// Preserve the installer's path spelling: the launcher records it as its owner,
// including macOS /var versus /private/var aliases.
const root = resolve(dirname(process.argv[1] ?? ""), "..");
const dataDir = resolve(process.env.ALCHEMY_DATA_DIR || join(root, ".local"));
const paths = storagePaths(dataDir);
const configFile = paths.settings;
const port = Number(process.env.ALCHEMY_PORT || channel.port);
const packageJson = parseJson(await readFile(join(root, "package.json"), "utf8"));
if (!isRecord(packageJson) || typeof packageJson.version !== "string") throw new Error("package.json 缺少版本号，请重新获取完整仓库。");
const version = packageJson.version;
const { url, token, probe, assertDataDirFree, runningService, stop: stopService } = createServiceControl({ dataDir, port, channel, version });
const sleep = (ms: number, signal?: AbortSignal) => delay(ms, undefined, { signal });
// Must stay below bridge/restart.ts's wait for a rebuilding manager.
const BUILD_TIMEOUT = 90_000;
const readable = async (path: string) => { try { await access(path); return true; } catch { return false; } };
const cliCommand = (path: string) => process.platform === "win32" ? `& '${path.replaceAll("'", "''")}'` : `'${path.replaceAll("'", "'\"'\"'")}'`;

async function environment() {
  let saved: Record<string, unknown> = {};
  const stored = await readStoredConfig(dataDir, "runtime.json");
  if (stored !== undefined) {
    const parsed = parseJson(stored);
    if (!isRecord(parsed)) throw new Error(`${configFile} 格式无效，请修正或删除后重试。`);
    saved = parsed;
  }
  const env = { ...process.env };
  for (const key of runtimeKeys) { const value = saved[key]; if (!env[key] && typeof value === "string") env[key] = value; }
  env.ALCHEMY_SKILL_PATH ||= join(root, ".agents/skills/alchemy/SKILL.md");
  return env;
}

async function checkSkill(env: Env) {
  const skillPath = env.ALCHEMY_SKILL_PATH ?? join(root, ".agents/skills/alchemy/SKILL.md");
  const skill = await readFile(skillPath, "utf8");
  if (!/^name:\s*alchemy\s*$/m.test(skill)) throw new Error("Alchemy skill 缺失或名称不匹配，请重新获取完整仓库。");
  for (const match of skill.matchAll(/\]\((references\/[^)]+)\)/g))
    if (!await readable(resolve(dirname(skillPath), match[1] ?? ""))) throw new Error(`Alchemy skill 缺少 ${match[1]}`);
}

async function doctor(env: Env, maintenance = false) {
  // 22.18 is the first 22.x release that runs the TypeScript sources directly.
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 18)) throw new Error("需要 Node.js 22.18+，请先安装受支持的 Node.js LTS。");
  const candidates = env.CODEX_BIN ? [env.CODEX_BIN] : [
    ...(env.PATH || "").split(delimiter).filter(Boolean).map(dir => join(dir, process.platform === "win32" ? "codex.exe" : "codex")),
    ...(process.platform === "win32" ? [] : [join(homedir(), ".local/bin/codex")]),
    ...["/Applications", join(homedir(), "Applications")].flatMap(dir =>
      ["Codex.app", "ChatGPT.app"].map(app => join(dir, app, "Contents/Resources/codex"))),
  ];
  let found = false;
  for (const candidate of candidates) {
    try { await access(candidate, constants.X_OK); } catch { continue; }
    const check = spawnSync(candidate, ["--version"], { encoding: "utf8", timeout: 10000 });
    if (check.status === 0 && /codex/i.test(check.stdout)) { env.CODEX_BIN = candidate; found = true; break; }
  }
  let cliIssue: string | undefined;
  if (!found || !env.CODEX_BIN) cliIssue = `找不到 Codex CLI${env.CODEX_BIN ? `（配置路径：${cliCommand(env.CODEX_BIN)}）` : ""}。请按官方说明 https://developers.openai.com/codex/cli 安装并登录，或用 CODEX_BIN 指定可执行文件的绝对路径后重新运行 npm run setup。`;
  else {
    const command = cliCommand(env.CODEX_BIN);
    const login = spawnSync(env.CODEX_BIN, ["login", "status"], { env, encoding: "utf8", timeout: 15000 });
    const cli = spawnSync(env.CODEX_BIN, ["app-server", "--help"], { env, encoding: "utf8", timeout: 10000 });
    if (login.status !== 0) cliIssue = `Codex 尚未登录或 CLI 无法运行。请运行 ${command} login 完成登录，再用 ${command} login status 复查。`;
    else if (cli.status !== 0) cliIssue = `此 Codex CLI 不支持 app-server，请在设置中心检查并按原安装方式升级，再用 ${command} --version 复查实际版本。`;
  }
  if (cliIssue && !maintenance) throw new Error(cliIssue);
  if (cliIssue) console.warn(`CLI 待处理，Reframe 初始化和本机管理仍可继续：${cliIssue}\n扩展自动连接后，请在设置中心「模型」中检查 Agent CLI、选择并验证模型，再开始逆向或生图。`);
  await checkSkill(env);
  console.log(`QC-Reframe ${version}\nNode.js ${process.versions.node}\nCodex CLI：${cliIssue ? "需要处理，请在设置中心检查" : "已登录"}\nAlchemy skill：就绪\n插件模型：在设置中心选择 Agent 并验证模型`);
  return env;
}

function connectionInfo() {
  console.log(`\n服务：${channel.shortName} ${url}\n扩展目录：${join(root, channel.outputDir)}\n数据目录：${dataDir}\n连接：从上述目录加载的扩展会自动连接，无需填写配对码。\n首次加载说明：${join(root, "docs/INSTALL_WITH_CODEX.md")}\n检查：${commands.status}\u3000停止：${commands.stop}`);
}

async function start(env: Env, { signal, automatic = false }: { signal?: AbortSignal; automatic?: boolean } = {}) {
  const reuse = () => {
    if (automatic) return;
    console.log("本机服务已运行，复用现有服务和配对码。");
    connectionInfo();
  };
  if (runningService(await probe(signal)) === "current") return reuse();
  // scripts/install.sh keeps these while it replaces this installation; only its own `npm start` may start the service then.
  if (automatic && (await readable(join(root, ".qc-reframe-install-pending")) || await readable(join(root, ".qc-reframe-previous"))))
    throw new Error("此安装正在升级，完成后服务会自动启动；若升级已中断，请重新运行安装命令。");
  const release = await prepareStart(env, !automatic, signal);
  try {
    // Another manager may have completed startup between the first probe and lock.
    const existing = await probe(signal);
    const state = runningService(existing);
    if (state === "current") return reuse();
    if (state === "replace") {
      if (!automatic) console.log(`停止旧版本服务 ${existing?.version}，启动 ${version}…`);
      // The service refuses to stop while tasks run, so an upgrade never interrupts work.
      try { await stopService(signal); }
      catch (error) { throw new Error(`旧版本服务 ${existing?.version} 未停止，未启动 ${version}：${errorMessage(error)}`, { cause: error }); }
    }
    await launch(env, { signal, quiet: automatic });
  } finally { await release(); }
}

// Hold the startup lock from preflight through handoff; neither path reacquires it.
async function prepareStart(env: Env, checkCli = true, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const manifest = parseJson(await readFile(join(root, channel.outputDir, "manifest.json"), "utf8"));
  if (!isRecord(manifest) || manifest.version !== version) throw new Error(`扩展构建与当前版本不同，请先运行 ${commands.setup}。`);
  if (checkCli) await doctor(env, true);
  else await checkSkill(env);
  await ensureStorage(dataDir);
  const lock = join(paths.runtime, "start.lock");
  for (;;) {
    signal?.throwIfAborted();
    try { await mkdir(lock); break; }
    catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
      if (!signal) throw new Error(`另一个启动操作尚未结束。如上次启动被中断，确认没有启动操作后移除 ${lock} 空目录再重试。`, { cause: error });
      // Only automatic startup waits, always within its host-wide deadline.
      await sleep(100, signal);
    }
  }
  try {
    if (await readable(join(dataDir, "start.lock"))) throw new Error("旧版启动锁仍存在，请确认旧启动命令已结束后移除数据目录根部的 start.lock 空目录。");
    await access(join(root, "bridge/server.ts"), constants.R_OK);
    await assertDataDirFree(signal);
  } catch (error) { await rmdir(lock); throw error; }
  return () => rmdir(lock);
}

// The dev extension's one build, for `npm run dev:build` and for a dev restart. A service started by a launcher has no
// npm in its environment, so the steps run on this Node with the checkout's own entries; output goes where ours goes.
async function buildExtension(env: Env, signal?: AbortSignal) {
  for (const args of [[join(root, "scripts/icons.ts")], [join(root, "node_modules/wxt/bin/wxt.mjs"), "build", "--mode", "development"]]) {
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: ["ignore", "inherit", "inherit"], windowsHide: true, signal });
    const [code] = (await once(child, "exit")) as [number | null];
    if (code !== 0) throw new Error(`构建扩展失败，请按上方输出修复后重试；依赖有变化时先运行 ${commands.setup}。`);
  }
}

async function launch(env: Env, { signal, quiet = false }: { signal?: AbortSignal; quiet?: boolean } = {}) {
  let child: ReturnType<typeof spawn> | undefined;
  try {
    await migrateStorage(dataDir);
    signal?.throwIfAborted();
    await rotateServiceLog(paths.log);
    const log = await open(paths.log, "a", 0o600);
    try {
      signal?.throwIfAborted();
      child = spawn(process.execPath, ["--preserve-symlinks-main", join(root, "bridge/server.ts")], {
        cwd: root, env: { ...env, ALCHEMY_DATA_DIR: dataDir, ALCHEMY_PORT: String(port), ALCHEMY_CHANNEL: channel.name, ALCHEMY_MANAGED: "1" },
        detached: true, windowsHide: true, stdio: ["ignore", log.fd, log.fd],
      });
      await once(child, "spawn");
    } finally { await log.close(); }
    for (let i = 0; i < 32; i++) {
      await sleep(250, signal);
      if (child.exitCode !== null) throw new Error(`服务启动失败，请查看 ${paths.log}。`);
      const health = await probe(signal);
      if (health?.ready && health.version === version && health.managed) {
        child.unref();
        if (!quiet) {
          console.log("本机服务已在后台启动，关闭本终端后仍可使用。");
          connectionInfo();
        }
        return;
      }
    }
    throw new Error(`服务未按时就绪，请查看 ${paths.log}。`);
  } catch (error) { child?.kill(); throw error; }
}

async function main() {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("ALCHEMY_PORT 无效。");
  // A release install ships only the release build, so the dev channel has nothing to run there.
  if (channel !== channels.release && await readable(join(root, "runtime-package.json")))
    throw new Error(`开发版命令只能在源码仓库使用；此目录是一键安装的发行版，请使用 ${channels.release.commands.start} / ${channels.release.commands.stop}。`);
  const command = process.argv[2];
  if (command === "native-host") return serveNative(signal => start({ ...process.env }, { signal, automatic: true }));
  const env = await environment();
  if (command === "native-install" || command === "native-uninstall") {
    if (process.argv.length !== 4) throw new Error("请运行 npm run launcher:install -- chrome（或 codex），撤销用 npm run launcher:uninstall -- chrome。");
    await registerLauncher({ root, dataDir, port, env, channel, uninstall: command === "native-uninstall", browser: process.argv[3] });
    console.log(command === "native-install" ? "本机启动器已注册；打开 Reframe 时按需启动，不配置开机自启。" : "本安装的启动器已撤销，现有服务与数据保留。");
    return;
  }
  if (command && ["setup", "start", "run", "restart-after"].includes(command))
    connectionOrigins(env.ALCHEMY_EXTENSION_ID, channel);
  if (command === "restart-after") {
    if (!process.send || !process.argv[3] || !process.env.ALCHEMY_RESTART_ID) throw new Error("重启必须从已连接的插件发起。");
    const cancelled = new AbortController();
    const cancel = () => cancelled.abort();
    process.once("SIGTERM", cancel);
    process.once("disconnect", cancel);
    let release: (() => Promise<void>) | undefined;
    try {
      // The old service keeps running while the dev extension builds; a failed build tells it why, and nothing is replaced.
      if (channel.rebuildOnRestart) {
        try { await buildExtension(env, AbortSignal.any([cancelled.signal, AbortSignal.timeout(BUILD_TIMEOUT)])); }
        catch (error) {
          if (!cancelled.signal.aborted && process.connected) await new Promise(sent => process.send?.("build-failed", undefined, undefined, sent));
          throw error;
        }
      }
      // The running service already supplies its CLI environment; do not run slow CLI probes again.
      release = await prepareStart(env, false);
      cancelled.signal.throwIfAborted();
      const confirmed = once(process, "message", { signal: AbortSignal.any([cancelled.signal, AbortSignal.timeout(5000)]) });
      process.send?.("ready");
      const replies: unknown[] = await confirmed;
      const message = replies[0];
      if (message !== "restart") throw new Error("重启未确认。");
      process.removeListener("disconnect", cancel);
      process.disconnect();
      for (let i = 0; i < 100; i++) {
        cancelled.signal.throwIfAborted();
        const health = await probe();
        if (!health) return await launch(env);
        if (health.instanceId !== process.argv[3]) throw new Error("服务实例已变化，未替换其他服务。");
        await sleep(100);
      }
      throw new Error(`原服务未按时停止，请运行 ${commands.status} 检查。`);
    } finally {
      process.removeListener("SIGTERM", cancel);
      process.removeListener("disconnect", cancel);
      if (process.connected) process.disconnect();
      if (release) await release();
    }
  }
  if (command === "build") {
    if (!channel.rebuildOnRestart) throw new Error(`请运行 npm run build 构建发行版扩展。`);
    await buildExtension(env);
    console.log(`开发版扩展已构建：${join(root, channel.outputDir)}`);
    return;
  }
  if (command === "doctor") return doctor(env);
  if (command === "pair") {
    const value = await token();
    if (!value) throw new Error(`尚未初始化配对码，请先运行 ${commands.start}。`);
    console.log(value);
    return;
  }
  if (command === "status") {
    const health = await probe();
    console.log(health ? JSON.stringify(health, null, 2) : `本机服务未运行。运行 ${commands.start} 启动。`);
    if (!health?.ready) process.exitCode = 1;
    return;
  }
  if (command === "stop") {
    const health = await probe();
    if (!health) { console.log("本机服务已停止。"); return; }
    if (!health.managed) throw new Error("此服务由原终端启动，请在原终端按 Ctrl+C 停止。");
    await stopService();
    console.log("本机服务已停止，配对码和项目数据保留。");
    return;
  }
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  if (command === "setup") {
    await doctor(env, true);
    if (!process.env.npm_execpath) throw new Error(`请使用 ${commands.setup} 执行初始化。`);
    // A release runtime package already carries the built extension; it installs runtime dependencies only.
    const prebuilt = await readable(join(root, "runtime-package.json"));
    for (const args of prebuilt ? [["ci", "--omit=dev", "--ignore-scripts"]] : [["ci"], ["run", channel === channels.dev ? "dev:build" : "build"]]) {
      const run = spawnSync(process.execPath, [process.env.npm_execpath, ...args], { cwd: root, env, stdio: "inherit" });
      if (run.status !== 0) throw new Error(`npm ${args.join(" ")} 失败，请修复后重试。`);
    }
    // An in-app upgrade runs this setup under Chrome, which quarantines what npm writes; macOS would then block sharp.
    if (prebuilt) await clearInstallationQuarantine({ root, dataDir });
    await ensureStorage(dataDir);
    await moveLegacyFile(join(dataDir, "runtime.json"), configFile);
    await writeFile(`${configFile}.tmp`, JSON.stringify(Object.fromEntries(runtimeKeys.map(key => [key, env[key]])), null, 2) + "\n", { mode: 0o600 });
    await rename(`${configFile}.tmp`, configFile);
    for (const launcher of await registerInstalledLaunchers({ root, dataDir, port, env, channel }))
      console.log(launcher.ok ? `${launcher.label} 本机启动器已注册：打开扩展时按需启动服务。` : `${launcher.label} 本机启动器未注册：${launcher.error}`);
    console.log(`初始化完成。运行 ${commands.start} 启动；在浏览器加载 ${join(root, channel.outputDir)} 后会自动连接。`);
    return;
  }
  if (command === "start") return start(env);
  if (command === "run") {
    await doctor(env, true);
    await assertDataDirFree();
    const child = spawn(process.execPath, ["--preserve-symlinks-main", join(root, "bridge/server.ts")], { cwd: root, env: { ...env, ALCHEMY_CHANNEL: channel.name }, stdio: "inherit" });
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => child.kill(signal));
    const [code] = (await once(child, "exit")) as [number | null];
    process.exitCode = code || 0;
    return;
  }
  throw new Error(`使用 ${commands.setup} / ${commands.status}，或 ${commands.start} / ${commands.stop}。`);
}

try { await main(); }
catch (error) { console.error(`QC-Reframe：${errorMessage(error)}`); process.exitCode = 1; }
