export type PromptLanguage = "zh" | "en";
export type GenerationRequest = {
  language: PromptLanguage;
  aspectRatio?: { width: number; height: number };
  imageSize?: { width: number | null; height: number | null };
};

export const PROMPT_LANGUAGES: readonly PromptLanguage[];
export const ASPECT_RATIO_RULE: string;
export function validAspectRatio(value: unknown): boolean;
export function admitGenerationRequest(body?: Record<string, any>): GenerationRequest;
export const MAX_GENERATION_COUNT: number;
export const GENERATION_COUNT_RULE: string;
export function admitGenerationCount(value: unknown): number;
export function admitAutoGeneration(value: unknown): GenerationRequest;
