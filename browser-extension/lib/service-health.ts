import type { CliStatus } from "./agent-cli";
import { newerVersion } from "./release-version.ts";
import type { ChannelToken, GenerationHealth } from "./generation-settings";
import type { SurfaceStore } from "./surface-store";
import type { Project } from "./types";

export type ServiceHealth = GenerationHealth & {
  version: string; agent: string; agentLabel?: string; reasoningEffort?: string | null; ready: boolean; serviceReady: boolean; skill: string; active: number; visibleActive: number;
  hiddenProjectIds: string[]; projectsRevision: string; modelBusy?: boolean; cliBusy?: boolean; cli?: CliStatus | null;
};
/** What the surface shows about the local service, its reverse Agent and model. */
export type ServiceStatus = {
  connected: boolean; connectionText: string; cliBusy: boolean; cliStatus?: CliStatus | null;
  modelBusy: boolean; reverseAgent: string; reverseAgentLabel: string; selectedModel: string | null; reasoningEffort: string | null; serviceVersion: string | null;
};
export const initialServiceStatus: ServiceStatus = {
  connected: false, connectionText: "正在连接本机服务…", cliBusy: false, modelBusy: false, reverseAgent: "codex", reverseAgentLabel: "Codex", selectedModel: null, reasoningEffort: null, serviceVersion: null,
};

/**
 * Polls bridge health while the surface is visible and refetches the open project whenever the bridge's
 * project revision moves. A health read under a superseded image-settings token is discarded whole;
 * activity and project updates are fenced by `projectRevision`, so an older poll never overwrites a
 * local mutation that started after it. A service older than the extension is not supported: only its version is
 * read, so the surface can ask for the upgrade instead of failing on fields that service never sends. Every round that
 * finishes, failed or not, records `healthPolled` for this project, which the first restore waits for. Returns the
 * effect cleanup.
 */
export function pollServiceHealth(store: SurfaceStore, io: {
  query<T>(path: string): Promise<T>;
  request<T>(message: Record<string, unknown>): Promise<T>;
  pollWhileVisible(poll: () => Promise<number>): () => void;
  extensionVersion: string;
  generation: { token(): ChannelToken; apply(health: GenerationHealth, token: ChannelToken): boolean; current(token: ChannelToken): boolean };
}, projectId?: string) {
  const setStatus = (patch: Partial<ServiceStatus>) => store.update(({ service }) => ({ service: { ...service, ...patch } }));
  const setPaired = () => store.update(({ preferences }) => preferences.paired ? {} : { preferences: { ...preferences, paired: true } });
  let cancelled = false;
  let fetchedRevision: string | undefined;
  const stop = io.pollWhileVisible(async () => {
    const revision = store.projectRevision.current;
    const token = io.generation.token();
    let delay = 10_000;
    try {
      const health = await io.query<ServiceHealth>("/health");
      if (cancelled) return delay;
      if (newerVersion(io.extensionVersion, health.version)) {
        setPaired();
        setStatus({ connected: true, connectionText: "已连接 · 本机服务需升级", serviceVersion: health.version });
        return delay;
      }
      if (!io.generation.apply(health, token)) return delay;
      setPaired();
      if (revision === store.projectRevision.current)
        store.update({ serviceBusy: health.active > 0, activeCount: health.visibleActive, hiddenProjectIds: health.hiddenProjectIds });
      setStatus({ connected: health.serviceReady, cliBusy: !!health.cliBusy, cliStatus: health.cli, modelBusy: !!health.modelBusy,
        reverseAgent: health.agent, reverseAgentLabel: health.agentLabel || health.agent, selectedModel: health.model || null,
        reasoningEffort: health.model && health.reasoningEffort || null, serviceVersion: health.version,
        connectionText: health.ready ? `已连接 · ${health.skill}` : "未找到图片逆向技能" });
      delay = health.active || health.modelBusy || health.cliBusy ? 2000 : 10_000;
      const nextRevision = health.projectsRevision;
      if (!store.deletingProjects.current) store.update({ dataRevision: nextRevision });
      if (projectId && !store.deletingProjects.current && nextRevision !== fetchedRevision) {
        const saved = store.getState().project;
        const value = await io.request<Project | { unchanged: true; revision: string }>({ type: "alchemy:project", id: projectId,
          revision: saved?.id === projectId ? saved.revision : undefined });
        if (!cancelled && revision === store.projectRevision.current) {
          if (!("unchanged" in value)) store.update({ project: value });
          fetchedRevision = nextRevision;
        }
      }
    } catch (e) {
      if (!cancelled && revision === store.projectRevision.current && io.generation.current(token))
        setStatus({ connected: false, connectionText: (e as Error).message });
    } finally {
      if (!cancelled) store.update({ healthPolled: projectId || "" });
    }
    return delay;
  });
  return () => { cancelled = true; stop(); };
}
