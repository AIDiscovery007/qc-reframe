export function parseVersion(value: unknown): [number, number, number] | null;
export function isReleaseVersion(value: unknown): value is string;
export function newerVersion(a: unknown, b: unknown): boolean;
