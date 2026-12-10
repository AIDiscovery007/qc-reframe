import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { accessSync, constants, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { errorMessage } from "./errors.ts";
import { clearQuarantine } from "./quarantine.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";

export type Env = NodeJS.ProcessEnv;
export type RunOptions = { env?: Env; signal?: AbortSignal; cwd?: string; timeout?: number };
export type RunCli = (file: string, args: string[], options?: RunOptions) => Promise<string>;
export type Located = { executable: string; resolved: string };
/**
 * What inspecting a CLI found. A missing CLI has no executable; a found one may name the `manager` that can upgrade it
 * in place and the environment to run it in. Products add the fields their upgrade path needs.
 */
export type Installation = {
  installed: boolean;
  version: string | null;
  executable: string | null;
  source: string;
  reason?: string;
  resolved?: string;
  manager?: string;
  managerEnv?: Env;
  prefix?: string;
};
export type UpgradeProgress = { stage?: string; changed?: boolean; applied?: boolean };
export type UpgradeOptions = RunOptions & { signal: AbortSignal; requested: string | null; install: boolean; report(progress: UpgradeProgress): void };
export type UpgradeOutcome<I extends Installation> = { matches?(installation: I): boolean; cleanup?(): Promise<void> };
export type CliProduct<I extends Installation> = {
  name: string;
  url: string;
  command(installation: I | undefined): string | null;
  loginCommand(executable: string): string;
  comparisonReference(source: string | undefined): "npm-stable" | undefined;
  message(installation: I | undefined): string;
  canInstall?(installation: I): boolean;
  upgrade(run: RunCli, target: I, options: UpgradeOptions): Promise<UpgradeOutcome<I> | void>;
};
export type CliOperation = { status: "running" | "completed" | "failed"; stage: string; startedAt: string; finishedAt?: string; error?: string; cleanupWarning?: string };
export type CliManager = ReturnType<typeof createCliManager>;

const conflict = (message: string) => Object.assign(new Error(message), { status: 409 });
/** A field a target found by inspection carries whenever the manager offers its upgrade. */
const targetField = (value: string | null | undefined): string => {
  if (!value) throw new Error("升级目标不完整，请重新检查安装。");
  return value;
};
const parseVersion = (text: unknown) => String(text).trim().match(/^(?:codex(?:-cli)?\s+)?(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/)?.[1] || null;
export const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
export function newerVersion(latest: unknown, current: unknown): boolean {
  const a = parseVersion(latest), b = parseVersion(current);
  if (!a || !b) return false;
  const numbers = a.split(/[.-]/).slice(0, 3).map(Number), other = b.split(/[.-]/).slice(0, 3).map(Number);
  for (let i = 0; i < 3; i++) {
    const left = numbers[i] ?? 0, right = other[i] ?? 0;
    if (left !== right) return left > right;
  }
  return !a.includes("-") && b.includes("-");
}

// Never forward subprocess output on failure: user package-manager configuration may contain credentials.
export function runCliCommand(file: string, args: string[], { env = process.env, signal, cwd, timeout = 15_000 }: RunOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("操作已停止。"));
    const proc = spawn(file, args, { env, cwd, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    let stdout = "", failure: Error | undefined;
    const stop = (message: string) => {
      failure ||= new Error(message);
      try {
        if (process.platform === "win32" || proc.pid === undefined) proc.kill("SIGKILL");
        else process.kill(-proc.pid, "SIGKILL");
      } catch {
        // The process may already be gone; `failure` is set, so the close handler still rejects with it.
      }
    };
    const abort = () => stop("操作已停止。");
    const timer = setTimeout(() => stop("命令执行超时，请检查网络与本机安装状态。"), timeout);
    signal?.addEventListener("abort", abort, { once: true });
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > 256 * 1024) stop("本机命令返回过多数据，请在终端检查安装。");
    });
    proc.on("error", (error: NodeJS.ErrnoException) => { failure = new Error(error.code === "EACCES" ? "没有执行权限，请检查本机安装权限。" : "无法启动本机命令，请检查安装。"); });
    proc.on("close", code => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (failure || code !== 0) reject(failure || new Error(`本机命令执行失败（${code}），请在终端检查安装。`));
      else resolve(stdout.trim());
    });
  });
}

const runnable = (path: string) => {
  try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
};

/**
 * The Codex every part of the service starts: `CODEX_BIN`, then `codex` on PATH, then the launcher the official standalone
 * installer leaves at `~/.local/bin/codex`, which a service started outside a login shell may not have on PATH.
 */
export function codexBinary(env: Env = process.env): string {
  if (env.CODEX_BIN) return env.CODEX_BIN;
  if ((env.PATH || "").split(delimiter).some(dir => dir && runnable(join(dir, "codex")))) return "codex";
  const launcher = join(env.HOME || homedir(), ".local/bin/codex");
  return process.platform !== "win32" && runnable(launcher) ? launcher : "codex";
}

export async function resolveCodexExecutable(env: Env = process.env) {
  return resolveExecutable(codexBinary(env), env);
}

/** Where each vendor publishes its standalone installer; the bridge runs nothing else to install a CLI. */
export const OFFICIAL_INSTALLERS = { codex: "https://chatgpt.com/codex/install.sh", claude: "https://claude.ai/install.sh" } as const;

/**
 * Downloads a vendor's official installer over https and runs it once with `shell`. A failed download, an unexpected body or
 * a failed run each stop the install with their own reason; there is no second source. The script's output is not shown.
 */
export async function runOfficialInstaller({ label, url, shell, args = [], env, run, fetcher = fetch, signal, timeout, report }: {
  label: string; url: string; shell: string; args?: string[]; env: Env; run: RunCli; fetcher?: typeof fetch; signal: AbortSignal; timeout?: number;
  report(progress: UpgradeProgress): void;
}) {
  report({ stage: `正在下载 ${label} 官方安装器…` });
  let script: string;
  try {
    const response = await fetcher(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
    if (!response.ok || new URL(response.url || url).protocol !== "https:") throw new Error();
    script = await response.text();
  } catch { signal.throwIfAborted(); throw new Error(`无法下载 ${label} 官方安装器，请检查网络后重试。`); }
  if (!script.startsWith("#!") || script.length > 2_000_000) throw new Error(`${label} 官方安装器内容异常，未执行。`);
  signal.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), "reframe-installer-"));
  try {
    const file = join(dir, "install.sh");
    await writeFile(file, script, { mode: 0o700 });
    report({ stage: `正在运行 ${label} 官方安装器…`, changed: true });
    await run(shell, [file, ...args], { env, signal, timeout, cwd: dir });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export async function resolveExecutable(binary: string, env: Env = process.env): Promise<Located | null> {
  const candidates = /[/\\]/.test(binary) ? [resolve(binary)] : (env.PATH || "").split(delimiter).filter(Boolean).map(dir => join(dir, binary));
  for (const executable of candidates) {
    try {
      await access(executable, constants.X_OK);
      if (!(await stat(executable)).isFile()) continue;
      return { executable, resolved: await realpath(executable) };
    } catch {
      // Missing or not executable here: try the next candidate; none found returns null.
    }
  }
  return null;
}

export async function inspectCodex({ env = process.env, run = runCliCommand }: { env?: Env; run?: RunCli } = {}): Promise<Installation> {
  const located = await resolveCodexExecutable(env);
  if (!located) return { installed: false, version: null, executable: null, source: "missing", reason: "未找到本机 Codex CLI，请先安装，或检查 CODEX_BIN。" };
  const { executable, resolved } = located;
  const info: Installation = { installed: true, version: null, executable, source: "custom", reason: "此安装来源无法安全自动升级，请通过原安装方式更新。" };
  try { info.version = parseVersion(await run(executable, ["--version"], { env })); }
  catch { info.reason = "Codex CLI 无法运行，请检查安装与执行权限。"; }
  if (!info.version) info.reason = "Codex CLI 无法运行或版本无法识别，请通过原安装方式检查。";
  if (/\.app[\\/]Contents[\\/]/i.test(resolved)) return { ...info, source: "app", reason: "当前使用桌面 App 内置 Codex，请通过该 App 更新。" };
  if (process.platform === "win32") return info;
  const standalone = resolved.match(/^(.*)\/packages\/standalone\/releases\/([^/]+)\/bin\/codex$/);
  if (standalone) {
    const home = standalone[1] ?? "";
    try {
      const pkg = parseJson(await readFile(join(dirname(dirname(resolved)), "codex-package.json"), "utf8"));
      if (isRecord(pkg) && pkg.layoutVersion === 1 && pkg.variant === "codex" && pkg.entrypoint === "bin/codex" && pkg.version === info.version
        && standalone[2] === `${String(pkg.version)}-${String(pkg.target)}`) {
        const detected = { ...info, source: "standalone", reason: "当前使用独立安装版，请通过 codex update 更新。" };
        if (executable === resolved || executable.startsWith(`${home}/packages/standalone/releases/`))
          return { ...detected, reason: "当前固定到某个版本文件，请将 CODEX_BIN 改为安装器创建的 codex 入口后更新。" };
        const help = await run(executable, ["update", "--help"], { env });
        if (/Usage:\s+codex update\b/.test(help)) return { ...detected, reason: undefined, manager: executable,
          managerEnv: { ...env, CODEX_HOME: home, CODEX_INSTALL_DIR: dirname(executable), CODEX_NON_INTERACTIVE: "1" } };
        return detected;
      }
    } catch { /* An incomplete package must not be treated as a managed installation. */ }
    return info;
  }
  const cask = resolved.match(/^(.*)\/Caskroom\/codex\//)?.[1];
  if (cask !== undefined) {
    const manager = join(cask, "bin/brew");
    try {
      if (await realpath((await run(manager, ["--prefix"], { env })).trim()) === await realpath(cask))
        return { ...info, source: "homebrew", reason: info.version ? undefined : info.reason, manager, managerEnv: env };
    } catch {
      // A Homebrew prefix that cannot be proven leaves the custom result, which Reframe never upgrades.
    }
    return info;
  }
  const prefix = resolved.match(/^(.*)\/lib\/node_modules\/@openai\/codex\//)?.[1];
  if (prefix !== undefined) {
    const manager = join(prefix, "bin/npm"), node = join(prefix, "bin/node");
    try {
      await access(node, constants.X_OK);
      const pkg = parseJson(await readFile(join(prefix, "lib/node_modules/@openai/codex/package.json"), "utf8"));
      const managerEnv = { ...env, PATH: `${join(prefix, "bin")}${delimiter}${env.PATH || ""}` };
      if (isRecord(pkg) && pkg.name === "@openai/codex" && await realpath(await run(manager, ["prefix", "--global"], { env: managerEnv })) === await realpath(prefix))
        return { ...info, source: "npm", reason: info.version ? undefined : info.reason, manager, managerEnv, prefix };
    } catch {
      // An npm install that cannot be proven leaves the custom result, which Reframe never upgrades.
    }
  }
  return info;
}

export async function latestRelease(source: string, fetcher: typeof fetch = fetch): Promise<string> {
  const url = source === "standalone" ? "https://api.github.com/repos/openai/codex/releases/latest"
    : source === "homebrew" ? "https://formulae.brew.sh/api/cask/codex.json" : "https://registry.npmjs.org/@openai%2fcodex/latest";
  const response = await fetcher(url, { signal: AbortSignal.timeout(12_000), redirect: "error" });
  if (!response.ok) throw new Error("版本服务暂时不可用，请稍后重试。");
  const parsed: unknown = await response.json();
  const body = isRecord(parsed) ? parsed : {};
  const version = parseVersion(source === "standalone" ? (!body.prerelease && !body.draft ? String(body.tag_name).replace(/^rust-v/, "") : null) : body.version);
  if (!version) throw new Error("版本服务返回了无法识别的版本号。");
  return version;
}

/**
 * What differs between managed CLIs: display name, docs, the fixed upgrade command, guidance and how a new version is put in place.
 * Installation detection and version lookup are passed to the manager separately as `inspect` and `latest`.
 * - upgrade(run, target, { env, signal, timeout, requested, install, report }) installs or upgrades to `requested`.
 *   `report({ stage })` shows progress; `report({ changed: true })` says the CLI in use may have changed, so a failure still
 *   discards model trust; `report({ applied: true })` says the new version is in place. It may return `matches(installation)`,
 *   which decides whether the rediscovered CLI is the requested one (default: same path and source, a different version not
 *   older than requested), and `cleanup()`, which runs after models refresh and whose failure is only a warning.
 * - canInstall(installation), when present, lets the manager install a missing CLI through `upgrade` with `install: true`.
 */
const codexBase: CliProduct<Installation> = {
  name: "Codex",
  url: "https://developers.openai.com/codex/cli/",
  command: installation => !installation?.manager ? null : installation.source === "standalone" ? `${quote(targetField(installation.executable))} update` : installation.source === "homebrew"
    ? `${quote(installation.manager)} update && ${quote(installation.manager)} upgrade --cask codex`
    : `${quote(installation.manager)} install --global --prefix ${quote(targetField(installation.prefix))} @openai/codex@latest --registry=https://registry.npmjs.org`,
  loginCommand: executable => `${quote(executable)} login`,
  comparisonReference: source => ["app", "custom"].includes(source ?? "") ? "npm-stable" : undefined,
  message: installation => installation?.source === "app" ? "请通过桌面 App 检查更新。稳定版 CLI 仅供版本比较，不代表此 App 可升级。"
    : installation?.reason || "使用当前安装来源升级后，重新检查并验证模型。",
  async upgrade(run, target, options) {
    if (target.source === "standalone") await run(targetField(target.executable), ["update"], options);
    else if (target.source === "homebrew") {
      await run(targetField(target.manager), ["update"], options);
      await run(targetField(target.manager), ["upgrade", "--cask", "codex"], options);
    } else await run(targetField(target.manager), ["install", "--global", "--prefix", targetField(target.prefix), "@openai/codex@latest", "--registry=https://registry.npmjs.org"], options);
  },
};

/**
 * Codex: a missing CLI is installed with the official standalone installer (never with `CODEX_BIN` set, which names a CLI the
 * user chose); the result must be found as a standalone install, which later updates with `codex update`.
 */
export function createCodexProduct({ env = process.env, fetcher = fetch, platform = process.platform }: { env?: Env; fetcher?: typeof fetch; platform?: NodeJS.Platform } = {}): CliProduct<Installation> {
  return {
    ...codexBase,
    canInstall: () => process.platform !== "win32" && !env.CODEX_BIN,
    async upgrade(run, target, options) {
      if (!options.install) {
        await codexBase.upgrade(run, target, options);
        // npm's Codex binary has no notarized signature, and npm run by this service writes it quarantined; the notarized
        // standalone build and Homebrew's cask are left as their own updaters made them.
        if (target.source === "npm") await clearQuarantine([join(targetField(target.prefix), "lib/node_modules/@openai/codex")], { platform, run, signal: options.signal });
        return;
      }
      await runOfficialInstaller({ label: "Codex", url: OFFICIAL_INSTALLERS.codex, shell: "/bin/sh", run, fetcher, ...options, env: { ...env, CODEX_NON_INTERACTIVE: "1" } });
      return { matches: installation => installation.installed && installation.source === "standalone" && !!installation.version };
    },
  };
}
export const codexProduct = createCodexProduct();

/** Without `inspect`, `latest` and `product` the manager manages Codex, whose installation is the base `Installation`. */
const codexDefaults = { inspect: inspectCodex, latest: latestRelease, product: codexProduct };

export function createCliManager<I extends Installation = Installation>(options: {
  inspect?: () => Promise<I>;
  run?: RunCli;
  latest?: (source: string) => Promise<string | null>;
  onUpdated?: () => Promise<unknown>;
  now?: () => number;
  product?: CliProduct<I>;
} = {}) {
  // Callers that change the installation type pass all three; the defaults apply only to the base type.
  const defaults = codexDefaults as unknown as { inspect: () => Promise<I>; latest: (source: string) => Promise<string | null>; product: CliProduct<I> };
  const { inspect = defaults.inspect, run = runCliCommand, latest = defaults.latest, onUpdated = async () => {}, now = Date.now, product = defaults.product } = options;
  let installation: I | undefined, inspectedAt = 0, inspection: Promise<void> | undefined, checking: Promise<unknown> | undefined;
  let checkedAt: string | undefined, latestVersion: string | null = null, checkError: string | undefined, operation: CliOperation | undefined;
  let controller: AbortController | undefined, running: string | undefined, lastAttempt: number | undefined, closed = false;
  const installable = typeof product.canInstall === "function";
  const stamp = () => new Date(now()).toISOString();
  const view = () => {
    const command = product.command(installation);
    return { installed: installation?.installed || false, version: installation?.version || null,
    executable: installation?.executable || null, source: installation?.source || "missing", reason: installation?.reason,
    detectedAt: inspectedAt ? new Date(inspectedAt).toISOString() : null,
    command,
    comparisonReference: product.comparisonReference(installation?.source),
    instructions: { url: product.url, ...(command ? { command } : {}),
      ...(installation?.executable ? { loginCommand: product.loginCommand(installation.executable) } : {}),
      message: product.message(installation) },
    latestVersion, checkedAt, checkError, updateAvailable: newerVersion(latestVersion, installation?.version),
    canUpdate: !!installation?.manager && !!installation.version && newerVersion(latestVersion, installation.version) && !controller && !closed,
    ...(installable ? { canInstall: !!installation && !installation.installed && !!product.canInstall?.(installation) && !controller && !closed } : {}),
    operation: operation && { ...operation } };
  };
  const discover = async (force = false) => {
    if (!force && installation && now() - inspectedAt < 10_000) return;
    inspection ||= inspect().then(next => {
      if (installation && (installation.executable !== next.executable || installation.source !== next.source)) { latestVersion = null; checkedAt = undefined; checkError = undefined; lastAttempt = undefined; }
      installation = next; inspectedAt = now();
    }).finally(() => { inspection = undefined; });
    await inspection;
  };
  const check = async (rediscover = true) => {
    if (controller || closed) return view();
    const previousOperation = operation;
    checking ||= (async () => {
      if (rediscover) await discover(true);
      const current = installation;
      // A missing CLI is checked only when this manager can install it.
      if (!current || (!current.version && !(installable && !current.installed))) return view();
      lastAttempt = now();
      try { latestVersion = await latest(current.source); checkedAt = stamp(); checkError = undefined; }
      catch { checkError = "检查更新失败，请检查网络后重试。"; latestVersion = null; }
      return view();
    })().finally(() => { checking = undefined; });
    await checking;
    if (rediscover && !controller && operation === previousOperation && operation?.status !== "running") operation = undefined;
    return view();
  };
  const begin = async (install: boolean) => {
    const verb = install ? "安装" : "升级";
    if (closed) throw conflict("本机服务已停止，请重新启动后再试。");
    if (controller) throw conflict(`${product.name} 正在${running}，请等待完成。`);
    await check();
    if (closed) throw conflict("本机服务已停止，请重新启动后再试。");
    if (controller) throw conflict(`${product.name} 正在${running}，请等待完成。`);
    const found = installation;
    if (!found || !(install ? view().canInstall && latestVersion : view().canUpdate))
      throw conflict(checkError || found?.reason || (install ? `当前无法安装 ${product.name}，请按安装说明处理。` : "当前没有可升级的版本，请先检查更新。"));
    controller = new AbortController();
    running = verb;
    const signal = controller.signal, target: I = { ...found }, requested = latestVersion, releaseCheck = { checkedAt, lastAttempt };
    let current: CliOperation = { status: "running", stage: `正在${verb} ${product.name}…`, startedAt: stamp() };
    operation = current;
    void (async () => {
      let refreshStarted = false, changed = false, applied = false;
      const report = (progress: UpgradeProgress) => {
        if (progress.stage) current.stage = progress.stage;
        if (progress.changed || progress.applied) changed = true;
        if (progress.applied) applied = true;
      };
      try {
        const outcome = await product.upgrade(run, target, { env: target.managerEnv, signal, timeout: 10 * 60_000, requested, install, report }) || {};
        current.stage = `正在检查${verb}结果与刷新模型…`;
        await discover(true);
        const after = installation;
        const matches = !!after && (outcome.matches ? outcome.matches(after)
          : after.executable === target.executable && after.source === target.source && !!after.version && !newerVersion(requested, after.version) && after.version !== target.version);
        if (!matches) throw new Error(`${verb}后的 ${product.name} 路径或版本不符合预期，请检查原安装；未切换到其他 CLI。`);
        applied = true;
        // The release check this operation started from still describes the CLI it produced, even at a new path.
        latestVersion = requested; ({ checkedAt, lastAttempt } = releaseCheck); checkError = undefined;
        refreshStarted = true;
        await onUpdated();
        if (outcome.cleanup) {
          signal.throwIfAborted();
          try { await outcome.cleanup(); }
          catch (error) { if (signal.aborted) throw error; current.cleanupWarning = `${product.name} 已${verb}，部分安装缓存或旧版本未能清理。`; }
        }
        current = operation = { ...current, status: "completed", stage: `${verb}完成，请重新验证模型。`, finishedAt: stamp() };
      } catch (error) {
        // Package managers can fail after replacing files; discard model trust in that case too.
        await discover(true).catch(() => {});
        let recoveryError: unknown;
        if (!refreshStarted && (changed || installation?.version !== target.version || installation?.executable !== target.executable)) {
          try { await onUpdated(); } catch (failure) { recoveryError = failure; }
        }
        current = operation = { ...current, status: "failed", stage: applied ? `${product.name} 已${verb}，复检未完成` : `${product.name} ${verb}未完成`,
          error: `${errorMessage(error)}${recoveryError ? `；复检失败：${errorMessage(recoveryError)}` : ""}`, finishedAt: stamp() };
      } finally { controller = undefined; running = undefined; }
    })();
    return view();
  };
  return {
    get busy() { return !!controller; },
    peek: () => installation ? view() : null,
    async status() {
      if (!controller) await discover();
      if (!closed && !controller && installation?.installed && installation.version && (lastAttempt === undefined || now() - lastAttempt >= 86_400_000)) void check(false).catch(() => {});
      return view();
    },
    /** Local inspection only, for first-connection detection: never contacts the update service. */
    async detect() {
      if (!controller) await discover();
      return view();
    },
    check,
    update: () => begin(false),
    ...(installable ? { install: () => begin(true) } : {}),
    close() { closed = true; controller?.abort(); },
  };
}
