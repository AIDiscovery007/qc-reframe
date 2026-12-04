import { requestedImageSize, normalizeMagpieSize } from "../lib/image-size.ts";
import { admitGenerationRequest, type GenerationRequest } from "../lib/generation-request.ts";
import { bad } from "./http.ts";
import type { Fields } from "../lib/creation-modes.ts";
import type { ImageSettingsStore } from "./image-settings.ts";
import type { ServiceGate } from "./service-gate.ts";
import type { Feature } from "./compatibility.ts";
import type { MagpieModel } from "./magpie.ts";
import type { Batch, GenerationSettings, SizeSnapshot } from "./types.ts";

/** What an accepted generation keeps: the channel it runs on and, for Magpie, the size it submits. */
export type PreparedGeneration = { modelSettings: GenerationSettings; sizeSnapshot: SizeSnapshot | undefined };
export type GenerationPreparation = ReturnType<typeof createGenerationPreparation>;

// The generation request rules are shared with the extension (lib/generation-request.ts); the submitted size is the service's own.
export function validateGenerationOptions(body: Fields): GenerationRequest {
  const request = admitGenerationRequest(body);
  if (body.submittedImageSize !== undefined || body.sizeRule !== undefined) throw bad("提交尺寸和规则由本机服务计算");
  return request;
}

function validateGenerationSize(body: Fields, settings: GenerationSettings) {
  if (settings.imageProvider === "magpie") {
    if (body.aspectRatio !== undefined) throw bad("Magpie 使用像素尺寸，不接受宽高比例");
  } else if (body.imageSize !== undefined) throw bad("像素尺寸仅用于 Magpie 生图");
}

function generationSizeSnapshot(settings: GenerationSettings, value: unknown): SizeSnapshot | undefined {
  if (settings.imageProvider !== "magpie") return undefined;
  const imageSize = requestedImageSize(value);
  const { submittedImageSize, sizeRule } = normalizeMagpieSize(settings.model, imageSize);
  return { ...(imageSize ? { imageSize } : {}), submittedImageSize, sizeRule };
}

// Preparation does not admit tasks or write images. Callers keep eligibility checks
// around these steps, and check dependencies only after their image validation.
export function createGenerationPreparation({ imageSettings, generationContext, gate, magpieInspector, requireFeature }: {
  imageSettings: Pick<ImageSettingsStore, "selection">; generationContext: (options: { signal?: AbortSignal }) => Promise<GenerationSettings>; gate: Pick<ServiceGate, "assert">;
  magpieInspector: (options: { baseUrl: unknown; signal?: AbortSignal }) => Promise<{ models: MagpieModel[] }>; requireFeature: (feature: Feature) => Promise<void>;
}) {
  return {
    async prepare(body: Fields, { frozen, signal }: { frozen?: PreparedGeneration; signal?: AbortSignal } = {}): Promise<PreparedGeneration> {
      let modelSettings: GenerationSettings;
      if (frozen) modelSettings = frozen.modelSettings;
      else {
        const selected = imageSettings.selection();
        modelSettings = selected.provider === "codex" ? await generationContext({ signal }) : { ...selected, imageProvider: selected.provider };
        signal?.throwIfAborted();
        gate.assert("task");
      }
      validateGenerationSize(body, modelSettings);
      // An accepted snapshot, including legacy dimensions, is execution intent.
      const sizeSnapshot = frozen ? frozen.sizeSnapshot : generationSizeSnapshot(modelSettings, body.imageSize);
      return { modelSettings, sizeSnapshot };
    },
    async check(modelSettings: GenerationSettings, signal?: AbortSignal) {
      if (modelSettings.imageProvider === "magpie") {
        const catalog = await magpieInspector({ baseUrl: modelSettings.baseUrl, signal });
        signal?.throwIfAborted();
        if (!catalog.models.some(item => item.id === modelSettings.model)) throw bad("Magpie 生图模型已不可用，请在生图设置刷新目录并重新选择。", 409);
      }
      if (modelSettings.imageProvider) return;
      await requireFeature("generation");
    },
    /** The size a Magpie generation submits for `imageSize`; other channels take no pixel size. */
    sizeFor(modelSettings: GenerationSettings, imageSize: unknown) { return generationSizeSnapshot(modelSettings, imageSize); },
    restoreBatch(batch: Batch, modelSettings: GenerationSettings): PreparedGeneration {
      const sizeSnapshot = modelSettings.imageProvider === "magpie" ? {
        ...(batch.imageSize ? { imageSize: { ...batch.imageSize } } : {}),
        submittedImageSize: batch.sizeRule ? structuredClone(batch.submittedImageSize ?? null) : batch.imageSize || null,
        ...(batch.sizeRule ? { sizeRule: batch.sizeRule } : {}),
      } : undefined;
      if ((modelSettings.imageProvider === "openai" || modelSettings.imageProvider === "gemini") && !modelSettings.apiKey) throw bad("批次生图凭据快照已失效，请重新提交", 409);
      return { modelSettings, sizeSnapshot };
    },
  };
}
