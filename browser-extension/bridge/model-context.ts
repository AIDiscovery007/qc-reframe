import { createHash } from "node:crypto";
import { codexBinary } from "./cli.ts";
import { readFile, stat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { fields, text, type CodexRequest } from "./codex-rpc.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";
import { errorCode, errorStatus, type ServiceError } from "./errors.ts";
import type { ModelSelection } from "./types.ts";

/** The account and configuration a Codex model selection was verified under. */
export type CodexContext = { accountKey: string; provider: string; accountLabel: string };
/** A Codex failure with the flags the model store and task recovery read. */
export type ModelError = ServiceError & { modelUnavailable?: boolean; modelContextChanged?: boolean };

async function readContext(request: CodexRequest, cwd?: string) {
  const { account, requiresOpenaiAuth } = fields(await request("account/read", { refreshToken: false }));
  if (!account && requiresOpenaiAuth) throw Object.assign(new Error("请先在本机 Codex CLI 登录，然后刷新模型列表。"), { recovery: "models" });
  const { config } = fields(await request("config/read", { cwd, includeLayers: false }));
  if (!isRecord(config)) throw new Error("Codex 未返回有效的 CLI 配置，请检查 Codex CLI 后重试。");
  const provider = text(config.model_provider) || "openai";
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  // File metadata also invalidates a selection when the same email switches workspace.
  const authStamp = await stat(join(home, "auth.json")).then((s) => s.mtimeMs, () => null);
  const binary = codexBinary();
  let executable = binary;
  for (const candidate of binary.includes("/") || binary.includes("\\") ? [binary] : (process.env.PATH || "").split(delimiter).map((dir) => join(dir, binary))) {
    try { executable = await realpath(candidate); break; } catch {
      // Not on this PATH entry: try the next one; an unresolved binary keeps its plain name in the account key.
    }
  }
  const executableStamp = await stat(executable).then(s => [s.ino, s.size, s.mtimeMs, s.ctimeMs], () => null);
  const packageRoot = executable.match(/^(.*[\\/]node_modules[\\/]@openai[\\/]codex)[\\/]/)?.[1];
  const packageVersion: unknown = packageRoot ? await readFile(join(packageRoot, "package.json"), "utf8").then(json => fields(parseJson(json)).version).catch(() => null) : null;
  const accountKey = createHash("sha256").update(JSON.stringify({ account, provider,
    providerConfig: fields(config.model_providers)[provider], authStamp, home, executable, executableStamp, packageVersion })).digest("hex");
  const { type: accountType, planType } = fields(account);
  const context: CodexContext = { accountKey, provider, accountLabel: accountType === "chatgpt"
    ? `ChatGPT · ${String(planType)}` : text(accountType) || provider };
  return { config, context };
}

export async function readModelContext(request: CodexRequest, cwd?: string): Promise<CodexContext> {
  return (await readContext(request, cwd)).context;
}

export function generationContextError(thrown: unknown): ServiceError {
  const error = thrown as ModelError;
  const reason = error.modelContextChanged ? "账号、登录、提供方或 CLI 已变化，请检查 Codex 配置后重新提交。"
    : error.modelUnavailable ? "CLI 配置的执行模型不可用，请检查 Codex 配置后重试。"
    : String(error?.message).replace("然后刷新模型列表。", "然后重试。");
  return Object.assign(new Error(reason.startsWith("Codex 内置生图") ? reason : `Codex 内置生图：${reason}`), { status: errorStatus(error) || 409, code: errorCode(error), recovery: "cli" });
}

export async function readGenerationContext(request: CodexRequest, cwd?: string): Promise<ModelSelection & { model: string; provider: string; accountKey: string; codexGeneration: true }> {
  try {
    const { config, context } = await readContext(request, cwd);
    let model: unknown = config.model, reasoningEffort: string | undefined = text(config.model_reasoning_effort);
    if (model == null) {
      const defaults = new Map<unknown, Record<string, unknown>>(), cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = fields(await request("model/list", { limit: 100, includeHidden: true, ...(cursor ? { cursor } : {}) }));
        for (const item of Array.isArray(page.data) ? page.data.map(fields) : []) if (item.isDefault) defaults.set(item.model, item);
        cursor = text(page.nextCursor);
        if (cursor && cursors.has(cursor)) throw new Error("CLI 模型目录分页异常，请检查 Codex CLI 后重试。");
        if (cursor) cursors.add(cursor);
      } while (cursor);
      if (defaults.size !== 1) throw new Error("无法确定唯一的 CLI 默认执行模型，请在 Codex CLI 配置中明确指定模型后重试。");
      const [item] = defaults.values();
      model = item?.model; reasoningEffort ??= text(item?.defaultReasoningEffort);
    }
    if (typeof model !== "string" || !model.trim()) throw new Error("CLI 配置的执行模型无效，请检查 Codex 配置后重试。");
    return { model, reasoningEffort, provider: context.provider, accountKey: context.accountKey, codexGeneration: true };
  } catch (error) { throw generationContextError(error); }
}

/** Returns the effective CLI config for `cwd` once the selection still matches it. */
export async function assertModelContext(request: CodexRequest, cwd: string | undefined, selection: ModelSelection | undefined) {
  if (!selection?.model) throw Object.assign(new Error("请在连接设置中选择模型，并点击「验证并使用」。"), { recovery: "models" });
  const { context: current, config } = await readContext(request, cwd);
  // An absent effort inherits CLI defaults; never let a queued image task inherit a later explicit override.
  if (selection.codexGeneration && selection.reasoningEffort == null && config.model_reasoning_effort != null)
    throw Object.assign(new Error("Codex 内置生图：CLI 推理配置已变化，请重新提交。"), { modelContextChanged: true });
  if (current.accountKey !== selection.accountKey)
    throw Object.assign(new Error("Codex 账号、登录或提供方已变化（或 CLI 已更换），请在连接设置中刷新模型列表并重新验证。"), { modelContextChanged: true, recovery: "models" });
  return config;
}

export function modelError(thrown: unknown, model?: string): unknown {
  const error = thrown as ModelError;
  const message = error?.message || String(error);
  if (/\breasoning[._\s-]+effort\b/i.test(message) && /\b(?:unsupported|not support(?:ed)?|invalid)\b/i.test(message)) return error;
  if (/not supported.*ChatGPT account|model.*(?:not found|not available|not supported|does not exist)|do not have access.*model|unsupported.*model/i.test(message))
    return Object.assign(new Error(`模型 ${model || "所选模型"} 当前无法通过本机 Codex 账号调用，请在连接设置中选择其他模型并验证。`), { modelUnavailable: true, recovery: "models", code: errorCode(error), status: errorStatus(error) });
  return error;
}
