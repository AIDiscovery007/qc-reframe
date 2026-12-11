import { validImageSize } from '../lib/image-size.ts';
import { magpieBaseUrl, magpieHeaders } from './magpie.ts';
import { readFile, stat } from 'node:fs/promises';
import sharp from 'sharp';
import { attachmentProblem, orderImages } from '../lib/creation-modes.ts';
import { spriteAttachedPaths, spriteAttachment } from '../lib/sprite.ts';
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
/**
 * 互动精灵 asks the Images API (OpenAI-compatible, Seedream tasks and Magpie) for native alpha; transparency needs PNG.
 * Gemini takes no field for it (some gateways refuse an output mime type), so there it rides on the prompt alone.
 */
const TRANSPARENT = { background: 'transparent', output_format: 'png' } as const;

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
    return errorText(body, apiKey);
  } catch { return ''; } finally { await reader.cancel().catch(() => {}); }
}

/** The `error.message` / `error` / `message` string of a provider's error object, cleaned for the user; '' when there is none. */
function errorText(body: unknown, apiKey: unknown): string {
  if (typeof body === 'string') return cleanReason(body, apiKey);
  if (!isRecord(body)) return '';
  const nested = isRecord(body.error) ? body.error.message : undefined;
  const reason = [nested, body.error, body.message].find((value): value is string => typeof value === 'string' && value.trim() !== '');
  return reason ? cleanReason(reason, apiKey) : '';
}

/** Text from a provider or the network for the user: the key masked, control and line-separator characters gone, cut to `limit`. */
function cleanReason(reason: string, apiKey: unknown, limit = REASON_CHARS): string {
  const masked = typeof apiKey === 'string' && apiKey ? reason.replaceAll(apiKey, '[已隐藏]') : reason;
  const text = masked.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** Why a connection failed: the first system or undici error code along the cause chain, else the innermost message. */
function networkCause(error: unknown, apiKey: unknown): string {
  let message = '';
  for (let current: unknown = error, depth = 0; isRecord(current) && depth < 5; current = current.cause, depth++) {
    if (typeof current.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(current.code)) return current.code;
    if (typeof current.message === 'string' && current.message.trim()) message = current.message;
  }
  return cleanReason(message, apiKey, 80) || '未知原因';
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

/**
 * A provider's JSON reply. A body that breaks off while it is read is a connection failure (the caller names the stage);
 * only a body read whole that does not parse is invalid JSON.
 */
async function responseJson(response: Response, apiKey: unknown): Promise<unknown> {
  const bytes = await responseBytes(response, MAX_RESPONSE_BYTES, { apiKey });
  try { return parseJson(bytes.toString('utf8')); } catch { throw failure('生图 API 返回的响应不是有效 JSON'); }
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


/**
 * Seedream on apikey.fan's OpenAI-compatible endpoint runs as a gateway task: submitted once, then its status is read until it
 * ends. A synchronous request has to hold one connection open for the whole generation, which the gateway (its Nginx closes
 * after 60 s) or a proxy on the way may cut while the image is still produced and billed. The task routes are apikey.fan's own
 * extension of the Images API, so every other gateway keeps the standard synchronous endpoints.
 */
const TASK_GATEWAY = /(?:^|\.)apikey\.fan$/i;
const asyncTask = (provider: unknown, model: unknown, base: string) =>
  provider === 'openai' && typeof model === 'string' && /seedream/i.test(model) && TASK_GATEWAY.test(new URL(base).hostname);
/** Consecutive status reads lost to the network before the wait fails; a status read never resubmits the task. */
const STATUS_READ_FAILURES = 3;
/** The gateway's advice: every 3 s for the first 30 s, then every 5–8 s. */
const statusDelay = (elapsed: number) => elapsed < 30_000 ? 3000 : 6000;
const TASK_STATUSES_DONE = ['completed', 'failed', 'indeterminate'];
const TASK_PENDING = '任务可能仍在网关生成或已完成，请到 API 控制台的创作记录查看，勿重复提交';
const SUBMIT_UNKNOWN = '网关可能已受理并开始生成，请到 API 控制台的创作记录查看，勿重复提交';
/** Network failures that happen before a request leaves this machine: the gateway cannot have received the task. */
const NOT_SENT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const aborted = () => new DOMException('等待已中止', 'AbortError');
    if (signal.aborted) { reject(aborted()); return; }
    const stop = () => { clearTimeout(timer); reject(aborted()); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}

export async function runImageApi({ settings, mode, imagePath, anchorPath, templatePath, spriteFrame, spriteFacing, subjectImagePath, subjectImagePaths, subjects, referenceIndex, prompt, negativePrompt, aspectRatio, imageSize, signal, onProgress, fetchImpl = fetch, timeoutMs = 300_000, wait = pause, onTask }: GenerationRequest & {
  settings: ImageApiSettings; aspectRatio?: AspectRatio; imageSize?: ImageSize; fetchImpl?: typeof fetch; timeoutMs?: number; wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Told a submitted gateway task's ID before its status is first read, so the caller can keep it past a restart. */
  onTask?: (taskId: string) => Promise<void> | void;
}): Promise<GeneratedImage> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, timeoutMs);
  signal?.addEventListener('abort', cancel, { once: true });
  const { provider, baseUrl, apiKey, model } = { ...settings };
  // The stage a connection failure is reported against, and the gateway task once one is submitted.
  let stage = '等待响应', taskId: string | undefined;
  // A task submission that was sent but whose reply never arrived may still have been accepted, and billed, by the gateway.
  let submitted = false;
  const withTask = (message: string) => taskId ? `${message}（网关任务 ID：${taskId}）` : message;
  // Once a task is submitted, a failure here does not stop it: it may still finish, and be billed, on the gateway. Unless the
  // gateway itself settled the task, the user is sent to look it up rather than to retry, which would pay for a new task.
  const afterSubmit = (message: string) => withTask(`${message.replace(/[，,]?\s*(?:请检查地址和网络后重试|请稍后重试)/g, '')}，${TASK_PENDING}`);
  const connectionFailure = (error: unknown) => {
    const cause = networkCause(error, apiKey), message = `生图 API 连接失败（${stage}：${cause}）`;
    return failure(taskId ? afterSubmit(message) : submitted && !NOT_SENT.has(cause) ? `${message}，${SUBMIT_UNKNOWN}` : `${message}，请检查地址和网络后重试`);
  };
  try {
    if (signal?.aborted) cancel();
    controller.signal.throwIfAborted();
    const magpie = provider === 'magpie', imagesApi = provider !== 'gemini';
    if (typeof provider !== 'string' || !['openai', 'gemini', 'magpie'].includes(provider) || (!magpie && (typeof apiKey !== 'string' || !apiKey.trim())) || typeof model !== 'string' || !model.trim())
      throw failure('请先在设置中完整配置生图 API');
    const base = magpie ? magpieBaseUrl(baseUrl) : apiEndpoint(baseUrl);
    const task = asyncTask(provider, model, base);
    if (magpie && aspectRatio !== undefined) throw failure('Magpie 使用像素尺寸，不接受宽高比例');
    if (!validImageSize(imageSize) || (!magpie && imageSize !== undefined)) throw failure('像素尺寸仅用于 Magpie，宽高须为 1–10000 整数且总像素不超过 40000000');
    if (typeof prompt !== 'string' || !prompt.trim() || /\[SUBJECT\]/i.test(prompt)) throw failure('请先补充主体并重新逆向，再生成图片');
    if (aspectRatio && (!Number.isInteger(aspectRatio.width) || !Number.isInteger(aspectRatio.height) || aspectRatio.width < 1 || aspectRatio.height < 1 || aspectRatio.width > 10000 || aspectRatio.height > 10000))
      throw failure('生图宽高比例无效');
    const attachment = attachmentProblem(mode, { reference: imagePath, subject: subjectImagePath, subjectPaths: subjectImagePaths, subjects, anchor: anchorPath });
    if (attachment) throw failure(attachment);
    // 完整复刻：文生图不附图；原图编辑只附原图作为编辑底图。互动精灵：随附哪些图、按什么顺序、各是什么，
    // 由帧、朝向与是否带模板决定（lib/sprite.ts spriteAttachment）。
    const sprite = mode === 'sprite';
    const spriteImages = spriteAttachment(mode, { spriteFrame, spriteFacing, anchor: !!anchorPath, template: !!templatePath });
    if (spriteImages.problem) throw failure(spriteImages.problem);
    const order = mode === 'recreate' ? { images: imagePath ? [imagePath] : [], subjectNumbers: [], referenceIndex: 0 }
      : sprite ? { images: spriteAttachedPaths(spriteImages, { photo: imagePath, anchor: anchorPath, template: templatePath }), subjectNumbers: [], referenceIndex: 0 }
      : orderImages(imagePath, subjectImagePaths || (subjectImagePath ? [subjectImagePath] : []), referenceIndex);
    let text = `${prompt}${negativePrompt ? `\n\n排除项 / Negative prompt:\n${negativePrompt}` : ''}`;
    if (order.images.length) {
      text += sprite ? `\n${spriteImages.role}`
        : mode === 'recreate' ? '\n图 1 为待编辑的原图，只按提示词修改指定内容。'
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
      url = `${base}/images/${images.length ? 'edits' : 'generations'}${task ? '/async' : ''}`;
      headers = magpie ? { ...magpieHeaders } : { Authorization: `Bearer ${String(apiKey)}` };
      if (images.length) {
        const form = body = new FormData();
        form.set('model', model); form.set('prompt', text); form.set('n', '1'); if (size) form.set('size', size);
        if (sprite) for (const [key, value] of Object.entries(TRANSPARENT)) form.set(key, value);
        images.forEach(({ bytes, extension }, index) => form.append('image[]', new Blob([new Uint8Array(bytes)], { type: `image/${extension}` }), `image-${index + 1}.${extension}`));
      } else {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify({ model, prompt: text, n: 1, ...(size ? { size } : {}), ...(sprite ? TRANSPARENT : {}) });
      }
    } else {
      url = `${base}/models/${encodeURIComponent(model.replace(/^models\//, ''))}:generateContent`;
      headers = { 'x-goog-api-key': String(apiKey), 'Content-Type': 'application/json' };
      body = JSON.stringify({ contents: [{ role: 'user', parts: [{ text }, ...images.map(({ bytes, extension }) => ({ inlineData: { mimeType: `image/${extension}`, data: bytes.toString('base64') } }))] }],
        // 互动精灵的整表拼表时缩到 192 px 的站立高度，1K 已经够用，出图也快一倍；档位要明说，不留给模型默认。
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'], ...(aspectRatio ? { imageConfig: { aspectRatio: imageRatio, ...(sprite && spriteFrame === 'sheet' ? { imageSize: '1K' } : {}) } } : {}) } });
    }
    controller.signal.throwIfAborted();
    // Provider JSON: only the fields read below are used, each checked first.
    let data: unknown;
    if (task) {
      onProgress?.({ stage: '正在提交生图任务…' });
      stage = '提交生图任务';
      submitted = true;
      const accepted = await responseJson(await fetchImpl(url, { method: 'POST', redirect: 'error', signal: controller.signal, headers, body }), apiKey);
      const id = isRecord(accepted) ? accepted.task_id : undefined;
      if (typeof id !== 'string' || !/^[\w.:-]{1,128}$/.test(id)) throw failure('生图 API 未返回有效的任务 ID，请确认该渠道支持 Seedream 异步任务接口');
      taskId = id;
      await onTask?.(taskId);
      const started = Date.now();
      let misses = 0;
      for (;;) {
        onProgress?.({ stage: `网关生成中（任务 ${taskId}）…` });
        await wait(statusDelay(Date.now() - started), controller.signal);
        controller.signal.throwIfAborted();
        stage = '查询生图任务';
        let status: unknown;
        try {
          status = await responseJson(await fetchImpl(`${base}/images/tasks/${encodeURIComponent(taskId)}`, { redirect: 'error', signal: controller.signal, headers: { Authorization: `Bearer ${String(apiKey)}` } }), apiKey);
          misses = 0;
        } catch (error) {
          if (controller.signal.aborted || (error as SafeFailure).imageApiSafe || ++misses >= STATUS_READ_FAILURES) throw error;
          continue;
        }
        const state = isRecord(status) ? status.status : undefined;
        if (typeof state !== 'string' || !TASK_STATUSES_DONE.includes(state)) continue;
        if (state === 'failed') {
          const reason = isRecord(status) ? errorText({ error: status.error }, apiKey) : '';
          throw Object.assign(failure(withTask(`生图 API 任务失败${reason ? `：${reason}` : ''}`)), { taskSettled: true });
        }
        if (state === 'indeterminate') throw Object.assign(failure(withTask('生图 API 任务结果未知（网关状态 indeterminate），请到 API 控制台的创作记录确认，勿重复提交')), { taskSettled: true });
        data = isRecord(status) ? status.result : undefined;
        break;
      }
    } else {
      onProgress?.({ stage: '正在请求生图 API…' });
      const response = await fetchImpl(url, { method: 'POST', redirect: 'error', signal: controller.signal, headers, body });
      stage = '读取响应';
      data = await responseJson(response, apiKey);
    }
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
      stage = '下载生成图片';
      bytes = await responseBytes(await fetchImpl(download.href, { redirect: 'error', signal: controller.signal }), MAX_IMAGE_BYTES);
    } else bytes = base64Image(imagesApi ? item.b64_json : item.data);
    const output = await imageResult(bytes);
    controller.signal.throwIfAborted();
    return { ...output, ...(magpie && isRecord(data) && typeof data.model === 'string' ? { gatewayReportedModel: data.model.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, '').slice(0, 256) } : {}),
      revisedPrompt: typeof item?.revised_prompt === 'string' ? (typeof apiKey === 'string' && apiKey ? item.revised_prompt.replaceAll(apiKey, '[已隐藏]') : item.revised_prompt).slice(0, 100_000) : undefined };
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error('生图已取消'), { name: 'AbortError' });
    if (controller.signal.aborted) throw failure(taskId ? withTask(`生图 API 任务等待超时，${TASK_PENDING}`)
      : submitted ? `生图 API 任务提交等待超时，${SUBMIT_UNKNOWN}` : '生图 API 请求超时，请稍后重试');
    if ((error as SafeFailure).imageApiSafe || (error as SafeFailure).magpieSafe)
      throw taskId && !(error as { taskSettled?: boolean }).taskSettled ? failure(afterSubmit((error as Error).message)) : error;
    throw connectionFailure(error);
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
}
