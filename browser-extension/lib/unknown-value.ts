// Runtime narrowing for values that arrive untyped (JSON.parse, messages, child-process output).
// A type assertion is not validation: check shape here, then read fields as `unknown`.

/** A plain non-null, non-array object whose fields are still unverified. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parse JSON without letting `any` leak into the caller. */
export function parseJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}
