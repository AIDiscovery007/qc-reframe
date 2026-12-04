import type { GenerationChannel } from "./generation-settings";
import type { ServiceStatus } from "./service-health";

const channels: Record<string, string> = { codex: "Codex 内置", magpie: "Magpie", openai: "OpenAI 兼容", gemini: "Gemini" };

/**
 * The reverse Agent with its model and effort, and the image channel, as the sidebar names them. Null while the
 * service is offline or no health snapshot has set the channel, so nothing stale or guessed is shown.
 */
export function runtimeSummary(service: ServiceStatus, channel: GenerationChannel) {
  if (!service.connected || !channel.provider) return null;
  const model = service.selectedModel ? [service.selectedModel, service.reasoningEffort].filter(Boolean).join(" · ") : "未选择模型";
  return { reverse: `${service.reverseAgentLabel} · ${model}`, generation: channels[channel.provider] ?? channel.provider };
}
