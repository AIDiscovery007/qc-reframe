// Request parsing and image validation shared by every HTTP route.
import { imageFormat, parseImageDataUrl } from "../lib/creation-modes.mjs";
export const MAX_IMAGE = 8 * 1024 * 1024;
export const MAX_BODY = 24 * 1024 * 1024;
export const bad = (message, status = 400) =>
  Object.assign(new Error(message), { status });
export function sourceUrlFor(value) {
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol)) {
      url.search = "";
      url.hash = "";
      return url.href;
    }
  } catch {}
  return "";
}

export async function readBody(req) {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw bad("Content-Type must be application/json", 415);
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw bad("请求过大", 413);
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw bad("无效 JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("无效请求");
  return body;
}

export function decodeImage(dataUrl) {
  if (typeof dataUrl !== "string" || dataUrl.length > MAX_BODY)
    throw bad("图片过大，最多 8 MB");
  const image = parseImageDataUrl(dataUrl);
  if (!image) throw bad(imageFormat(dataUrl) ? "图片编码无效，请重新上传" : "仅支持 PNG、JPEG、WebP 图片");
  const bytes = Buffer.from(image.data, "base64");
  if (!bytes.length || bytes.length > MAX_IMAGE)
    throw bad("图片为空或超过 8 MB");
  const signatures = {
    png: bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    jpeg: bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255,
    webp:
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WEBP",
  };
  if (!signatures[image.format]) throw bad("图片内容与格式不匹配");
  return { bytes, extension: image.format };
}

// Subjects arrive already admitted by lib/creation-modes.mjs; this only decodes their images.
export const decodeSubjects = (subjects) => subjects.map(({ id, role, detail, subjectImage }) => ({ id, role, detail, ...decodeImage(subjectImage) }));
