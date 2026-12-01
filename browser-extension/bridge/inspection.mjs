import { readFile } from "node:fs/promises";
import sharp from "sharp";

// Included verbatim in the tool instructions so code-mode callers need not guess the return shape.
export function showInspection(result, text, image) {
  if (typeof result === "string") {
    // Flattened: each region's metadata followed by its PNG data URL. Check every part before showing any.
    const parts = result.split(/(data:image\/png;base64,[A-Za-z0-9+/=]+)/);
    if (parts.length === 1 && !result.includes("data:image/")) { text(result); return; }
    if (parts.some((part, index) => index % 2 === 0 && part.includes("data:image/")) || parts.at(-1).trim())
      throw new Error("Invalid inspection image payload; do not print it as text.");
    parts.forEach((part, index) => { if (index % 2) image(part); else if (part.trim()) text(part.trim()); });
  } else if (Array.isArray(result)) {
    for (const item of result) showInspection(item, text, image);
  } else if (result?.contentItems || result?.content) {
    showInspection(result.contentItems || result.content, text, image);
  } else if (result?.type === "inputImage") {
    image(result.imageUrl);
  } else if (result?.type === "input_image") {
    image(result.image_url);
  } else if (result?.type === "image") {
    image(result);
  } else if (["inputText", "input_text", "text"].includes(result?.type)) {
    showInspection(result.text, text, image);
  } else {
    throw new Error("Unknown inspection result shape; do not dump image data as text.");
  }
}

/** Width and height after EXIF orientation, the coordinates alchemy_inspect_image bboxes use. */
export async function orientedSize(path) {
  const { width, height, orientation } = await sharp(path, { limitInputPixels: 64_000_000 }).metadata();
  return orientation >= 5 && orientation <= 8 ? { width: height, height: width } : { width, height };
}

// Paths come only from the actual localImage input list, never tool arguments.
// Limits default to Codex's; an Agent with a smaller per-image payload passes its own edge and PNG byte caps.
export const MAX_REGIONS = 6;

export function createImageInspection(imagePaths, { maxEdge = 2048, maxPixels = 4_000_000, maxBytes = Infinity } = {}) {
  const paths = [...imagePaths];
  const pixelLabel = maxPixels % 1_000_000 ? `${maxPixels} pixels` : `${maxPixels / 1_000_000} million pixels`;
  const bboxSchema = {
    type: "object", additionalProperties: false,
    properties: {
      x: { type: "integer", minimum: 0 }, y: { type: "integer", minimum: 0 },
      width: { type: "integer", minimum: 1 }, height: { type: "integer", minimum: 1 },
    },
    required: ["x", "y", "width", "height"],
  };
  const scaleSchema = { type: "number", minimum: 1, maximum: 4, description: `Requested magnification; output is capped at ${maxEdge} per edge and ${pixelLabel}${Number.isFinite(maxBytes) ? ", and shrunk further when the PNG would exceed the Agent's image size limit" : ""}.` };
  const sampleSchema = { type: "boolean", description: "Sample original ROI RGB median/min/max before resizing. Requires bbox of at most 1 million pixels. Transparent pixels excluded; partial alpha kept without background compositing." };
  return {
    spec: {
      type: "function",
      name: "alchemy_inspect_image",
      description: `Crop and magnify details of an input image. The input images are already in your context, and the task input states each image's oriented size; do not call this tool just to view a whole image or to learn its size, and do the final whole-image check on the images already in context. Give bbox in those original oriented pixels, never preview pixels. Plan the key regions of an image first, then inspect them together in ONE call with regions (up to ${MAX_REGIONS}); use a further call only for a question the earlier crops raised. Returns actual PNG pixels and metadata for each region in order. Optional sample reports original ROI sRGB statistics, not semantic colour labels. Nearest-neighbour enlargement reveals existing pixels only; it cannot recover missing detail. Read-only, no files or network.
When called via functions.exec, the result may be a STRING containing metadata followed by PNG data URLs, or structured image blocks. A successful call alone does not display the image. NEVER text(), stringify(), or log the whole result or base64. Use the following tested helper in each exec cell, passing the exec text and image helpers. It displays both supported return formats without another inspection call:
${showInspection.toString()}
showInspection(await tools.alchemy_inspect_image({image: 1, regions: [{bbox: {x: 0, y: 0, width: 200, height: 200}, scale: 2}]}), text, image);
Retain the result in the current cell if display handling fails; repair the display without calling the image tool again.`,
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: {
          image: { type: "integer", minimum: 1, maximum: paths.length, description: "1-based image number in the actual input order." },
          regions: {
            type: "array", minItems: 1, maxItems: MAX_REGIONS, description: "Key regions of this image to inspect in one call, each returned in order.",
            items: { type: "object", additionalProperties: false, properties: { bbox: bboxSchema, scale: scaleSchema, sample: sampleSchema }, required: ["bbox"] },
          },
          bbox: { ...bboxSchema, description: "A single region; use regions for several." },
          scale: scaleSchema,
          sample: sampleSchema,
        },
        required: ["image"],
      },
    },
    async call(args, { signal } = {}) {
      signal?.throwIfAborted();
      if (!args || Array.isArray(args) || typeof args !== "object" || Object.keys(args).some(k => !["image", "regions", "bbox", "scale", "sample"].includes(k)))
        throw new Error("仅接受 image、regions、bbox、scale 和 sample，不接受路径或 URL。");
      if (!Number.isInteger(args.image) || args.image < 1 || args.image > paths.length)
        throw new Error("image 必须是本次输入图片的有效编号（从 1 开始）。");
      let regions;
      if (args.regions !== undefined) {
        if (["bbox", "scale", "sample"].some(key => args[key] !== undefined)) throw new Error("使用 regions 时，bbox、scale 和 sample 写在每个区域内。");
        if (!Array.isArray(args.regions) || !args.regions.length || args.regions.length > MAX_REGIONS)
          throw new Error(`regions 须包含 1 至 ${MAX_REGIONS} 个区域。`);
        if (args.regions.some(region => !region || Array.isArray(region) || typeof region !== "object" || region.bbox === undefined
            || Object.keys(region).some(k => !["bbox", "scale", "sample"].includes(k))))
          throw new Error("每个区域须包含 bbox，可选 scale 与 sample。");
        regions = args.regions;
      } else regions = [{ bbox: args.bbox, scale: args.scale, sample: args.sample }];
      for (const region of regions) {
        const scale = region.scale ?? 1;
        if (typeof scale !== "number" || !Number.isFinite(scale) || scale < 1 || scale > 4)
          throw new Error("scale 必须在 1 至 4 之间。");
        if (region.sample !== undefined && typeof region.sample !== "boolean") throw new Error("sample 必须是布尔值。");
      }
      let source, metadata;
      try {
        source = await readFile(paths[args.image - 1], { signal });
        signal?.throwIfAborted();
        metadata = await sharp(source, { limitInputPixels: 64_000_000 }).metadata();
        signal?.throwIfAborted();
        if (!["jpeg", "png", "webp", "gif", "tiff", "heif", "avif"].includes(metadata.format)) throw new Error();
      } catch {
        signal?.throwIfAborted();
        throw new Error("无法读取本次输入图片，或图片超过 6400 万像素；请使用受支持的栅格图片。");
      }
      const rotated = metadata.orientation >= 5 && metadata.orientation <= 8;
      const width = rotated ? metadata.height : metadata.width;
      const height = rotated ? metadata.width : metadata.height;
      const label = index => regions.length > 1 ? `第 ${index + 1} 个区域的` : "";
      // Validate every region before any work, so one bad box fails the call without partial output.
      regions.forEach((region, index) => {
        const bbox = region.bbox;
        if (bbox === undefined) return;
        if (!bbox || Array.isArray(bbox) || typeof bbox !== "object" || Object.keys(bbox).length !== 4 ||
            !["x", "y", "width", "height"].every(k => Number.isInteger(bbox[k])) ||
            bbox.x < 0 || bbox.y < 0 || bbox.width < 1 || bbox.height < 1 || bbox.x + bbox.width > width || bbox.y + bbox.height > height)
          throw new Error(`${label(index)}bbox 必须在 EXIF 校正后的 ${width} × ${height} 原图像素范围内，包含整数 x、y、width、height。`);
        if (region.sample && bbox.width * bbox.height > 1_000_000)
          throw new Error(`${label(index)}颜色采样区域不能超过 100 万原图像素；请选择更小的代表性区域。`);
      });
      if (regions.some(region => region.sample && region.bbox === undefined))
        throw new Error("颜色采样需要 bbox，且区域不能超过 100 万原图像素；请选择更小的代表性区域。");
      const contentItems = [];
      for (const region of regions) {
        const scale = region.scale ?? 1;
        const bbox = region.bbox ?? { x: 0, y: 0, width, height };
        let factor = Math.min(scale, maxEdge / bbox.width, maxEdge / bbox.height, Math.sqrt(maxPixels / (bbox.width * bbox.height)));
        let outputWidth = Math.max(1, Math.floor(bbox.width * factor));
        let outputHeight = Math.max(1, Math.floor(bbox.height * factor));
        const crop = sharp(source, { limitInputPixels: 64_000_000 }).autoOrient()
          .extract({ left: bbox.x, top: bbox.y, width: bbox.width, height: bbox.height })
          .withIccProfile("srgb");
        let png = await crop.clone().resize(outputWidth, outputHeight, { kernel: "nearest", fit: "fill" }).png().toBuffer();
        signal?.throwIfAborted();
        // Noisy crops compress poorly; shrink until the PNG fits instead of letting the Agent reject the whole request.
        while (png.length > maxBytes && (outputWidth > 1 || outputHeight > 1)) {
          factor *= Math.max(0.5, Math.min(0.9, Math.sqrt(maxBytes / png.length) * 0.95));
          outputWidth = Math.max(1, Math.floor(bbox.width * factor));
          outputHeight = Math.max(1, Math.floor(bbox.height * factor));
          png = await crop.clone().resize(outputWidth, outputHeight, { kernel: "nearest", fit: "fill" }).png().toBuffer();
          signal?.throwIfAborted();
        }
        if (png.length > maxBytes) throw new Error("检查结果超过 Agent 的图片大小限制，请选择更小的区域。");
        const sample = region.sample ? await sampleColours(crop, signal) : undefined;
        contentItems.push(
          { type: "inputText", text: JSON.stringify({
            image: args.image, source: { width: metadata.width, height: metadata.height, format: metadata.format, exifOrientation: metadata.orientation ?? 1, hasIccProfile: !!metadata.icc, colourspace: metadata.space, pages: metadata.pages ?? 1 },
            oriented: { width, height }, bbox,
            output: { width: outputWidth, height: outputHeight, requestedScale: scale, scaleX: outputWidth / bbox.width, scaleY: outputHeight / bbox.height, resampling: "nearest", colourspace: "sRGB", colourHandling: metadata.icc ? "Embedded source ICC converted to sRGB; source profile name not extracted." : "No source ICC; decoder colourspace/default profile used, original colour accuracy is unverified.", renderingIntent: "Sharp default; not independently verified." },
            ...(sample ? { sample } : {}),
            coordinates: "Origin top-left after EXIF orientation; x right, y down. bbox uses original oriented pixels. First frame only for multi-frame images. Magnification adds no source detail.",
          }) },
          { type: "inputImage", imageUrl: `data:image/png;base64,${png.toString("base64")}` },
        );
      }
      return { success: true, contentItems };
    },
  };
}

async function sampleColours(crop, signal) {
  const pixels = await crop.clone().ensureAlpha().raw().toBuffer();
  signal?.throwIfAborted();
  const bins = Array.from({ length: 3 }, () => new Uint32Array(256));
  let count = 0, transparent = 0, partialAlpha = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (!pixels[i + 3]) { transparent++; continue; }
    count++;
    if (pixels[i + 3] < 255) partialAlpha++;
    for (let channel = 0; channel < 3; channel++) bins[channel][pixels[i + channel]]++;
  }
  const channels = bins.map(histogram => {
    if (!count) return null;
    let total = 0, lower, upper;
    for (let value = 0; value < 256; value++) {
      total += histogram[value];
      if (lower === undefined && total > Math.floor((count - 1) / 2)) lower = value;
      if (total > Math.floor(count / 2)) { upper = value; break; }
    }
    return { median: (lower + upper) / 2, min: histogram.findIndex(n => n > 0), max: histogram.findLastIndex(n => n > 0) };
  });
  return { colourspace: "sRGB", channels: ["R", "G", "B"], statistics: channels, pixels: count, excludedTransparentPixels: transparent, partialAlphaPixels: partialAlpha,
    interpretation: "Original ROI before resizing; fully transparent pixels excluded, partial-alpha RGB not composited. Per-channel statistics may not represent a visible semantic colour; choose a visually verified homogeneous region." };
}
