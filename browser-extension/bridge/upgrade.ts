import { spawn } from "node:child_process";
import { open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bad } from "./http.ts";
import { newerVersion, parseVersion } from "../lib/release-version.ts";
import { errorMessage } from "./errors.ts";
import type { Channel } from "../lib/channel.ts";
import type { StoragePaths } from "./storage.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";

/** A release as the settings page shows it, kept from GitHub's answer. */
export type ReleaseInfo = { version: string; title: string; url: string; publishedAt: string | null; notes: string[] };
type UpgradeState = { autoCheck: boolean; checkedAt: string | null; latest: ReleaseInfo | null; checkError: string | null; skippedVersion: string | null };
type CheckFailure = Error & { untrusted?: boolean; rateLimit?: { minutes: number | null } | null };
/** Starts the installer detached; `exited` settles when it ends. */
export type SpawnInstaller = (options: { command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string; log: string }) => Promise<{ exited: Promise<unknown> }>;
export type UpgradeService = Awaited<ReturnType<typeof createUpgradeService>>;

// The only source of upgrade information. The check sends a fixed request: no user data, cookies or tokens.
export const RELEASE_URL = "https://api.github.com/repos/AIDiscovery007/qc-reframe/releases/latest";
const RELEASE_PAGE = "https://github.com/AIDiscovery007/qc-reframe/releases/tag/";
const HOUR = 3600_000;
const MINUTE = 60_000;
const MAX_RESPONSE = 1024 * 1024;
const OUTCOMES = ["upgraded", "rolled_back", "failed"] as const;
const STAGES = ["download", "verify", "stop", "replace", "setup", "start"] as const;
// Release pages end with these fixed sections (tests/repo-rules.test.mjs checks every page from v0.5.0); they are not what is new in the release.
const FIXED_SECTIONS = new Set(["升级方式与数据", "验证与已知限制"]);
const NOTES = 6, NOTE_LENGTH = 60;
// Installer options that only the user may set by hand, and service variables the next service must not inherit.
const DROPPED_ENV = /^(QC_REFRAME_|ALCHEMY_(MANAGED|RESTART_ID|CHANNEL|DATA_DIR|PORT)$)/;

const isoTime = (value: unknown): string | null => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const untrusted = () => Object.assign(new Error("untrusted release"), { untrusted: true });

/** The release page's section titles as short plain text: Markdown, HTML and fenced code are dropped, never rendered. */
function releaseNotes(body: unknown): string[] {
  if (typeof body !== "string") return [];
  const notes: string[] = [];
  let fenced = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s{0,3}(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    const heading = !fenced && /^##[ \t]+(.+)$/.exec(line);
    if (!heading) continue;
    const text = (heading[1] ?? "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>]*>/g, "")
      .replace(/[*_`~#]/g, "").replace(/\s+/g, " ").trim();
    if (!text || FIXED_SECTIONS.has(text)) continue;
    notes.push(text.length > NOTE_LENGTH ? `${text.slice(0, NOTE_LENGTH - 1)}…` : text);
    if (notes.length === NOTES) break;
  }
  return notes;
}

/** Keeps only what the settings page shows from a GitHub release; anything that is not a stable published release is refused. */
function releaseInfo(value: unknown): ReleaseInfo {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw untrusted();
  // GitHub's release fields; each one used is checked below.
  const release: { draft?: unknown; prerelease?: unknown; tag_name?: unknown; html_url?: unknown; name?: unknown; published_at?: unknown; body?: unknown } = value;
  if (release.draft === true || release.prerelease === true) throw untrusted();
  const tag = release.tag_name;
  if (typeof tag !== "string" || !tag.startsWith("v") || !parseVersion(tag.slice(1)) || release.html_url !== RELEASE_PAGE + tag) throw untrusted();
  const title = typeof release.name === "string" && release.name.trim() ? release.name.trim().slice(0, 200) : tag;
  return { version: tag.slice(1), title, url: RELEASE_PAGE + tag, publishedAt: isoTime(release.published_at), notes: releaseNotes(release.body) };
}
const storedRelease = (stored: unknown): ReleaseInfo | null => {
  // A saved release; each field is checked before it is kept.
  const value = isRecord(stored) ? stored : undefined;
  const publishedAt = value?.publishedAt;
  if (!value || typeof value.version !== "string" || !parseVersion(value.version) || value.url !== `${RELEASE_PAGE}v${value.version}`
    || typeof value.title !== "string" || value.title.length > 200 || (publishedAt !== null && (typeof publishedAt !== "string" || !isoTime(publishedAt)))) return null;
  // Saved before release notes existed: no notes until the next check.
  const listed: unknown[] = Array.isArray(value.notes) ? value.notes : [];
  const notes = listed.length <= NOTES && listed.every(note => typeof note === "string" && note.length <= NOTE_LENGTH)
    ? listed.filter((note): note is string => typeof note === "string") : [];
  return { version: value.version, title: value.title, url: `${RELEASE_PAGE}v${value.version}`, publishedAt, notes };
};

/**
 * GitHub answers 403 with no remaining quota, or 429 / Retry-After, when this network used up its unauthenticated
 * queries; other programs on the same IP share that quota. Returns the minutes until it may succeed again.
 */
function rateLimit(response: Response, now: number): { minutes: number | null } | null {
  const retryAfter = response.headers.get("retry-after"), remaining = response.headers.get("x-ratelimit-remaining");
  if (response.status !== 429 && !(response.status === 403 && (remaining === "0" || retryAfter))) return null;
  const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter)
    : /^\d+$/.test(response.headers.get("x-ratelimit-reset") ?? "") ? Number(response.headers.get("x-ratelimit-reset")) - now / 1000 : NaN;
  return { minutes: Number.isFinite(seconds) && seconds > 0 ? Math.min(60, Math.ceil(seconds / 60)) : null };
}

async function fetchRelease({ releaseUrl, timeoutMs, current, now }: { releaseUrl: string; timeoutMs: number; current: string; now: number }): Promise<ReleaseInfo> {
  const response = await fetch(releaseUrl, {
    redirect: "error", signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: "application/vnd.github+json", "User-Agent": `QC-Reframe/${current}`, "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (!response.ok) throw Object.assign(new Error(`GitHub ${response.status}`), { rateLimit: rateLimit(response, now) });
  if (!response.body) throw new Error("GitHub empty response");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_RESPONSE) { await reader.cancel().catch(() => {}); throw untrusted(); }
    chunks.push(value);
  }
  let release: unknown;
  try { release = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw untrusted(); }
  return releaseInfo(release);
}

/** Starts the installer of this installation detached, so it survives the service it stops; output goes to its own log. */
const spawnDetached: SpawnInstaller = async ({ command, args, env, cwd, log }) => {
  const handle = await open(log, "w", 0o600);
  try {
    const child = spawn(command, args, { cwd, env, detached: true, stdio: ["ignore", handle.fd, handle.fd] });
    const exited = new Promise(resolve => { child.once("exit", resolve); child.once("error", resolve); });
    await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
    child.unref();
    return { exited };
  } finally { await handle.close(); }
};

/**
 * Upgrade checks and one-click upgrades of a release installation.
 * The service only checks GitHub and starts the installer shipped with this installation for the confirmed latest
 * release; downloading, signature and checksum verification, replacement and rollback belong to scripts/install.sh.
 */
export async function createUpgradeService({
  root, current, channel, paths, port, allowShutdown, blocked,
  releaseUrl = RELEASE_URL, timeoutMs = 10_000, now = Date.now, platform = process.platform,
  packaged, spawnInstaller = spawnDetached,
}: {
  root: string; current: string; channel: Pick<Channel, "rebuildOnRestart" | "commands">; paths: StoragePaths; port: () => number; allowShutdown: boolean;
  blocked: () => string | null | undefined; releaseUrl?: string; timeoutMs?: number; now?: () => number; platform?: NodeJS.Platform; packaged?: boolean;
  spawnInstaller?: SpawnInstaller;
}) {
  packaged ??= await stat(join(root, "runtime-package.json")).then(() => true, () => false);
  const file = join(paths.config, "upgrade.json");
  const resultFile = join(paths.runtime, "upgrade-result.json");
  const state: UpgradeState = { autoCheck: true, checkedAt: null, latest: null, checkError: null, skippedVersion: null };
  try {
    const saved = parseJson(await readFile(file, "utf8"));
    if (isRecord(saved)) {
      state.autoCheck = saved.autoCheck !== false;
      state.checkedAt = isoTime(saved.checkedAt);
      state.latest = storedRelease(saved.latest);
      state.checkError = typeof saved.checkError === "string" ? saved.checkError.slice(0, 200) : null;
      state.skippedVersion = typeof saved.skippedVersion === "string" && parseVersion(saved.skippedVersion) ? saved.skippedVersion : null;
    }
  } catch {
    // No saved settings yet, or an unreadable file: the defaults apply and the next change rewrites it.
  }
  let checking: Promise<void> | undefined, running: { version: string } | null = null, writes: Promise<void> = Promise.resolve();
  const persist = () => {
    const text = JSON.stringify(state, null, 2) + "\n";
    writes = writes.then(async () => {
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, text, { mode: 0o600 });
      await rename(temporary, file);
    }).catch(error => console.error(`无法保存更新检查设置：${errorMessage(error)}`));
    return writes;
  };
  const age = () => state.checkedAt ? now() - Date.parse(state.checkedAt) : Infinity;

  const check = () => checking ||= (async () => {
    state.checkedAt = new Date(now()).toISOString();
    try {
      state.latest = await fetchRelease({ releaseUrl, timeoutMs, current, now: now() });
      state.checkError = null;
    } catch (thrown) {
      const error = thrown as CheckFailure;
      state.checkError = error.untrusted ? "无法检查更新：GitHub 没有返回可信的正式版本，请稍后重试。"
        : error.rateLimit ? `无法检查更新：GitHub 暂时限制了本网络的查询次数，${error.rateLimit.minutes ? `约 ${error.rateLimit.minutes} 分钟后可重试` : "请稍后重试"}。`
        : "无法检查更新：网络不可用或 GitHub 暂时无响应，请稍后重试。";
    }
    await persist();
  })().finally(() => { checking = undefined; });

  const blocker = () => {
    if (running) return `正在升级到 ${running.version}，完成后本机服务会自动重新启动。`;
    if (channel.rebuildOnRestart) return `此服务从源码仓库运行。用 git pull 更新源码后，在上方点「重新构建并重启」；依赖有变化时先运行 ${channel.commands.setup}。`;
    if (!packaged) return `此服务从源码仓库运行，请用 git pull 更新后运行 ${channel.commands.setup}。`;
    if (!["darwin", "linux"].includes(platform)) return "插件内升级目前只支持 macOS 和 Linux，请按 README 手动更新。";
    if (!allowShutdown) return "此服务在终端前台运行，无法在插件内升级。请在该终端按 Ctrl+C 停止，再运行 npm start 后重试。";
    return blocked();
  };

  const lastResult = async () => {
    try {
      const value = parseJson(await readFile(resultFile, "utf8"));
      if (!isRecord(value)) return null;
      const { version, from, at } = value;
      const outcome = OUTCOMES.find(item => item === value.outcome), stage = value.stage === null ? null : STAGES.find(item => item === value.stage);
      if (typeof version !== "string" || !parseVersion(version) || !(from === null || typeof from === "string" && parseVersion(from)) || !outcome
        || stage === undefined || typeof at !== "string" || !isoTime(at)) return null;
      return { version, from, outcome, stage, at };
    } catch { return null; }
  };

  const view = async () => {
    const available = !!state.latest && newerVersion(state.latest.version, current);
    const reason = blocker();
    return {
      current, install: packaged ? "package" : "source", autoCheck: state.autoCheck,
      latest: state.latest, checkedAt: state.checkedAt, checkError: state.checkError,
      available, canUpgrade: available && !reason, reason, upgrading: !!running, lastResult: await lastResult(),
      // Skipping only silences reminders: the skipped release can still be installed from settings.
      skippedVersion: state.skippedVersion, remind: available && state.autoCheck && state.latest?.version !== state.skippedVersion,
    };
  };

  return {
    /** True while the installer this service started has not exited; the service then refuses new work. */
    get running() { return !!running; },
    /** `auto` contacts GitHub at most once an hour and only when enabled; `manual` at most once a minute; no mode never. */
    async status(mode: string | null) {
      if (mode !== null && mode !== "auto" && mode !== "manual") throw bad("无效的检查方式");
      if (mode === "auto" ? state.autoCheck && age() >= HOUR : mode === "manual" && age() >= MINUTE) await check();
      else if (checking) await checking;
      return view();
    },
    /** Changes one setting: `autoCheck`, or `skippedVersion` (the current latest release, or null to clear the skip). */
    async settings(input: unknown) {
      const body = isRecord(input) ? input : {};
      const keys = Object.keys(body), skipped = body.skippedVersion;
      // Exactly one key, checked with its type below.
      if (keys.length !== 1) throw bad("无效的更新设置");
      if (keys[0] === "autoCheck" && typeof body.autoCheck === "boolean") state.autoCheck = body.autoCheck;
      else if (keys[0] === "skippedVersion" && (skipped === null || typeof skipped === "string" && parseVersion(skipped))) {
        if (skipped !== null && skipped !== state.latest?.version)
          throw bad(`只能跳过最新版本 ${state.latest?.version ?? "（尚未检查）"}，请重新检查更新后再试。`, 409);
        state.skippedVersion = skipped;
      } else throw bad("无效的更新设置");
      await persist();
      return view();
    },
    /** Starts the installer for the version GitHub confirms as the latest release, if nothing would be interrupted. */
    async start(input: unknown) {
      const body = input as { version?: unknown } | null;
      if (!body || typeof body !== "object" || Object.keys(body).length !== 1 || !parseVersion(body.version)) throw bad("无效的升级版本");
      let blocked = blocker();
      if (blocked) throw bad(blocked, 409);
      if (age() >= MINUTE) await check();
      else if (checking) await checking;
      if (state.checkError) throw bad(state.checkError, 409);
      const latest = state.latest;
      if (!latest || latest.version !== body.version) throw bad(`GitHub 上的最新正式版本是 ${latest?.version ?? "未知"}，请重新检查更新后再试。`, 409);
      if (!newerVersion(latest.version, current)) throw bad(`当前已是 ${current}，无需升级。`, 409);
      if ((blocked = blocker())) throw bad(blocked, 409);
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !DROPPED_ENV.test(key)));
      Object.assign(env, {
        QC_REFRAME_DIR: root, QC_REFRAME_VERSION: latest.version, QC_REFRAME_REQUIRE_SIGNATURE: "1",
        ALCHEMY_DATA_DIR: paths.root, ALCHEMY_PORT: String(port()),
      });
      const startedAt = new Date(now()).toISOString();
      running = { version: latest.version };
      try {
        await rm(resultFile, { force: true });
        const { exited } = await spawnInstaller({ command: "/bin/bash", args: [join(root, "scripts/install.sh")], env, cwd: root, log: join(paths.logs, "upgrade.log") });
        void exited.finally(() => { running = null; });
      } catch (error) {
        running = null;
        console.error(`无法启动升级程序：${errorMessage(error)}`);
        throw bad("无法启动升级程序，本机服务未改动。请查看本机服务日志后重试。", 503);
      }
      return { version: latest.version, startedAt };
    },
  };
}
