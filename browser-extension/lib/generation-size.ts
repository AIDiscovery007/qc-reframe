import { requestedImageSize } from "./image-size.ts";
import type { AspectRatio, Generation, ImageSize, ImageProvider } from "./types";

type SizeSource = { provider?: ImageProvider; aspectRatio?: AspectRatio; imageSize?: ImageSize };

// Pixel requests and legacy ratios have separate meanings, even when the numbers match.
export function inheritedGenerationSize(pixelSize: boolean, source?: SizeSource) {
  const fromPixels = source?.provider === "magpie" || source?.imageSize !== undefined;
  const size = pixelSize ? fromPixels ? source?.imageSize : undefined : fromPixels ? undefined : source?.aspectRatio;
  return pixelSize ? requestedImageSize(size) : size ? { ...size } : undefined;
}

export function parseImageDimensions(width: string, height: string): ImageSize {
  const integer = (value: string) => /^[1-9]\d*$/.test(value) ? Number(value) : NaN;
  return { width: integer(width), height: integer(height) };
}

export function parsePixelDimensions(width: string, height: string): ImageSize | undefined {
  return requestedImageSize({ width: Number(width), height: Number(height) });
}

/** A requested size as the editor shows it: 3:4, 1024×1536, or 自动. */
export function sizeLabel(size: { width: number; height: number | null } | undefined, pixels: boolean) {
  return !size ? "自动" : pixels ? `${size.width}×${size.height ?? "自动"}` : `${size.width}:${size.height}`;
}

export function generationSizeDescription(generation: Generation) {
  const requested = generation.provider === "magpie" || generation.imageSize
    ? generation.imageSize ? `请求尺寸：${generation.imageSize.width} × ${generation.imageSize.height} px` : "请求尺寸：Magpie 网关默认"
    : generation.aspectRatio ? `请求比例：${generation.aspectRatio.width}:${generation.aspectRatio.height}` : generation.referenceAspectRatio ? `请求比例：自动（按参考图 ${generation.referenceAspectRatio.width}:${generation.referenceAspectRatio.height}）` : "请求比例：自动";
  const submitted = generation.sizeRule ? generation.submittedImageSize ? ` · 提交尺寸：${generation.submittedImageSize.width} × ${generation.submittedImageSize.height} px` : " · 提交尺寸：自动（网关默认）" : "";
  return `${requested}${submitted}${generation.outputSize ? ` · 实际图片：${generation.outputSize.width} × ${generation.outputSize.height} px` : ""}`;
}

/**
 * The size a chained reverse+generate submission uses: the explicit choice for this exact
 * project/path/version and size profile, otherwise the size inherited from the shown or latest generation.
 */
export function chainTargetSize({ pixelSize, chainSize, drawerKey, job, targetGeneration }: {
  pixelSize: boolean; drawerKey: string;
  chainSize?: { key: string; pixelSize: boolean; size?: AspectRatio };
  job?: { id: string; generations?: Generation[]; autoGeneration?: SizeSource };
  targetGeneration?: { jobId: string; id: string };
}) {
  // A target names one image or a whole group of images.
  const shown = targetGeneration?.jobId === job?.id ? job?.generations?.find(item => item.id === targetGeneration?.id || item.group?.id === targetGeneration?.id) : undefined;
  const inherited = inheritedGenerationSize(pixelSize, shown || job?.generations?.at(-1) || job?.autoGeneration);
  return chainSize?.key === drawerKey && chainSize.pixelSize === pixelSize ? chainSize.size : inherited;
}
