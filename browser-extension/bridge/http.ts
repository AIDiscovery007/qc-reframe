// Request parsing and image validation shared by every HTTP route.
import type { IncomingMessage } from "node:http";
import { admitImageDataUrl, type AdmittedSubject, type Fields, type ImageFormat } from "../lib/creation-modes.ts";
import type { DecodedSubject, ImageBytes } from "./types.ts";
export const MAX_IMAGE = 8 * 1024 * 1024;
export const MAX_BODY = 24 * 1024 * 1024;
export const bad = (message: string, status = 400): Error & { status: number } =>
  Object.assign(new Error(message), { status });
export function sourceUrlFor(value: unknown): string {
  try {
    const url = new URL(String(value));
    if (["http:", "https:"].includes(url.protocol)) {
      url.search = "";
      url.hash = "";
      return url.href;
    }
  } catch { /* Not a URL: there is no source address to keep. */ }
  return "";
}

/** A request's JSON object body; routes admit each field before using it. */
export async function readBody(req: IncomingMessage): Promise<Fields> {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw bad("Content-Type must be application/json", 415);
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw bad("请求过大", 413);
    chunks.push(chunk);
  }
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { throw bad("无效 JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw bad("无效请求");
  return body as Fields;
}

export function decodeImage(dataUrl: unknown): ImageBytes {
  if (typeof dataUrl !== "string" || dataUrl.length > MAX_BODY)
    throw bad("图片过大，最多 8 MB");
  const image = admitImageDataUrl(dataUrl);
  return checkImage(Buffer.from(image.data, "base64"), image.format);
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
/** The format the bytes start as: `png`, `jpeg` or `webp`, or undefined for anything else. */
export function imageBytesFormat(bytes: Buffer): ImageFormat | undefined {
  if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return "png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpeg";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "webp";
  return undefined;
}

/** Image bytes, decoded now or read from storage, are within 8 MB and start as the format they claim; returns `{ bytes, extension }`. */
export function checkImage(bytes: Buffer, format: unknown): ImageBytes {
  if (!bytes.length || bytes.length > MAX_IMAGE)
    throw bad("图片为空或超过 8 MB");
  const actual = imageBytesFormat(bytes);
  if (!actual || actual !== format) throw bad("图片内容与格式不匹配");
  return { bytes, extension: actual };
}

// Subjects arrive already admitted by lib/creation-modes.ts; this only decodes their images.
export const decodeSubjects = (subjects: AdmittedSubject[]): DecodedSubject[] => subjects.map(({ id, role, detail, subjectImage }) => ({ id, role, detail, ...decodeImage(subjectImage) }));
