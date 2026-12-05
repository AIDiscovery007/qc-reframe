import { magpieBaseUrl, isMagpieModel } from './magpie.ts';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode } from './errors.ts';
import type { ApiProvider, ImageCatalogReader } from './image-catalog.ts';
import type { ImageProvider } from './types.ts';

type ApiModel = { id: string; source: 'catalog' | 'manual' };
/** One API key with the address it belongs to and the models its group offers; `apiKey` never leaves this module's views. */
type ApiKey = { id: string; label: string; baseUrl: string; apiKey: string; models: ApiModel[]; checkedAt: string | null };
type ApiChannel = { keys: ApiKey[]; selected: { keyId: string; model: string } | null };
type MagpieConfig = { baseUrl: string; model: string };
type Settings = { provider: ImageProvider; configs: { magpie: MagpieConfig } & Record<ApiProvider, ApiChannel> };
/** The image channel generation uses: Codex, Magpie, or an API channel's selected key and model (secret included). */
export type ImageSelection = { provider: 'codex' } | ({ provider: 'magpie' } & MagpieConfig)
  | { provider: ApiProvider; keyId: string; keyLabel: string; baseUrl: string; model: string; apiKey: string };
type KeyView = Omit<ApiKey, 'apiKey'> & { keyHint: string };
type ChannelView = { defaultBaseUrl: string; keys: KeyView[]; selected: ApiChannel['selected'] };
export type ImageSettingsView = { provider: ImageProvider; configs: { magpie: MagpieConfig } & Record<ApiProvider, ChannelView> };
export type ImageSettingsStore = Awaited<ReturnType<typeof createImageSettingsStore>>;

const VERSION = 2;
const MAX_KEYS = 20;
const MAX_MODELS = 500;
const LEGACY_KEY = 'legacy';
const apiProviders: readonly ApiProvider[] = ['openai', 'gemini'];
const providers: readonly ImageProvider[] = ['codex', 'openai', 'gemini', 'magpie'];
const channelNames: Record<ApiProvider, string> = { openai: 'OpenAI 兼容', gemini: 'Gemini' };
const defaultBaseUrls: Record<ApiProvider, string> = { openai: 'https://api.openai.com/v1', gemini: 'https://generativelanguage.googleapis.com/v1beta' };
const defaultMagpie: MagpieConfig = { baseUrl: 'http://127.0.0.1:3425/v1', model: '' };
const invalid = (message: string, status = 400) => Object.assign(new Error(message), { status });
const controls = /[\p{Cc}\u2028\u2029]/u;

function object(value: unknown, fields: readonly string[], required: readonly string[] = []): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key)) || required.some(key => !Object.hasOwn(value, key)))
    throw invalid('生图设置包含无效字段。');
}

function text(value: unknown, label: string, limit: number): string {
  if (typeof value !== 'string' || value.length > limit || controls.test(value)) throw invalid(`${label}无效。`);
  return value.trim();
}

const required = (value: unknown, label: string, limit: number) => {
  const result = text(value, label, limit);
  if (!result) throw invalid(`${label}无效。`);
  return result;
};

function endpoint(value: unknown): string {
  const input = text(value, 'API 地址', 2048);
  if (!/^https?:\/\//i.test(input) || /[\s?#\\]/.test(input) || (input.split('/')[2] ?? '').includes('@')) throw invalid('API 地址须为 HTTPS 或本机 HTTP，且不能含凭据、查询参数或片段。');
  let url;
  try { url = new URL(input); } catch { throw invalid('API 地址无效。'); }
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw invalid('API 地址须为 HTTPS 或本机 HTTP。');
  return url.href.replace(/\/+$/, '');
}

function secret(value: unknown): string {
  const apiKey = required(value, 'API Key', 8192);
  if (/\s/.test(apiKey)) throw invalid('API Key 无效。');
  return apiKey;
}

const label = (value: unknown) => required(value, 'Key 名称', 60);
const modelName = (value: unknown) => required(value, '模型名称', 256);
const keyHint = (apiKey: string) => `••••${apiKey.length >= 12 ? apiKey.slice(-4) : ''}`;

function apiProvider(value: unknown): ApiProvider {
  const found = apiProviders.find(item => item === value);
  if (!found) throw invalid('Key 只能添加到 OpenAI 兼容或 Gemini 渠道。');
  return found;
}

function provider(value: unknown): ImageProvider {
  const found = providers.find(item => item === value);
  if (!found) throw invalid('请选择支持的生图渠道。');
  return found;
}

function magpieConfig(value: unknown): MagpieConfig {
  object(value, ['baseUrl', 'model']);
  const model = text(value.model, '模型名称', 256);
  if (model && !isMagpieModel(model)) throw invalid('请填写 Magpie 目录中的完整模型 ID（来源/模型）。');
  return { baseUrl: magpieBaseUrl(value.baseUrl), model };
}

/** A saved version-2 channel, checked whole: a key whose fields or selection do not hold makes the file invalid. */
function savedChannel(value: unknown): ApiChannel {
  object(value, ['keys', 'selected'], ['keys', 'selected']);
  if (!Array.isArray(value.keys) || value.keys.length > MAX_KEYS) throw invalid('Key 列表无效。');
  const keys = value.keys.map((item: unknown): ApiKey => {
    object(item, ['id', 'label', 'baseUrl', 'apiKey', 'models', 'checkedAt'], ['id', 'label', 'baseUrl', 'apiKey', 'models', 'checkedAt']);
    if (!Array.isArray(item.models) || item.models.length > MAX_MODELS) throw invalid('模型列表无效。');
    const models = item.models.map((model: unknown): ApiModel => {
      object(model, ['id', 'source'], ['id', 'source']);
      if (model.source !== 'catalog' && model.source !== 'manual') throw invalid('模型来源无效。');
      return { id: modelName(model.id), source: model.source };
    });
    if (new Set(models.map(model => model.id)).size !== models.length) throw invalid('模型重复。');
    if (item.checkedAt !== null && (typeof item.checkedAt !== 'string' || Number.isNaN(Date.parse(item.checkedAt)))) throw invalid('读取时间无效。');
    return { id: required(item.id, 'Key ID', 64), label: label(item.label), baseUrl: endpoint(item.baseUrl), apiKey: secret(item.apiKey), models, checkedAt: item.checkedAt };
  });
  if (new Set(keys.map(key => key.id)).size !== keys.length) throw invalid('Key 重复。');
  let selected: ApiChannel['selected'] = null;
  if (value.selected !== null) {
    object(value.selected, ['keyId', 'model'], ['keyId', 'model']);
    const choice = { keyId: required(value.selected.keyId, 'Key ID', 64), model: modelName(value.selected.model) };
    if (!keys.some(key => key.id === choice.keyId)) throw invalid('所选 Key 不存在。');
    selected = choice;
  }
  return { keys, selected };
}

/**
 * Settings from before keys carried their own models: one address, model and key per channel. A channel with a key
 * becomes 默认 Key holding the model as a manual one and keeps it selected; one without a key has nothing to keep.
 */
function legacyChannel(value: unknown): ApiChannel {
  object(value, ['baseUrl', 'model', 'apiKey'], ['baseUrl', 'model', 'apiKey']);
  const baseUrl = endpoint(value.baseUrl), model = text(value.model, '模型名称', 256);
  const apiKey = text(value.apiKey, 'API Key', 8192);
  if (/\s/.test(apiKey)) throw invalid('API Key 无效。');
  if (!apiKey) return { keys: [], selected: null };
  return { keys: [{ id: LEGACY_KEY, label: '默认 Key', baseUrl, apiKey, models: model ? [{ id: model, source: 'manual' }] : [], checkedAt: null }],
    selected: model ? { keyId: LEGACY_KEY, model } : null };
}

function load(saved: string): Settings {
  const parsed: unknown = JSON.parse(saved);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.hasOwn(parsed, 'version')) {
    object(parsed, ['version', 'provider', 'configs'], ['version', 'provider', 'configs']);
    if (parsed.version !== VERSION) throw invalid('不支持的设置版本。');
    object(parsed.configs, ['openai', 'gemini', 'magpie'], ['openai', 'gemini', 'magpie']);
    return { provider: provider(parsed.provider), configs: { openai: savedChannel(parsed.configs.openai), gemini: savedChannel(parsed.configs.gemini), magpie: magpieConfig(parsed.configs.magpie) } };
  }
  object(parsed, ['provider', 'configs'], ['provider', 'configs']);
  object(parsed.configs, ['openai', 'gemini', 'magpie'], ['openai', 'gemini']);
  return { provider: provider(parsed.provider), configs: { openai: legacyChannel(parsed.configs.openai), gemini: legacyChannel(parsed.configs.gemini),
    magpie: parsed.configs.magpie === undefined ? { ...defaultMagpie } : magpieConfig(parsed.configs.magpie) } };
}

const findKey = (channel: ApiChannel, keyId: unknown) => {
  const key = channel.keys.find(item => item.id === keyId);
  if (!key) throw invalid('该 Key 不存在或已删除，请刷新后重试。', 404);
  return key;
};

/** Why a channel's selection cannot generate, or nothing when it can. */
function selectionProblem(id: ApiProvider, channel: ApiChannel): string | undefined {
  if (!channel.keys.length) return `请先在设置中为 ${channelNames[id]} 渠道添加 API Key。`;
  const key = channel.selected && channel.keys.find(item => item.id === channel.selected?.keyId);
  if (!channel.selected || !key) return `请先选择 ${channelNames[id]} 渠道的 Key 和模型。`;
  const { model } = channel.selected;
  if (!key.models.some(item => item.id === model)) return `所选模型 ${model} 已不在「${key.label}」的模型列表中，请重新选择，或为该 Key 手动添加此模型。`;
  return undefined;
}

/**
 * Owns the image channel settings: which channel generates, Magpie's gateway and model, and for each API channel its keys,
 * their models and the selected key and model. Writes are serialized and atomic; a failed write keeps the previous settings.
 * `readCatalog` lists a key's models; it runs outside the write queue, and its result applies only if the key still exists.
 */
export async function createImageSettingsStore({ dataDir, readCatalog }: { dataDir: string; readCatalog?: ImageCatalogReader }) {
  const path = join(dataDir, 'image-settings.json');
  let state: Settings = { provider: 'codex', configs: { magpie: { ...defaultMagpie }, openai: { keys: [], selected: null }, gemini: { keys: [], selected: null } } };
  let saved: string | undefined;
  try { saved = await readFile(path, 'utf8'); } catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
  if (saved !== undefined) {
    try { state = load(saved); }
    catch { throw invalid('生图设置文件无效，请检查 image-settings.json；原文件已保留。', 500); }
  }

  const channelView = (id: ApiProvider): ChannelView => {
    const { keys, selected } = state.configs[id];
    return { defaultBaseUrl: defaultBaseUrls[id], selected: selected && { ...selected },
      keys: keys.map(({ apiKey, models, ...key }) => ({ ...key, keyHint: keyHint(apiKey), models: models.map(model => ({ ...model })) })) };
  };
  const view = (): ImageSettingsView => ({ provider: state.provider, configs: { magpie: { ...state.configs.magpie }, openai: channelView('openai'), gemini: channelView('gemini') } });
  const ready = () => state.provider === 'codex' || (state.provider === 'magpie' ? Boolean(state.configs.magpie.model) : !selectionProblem(state.provider, state.configs[state.provider]));

  let pending: Promise<unknown> = Promise.resolve();
  /** Applies `change` to a copy of the settings and persists it; the live settings change only after the file is replaced. */
  const write = (change: (next: Settings) => void): Promise<ImageSettingsView> => {
    const previous = pending;
    const operation = (async () => {
      try { await previous; } catch { /* A failed write must not block later requests. */ }
      const next = structuredClone(state);
      change(next);
      await mkdir(dataDir, { recursive: true, mode: 0o700 });
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify({ version: VERSION, ...next }), { mode: 0o600, flag: 'wx' });
        await rename(temporary, path);
      } finally { await rm(temporary, { force: true }).catch(() => {}); }
      state = next;
      return view();
    })();
    pending = operation;
    return operation;
  };
  const catalog = (id: ApiProvider, baseUrl: string, apiKey: string, signal?: AbortSignal) => {
    if (!readCatalog) throw invalid('本机服务未提供模型列表读取。', 500);
    return readCatalog({ provider: id, baseUrl, apiKey, signal });
  };
  const sameKey = (channel: ApiChannel, input: { baseUrl: string; apiKey: string }) => channel.keys.some(key => key.apiKey === input.apiKey && key.baseUrl === input.baseUrl);
  const roomFor = (channel: ApiChannel, input: { baseUrl: string; apiKey: string }) => {
    if (sameKey(channel, input)) throw invalid('这个 Key 已添加到该地址。', 409);
    if (channel.keys.length >= MAX_KEYS) throw invalid(`每个渠道最多添加 ${MAX_KEYS} 个 Key。`, 409);
  };

  return {
    view, ready,
    /** Health's summary of the channel: the model and, on an API channel, the selected key's name; nulls while not ready. */
    summary(): { model: string | null; keyLabel: string | null } {
      if (state.provider === 'codex' || !ready()) return { model: null, keyLabel: null };
      if (state.provider === 'magpie') return { model: state.configs.magpie.model, keyLabel: null };
      const { selected, keys } = state.configs[state.provider];
      return { model: selected?.model ?? null, keyLabel: keys.find(key => key.id === selected?.keyId)?.label ?? null };
    },
    selection(): ImageSelection {
      const selected = state.provider;
      if (selected === 'codex') return { provider: 'codex' };
      if (selected === 'magpie') {
        if (!state.configs.magpie.model) throw invalid('请先在设置中选择 Magpie 生图模型。', 409);
        return { provider: selected, ...state.configs.magpie };
      }
      const channel = state.configs[selected], problem = selectionProblem(selected, channel);
      if (problem || !channel.selected) throw invalid(problem ?? '请先选择 Key 和模型。', 409);
      const key = findKey(channel, channel.selected.keyId);
      return { provider: selected, keyId: key.id, keyLabel: key.label, baseUrl: key.baseUrl, model: channel.selected.model, apiKey: key.apiKey };
    },
    /**
     * Chooses the channel that generates: Codex; Magpie with its gateway and model; or an API channel, alone to keep its
     * selection or with `keyId` and `model` to select a model the key lists. Keys are managed through `updateKeys`.
     */
    async save(body: unknown): Promise<ImageSettingsView> {
      object(body, ['provider', 'baseUrl', 'model', 'keyId']);
      const id = provider(body.provider);
      if (id === 'codex') {
        if (Object.keys(body).length !== 1) throw invalid('Codex 生图不使用 API 配置。');
        return write(next => { next.provider = id; });
      }
      if (id === 'magpie') {
        if (Object.hasOwn(body, 'keyId')) throw invalid('Magpie 不使用供应商 API Key，请在 Magpie 管理来源。');
        const config = magpieConfig({ ...state.configs.magpie, ...Object.fromEntries(['baseUrl', 'model'].filter(key => Object.hasOwn(body, key)).map(key => [key, body[key]])) });
        return write(next => { next.provider = id; next.configs.magpie = config; });
      }
      if (Object.hasOwn(body, 'baseUrl')) throw invalid('API 地址属于各个 Key，请在 Key 列表中管理。');
      if (Object.hasOwn(body, 'keyId') !== Object.hasOwn(body, 'model')) throw invalid('请同时选择 Key 和模型。');
      if (!Object.hasOwn(body, 'keyId')) return write(next => { next.provider = id; });
      const model = modelName(body.model);
      const key = findKey(state.configs[id], body.keyId);
      if (!key.models.some(item => item.id === model)) throw invalid(`「${key.label}」的模型列表中没有 ${model}。`);
      return write(next => {
        if (!next.configs[id].keys.some(item => item.id === key.id && item.models.some(entry => entry.id === model))) throw invalid('该 Key 或模型已变化，请刷新后重试。', 409);
        next.provider = id; next.configs[id].selected = { keyId: key.id, model };
      });
    },
    /**
     * Manages an API channel's keys: `add` (reads the key's catalog first and saves nothing if that fails), `refresh`
     * (replaces the catalog models, keeps manual ones), `rename`, `add-model` and `remove-model` (manual models), `remove`.
     * Removing the selected key clears the channel's selection; a selected model that a refresh drops stays selected and
     * blocks generation until it is chosen again or added by hand.
     */
    /** `unlocked` wraps each catalog read, so the route can let other requests through while the key's service answers. */
    async updateKeys(body: unknown, { signal, unlocked = action => action() }: { signal?: AbortSignal; unlocked?: <T>(action: () => Promise<T>) => Promise<T> } = {}): Promise<ImageSettingsView> {
      object(body, ['action', 'provider', 'keyId', 'label', 'baseUrl', 'apiKey', 'model'], ['action', 'provider']);
      const id = apiProvider(body.provider);
      const fields = (...names: string[]) => object(body, ['action', 'provider', ...names], ['action', 'provider', ...names]);
      switch (body.action) {
        case 'add': {
          fields('label', 'baseUrl', 'apiKey');
          const input = { label: label(body.label), baseUrl: endpoint(body.baseUrl), apiKey: secret(body.apiKey) };
          roomFor(state.configs[id], input);
          const models = await unlocked(() => catalog(id, input.baseUrl, input.apiKey, signal));
          return write(next => {
            roomFor(next.configs[id], input);
            next.configs[id].keys.push({ id: randomUUID(), ...input, models: models.slice(0, MAX_MODELS).map(model => ({ id: model, source: 'catalog' })), checkedAt: new Date().toISOString() });
          });
        }
        case 'refresh': {
          fields('keyId');
          const key = findKey(state.configs[id], body.keyId);
          const models = await unlocked(() => catalog(id, key.baseUrl, key.apiKey, signal));
          return write(next => {
            // A model added by hand stays manual even while the catalog lists it, so a later refresh that drops it cannot erase it.
            const current = findKey(next.configs[id], key.id), listed = new Set(models);
            const manual = new Set(current.models.filter(model => model.source === 'manual').map(model => model.id));
            // Over the limit, catalog entries give way from the end; models added by hand never do (add-model keeps them within it).
            const merged = [...models.map(model => ({ id: model, source: manual.has(model) ? 'manual' as const : 'catalog' as const })),
              ...current.models.filter(model => model.source === 'manual' && !listed.has(model.id))];
            let excess = merged.length - MAX_MODELS;
            for (let index = merged.length - 1; excess > 0 && index >= 0; index--) if (merged[index]?.source === 'catalog') { merged.splice(index, 1); excess--; }
            current.models = merged;
            current.checkedAt = new Date().toISOString();
          });
        }
        case 'rename': {
          fields('keyId', 'label');
          const name = label(body.label);
          const key = findKey(state.configs[id], body.keyId);
          return write(next => { findKey(next.configs[id], key.id).label = name; });
        }
        case 'add-model': {
          fields('keyId', 'model');
          const model = modelName(body.model);
          const key = findKey(state.configs[id], body.keyId);
          if (key.models.some(item => item.id === model)) throw invalid(`「${key.label}」已有模型 ${model}。`, 409);
          if (key.models.length >= MAX_MODELS) throw invalid(`每个 Key 最多 ${MAX_MODELS} 个模型。`, 409);
          return write(next => {
            const current = findKey(next.configs[id], key.id);
            if (current.models.some(item => item.id === model)) throw invalid(`「${current.label}」已有模型 ${model}。`, 409);
            if (current.models.length >= MAX_MODELS) throw invalid(`每个 Key 最多 ${MAX_MODELS} 个模型。`, 409);
            current.models.push({ id: model, source: 'manual' });
          });
        }
        case 'remove-model': {
          fields('keyId', 'model');
          const model = modelName(body.model);
          const key = findKey(state.configs[id], body.keyId);
          if (key.models.find(item => item.id === model)?.source !== 'manual') throw invalid('只能移除手动添加的模型；目录模型随刷新更新。');
          return write(next => { const current = findKey(next.configs[id], key.id); current.models = current.models.filter(item => item.id !== model); });
        }
        case 'remove': {
          fields('keyId');
          const key = findKey(state.configs[id], body.keyId);
          return write(next => {
            const channel = next.configs[id];
            findKey(channel, key.id);
            channel.keys = channel.keys.filter(item => item.id !== key.id);
            if (channel.selected?.keyId === key.id) channel.selected = null;
          });
        }
        default: throw invalid('不支持的 Key 操作。');
      }
    },
  };
}
