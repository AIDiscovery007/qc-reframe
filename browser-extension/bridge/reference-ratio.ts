import sharp from "sharp";
import { referenceAspectRatio } from "../lib/recreate-edit.ts";

/**
 * Display aspect ratio of a stored reference image, after EXIF orientation.
 * The ratio is only a hint for 「自动」: a missing or undecodable file leaves the size automatic instead of failing generation.
 */
export async function referenceRatio(path: string | undefined): Promise<{ width: number; height: number } | undefined> {
  if (!path) return undefined;
  const metadata = await sharp(path).metadata().catch(() => undefined);
  if (!metadata) return undefined;
  const { width, height, orientation = 0 } = metadata;
  return orientation >= 5 ? referenceAspectRatio(height, width) : referenceAspectRatio(width, height);
}
