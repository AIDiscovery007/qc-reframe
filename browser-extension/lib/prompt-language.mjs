// 提示词语种 Prompt Language：一个逆向版本已有哪些语种的提示词。新逆向只写受理时选定的一种语种，另一种为空字符串，
// 需要时由用户补译；旧版本两种都有。界面、扩展后台与本机服务共用这一份判断与提示。
import { PROMPT_LANGUAGES } from "./generation-request.mjs";

export const PROMPT_FIELDS = Object.freeze({ zh: "promptZh", en: "promptEn" });
export const LANGUAGE_NAMES = Object.freeze({ zh: "中文", en: "英文" });

/** The prompt text of one language; an empty string when the version has none. */
export const promptText = (result, language) => {
  const value = result?.[PROMPT_FIELDS[language]];
  return typeof value === "string" ? value : "";
};
export const hasPrompt = (result, language) => !!promptText(result, language).trim();
export const promptLanguages = result => PROMPT_LANGUAGES.filter(language => hasPrompt(result, language));
export const otherLanguage = language => language === "zh" ? "en" : "zh";
/** Why a version cannot be used in a language it has no prompt for. */
export const missingPromptMessage = language => `此版本还没有${LANGUAGE_NAMES[language]}提示词，请先补译。`;
