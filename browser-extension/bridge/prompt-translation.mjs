// 补译 Prompt Translation：一个逆向版本只有一种语种的提示词时，按用户要求把它译成另一种语种并补进同一版本。
// 只翻译已确认的文字（提示词，以及完整复刻原图编辑的画风锚点与元素状态），不看图、不调用工具，也不重新逆向。
// 路由在锁内用 `plan` 检查并冻结原文，释放锁后用 `translate` 调用当前 Agent，取回锁后用 `apply` 核对原文未变再写入。
import { EDIT_LIMITS, editLanguages } from "../lib/recreate-edit.mjs";
import { PROMPT_LANGUAGES } from "../lib/generation-request.mjs";
import { LANGUAGE_NAMES, PROMPT_FIELDS, hasPrompt, otherLanguage } from "../lib/prompt-language.mjs";
import { bad } from "./http.mjs";

const EDIT = { zh: { style: "styleZh", current: "currentZh" }, en: { style: "styleEn", current: "currentEn" } };
const MAX_PROMPT = 20000;
const INSTRUCTIONS = "你是图像生成提示词的翻译器。只翻译用户给出的 JSON 内容并按要求输出 JSON，不调用工具，不读取文件，不执行其他任务。";
const STYLE = {
  en: "中文技法名改用其英文原词，专名写原名并注明出处作品，段落标题译成英文。",
  zh: "技法名在中文名后括注英文原词，专名在中文名后括注原名，角色加注出处作品，段落标题译成中文。",
};

/** What one translation needs, read under the lock: the target language, the source text and the result it was read from. */
export function planTranslation(job, body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => key !== "language")) throw bad("无效补译参数");
  const target = body.language;
  if (!PROMPT_LANGUAGES.includes(target)) throw bad("无效提示词语言");
  if (job.status !== "completed" || !job.result) throw bad("请先完成提示词逆向", 409);
  if (hasPrompt(job.result, target)) throw bad(`此版本已有${LANGUAGE_NAMES[target]}提示词`, 409);
  const source = otherLanguage(target);
  if (!hasPrompt(job.result, source)) throw bad("此版本没有可补译的提示词，请重新逆向", 409);
  const profile = job.result.editProfile;
  const withProfile = editLanguages(profile).includes(source) && !editLanguages(profile).includes(target);
  const text = {
    prompt: job.result[PROMPT_FIELDS[source]],
    ...(withProfile ? { style: profile[EDIT[source].style], elements: profile.elements.map(item => ({ id: item.id, current: item[EDIT[source].current] })) } : {}),
  };
  return { jobId: job.id, target, source, text, snapshot: structuredClone(job.result) };
}

export function translationSchema(withProfile) {
  const string = { type: "string" };
  return { type: "object", additionalProperties: false,
    properties: { prompt: string, ...(withProfile ? { style: string, elements: { type: "array", items: { type: "object", additionalProperties: false,
      properties: { id: string, current: string }, required: ["id", "current"] } } } : {}) },
    required: ["prompt", ...(withProfile ? ["style", "elements"] : [])] };
}

export function translationInput({ source, target, text }) {
  return [{ type: "text", text: [
    `把下面 JSON 中的${LANGUAGE_NAMES[source]}内容完整译成${LANGUAGE_NAMES[target]}，译文用于同一张图的生成。`,
    "逐条保留全部约束、数量、比例、方位、图号、专名与否定要求，不增删、不概括、不改写含义；保留原有的段落、换行与空行结构。",
    STYLE[target],
    text.elements ? "输出 prompt、style 与 elements；elements 按原顺序逐项给出原 id 与 current 的译文。" : "输出 prompt。",
    JSON.stringify(text),
  ].join("\n") }];
}

/** Runs the translation on the given Agent as a text-only call: no images, skill or tools. */
export async function translatePrompt({ run, plan, modelSettings, cwd, dataDir, signal }) {
  const withProfile = !!plan.text.elements;
  const { text } = await run({ input: translationInput(plan), schema: translationSchema(withProfile), instructions: INSTRUCTIONS,
    probe: true, cwd, dataDir, signal, modelSettings });
  let value;
  try { value = JSON.parse(text); } catch { throw bad("补译结果格式错误，请重试", 502); }
  const ok = (item, max) => typeof item === "string" && !!item.trim() && item.length <= max;
  if (!ok(value?.prompt, MAX_PROMPT)) throw bad("补译未返回提示词，请重试", 502);
  if (withProfile && (!ok(value.style, EDIT_LIMITS.style) || !Array.isArray(value.elements) || value.elements.length !== plan.text.elements.length
    || value.elements.some((item, index) => item?.id !== plan.text.elements[index].id || !ok(item.current, EDIT_LIMITS.current))))
    throw bad("补译结果不完整，请重试", 502);
  return { prompt: value.prompt, ...(withProfile ? { style: value.style.trim(), elements: value.elements.map(item => item.current.trim()) } : {}) };
}

/** The job's result with the translation added, once the lock is back; refused when the version changed meanwhile. */
export function applyTranslation(job, plan, translated) {
  if (!job || job.id !== plan.jobId) throw bad("任务不存在", 404);
  if (JSON.stringify(job.result) !== JSON.stringify(plan.snapshot)) throw bad("提示词已在其他窗口更新，请重新补译", 409);
  const { target } = plan, profile = job.result.editProfile;
  return {
    ...job.result, [PROMPT_FIELDS[target]]: translated.prompt,
    ...(translated.elements ? { editProfile: { ...profile, [EDIT[target].style]: translated.style,
      elements: profile.elements.map((item, index) => ({ ...item, [EDIT[target].current]: translated.elements[index] })) } } : {}),
  };
}
