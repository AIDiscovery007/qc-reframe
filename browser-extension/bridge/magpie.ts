import { isRecord, parseJson } from '../lib/unknown-value.ts';

export type MagpieModel = { id: string; name: string; inputImages: boolean };

const failure = (message: string, status = 400) => Object.assign(new Error(message), { status, magpieSafe: true });
const safeText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\p{Cc}\u2028\u2029]/u.test(value);
export const magpieHeaders = Object.freeze({ Authorization: 'Bearer magpie-reframe', 'User-Agent': 'Reframe' });
export const isMagpieModel = (value: unknown): value is string => safeText(value, 256) && /^[^\s/]+\/\S+$/.test(value);

export function magpieBaseUrl(value: unknown): string {
  let url;
  try { url = new URL(String(value)); } catch { throw failure('请填写有效的本机 Magpie 地址'); }
  if (!safeText(value, 2048) || /[\s?#\\]/.test(value) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      !(['localhost', '[::1]'].includes(url.hostname) || /^127\.\d+\.\d+\.\d+$/.test(url.hostname)) || !['', '/', '/v1', '/v1/'].includes(url.pathname))
    throw failure('本机 Magpie 地址仅支持 localhost 或回环 IP 的根地址及 /v1，不接受凭据或其他路径');
  return `${url.origin}/v1`;
}

export async function inspectMagpie({ baseUrl, signal, fetchImpl = fetch, timeoutMs = 5000 }: { baseUrl: unknown; signal?: AbortSignal; fetchImpl?: typeof fetch; timeoutMs?: number }): Promise<{ version: string; models: MagpieModel[] }> {
  const base = magpieBaseUrl(baseUrl);
  const controller = new AbortController(), cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, timeoutMs);
  // The catalog is untrusted JSON: every field read below is checked before use.
  const read = async (path: string): Promise<Record<string, unknown> | undefined> => {
    controller.signal.throwIfAborted();
    const response = await fetchImpl(`${base.slice(0, -3)}${path}`, { method: 'GET', redirect: 'error', signal: controller.signal,
      headers: { ...magpieHeaders, 'X-Magpie-Drawers': '1' } });
    if (!response.ok || Number(response.headers.get('content-length')) > 2 * 1024 * 1024) {
      await response.body?.cancel();
      throw failure(response.ok ? 'Magpie 目录响应超过大小限制' : `Magpie 连接失败（HTTP ${response.status}），请检查本机服务与访问权限`, 502);
    }
    if (!response.body) throw failure('Magpie 返回空目录响应', 502);
    const chunks: Uint8Array[] = []; let length = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      length += chunk.length;
      if (length > 2 * 1024 * 1024) throw failure('Magpie 目录响应超过大小限制', 502);
      chunks.push(chunk);
    }
    controller.signal.throwIfAborted();
    const body = parseJson(Buffer.concat(chunks, length).toString('utf8'));
    return isRecord(body) ? body : undefined;
  };
  const isImageList = (value: unknown) => Array.isArray(value) && value.includes('image');
  try {
    if (signal?.aborted) cancel();
    const hello = await read('/api/hello');
    if (hello?.name !== 'magpie' || !safeText(hello.version, 80)) throw failure('地址未返回有效 Magpie 服务信息，请检查地址与版本', 502);
    const directory = await read('/v1/models');
    if (!Array.isArray(directory?.data) || directory.data.length > 10000) throw failure('Magpie 模型目录无效或过大，请检查版本', 502);
    const models = new Map<string, MagpieModel>();
    for (const item of directory.data) {
      if (!isRecord(item)) continue;
      const { id, display_name: displayName } = item, modalities = isRecord(item.modalities) ? item.modalities : undefined;
      if (item.kind !== 'image' || !isImageList(modalities?.output) || !isMagpieModel(id)) continue;
      models.set(id, { id, name: safeText(displayName, 200) ? displayName : id, inputImages: isImageList(modalities?.input) });
    }
    return { version: hello.version, models: [...models.values()] };
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error('Magpie 连接检查已取消'), { name: 'AbortError', status: 499 });
    if (controller.signal.aborted) throw failure('Magpie 连接检查超时，请确认本机服务已启动', 504);
    if ((error as { magpieSafe?: boolean }).magpieSafe) throw error;
    throw failure('无法读取 Magpie 目录，请检查本机地址、服务与版本', 502);
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
}
