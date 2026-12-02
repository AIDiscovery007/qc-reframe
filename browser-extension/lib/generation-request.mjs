// 生图要求 Generation Request：一次生图的提示词语言与尺寸要求（宽高比例或像素尺寸，二选一，也可都不填）。
// 界面、扩展后台与本机服务共用这一份规则与提示；当前渠道收比例还是像素尺寸、像素尺寸如何归一化，由本机服务按生图设置决定。
import { validImageSizeRequest } from "./image-size.mjs";

export const PROMPT_LANGUAGES = Object.freeze(["zh", "en"]);
const FIELDS = ["language", "aspectRatio", "imageSize"];
const MAX_SIDE = 10000, MAX_RATIO = 20;
/** The aspect ratio rule in words: the refusal message, and the hint beside custom ratio fields. */
export const ASPECT_RATIO_RULE = `宽高须为 1–${MAX_SIDE} 的整数，比例须在 1:${MAX_RATIO} 至 ${MAX_RATIO}:1 之间`;

const fail = message => Object.assign(new Error(message), { status: 400 });

/** 宽高比例：宽、高为 1–10000 的整数，比例在 1:20 至 20:1 之间；undefined 表示不指定。 */
export const validAspectRatio = value => value === undefined || !!value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).every(key => key === "width" || key === "height")
  && [value.width, value.height].every(side => Number.isInteger(side) && side >= 1 && side <= MAX_SIDE)
  && value.width / value.height >= 1 / MAX_RATIO && value.width / value.height <= MAX_RATIO;

/**
 * Admit the language and size requirement of a request; its other fields belong to their own rules and are ignored here.
 * Throws `Error` with `status: 400` and one message per rule. Returns a copy holding only these fields;
 * an automatic pixel size (`null`) is left out, as the local service treats it the same as none.
 */
export function admitGenerationRequest({ language, aspectRatio, imageSize } = {}) {
  if (!PROMPT_LANGUAGES.includes(language)) throw fail("无效提示词语言");
  if (!validImageSizeRequest(imageSize)) throw fail("像素尺寸须为宽高数字或自动");
  if (!validAspectRatio(aspectRatio)) throw fail(ASPECT_RATIO_RULE);
  if (aspectRatio !== undefined && imageSize !== undefined) throw fail("不能同时填写比例和像素尺寸");
  return {
    language,
    ...(aspectRatio ? { aspectRatio: { width: aspectRatio.width, height: aspectRatio.height } } : {}),
    ...(imageSize ? { imageSize: { width: imageSize.width, height: imageSize.height } } : {}),
  };
}

/** 一次手动生图最多生成的张数；每张是一次独立的生图调用。 */
export const MAX_GENERATION_COUNT = 8;
export const GENERATION_COUNT_RULE = `生图数量须为 1–${MAX_GENERATION_COUNT} 的整数`;

/** 一次手动生图的张数：1–8 的整数，缺省为 1。批量复刻和逆向后的自动生图不接受张数，只生成一张。 */
export function admitGenerationCount(value) {
  if (value === undefined) return 1;
  if (!Number.isInteger(value) || value < 1 || value > MAX_GENERATION_COUNT) throw fail(GENERATION_COUNT_RULE);
  return value;
}

/** 自动生图（逆向完成后接着生图）只带生图要求本身，其他形状或字段一律拒绝。 */
export function admitAutoGeneration(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !FIELDS.includes(key))) throw fail("无效自动生图参数");
  return admitGenerationRequest(value);
}
