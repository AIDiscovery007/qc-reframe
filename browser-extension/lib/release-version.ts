// Reframe release versions are plain x.y.z without leading zeros or suffixes.
// The local service, its upgrade check and the extension share these rules, so they never disagree about a version.
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

/** The [major, minor, patch] of a release version, or null for anything else. */
export function parseVersion(value: unknown): [number, number, number] | null {
  const match = typeof value === "string" && VERSION.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export const isReleaseVersion = (value: unknown): value is string => parseVersion(value) !== null;

/** True when `a` is a strictly newer release version than `b`; false when either is not a release version. */
export function newerVersion(a: unknown, b: unknown): boolean {
  const left = parseVersion(a), right = parseVersion(b);
  if (!left || !right) return false;
  for (const index of [0, 1, 2] as const) if (left[index] !== right[index]) return left[index] > right[index];
  return false;
}
