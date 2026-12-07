/** An error the service reports with an HTTP status and, for some, the settings section that recovers it. */
export type ServiceError = Error & { status?: number; code?: unknown; recovery?: string };

const fieldOf = (value: unknown, key: string): unknown => (typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined);
// An untyped field as text, exactly as String() renders it; RPC peers normally send strings here.
const textOf = (value: unknown): string => String(value);

/** A thrown value's `code`: a Node errno name such as ENOENT, or a JSON-RPC error number; undefined when it has none. */
export const errorCode = (error: unknown): unknown => fieldOf(error, "code");

/** A thrown value's HTTP status, when it carries one. */
export const errorStatus = (error: unknown): number | undefined => {
  const status = fieldOf(error, "status");
  return typeof status === "number" ? status : undefined;
};

/** The text of a thrown value: an Error's message, or the value itself as text. */
export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A rejection reason as an Error: an Error (DOMException included) unchanged, any other value as its text. */
export const asError = (reason: unknown): Error => (reason instanceof Error ? reason : new Error(errorMessage(reason)));

// Only explicit protocol rejections imply CLI incompatibility. Invalid input,
// account/provider failures and transport errors keep their original meaning.
export function codexRpcError(error: unknown, method?: string): ServiceError {
  const result: ServiceError = error instanceof Error ? error : Object.assign(new Error(textOf(fieldOf(error, "message") || "Codex 请求失败")), { code: fieldOf(error, "code"), status: errorStatus(error) });
  const message = result.message;
  const code = result.code;
  const rejected = code === -32600 || code === -32602;
  const protocolMismatch = code === -32601 || (rejected && /(?:unknown|unrecognized|unsupported) (?:method|field)\b|method (?:not found|not supported)/i.test(message))
    || (rejected && /unknown variant [`'"](?:localImage|skill|function|namespace|read-only|never|full|asc|thread\/[^`'"]+|turn\/start)[`'"]/i.test(message))
    || /(?:requires?|require).*experimentalApi|experimentalApi.*(?:required|enabled)/i.test(message);
  if (!protocolMismatch) return result;
  return Object.assign(new Error(`当前 Codex CLI 不支持 Reframe 所需接口${method ? `（${method}）` : ""}，请在设置中心检查 CLI 更新后重新检测。`),
    { code: result.code, status: result.status || 503, recovery: "cli" });
}

/**
 * Codex announces a retry with an `error` notification (willRetry). After an HTTP 429 that retry waits out the
 * account's rate limit, often about ten minutes, with nothing to show meanwhile. Reframe does not retry silently:
 * it stops the task with this error. Returns undefined for any other retry (a brief reconnect).
 */
export function codexRateLimitError(error: unknown): ServiceError | undefined {
  const info = fieldOf(error, "codexErrorInfo");
  const status = info && typeof info === "object" ? fieldOf(Object.values(info).find(value => value && typeof value === "object"), "httpStatusCode") : undefined;
  const limited = status === 429 || info === "rateLimitExceeded" || info === "usageLimitExceeded"
    || /\b429\b|too many requests|rate[ _-]?limit/i.test(`${textOf(fieldOf(error, "message") ?? "")} ${textOf(fieldOf(error, "additionalDetails") ?? "")}`);
  if (!limited) return undefined;
  return Object.assign(new Error("Codex 账号暂时被限流（429 请求过多）：Codex 要等几分钟才会再试，本次已停止，请稍后重试。"), { status: 429, rateLimited: true });
}
