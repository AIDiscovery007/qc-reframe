import type { PromptLanguage } from "./generation-request.mjs";

type PromptFields = { promptZh?: unknown; promptEn?: unknown } | null | undefined;
export const PROMPT_FIELDS: Readonly<{ zh: "promptZh"; en: "promptEn" }>;
export const LANGUAGE_NAMES: Readonly<Record<PromptLanguage, string>>;
export function promptText(result: PromptFields, language: PromptLanguage): string;
export function hasPrompt(result: PromptFields, language: PromptLanguage): boolean;
export function promptLanguages(result: PromptFields): PromptLanguage[];
export function otherLanguage(language: PromptLanguage): PromptLanguage;
export function missingPromptMessage(language: PromptLanguage): string;
