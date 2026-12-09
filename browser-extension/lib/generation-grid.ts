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
