import { createHash } from "node:crypto";
import { writeFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createModelStore } from "./models.ts";
import { createPiCliManager, resolvePiExecutable } from "./pi-cli.ts";
import { runCliCommand } from "./cli.ts";
import { taskResources, taskSystemPrompt } from "./skill-resources.ts";
import { runAgentProcess, withPrivateFolder, finalText, cliFailure, type AgentChild, type AgentEvent } from "./agent-process.ts";
import { errorCode } from "./errors.ts";
import { createLoginManager, runLoginProcess, type LoginDriver, type LoginRequest } from "./agent-login.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";
import type { AgentContext, AgentOverride } from "./agent-catalog.ts";
import type { AgentRunOptions, AgentRunResult, ModelCatalog, ModelSelection } from "./types.ts";

/** What a candidate Pi install is checked with before it becomes the one in use (pi-cli.ts). */
export type PiVerification = { executable: string; node?: string; env: NodeJS.ProcessEnv; dir: string; signal?: AbortSignal };

const extension = fileURLToPath(new URL("./pi-extension.ts", import.meta.url));
const isolation = ["--no-session", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-themes", "--no-approve", "--offline"];

const missing = () => cliFailure("找不到 Pi CLI，请先安装 Pi 或配置 PI_BIN。");
const changed = (message: string) => Object.assign(new Error(message), { modelContextChanged: true, recovery: "models" });
// Pi routes extension stdout through its output guard to stderr.
const TOOLS_READY = '{"type":"reframe_tools_ready"}';
// Pi's JSON event fields belong to the CLI version and are narrowed where read.
const fieldsOf = (value: unknown): Record<string, unknown> => isRecord(value) ? value : {};
const entries = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

// A non-zero exit fails the run unless an RPC exchange already finished and stopped Pi itself.
async function invoke({ dir, args, rpc, executable, node, dataDir, env = process.env, manifest, onEvent, ...options }: {
  dir: string; args: string[]; rpc?: { done: boolean }; executable?: string; node?: string; dataDir?: string; env?: NodeJS.ProcessEnv; manifest?: string;
  onEvent: (event: AgentEvent, child: AgentChild) => void; signal?: AbortSignal; timeoutMs: number; input: string;
}) {
  options.signal?.throwIfAborted();
  const located = executable ? { executable, node } : await resolvePiExecutable(env, dataDir);
  if (!located) throw missing();
  let ready = false;
  const { code, stderr } = await runAgentProcess({ ...options, label: "Pi", missing, cwd: dir, endInput: !rpc, onEvent,
    command: located.node || located.executable, args: located.node ? [located.executable, ...args] : args,
    env: { ...env, PI_TELEMETRY: "0", REFRAME_PI_MANIFEST: manifest || "" },
    onStderr(tail, child) { if (!ready && tail.includes(TOOLS_READY)) { ready = true; onEvent({ type: "reframe_tools_ready" }, child); } } });
  const detail = stderr.replace(TOOLS_READY, "").trim();
  if (code && !rpc?.done) throw new Error(`Pi 执行失败${detail ? `：${detail.slice(-1200)}` : `（${code}）`}`);
}

/** Pi's model store and its CLI manager, which installs Pi when it is missing; see agent-catalog.ts. */
export async function createAgent({ cwd, dataDir, configDir }: AgentContext, { models, cli, login }: AgentOverride = {}) {
  const store = models || await createModelStore({ dataDir: configDir, cwd, filename: "pi-model-settings.json",
    readCatalog: dir => readPiCatalog(dir, dataDir), verify: options => verifyPiModel({ ...options, dataDir }) });
  models = store;
  cli ||= createPiCliManager({ dataDir, onUpdated: () => store.reset() });
  login ||= createLoginManager({ label: "Pi", driver: piLoginDriver({ dataDir }), onChanged: event => event === "login" ? store.refresh() : store.reset().catch(() => {}) });
  return { models, cli, login, run: runPi };
}

/** Providers Pi signs in to by subscription; each keeps its own login, so Pi logs in and out per provider. */
export const PI_PROVIDERS = [
  { id: "openai-codex", label: "ChatGPT（OpenAI Codex）" }, { id: "anthropic", label: "Claude（Anthropic）" },
  { id: "github-copilot", label: "GitHub Copilot" }, { id: "google-gemini-cli", label: "Google Gemini" },
];

/** Pi signs in with `pi auth login <provider>` (`--no-browser` for a device code) and reports readiness with `pi auth check`. */
export function piLoginDriver({ env = process.env, dataDir, run = runCliCommand }: { env?: NodeJS.ProcessEnv; dataDir?: string; run?: typeof runCliCommand } = {}): LoginDriver {
  const command = async (args: string[]) => {
    const located = await resolvePiExecutable(env, dataDir);
    if (!located) throw missing();
    return { file: located.node || located.executable, args: located.node ? [located.executable, ...args] : args, env: { ...env, PI_TELEMETRY: "0" } };
  };
  const terminal = ({ method, provider }: LoginRequest) => `pi auth login ${provider ?? ""}${method === "device" ? " --no-browser" : ""}`;
  return {
    methods: [{ id: "browser", kind: "browser", label: "用浏览器登录" }, { id: "device", kind: "device", label: "设备码登录" }],
    providers: PI_PROVIDERS,
    terminal,
    async account(signal) {
      const providers: string[] = [];
      for (const { id } of PI_PROVIDERS) {
        const { file, args, env: childEnv } = await command(["auth", "check", "--provider", id, "--json"]);
        let ready: unknown;
        try { ready = fieldsOf(parseJson(await run(file, args, { env: childEnv, signal, timeout: 15_000 }))).ready; }
        catch { throw new Error("无法读取 Pi 登录状态，请升级 Pi 后重试。"); }
        if (typeof ready !== "boolean") throw new Error("无法识别 Pi 登录状态，请升级 Pi 后重试。");
        if (ready) providers.push(id);
      }
      return { signedIn: providers.length > 0, providers, label: providers.map(id => PI_PROVIDERS.find(item => item.id === id)?.label).join("、") || null };
    },
    async login(request, context) {
      const { file, args, env: childEnv } = await command(["auth", "login", request.provider ?? "", ...(request.method === "device" ? ["--no-browser"] : [])]);
      await runLoginProcess({ file, args, env: childEnv, context, label: "Pi", terminal: terminal(request) });
    },
    async logout({ provider }, signal) {
      const { file, args, env: childEnv } = await command(["auth", "logout", provider ?? ""]);
      try { await run(file, args, { env: childEnv, signal, timeout: 30_000 }); }
      catch { throw new Error(`Pi 退出登录失败，请在终端运行 pi auth logout ${provider ?? ""}。`); }
    },
  };
}

async function contextKey(dataDir?: string) {
  const configDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  const located = await resolvePiExecutable(process.env, dataDir);
  const executable = located?.resolved || process.env.PI_BIN || "pi";
  const fingerprint = await Promise.all([executable, ...["auth.json", "models.json", "settings.json"].map(name => join(configDir, name))].map(async path => {
    try { const info = await stat(path); return [path, info.ino, info.size, info.mtimeMs, info.ctimeMs]; }
    catch (error) { if (errorCode(error) === "ENOENT") return [path, null]; throw error; }
  }));
  return createHash("sha256").update(JSON.stringify([configDir, fingerprint])).digest("hex");
}

export async function runPi({ input, schema, signal, onProgress = () => {}, instructions = "", modelSettings, probe = false, dataDir, session }: AgentRunOptions): Promise<AgentRunResult> {
  signal?.throwIfAborted();
  if (!modelSettings?.model) throw new Error("请先在连接设置中选择并验证 Pi 模型。");
  const model = modelSettings.model;
  if (modelSettings.accountKey && modelSettings.accountKey !== await contextKey(dataDir)) throw changed("Pi 登录、模型配置或 CLI 已变化，请刷新模型列表并重新验证。");
  return withPrivateFolder("reframe-pi-", async dir => {
    const { images, references, skillText, manifest } = await taskResources(input, dir, { probe, label: "Pi" });
    signal?.throwIfAborted();
    const system = taskSystemPrompt({ instructions, skillText, references, schema });
    const systemPath = join(dir, "system.txt");
    await writeFile(systemPath, system, { mode: 0o600 });
    const args = ["--print", "--mode", "json", ...isolation, "--system-prompt", systemPath, "--append-system-prompt", "",
      ...(probe ? ["--no-tools"] : ["-e", extension, "--tools", "alchemy_inspect_image,alchemy_read_reference"])];
    args.push("--model", model);
    if (!model.includes("/") && modelSettings.provider) args.push("--provider", modelSettings.provider);
    if (modelSettings?.reasoningEffort) args.push("--thinking", modelSettings.reasoningEffort);
    args.push(...images.map(path => `@${path}`));
    let final: Record<string, unknown> | undefined, toolsReady = probe;
    onProgress({ stage: "Pi 正在读取图片分析规则…", model: modelSettings?.model });
    session?.heard();
    await invoke({ dir, args, signal, manifest, dataDir, timeoutMs: probe ? 90_000 : 600_000,
      input: input.flatMap(item => item.type === "text" ? [item.text] : []).join("\n\n"),
      onEvent(event) {
        session?.heard();
        if (event.type === "reframe_tools_ready") toolsReady = true;
        const message = isRecord(event.message) ? event.message : undefined, toolArgs = fieldsOf(event.args);
        if (event.type === "message_end" && message?.role === "assistant") final = message;
        const image = typeof toolArgs.image === "number" || typeof toolArgs.image === "string" ? toolArgs.image : "";
        if (event.type === "tool_execution_start") onProgress({ stage: event.toolName === "alchemy_inspect_image"
          ? `Pi 正在检查图 ${image || ""}${toolArgs.bbox ? " 的局部细节" : ""}…` : "Pi 正在读取技能参考资料…" });
        if (event.type === "message_update" && fieldsOf(event.assistantMessageEvent).type === "text_delta") onProgress({ stage: "Pi 正在整理提示词…" });
      } });
    signal?.throwIfAborted();
    if (!final || final.stopReason !== "stop") throw new Error(final?.stopReason === "length" ? "Pi 输出被截断，请重试。" : `Pi 未完成任务${typeof final?.errorMessage === "string" && final.errorMessage ? `：${final.errorMessage.slice(0, 1200)}` : "。"}`);
    if (!toolsReady) throw cliFailure("Pi 未加载 Reframe 图像工具，请更新 Pi 后重试。");
    const expected = model.includes("/") ? model : `${modelSettings.provider}/${model}`;
    if (`${String(final.provider)}/${String(final.model)}` !== expected)
      throw changed("Pi 实际使用的模型与已选择模型不一致，请刷新模型列表并重新验证。");
    const content = entries(final.content).map(fieldsOf);
    const text = finalText(content.filter(item => item.type === "text").map(item => item.text).join("\n").trim(), "Pi");
    if (schema) { try { parseJson(text); } catch { throw new Error("Pi 返回的结果不是有效 JSON，请重试。"); } }
    if (probe && modelSettings.accountKey && modelSettings.accountKey !== await contextKey(dataDir))
      throw changed("Pi 认证或配置已更新，请刷新模型列表并重新验证。");
    signal?.throwIfAborted();
    return { text, images: [] };
  });
}

type PiModel = { id: string; name?: string; provider: string; reasoning?: boolean; input?: string[] };
// A model entry from Pi's `get_available_models`; entries without a string id and provider cannot be selected.
function piModel(value: unknown): PiModel | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.provider !== "string") return undefined;
  const { id, provider, name, reasoning, input } = value;
  return { id, provider, name: typeof name === "string" ? name : undefined, reasoning: !!reasoning,
    input: Array.isArray(input) ? input.filter((item: unknown): item is string => typeof item === "string") : undefined };
}
// The id of an RPC response this module requested, or undefined for any other line.
const responseId = (event: AgentEvent) => {
  const id: unknown = event.id;
  return event.type === "response" && (id === "models" || id === "state") ? id : undefined;
};

export async function readPiCatalog(_cwd: string | undefined, dataDir?: string): Promise<ModelCatalog> {
  return withPrivateFolder("reframe-pi-catalog-", async dir => {
    const responses = new Map<string, unknown>(), rpc = { done: false };
    await invoke({ dir, dataDir, args: ["--mode", "rpc", ...isolation, "--no-tools", "--system-prompt", "Reframe model catalog", "--append-system-prompt", ""],
      timeoutMs: 45_000, rpc, input: '{"id":"models","type":"get_available_models"}\n{"id":"state","type":"get_state"}\n',
      onEvent(event, child) {
        const id = responseId(event);
        if (!id) return;
        if (!event.success) throw new Error("无法读取 Pi 模型目录，请检查本机 Pi 配置。");
        responses.set(id, event.data);
        if (responses.size === 2) { rpc.done = true; child.stdin.end(); child.kill("SIGTERM"); }
      } });
    if (!rpc.done) throw new Error("Pi 模型目录响应不完整。");
    const current = fieldsOf(fieldsOf(responses.get("state")).model);
    const listed = entries(fieldsOf(responses.get("models")).models).flatMap(entry => piModel(entry) ?? []);
    const models = listed.filter(model => model.input?.includes("image")).map(model => ({
      model: `${model.provider}/${model.id}`, provider: model.provider, label: `${model.name || model.id} · ${model.provider}`,
      reasoningEffort: model.reasoning ? "medium" : "off",
      supportedReasoningEfforts: (model.reasoning ? ["off", "minimal", "low", "medium", "high"] : ["off"]).map(reasoningEffort => ({ reasoningEffort })),
      isDefault: model.id === current.id && model.provider === current.provider,
    }));
    const accountKey = await contextKey(dataDir);
    return { accountKey, accountLabel: "Pi 本机配置", provider: "pi", models };
  });
}

export async function verifyPiModel({ cwd, dataDir, selection, signal }: { cwd?: string; dataDir?: string; selection: ModelSelection; signal?: AbortSignal }) {
  const result = await runPi({ cwd, dataDir, signal, modelSettings: selection, probe: true,
    instructions: "仅按用户要求回复文字，不调用工具。", input: [{ type: "text", text: "仅回复 OK。" }] });
  if (!result.text.trim()) throw new Error("Pi 未返回有效响应，请重新验证。");
}

// Candidate verification loads only our extension and requests metadata; it never sends a prompt.
export async function verifyPiInstallation({ executable, node, env, dir, signal }: PiVerification) {
  const manifest = join(dir, 'verification.json'), system = join(dir, 'verification-system.txt');
  await writeFile(manifest, JSON.stringify({ images: [], references: {} }), { mode: 0o600 });
  await writeFile(system, 'Reframe CLI compatibility check', { mode: 0o600 });
  const replies = new Set<string>(), rpc = { done: false }; let ready = false;
  await invoke({ executable, node, env, dir, signal, manifest, timeoutMs: 30_000, rpc,
    args: ['--mode', 'rpc', ...isolation, '--system-prompt', system, '--append-system-prompt', '', '-e', extension, '--tools', 'alchemy_inspect_image,alchemy_read_reference'],
    input: '{"id":"state","type":"get_state"}\n{"id":"models","type":"get_available_models"}\n',
    onEvent(event, child) {
      if (event.type === 'reframe_tools_ready') ready = true;
      const id = responseId(event);
      if (id) {
        if (!event.success) throw Error('Pi RPC 兼容检查失败。');
        replies.add(id);
      }
      if (ready && replies.size === 2) { rpc.done = true; child.stdin.end(); child.kill('SIGTERM'); }
    } });
  if (!rpc.done) throw Error('Pi 未通过 Reframe 工具与 RPC 兼容检查。');
}
