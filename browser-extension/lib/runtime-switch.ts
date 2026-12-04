import { agentQuery, type AgentCatalog, type AgentId } from "./agents.ts";
import type { GenerationChannel } from "./generation-settings";
import type { ServiceStatus } from "./service-health";
import type { ImageProvider, ImageSettings, ModelCatalog } from "./types";

const channels: Record<ImageProvider, string> = { codex: "Codex 内置", magpie: "Magpie", openai: "OpenAI 兼容", gemini: "Gemini" };
const channelLabel = (provider: string) => provider in channels ? channels[provider as ImageProvider] : provider;

/**
 * The reverse Agent with its model and effort, and the image channel, as the switchers name them. Null while the
 * service is offline or no health snapshot has set the channel, so nothing stale or guessed is shown.
 */
export function runtimeSummary(service: ServiceStatus, channel: GenerationChannel) {
  if (!service.connected || !channel.provider) return null;
  const model = service.selectedModel ? [service.selectedModel, service.reasoningEffort].filter(Boolean).join(" · ") : "未选择模型";
  return { reverse: `${service.reverseAgentLabel} · ${model}`, generation: channelLabel(channel.provider) };
}

/** Every image channel, in settings order; one that is not configured enough to generate is not ready. */
export function channelOptions(settings: ImageSettings) {
  return (Object.keys(channels) as ImageProvider[]).map(id => {
    const ready = id === "codex" ? true : id === "magpie" ? !!settings.configs.magpie?.model
      : !!settings.configs[id].model && settings.configs[id].hasApiKey;
    return { id, label: channels[id], ready };
  });
}

export type RuntimeChoice = { agent: AgentId; model: string; reasoningEffort?: string };

/** Whether an Agent's catalog already has this model, and this effort when one is named, verified. */
const verified = (catalog: ModelCatalog, choice: RuntimeChoice) =>
  catalog.selected === choice.model && (!choice.reasoningEffort || catalog.reasoningEffort === choice.reasoningEffort);

/**
 * Makes a choice the reverse configuration. A model or effort that Agent has not verified is verified first, which
 * sends one short real request; only after it succeeds does the Agent become the selected one, so a failure leaves
 * the Agent and every model selection as they were. `current` is the Agent selected when the user chose.
 */
export async function switchRuntime(io: {
  request<T>(message: Record<string, unknown>): Promise<T>;
  query<T>(path: string): Promise<T>;
  wait(ms: number): Promise<void>;
}, choice: RuntimeChoice, current: AgentId) {
  const path = `/models${agentQuery(choice.agent)}`;
  let catalog = await io.query<ModelCatalog>(path);
  if (!verified(catalog, choice)) {
    catalog = await io.request<ModelCatalog>({ type: "alchemy:model-verify", agent: choice.agent, model: choice.model, reasoningEffort: choice.reasoningEffort });
    while (catalog.verification?.status === "running") {
      await io.wait(1500);
      catalog = await io.query<ModelCatalog>(path);
    }
    if (!verified(catalog, choice))
      throw new Error(catalog.verification?.status === "failed" && catalog.verification.error || "模型验证未通过，原配置保留。");
  }
  if (choice.agent !== current) await io.request<AgentCatalog>({ type: "alchemy:agent-select", agent: choice.agent });
}
