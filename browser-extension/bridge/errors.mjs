// Only explicit protocol rejections imply CLI incompatibility. Invalid input,
// account/provider failures and transport errors keep their original meaning.
export function codexRpcError(error, method) {
  const result = error instanceof Error ? error : Object.assign(new Error(error?.message || "Codex 请求失败"), { code: error?.code, status: error?.status });
  const message = result.message;
  const protocolMismatch = result.code === -32601 || ([-32600, -32602].includes(result.code) && /(?:unknown|unrecognized|unsupported) (?:method|field)\b|method (?:not found|not supported)/i.test(message))
    || ([-32600, -32602].includes(result.code) && /unknown variant [`'"](?:localImage|skill|function|namespace|read-only|never|full|asc|thread\/[^`'"]+|turn\/start)[`'"]/i.test(message))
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
export function codexRateLimitError(error) {
  const info = error?.codexErrorInfo;
  const status = info && typeof info === "object" ? Object.values(info).find(value => value && typeof value === "object")?.httpStatusCode : undefined;
  const limited = status === 429 || info === "rateLimitExceeded" || info === "usageLimitExceeded"
    || /\b429\b|too many requests|rate[ _-]?limit/i.test(`${error?.message ?? ""} ${error?.additionalDetails ?? ""}`);
  if (!limited) return undefined;
  return Object.assign(new Error("Codex 账号暂时被限流（429 请求过多）：Codex 要等几分钟才会再试，本次已停止，请稍后重试。"), { status: 429, rateLimited: true });
}
