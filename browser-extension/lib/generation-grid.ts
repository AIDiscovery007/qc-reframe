import type { Generation } from "./types";

type Size = { width: number; height: number };
const ratioOf = (size?: Partial<Size> | null) => size && Number(size.width) > 0 && Number(size.height) > 0 ? size.width! / size.height! : undefined;

/**
 * The width:height an image of a group is expected to have: the requested ratio or pixel size, else the size the first
 * returned image actually has, else square.
 */
export function expectedRatio(generation?: Pick<Generation, "aspectRatio" | "referenceAspectRatio" | "imageSize" | "outputSize">, returned?: Size) {
  return ratioOf(generation?.aspectRatio) ?? ratioOf(generation?.referenceAspectRatio) ?? ratioOf(generation?.imageSize) ?? ratioOf(generation?.outputSize) ?? ratioOf(returned) ?? 1;
}

/**
 * The columns and rows that show `count` images of `ratio` (width:height) largest in a canvas of `width` × `height` px,
 * and the size of one cell, which holds one image of that ratio (0 × 0 until the canvas is measured).
 */
export function gridLayout({ count, width, height, ratio = 1, gap = 8 }: { count: number; width: number; height: number; ratio?: number; gap?: number }) {
  const fallback = Math.ceil(Math.sqrt(count));
  let best = { columns: fallback, rows: Math.ceil(count / fallback), imageWidth: 0 };
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const cellWidth = (width - gap * (columns - 1)) / columns, cellHeight = (height - gap * (rows - 1)) / rows;
    if (cellWidth <= 0 || cellHeight <= 0) continue;
    // Images keep their ratio inside a cell, so the larger fitted width is the larger image.
    const imageWidth = Math.min(cellWidth, cellHeight * ratio);
    if (imageWidth > best.imageWidth + 0.5) best = { columns, rows, imageWidth };
  }
  return { columns: best.columns, rows: best.rows, cellWidth: Math.floor(best.imageWidth), cellHeight: Math.floor(best.imageWidth / ratio) };
}
