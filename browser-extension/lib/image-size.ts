export const MAX_IMAGE_DIMENSION = 10000;
export const MAX_IMAGE_PIXELS = 40000000;

export type ImageSize = { width: number; height: number };
export type MagpieSizeProfile = 'gpt' | 'gemini' | 'unknown';
export type MagpieSizePreset = { label: string; value: ImageSize; group?: string };
export type MagpieSize = { submittedImageSize: ImageSize | null; sizeRule: string; aspectRatio?: string; experimental: boolean };

// The size fields of an unvalidated object; callers check the values themselves.
const sizeFields = (value: object): { width?: unknown; height?: unknown } => value;

export function validImageSize(value: unknown): value is ImageSize | undefined {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).every(key => key === 'width' || key === 'height')) return false;
  const { width, height } = sizeFields(value);
  return typeof width === 'number' && typeof height === 'number'
    && [width, height].every(size => Number.isInteger(size) && size >= 1 && size <= MAX_IMAGE_DIMENSION)
    && width * height <= MAX_IMAGE_PIXELS;
}

// Request intent is distinct from the bounded, normalized size passed to an adapter.
export type ImageSizeRequest = { width?: number | null; height?: number | null } | null | undefined;

export function validImageSizeRequest(value: unknown): value is ImageSizeRequest {
  if (value == null) return true;
  if (typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).every(key => key === 'width' || key === 'height')) return false;
  const { width, height } = sizeFields(value);
  return [width, height].every(size => size === null || typeof size === 'number');
}

export function requestedImageSize(value: unknown): ImageSize | undefined {
  if (!validImageSizeRequest(value) || !value) return undefined;
  const { width, height } = value;
  return typeof width === 'number' && typeof height === 'number' && [width, height].every(size => Number.isFinite(size) && size > 0)
    ? { width, height } : undefined;
}

export function magpieSizeProfile(model = ''): MagpieSizeProfile {
  const name = model.split('/').at(-1) ?? '';
  if (/^(gpt-image-2(?:-2026-04-21)?|gpt-image-2\.5-(?:flare|sunburst)(?:-2026-09-08)?)$/.test(name)) return 'gpt';
  if (/^gemini-(?:3-pro|3\.1-flash)-image(?:-preview)?$/.test(name)) return 'gemini';
  return 'unknown';
}

// These are pixel carriers for Magpie's aspectOf conversion, not Gemini resolution promises.
const geminiPresets: [ratio: string, width: number, height: number][] = [
  ['1:1', 1024, 1024], ['2:3', 1024, 1536], ['3:2', 1536, 1024],
  ['3:4', 960, 1280], ['4:3', 1280, 960], ['4:5', 1024, 1280],
  ['5:4', 1280, 1024], ['9:16', 864, 1536], ['16:9', 1536, 864], ['21:9', 1792, 768],
];

export function magpieSizePresets(model?: string): MagpieSizePreset[] {
  const profile = magpieSizeProfile(model);
  if (profile === 'unknown') return [];
  if (profile === 'gemini') return geminiPresets.map(([label, width, height]) => ({ label, value: { width, height } }));
  const gptPresets: [group: string, width: number, height: number][] = [
    ...geminiPresets.filter(([ratio]) => ratio !== '21:9').map(([, w, h]): [string, number, number] => ['常用尺寸', w, h]),
    ['2K', 2048, 2048], ['2K', 2048, 1152], ['2K', 1152, 2048], ['2K', 2560, 1440], ['2K', 1440, 2560],
    ['4K', 3840, 2160], ['4K', 2160, 3840],
  ];
  return gptPresets.map(([group, width, height]) => ({ group, label: `${width} × ${height} px${width * height > 3686400 ? '（实验）' : ''}`, value: { width, height } }));
}

// Lexicographic order of two equally long ranks, where differences within rounding noise count as ties.
function rankBefore(rank: number[], best: number[]) {
  const at = (index: number) => best[index] ?? NaN;
  return rank.some((value, index) => value < at(index) - 1e-12 && rank.slice(0, index).every((earlier, previous) => Math.abs(earlier - at(previous)) <= 1e-12));
}

function legalGptSize({ width, height }: ImageSize) {
  return width % 16 === 0 && height % 16 === 0 && Math.max(width, height) <= 3840
    && Math.max(width, height) <= 3 * Math.min(width, height)
    && width * height >= 655360 && width * height <= 8294400;
}

export function normalizeMagpieSize(model: string | undefined, value: unknown): MagpieSize {
  const profile = magpieSizeProfile(model);
  const sizeRule = `magpie-${profile}-2026-10-v1`;
  const requested = requestedImageSize(value);
  if (!requested || profile === 'unknown') return { submittedImageSize: null, sizeRule, experimental: false };
  const ratio = Math.log(requested.width) - Math.log(requested.height);
  if (profile === 'gemini') {
    let [best] = geminiPresets, distance = Infinity;
    if (!best) throw new Error('Gemini size presets are empty.');
    for (const candidate of geminiPresets) {
      const delta = Math.abs(Math.log(candidate[1] / candidate[2]) - ratio);
      if (delta < distance - 1e-12) { best = candidate; distance = delta; }
    }
    return { submittedImageSize: { width: best[1], height: best[2] }, sizeRule, aspectRatio: best[0], experimental: false };
  }
  let result: ImageSize = requested;
  if (!legalGptSize(requested)) {
    const area = Math.log(requested.width) + Math.log(requested.height);
    let best: number[] | undefined;
    // Product-defined distance: composition has four times the weight of pixel area.
    // Enumerating the bounded lattice guarantees a global minimum, including edge/area intersections.
    for (let width = 16; width <= 3840; width += 16) {
      for (let height = 16; height <= 3840; height += 16) {
        if (!legalGptSize({ width, height })) continue;
        const ratioError = Math.log(width / height) - ratio, areaError = Math.abs(Math.log(width * height) - area);
        const score = 4 * ratioError ** 2 + areaError ** 2;
        const rank = [score, areaError, width * height, width];
        const before = !best || rankBefore(rank, best);
        if (before) { best = rank; result = { width, height }; }
      }
    }
  }
  return { submittedImageSize: { ...result }, sizeRule, experimental: result.width * result.height > 3686400 };
}
