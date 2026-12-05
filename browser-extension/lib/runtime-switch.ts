import { agentQuery, type AgentCatalog, type AgentId } from "./agents.ts";
import type { GenerationChannel } from "./generation-settings";
import type { ServiceStatus } from "./service-health";
import type { ApiImageProvider, ImageProvider, ImageSettings, ModelCatalog } from "./types";

const channels: Record<ImageProvider, string> = { codex: "Codex 内置", magpie: "Magpie", openai: "OpenAI 兼容", gemini: "Gemini" };
const channelLabel = (provider: string) => provider in channels ? channels[provider as ImageProvider] : provider;

/**
 * The reverse Agent with its model and effort, and the image channel, as the switchers name them. Null while the
 * service is offline or no health snapshot has set the channel, so nothing stale or guessed is shown.
 */
export function runtimeSummary(service: ServiceStatus, channel: GenerationChannel) {
  if (!service.connected || !channel.provider) return null;
  const model = service.selectedModel ? [service.selectedModel, service.reasoningEffort].filter(Boolean).join(" · ") : "未选择模型";
  const api = channel.provider === "openai" || channel.provider === "gemini";
  const generation = api && channel.ready && channel.keyLabel && channel.model ? [channelLabel(channel.provider), channel.keyLabel, channel.model].join(" · ") : channelLabel(channel.provider);
  return { reverse: `${service.reverseAgentLabel} · ${model}`, generation };
}

export type ChannelKeyOption = { id: string; label: string; keyHint: string; selected: boolean; models: { id: string; selected: boolean }[] };
export type ChannelOption = { id: ImageProvider; label: string; ready: boolean; keys?: ChannelKeyOption[] };

/**
 * An API channel's keys in saved order, each with the models it lists; the selected key, and its model when that key still
 * lists it, are marked. The channel is ready only when its selected model is listed under its selected key.
 */
function apiChannel(id: ApiImageProvider, settings: ImageSettings): ChannelOption {
  const { keys, selected } = settings.configs[id];
  const options = keys.map(key => ({ id: key.id, label: key.label, keyHint: key.keyHint, selected: key.id === selected?.keyId,
    models: key.models.map(model => ({ id: model.id, selected: key.id === selected?.keyId && model.id === selected.model })) }));
  return { id, label: channels[id], ready: options.some(key => key.models.some(model => model.selected)), keys: options };
}

/** Every image channel, in menu order; one that is not configured enough to generate is not ready. */
export function channelOptions(settings: ImageSettings): ChannelOption[] {
  return (Object.keys(channels) as ImageProvider[]).map(id => id === "openai" || id === "gemini" ? apiChannel(id, settings)
    : { id, label: channels[id], ready: id === "codex" || !!settings.configs.magpie?.model });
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
