// Finds and stops the local service of one installation. A service counts as this installation's only when it answers
// with this data folder's token; anything else on the port is reported and left alone.
import { setTimeout as delay } from "node:timers/promises";
import { readStoredConfig, storagePaths } from "../bridge/storage.ts";
import { readServiceRecord } from "../bridge/service-record.ts";
import { channels, type Channel, type ChannelName } from "../lib/channel.ts";
import { agentBinKeys, agentConfigKeys } from "../bridge/agent-catalog.ts";

/** Installation settings that setup saves and every way of starting the service passes on. */
export const runtimeKeys = [...agentBinKeys, "ALCHEMY_SKILL_PATH", "ALCHEMY_EXTENSION_ID"];
/**
 * What the browser launcher keeps of the setup environment: the installation settings, where each Agent CLI keeps its login,
 * and what CLIs need to run. USER lets Claude Code find its macOS keychain login; it is an account name, not a credential.
 * The browser's PATH, Node options and ALCHEMY_* variables are not authority; account credentials and tokens are never kept.
 */
export const launcherKeys = ["HOME", "USER", "PATH", "TMPDIR", "LANG", ...agentConfigKeys, ...runtimeKeys];

/** What `probe(…, { exiting: true })` returns when a service asked to stop drops the connection instead of refusing it. */
export const EXITING = Symbol("exiting");
const DROPPED = new Set<unknown>(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CLOSED"]);
/** The fields of a service's /health answer that installation management reads. */
export type ServiceHealth = { service?: string; channel?: string; version?: string; managed?: boolean; ready?: boolean; [key: string]: unknown };
const causeCode = (error: unknown): unknown => {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
};

export function createServiceControl({ dataDir, port, channel, version, fetch = globalThis.fetch, sleep = (ms: number, signal?: AbortSignal) => delay(ms, undefined, { signal }) }: {
  dataDir: string; port: number; channel: Channel; version: string; fetch?: typeof globalThis.fetch; sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>;
}) {
  const url = `http://127.0.0.1:${port}`;
  const { commands } = channel;
  const token = async () => (await readStoredConfig(dataDir, "token"))?.trim() || "";
  // Passive: asking whether a service runs must not count as the extension opening it.
  const health = async (at: number, signal?: AbortSignal) => {
    const timeout = AbortSignal.timeout(1500);
    return fetch(`http://127.0.0.1:${at}/health`, { headers: { Authorization: `Bearer ${await token()}`, "X-Reframe-Probe": "passive" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: "error" });
  };
  // Services before the dev channel report none, and they were all the release.
  const channelOf = (health: ServiceHealth): Channel => (health.channel && Object.hasOwn(channels, health.channel) ? channels[health.channel as ChannelName] : channels.release);

  /**
   * This installation's service health, or null once the port refuses connections. With `exiting`, for a service already
   * asked to stop, a dropped connection returns EXITING: an exiting service may drop a connection it accepted.
   */
  async function probe(signal?: AbortSignal): Promise<ServiceHealth | null>;
  async function probe(signal: AbortSignal | undefined, options: { exiting: boolean }): Promise<ServiceHealth | null | typeof EXITING>;
  async function probe(signal?: AbortSignal, { exiting = false } = {}): Promise<ServiceHealth | null | typeof EXITING> {
    signal?.throwIfAborted();
    let response;
    try { response = await health(port, signal); }
    catch (error) {
      signal?.throwIfAborted();
      if (causeCode(error) === "ECONNREFUSED") return null;
      if (exiting && DROPPED.has(causeCode(error))) return EXITING;
      throw new Error(`无法确认 ${url} 的状态，未启动或停止任何现有服务。`, { cause: error });
    }
    if (!response.ok) throw new Error(`端口 ${port} 已被其他服务或另一份 QC-Reframe 安装占用，未改动现有服务。`);
    const value = await response.json() as ServiceHealth;
    if (value.service !== "qc-alchemy") throw new Error(`端口 ${port} 已占用；可能是旧版服务，请先从原终端停止它。`);
    const running = channelOf(value);
    if (running !== channel) throw new Error(`端口 ${port} 正运行同一数据目录的${running.shortName}服务，未改动它。请先运行 ${running.commands.stop}，或换用默认端口。`);
    return value;
  }

  // One service per data folder: a service of the other channel, or on another port, may already serve this folder.
  // It answers with this folder's token, which proves it is ours to report; it is never stopped from here.
  async function assertDataDirFree(signal?: AbortSignal) {
    const record = await readServiceRecord(storagePaths(dataDir).runtime);
    if (!record || record.port === port) return;
    let value: ServiceHealth | undefined;
    try {
      const response = await health(record.port, signal);
      if (response.ok) value = await response.json() as ServiceHealth;
    } catch { signal?.throwIfAborted(); }
    if (value?.service !== "qc-alchemy") return;
    const running = channelOf(value);
    throw new Error(`数据目录 ${dataDir} 正由${running.shortName}服务（端口 ${record.port}）使用，同一数据目录同时只能运行一个服务。请先运行 ${running.commands.stop}${record.port === running.port ? "" : `（带 ALCHEMY_PORT=${record.port}）`}，再重试。`);
  }

  /**
   * What starting should do about a service that answered probe(): reuse one of this version, or replace a managed one of
   * any other version after preflight, so a failed check leaves it running. Replacing a newer one is how a rolled-back
   * installation starts its previous version again.
   */
  function runningService(existing: ServiceHealth | null) {
    if (!existing) return "absent";
    if (existing.version !== version) {
      if (!existing.managed) throw new Error(`已运行 ${existing.version}，当前文件为 ${version}。此服务由原终端启动，请在原终端按 Ctrl+C 停止后再运行 ${commands.start}。`);
      return "replace";
    }
    if (!existing.ready) throw new Error("服务已运行，但 Alchemy skill 未就绪。请先停止服务并运行 npm run doctor。");
    return "current";
  }

  /** Asks this installation's managed service to stop and waits until its port refuses connections. */
  async function stop(signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(5000);
    const response = await fetch(`${url}/shutdown`, {
      method: "POST", headers: { Authorization: `Bearer ${await token()}` }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const value = await response.json() as { error?: string };
    if (!response.ok) throw new Error(value.error || "停止失败");
    for (let i = 0; i < 20; i++) { if (!await probe(signal, { exiting: true })) return; await sleep(100, signal); }
    throw new Error("停止请求已发送，但服务尚未退出，请检查 npm run status。");
  }

  return { url, token, probe, assertDataDirFree, runningService, stop };
}
