// Reframe release versions are plain x.y.z without leading zeros or suffixes.
// The local service, its upgrade check and the extension share these rules, so they never disagree about a version.
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

/** The [major, minor, patch] of a release version, or null for anything else. */
export function parseVersion(value) {
  const match = typeof value === "string" && VERSION.exec(value);
  return match ? match.slice(1).map(Number) : null;
}

export const isReleaseVersion = value => parseVersion(value) !== null;

/** True when `a` is a strictly newer release version than `b`; false when either is not a release version. */
export function newerVersion(a, b) {
  const left = parseVersion(a), right = parseVersion(b);
  if (!left || !right) return false;
  for (let index = 0; index < 3; index++) if (left[index] !== right[index]) return left[index] > right[index];
  return false;
}
