import { validImageSize } from '../lib/image-size.ts';
import { magpieBaseUrl, magpieHeaders } from './magpie.ts';
import { readFile, stat } from 'node:fs/promises';
import sharp from 'sharp';
import { attachmentProblem, orderImages } from '../lib/creation-modes.ts';
import type { AspectRatio, GeneratedImage, GenerationRequest, ImageFormat, ImageSize } from './types.ts';
import { isRecord, parseJson } from '../lib/unknown-value.ts';

/** An API generation's channel settings as admitted; checked again here before any request. */
export type ImageApiSettings = { provider?: unknown; baseUrl?: unknown; apiKey?: unknown; model?: unknown };
type SafeFailure = Error & { imageApiSafe?: boolean; magpieSafe?: boolean };
/** The fields of an Images API or Gemini reply this module reads; each is checked before use. */

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 30 * 1024 * 1024;
const ERROR_BODY_BYTES = 16 * 1024;
const REASON_CHARS = 200;
const RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
const failure = (message: string) => Object.assign(new Error(message), { imageApiSafe: true });

/** A generation or catalog API address: HTTPS, or HTTP on loopback, without credentials, query or fragment. */
export function apiEndpoint(baseUrl: unknown): string {
  let url: URL;
  try { url = new URL(String(baseUrl)); } catch { throw failure('生图 API 地址无效'); }
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(url.protocol === 'http:' && (['localhost', '[::1]'].includes(url.hostname) || /^127\.\d+\.\d+\.\d+$/.test(url.hostname)))))
    throw failure('生图 API 地址须使用 HTTPS（本机服务可使用 HTTP），且不能包含凭据、查询参数或片段');
  return url.href.replace(/\/+$/, '');
}

async function imageResult(bytes: Buffer): Promise<GeneratedImage & { extension: ImageFormat }> {
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw failure('生图图片为空或超过 20 MB');
  try {
    const image = sharp(bytes, { limitInputPixels: 40_000_000, failOn: 'warning' });
    const { format, pages, width, height } = await image.metadata();
    if ((format !== 'png' && format !== 'jpeg' && format !== 'webp') || (pages || 1) > 1 || !width || !height) throw new Error();
    await image.stats();
    return { bytes, extension: format, outputSize: { width, height } };
  } catch { throw failure('生图图片无效，仅支持可解码的 PNG、JPEG 或 WebP 静态图片'); }
}

/**
 * The reason a generation API gave for refusing, for the user to act on (a relay saying a key's group has no account for
 * the model, say). Only a JSON body of at most 16 KB is read, only its `error.message` / `error` / `message` string is
 * taken, the key is masked, control characters go and the text is cut to 200 characters; any other body gives nothing.
 */
async function refusalReason(response: Response, apiKey: unknown): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  try {
    const chunks: Uint8Array[] = []; let length = 0;
    for (let read = await reader.read(); !read.done; read = await reader.read()) {
      length += read.value.length;
      if (length > ERROR_BODY_BYTES) return '';
      chunks.push(read.value);
    }
    const body = JSON.parse(Buffer.concat(chunks, length).toString('utf8')) as { error?: unknown; message?: unknown } | null;
    const nested = body?.error && typeof body.error === 'object' ? (body.error as { message?: unknown }).message : undefined;
    const reason = [nested, body?.error, body?.message].find((value): value is string => typeof value === 'string' && value.trim() !== '');
    if (!reason) return '';
    const masked = typeof apiKey === 'string' && apiKey ? reason.replaceAll(apiKey, '[已隐藏]') : reason;
    const text = masked.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim();
    return text.length > REASON_CHARS ? `${text.slice(0, REASON_CHARS)}…` : text;
  } catch { return ''; } finally { await reader.cancel().catch(() => {}); }
}

/** A response's body within `limit`; a refusal throws with its status, plus the API's own reason when `apiKey` is given. */
async function responseBytes(response: Response, limit: number, refusal?: { apiKey: unknown }): Promise<Buffer> {
  if (!response.ok) {
    const reason = refusal ? await refusalReason(response, refusal.apiKey) : (await response.body?.cancel(), '');
    const help = response.status === 401 || response.status === 403 ? '请检查 API Key 和模型权限'
      : response.status === 429 ? '额度不足或请求过于频繁，请稍后重试'
      : response.status === 400 || response.status === 404 ? '请检查地址、模型及其生图/附图能力' : '请稍后重试';
    throw failure(`生图 API 请求失败（HTTP ${response.status}），${help}${reason ? `。服务返回：${reason}` : ''}`);
  }
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel(); throw failure('生图 API 响应超过大小限制');
  }
  const chunks: Uint8Array[] = []; let length = 0;
  if (!response.body) throw failure('生图 API 返回空响应');
  // Node's web streams are async iterable; the DOM library types do not say so.
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    length += chunk.length;
    if (length > limit) throw failure('生图 API 响应超过大小限制');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

/** The image a provider reply carries: the Images API's first `data` entry, or Gemini's first non-thought inline image. */
function replyImage(reply: unknown, imagesApi: boolean): Record<string, unknown> | undefined {
  if (!isRecord(reply)) return undefined;
  if (imagesApi) {
    const entries: unknown[] = Array.isArray(reply.data) ? reply.data : [];
    return isRecord(entries[0]) ? entries[0] : undefined;
  }
  const candidates: unknown[] = Array.isArray(reply.candidates) ? reply.candidates : [];
  const candidate = candidates[0];
  const content = isRecord(candidate) ? candidate.content : undefined;
  const parts: unknown[] = isRecord(content) && Array.isArray(content.parts) ? content.parts : [];
  const part = parts.find(value => isRecord(value) && value.inlineData && !value.thought);
  return isRecord(part) && isRecord(part.inlineData) ? part.inlineData : undefined;
}

function base64Image(data: unknown): Buffer {
  if (typeof data !== 'string' || data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
    throw failure('生图 API 返回的图片编码无效或超过 20 MB');
  return Buffer.from(data, 'base64');
}

export async function runImageApi({ settings, mode, imagePath, subjectImagePath, subjectImagePaths, subjects, referenceIndex, prompt, negativePrompt, aspectRatio, imageSize, signal, onProgress, fetchImpl = fetch, timeoutMs = 300_000 }: GenerationRequest & {
  settings: ImageApiSettings; aspectRatio?: AspectRatio; imageSize?: ImageSize; fetchImpl?: typeof fetch; timeoutMs?: number;
}): Promise<GeneratedImage> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, timeoutMs);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (signal?.aborted) cancel();
    controller.signal.throwIfAborted();
    const { provider, baseUrl, apiKey, model } = { ...settings };
    const magpie = provider === 'magpie', imagesApi = provider !== 'gemini';
    if (typeof provider !== 'string' || !['openai', 'gemini', 'magpie'].includes(provider) || (!magpie && (typeof apiKey !== 'string' || !apiKey.trim())) || typeof model !== 'string' || !model.trim())
      throw failure('请先在设置中完整配置生图 API');
    const base = magpie ? magpieBaseUrl(baseUrl) : apiEndpoint(baseUrl);
    if (magpie && aspectRatio !== undefined) throw failure('Magpie 使用像素尺寸，不接受宽高比例');
    if (!validImageSize(imageSize) || (!magpie && imageSize !== undefined)) throw failure('像素尺寸仅用于 Magpie，宽高须为 1–10000 整数且总像素不超过 40000000');
    if (typeof prompt !== 'string' || !prompt.trim() || /\[SUBJECT\]/i.test(prompt)) throw failure('请先补充主体并重新逆向，再生成图片');
    if (aspectRatio && (!Number.isInteger(aspectRatio.width) || !Number.isInteger(aspectRatio.height) || aspectRatio.width < 1 || aspectRatio.height < 1 || aspectRatio.width > 10000 || aspectRatio.height > 10000))
      throw failure('生图宽高比例无效');
    const attachment = attachmentProblem(mode, { reference: imagePath, subject: subjectImagePath, subjectPaths: subjectImagePaths, subjects });
    if (attachment) throw failure(attachment);
    // 完整复刻：文生图不附图；原图编辑只附原图作为编辑底图。
    const order = mode === 'recreate' ? { images: imagePath ? [imagePath] : [], subjectNumbers: [], referenceIndex: 0 } : orderImages(imagePath, subjectImagePaths || (subjectImagePath ? [subjectImagePath] : []), referenceIndex);
    let text = `${prompt}${negativePrompt ? `\n\n排除项 / Negative prompt:\n${negativePrompt}` : ''}`;
    if (order.images.length) {
      text += mode === 'recreate' ? '\n图 1 为待编辑的原图，只按提示词修改指定内容。'
        : mode === 'session' ? '\n图 1 仅为风格参考，创作内容以提示词为准。'
        : !order.subjectNumbers.length ? '\n图 1 为参考图，各图保留项与迁移项以提示词为准。'
        : `\n图 ${order.referenceIndex + 1} 为参考模板；${order.subjectNumbers.map(number => `图 ${number}`).join('、')} 为主体。各图保留项与迁移项以提示词为准。`;
      if (subjects) text += `\n当前图片分工：${JSON.stringify(subjects.map(({ id, role, detail }, index) => ({ image: order.subjectNumbers[index], id, role, detail })))}`;
    }
    const ratio = aspectRatio ? aspectRatio.width / aspectRatio.height : 1;
    const size = magpie ? (imageSize ? `${imageSize.width}x${imageSize.height}` : undefined) : ratio > 1 ? '1536x1024' : ratio < 1 ? '1024x1536' : '1024x1024';
    const imageRatio = RATIOS.reduce((best, current) => {
      const value = (entry: string) => { const [w = 1, h = 1] = entry.split(':').map(Number); return Math.abs(Math.log(w / h / ratio)); };
      return value(current) < value(best) ? current : best;
    });
    const images: GeneratedImage[] = [];
    for (const path of order.images) {
      controller.signal.throwIfAborted();
      if ((await stat(path)).size > MAX_IMAGE_BYTES) throw failure('输入图片超过 20 MB');
      images.push(await imageResult(await readFile(path, { signal: controller.signal })));
    }
    controller.signal.throwIfAborted();
    let url: string, body: FormData | string, headers: Record<string, string>;
    if (imagesApi) {
      url = `${base}/images/${images.length ? 'edits' : 'generations'}`;
      headers = magpie ? { ...magpieHeaders } : { Authorization: `Bearer ${String(apiKey)}` };
      if (images.length) {
        const form = body = new FormData();
        form.set('model', model); form.set('prompt', text); form.set('n', '1'); if (size) form.set('size', size);
        images.forEach(({ bytes, extension }, index) => form.append('image[]', new Blob([new Uint8Array(bytes)], { type: `image/${extension}` }), `image-${index + 1}.${extension}`));
      } else {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify({ model, prompt: text, n: 1, ...(size ? { size } : {}) });
      }
    } else {
      url = `${base}/models/${encodeURIComponent(model.replace(/^models\//, ''))}:generateContent`;
      headers = { 'x-goog-api-key': String(apiKey), 'Content-Type': 'application/json' };
      body = JSON.stringify({ contents: [{ role: 'user', parts: [{ text }, ...images.map(({ bytes, extension }) => ({ inlineData: { mimeType: `image/${extension}`, data: bytes.toString('base64') } }))] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'], ...(aspectRatio ? { imageConfig: { aspectRatio: imageRatio } } : {}) } });
    }
    onProgress?.({ stage: '正在请求生图 API…' });
    controller.signal.throwIfAborted();
    const response = await fetchImpl(url, { method: 'POST', redirect: 'error', signal: controller.signal, headers, body });
    // Provider JSON: only the fields read below are used, each checked first.
    let data: unknown;
    try { data = parseJson((await responseBytes(response, MAX_RESPONSE_BYTES, { apiKey })).toString('utf8')); }
    catch (error) { if ((error as SafeFailure).imageApiSafe) throw error; throw failure('生图 API 返回的响应不是有效 JSON'); }
    controller.signal.throwIfAborted();
    const item = replyImage(data, imagesApi);
    if (!item) throw failure('生图 API 未返回图片，请检查模型是否支持生图或调整触发安全限制的提示词');
    let bytes: Buffer;
    if (imagesApi && !item.b64_json && item.url) {
      let download: URL;
      try { download = new URL(typeof item.url === 'string' ? item.url : ''); } catch { throw failure('生图 API 返回的图片地址无效'); }
      if (download.protocol !== 'https:' || download.username || download.password) throw failure('生图 API 图片地址须使用无凭据 HTTPS');
      onProgress?.({ stage: '正在下载生成图片…' });
      controller.signal.throwIfAborted();
      bytes = await responseBytes(await fetchImpl(download.href, { redirect: 'error', signal: controller.signal }), MAX_IMAGE_BYTES);
    } else bytes = base64Image(imagesApi ? item.b64_json : item.data);
    const output = await imageResult(bytes);
    controller.signal.throwIfAborted();
    return { ...output, ...(magpie && isRecord(data) && typeof data.model === 'string' ? { gatewayReportedModel: data.model.replace(/[\p{Cc}\u2028\u2029]/gu, '').slice(0, 256) } : {}),
      revisedPrompt: typeof item?.revised_prompt === 'string' ? (typeof apiKey === 'string' && apiKey ? item.revised_prompt.replaceAll(apiKey, '[已隐藏]') : item.revised_prompt).slice(0, 100_000) : undefined };
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error('生图已取消'), { name: 'AbortError' });
    if (controller.signal.aborted) throw failure('生图 API 请求超时，请稍后重试');
    if ((error as SafeFailure).imageApiSafe || (error as SafeFailure).magpieSafe) throw error;
    throw failure('生图 API 连接失败，请检查地址和网络后重试');
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
}
