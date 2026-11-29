export type PromptLanguage = "zh" | "en";
export type GenerationRequest = {
  language: PromptLanguage;
  aspectRatio?: { width: number; height: number };
  imageSize?: { width: number | null; height: number | null };
};

export const PROMPT_LANGUAGES: readonly PromptLanguage[];
export function validAspectRatio(value: unknown): boolean;
export function admitGenerationRequest(body?: Record<string, any>): GenerationRequest;
export function admitAutoGeneration(value: unknown): GenerationRequest;
