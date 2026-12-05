import { apiEndpoint } from "./image-api.ts";

/** The API channels whose keys carry their own model lists. */
export type ApiProvider = "openai" | "gemini";
export type ImageCatalogReader = (options: { provider: ApiProvider; baseUrl: string; apiKey: string; signal?: AbortSignal }) => Promise<string[]>;

const MAX_CATALOG_BYTES = 4 * 1024 * 1024;
const MAX_MODELS = 500;
const MAX_PAGES = 10;
/** All pages of one catalog read; shorter than the 30 s the extension gives `/image-settings/keys`, so the commit still fits. */
export const CATALOG_TIMEOUT = 25_000;
const controls = /[\p{Cc}\u2028\u2029]/u;
const refused = (message: string) => Object.assign(new Error(message), { status: 400 });

async function catalogJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    await response.body?.cancel();
    throw refused(response.status === 401 || response.status === 403 ? `API Key 无效或无权读取模型列表（HTTP ${response.status}），未保存。`
      : response.status === 404 ? "该地址没有模型列表接口（HTTP 404），请检查 API 地址是否包含版本路径，例如 /v1 或 /v1beta。"
      : `读取模型列表失败（HTTP ${response.status}），请检查地址或稍后重试。`);
  }
  if (!response.body) throw refused("模型列表接口返回空响应。");
  const chunks: Uint8Array[] = []; let length = 0;
  // Node's web streams are async iterable; the DOM library types do not say so.
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    length += chunk.length;
    if (length > MAX_CATALOG_BYTES) throw refused("模型列表超过大小限制。");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks, length).toString("utf8")); }
  catch { throw refused("模型列表接口返回的不是有效 JSON。"); }
}

/** The same normalization the settings file applies on reload (trimmed, non-empty, at most 256, no controls), so a saved catalog always reloads. */
const modelId = (value: unknown) => typeof value === "string" && value.length <= 256 && !controls.test(value) && value.trim() ? value.trim() : undefined;

/**
 * Reads the models one key may use, without generating anything: OpenAI-compatible `GET /models` lists every model the
 * key's group offers (no filtering by name); Gemini `GET /models` keeps those that support `generateContent`. Any failure,
 * or a list with no usable model, refuses the key. Errors carry the HTTP status only, never vendor text or the key.
 */
export async function readImageCatalog({ provider, baseUrl, apiKey, signal, fetchImpl = fetch, timeoutMs = CATALOG_TIMEOUT }: {
  provider: ApiProvider; baseUrl: string; apiKey: string; signal?: AbortSignal; fetchImpl?: typeof fetch; timeoutMs?: number;
}): Promise<string[]> {
  let base: string;
  try { base = apiEndpoint(baseUrl); } catch (error) { throw refused((error as Error).message); }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("timeout")), timeoutMs);
  const cancel = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    if (signal?.aborted) cancel();
    const found = new Set<string>();
    const headers: Record<string, string> = provider === "openai" ? { Authorization: `Bearer ${apiKey}` } : { "x-goog-api-key": apiKey };
    let pageToken: string | undefined;
    for (let page = 0; page < (provider === "gemini" ? MAX_PAGES : 1); page++) {
      controller.signal.throwIfAborted();
      const url = provider === "openai" ? `${base}/models` : `${base}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
      const data = await catalogJson(await fetchImpl(url, { method: "GET", redirect: "error", signal: controller.signal, headers })) as { data?: unknown; models?: unknown; nextPageToken?: unknown } | null;
      if (provider === "openai") {
        if (!Array.isArray(data?.data)) throw refused("模型列表格式无效：缺少 data 数组。");
        for (const item of data.data) { const id = modelId((item as { id?: unknown } | null)?.id); if (id) found.add(id); }
      } else {
        if (!Array.isArray(data?.models)) throw refused("模型列表格式无效：缺少 models 数组。");
        for (const item of data.models as { name?: unknown; supportedGenerationMethods?: unknown }[]) {
          const methods = item?.supportedGenerationMethods;
          const id = modelId(typeof item?.name === "string" ? item.name.replace(/^models\//, "") : undefined);
          if (id && Array.isArray(methods) && methods.includes("generateContent")) found.add(id);
        }
        pageToken = typeof data.nextPageToken === "string" && data.nextPageToken ? data.nextPageToken : undefined;
        if (!pageToken) break;
      }
    }
    if (!found.size) throw refused(provider === "gemini" ? "该 Key 没有支持 generateContent 的模型。" : "该 Key 的模型列表为空。");
    return [...found].sort().slice(0, MAX_MODELS);
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error("已取消读取模型列表"), { name: "AbortError" });
    if (controller.signal.aborted) throw refused("读取模型列表超时，请检查地址和网络后重试。");
    if ((error as { status?: unknown }).status === 400) throw error;
    throw refused("无法连接模型列表接口，请检查地址和网络后重试。");
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", cancel); }
}
