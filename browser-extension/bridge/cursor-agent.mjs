import { createHash } from "node:crypto";
import { chmod, mkdir, symlink, writeFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createModelStore } from "./models.mjs";
import { createCursorCliManager, resolveCursorExecutable } from "./cursor-cli.mjs";
import { taskResources, taskSystemPrompt } from "./skill-resources.mjs";
import { toolServer } from "./reframe-tools.mjs";
import { runAgentProcess, withPrivateFolder, finalText, cliFailure } from "./agent-process.mjs";

// Cursor routes to several model vendors; Claude's per-image limits are the strictest of them.
const CURSOR_IMAGE_LIMITS = { maxEdge: 2000, maxPixels: 4_000_000, maxBytes: 3_750_000 };
const SERVER = "reframe";
const TOOLS = ["alchemy_inspect_image", "alchemy_read_reference"];
// Besides Reframe's MCP tools, the agent may only list MCP tools and keep its own todo list; any other tool stops the task.
const BOOKKEEPING = new Set(["getMcpToolsToolCall", "updateTodosToolCall", "readTodosToolCall"]);
// Defense in depth for the tool guard: built-in file, shell and web tools are denied, reads stay inside the empty workspace.
const SETTINGS = { version: 1, approvalMode: "allowlist", autoAcceptWebSearch: false,
  permissions: { allow: [`Mcp(${SERVER}:*)`], deny: ["Shell(*)", "Read(**)", "Write(**)", "Grep(**)", "WebFetch(*)", "WebSearch(*)"], readBoundary: "workspace" } };
// Only system, locale, proxy and certificate settings plus Cursor's own credential variables reach the CLI. Host CURSOR_*
// variables (an IDE terminal's session), XDG_CONFIG_HOME and other tools' folders would load the user's context.
const KEEP_ENV = /^(?:USER|LOGNAME|SHELL|TMPDIR|LANG|LC_\w+|TZ|TERM|CURSOR_API_KEY|CURSOR_API_ENDPOINT|(?:HTTPS?|ALL|NO)_PROXY|(?:https?|all|no)_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_(?:FILE|DIR))$/;
const CREDENTIAL_ENV = ["CURSOR_API_KEY", "CURSOR_API_ENDPOINT"];
// The CLI runs its bundled Node and needs only system tools; with npx out of reach it does not download and start npm packages
// (its TypeScript language server) in each private home.
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
// Cursor downloads the account's plugins (with their MCP servers) and its own skills into ~/.cursor on every start. Read-only
// empty folders make both downloads fail fast, so the session keeps only Cursor's core tools and Reframe's, and starts sooner.
const LOCKED = ["plugins", "skills-cursor"];
// The prompt is one argument (the CLI has no stdin option); current macOS allows 1 MiB for arguments and environment together.
// A system that allows less refuses to start the CLI, which the Agent process module reports as the same size error.
const MAX_PROMPT = 512 * 1024;
const missing = () => cliFailure("找不到 Cursor CLI，请先安装 Cursor CLI 或配置 CURSOR_BIN。");
const changed = (message = "Cursor 登录账号或本机程序已变化，请刷新模型列表并重新验证。") => Object.assign(new Error(message), { modelContextChanged: true, recovery: "models" });
const loginRequired = executable => Object.assign(new Error(`Cursor 未登录，请在终端运行 ${executable} login 后刷新模型列表。`), { recovery: "models" });
// Cursor reports models by display name, padded with zero-width spaces and default/current markers in `cursor-agent models`.
const displayName = text => String(text ?? "").replace(/[​-‍﻿]/g, "").replace(/\s*\((?:default|current)\)\s*$/i, "").replace(/\s+/g, " ").trim();

/**
 * A private home and empty workspace for one Cursor session. HOME supplies Cursor's and other tools' skills, plugins, rules,
 * MCP servers and IDE data, so the private home holds only a link to the macOS keychain where `cursor-agent login` keeps its
 * tokens, plus the session's own `~/.cursor` settings and MCP list. The workspace and its ancestors supply rules, so the
 * workspace is an empty folder in the system temp folder.
 */
function withCursorHome(env, prefix, action) {
  return withPrivateFolder(prefix, async dir => {
    const home = join(dir, "home"), cursor = join(home, ".cursor"), workspace = join(dir, "workspace"), task = join(dir, "task");
    await Promise.all([mkdir(join(home, "Library"), { recursive: true, mode: 0o700 }), mkdir(cursor, { recursive: true, mode: 0o700 }), mkdir(workspace, { mode: 0o700 }), mkdir(task, { mode: 0o700 })]);
    await symlink(join(env.HOME || homedir(), "Library/Keychains"), join(home, "Library/Keychains"));
    await writeFile(join(cursor, "cli-config.json"), JSON.stringify(SETTINGS), { mode: 0o600 });
    const locked = LOCKED.map(name => join(cursor, name));
    await Promise.all(locked.map(folder => mkdir(folder, { mode: 0o500 })));
    const childEnv = { ...Object.fromEntries(Object.entries(env).filter(([key, value]) => KEEP_ENV.test(key) && value !== undefined)),
      PATH: SYSTEM_PATH, HOME: home, CURSOR_CONFIG_DIR: cursor };
    try { return await action({ cursor, workspace, task, env: childEnv }); }
    finally { await Promise.all(locked.map(folder => chmod(folder, 0o700).catch(() => {}))); }
  });
}

const invoke = ({ executable, ...options }) => runAgentProcess({ ...options, command: executable, label: "Cursor", missing });

/** Login identity from the private session's `cursor-agent status`, environment credentials and the executable fingerprint. */
async function cursorContext(env, session, signal) {
  const located = await resolveCursorExecutable(env);
  if (!located) throw missing();
  const { code, stdout } = await invoke({ executable: located.executable, args: ["status", "--format", "json"], cwd: session.workspace, env: session.env, signal, timeoutMs: 20_000 });
  let status;
  try { status = JSON.parse(stdout); } catch {}
  if (!status || typeof status !== "object") throw cliFailure(code ? `Cursor CLI 无法读取登录状态（${code}），请更新 CLI 后重试。` : "Cursor CLI 无法读取登录状态，请更新 CLI 后重试。");
  if (status.isAuthenticated !== true) throw loginRequired(located.executable);
  const info = await stat(located.resolved);
  const identity = { status: status.status ?? null, userId: status.userInfo?.userId ?? null, email: status.userInfo?.email ?? null };
  const credentials = Object.fromEntries(CREDENTIAL_ENV.map(key => [key, env[key] ?? null]));
  const accountKey = createHash("sha256").update(JSON.stringify({ identity, credentials, executable: located.resolved,
    stamp: [info.ino, info.size, info.mtimeMs, info.ctimeMs] })).digest("hex");
  return { executable: located.executable, accountKey };
}

function supported(env) {
  return resolveCursorExecutable(env).then(located => {
    if (!located) throw missing();
    if (process.platform !== "darwin") throw cliFailure("Cursor 接入目前仅支持 macOS：其他系统上无法在隔离环境中保留 Cursor 登录。");
  });
}

/** The task as one prompt: Cursor's headless mode has no system prompt option and takes images only through the Reframe tools. */
function taskPrompt({ input, probe, instructions, skillText, references, schema }) {
  let count = 0;
  const task = input.map(item => item.type === "text" ? item.text : item.type === "localImage" ? `[图 ${++count}]` : "").filter(Boolean).join("\n\n");
  if (probe) return { prompt: [instructions, task].filter(Boolean).join("\n\n"), count: 0 };
  const prompt = [taskSystemPrompt({ instructions, skillText, references, schema }),
    `本次工具由 MCP 服务器 ${SERVER} 提供：${TOOLS.join("、")}。不要使用其他工具，不要读取或修改文件，不要运行命令。`,
    count ? `本次输入图片不随消息附带，共 ${count} 张。开始分析前，依次调用 ${TOOLS[0]}，只传 image、不传 bbox，查看图 1 到图 ${count}；需要细节时再传 bbox 检查局部。` : "",
    "以下是本次任务：", task].filter(Boolean).join("\n\n");
  return { prompt, count };
}

function toolName(call) {
  const [kind, value] = Object.entries(call || {})[0] || [];
  if (kind !== "mcpToolCall") return { kind };
  const args = value?.args || {};
  const server = args.providerIdentifier ?? args.serverIdentifier;
  return { kind, server, tool: args.toolName, args: args.args || {}, result: value?.result };
}

function jsonText(text) {
  const fenced = text.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/);
  const body = fenced ? fenced[1].trim() : text;
  try { JSON.parse(body); } catch { throw new Error("Cursor 返回的结果不是有效 JSON，请重试。"); }
  return body;
}

/** Cursor's model store and its CLI manager, which updates only the official installer's launcher; see agent-catalog.mjs. */
export async function createAgent({ cwd, configDir }, { models, cli } = {}) {
  models ||= await createModelStore({ dataDir: configDir, cwd, filename: "cursor-model-settings.json", readCatalog: readCursorCatalog, verify: verifyCursorModel });
  cli ||= createCursorCliManager({ onUpdated: () => models.reset() });
  return { models, cli, run: runCursor };
}

export async function runCursor({ input = [], schema, signal, onProgress = () => {}, instructions = "", modelSettings, probe = false, env = process.env }) {
  signal?.throwIfAborted();
  if (!modelSettings?.model) throw new Error("请先在连接设置中选择并验证 Cursor 模型。");
  await supported(env);
  return withCursorHome(env, "reframe-cursor-", async session => {
    const context = await cursorContext(env, session, signal);
    if (modelSettings.accountKey && modelSettings.accountKey !== context.accountKey) throw changed();
    if (!modelSettings.label) throw changed("请刷新 Cursor 模型列表并重新验证所选模型。");
    const { references, skillText, manifest } = await taskResources(input, session.task, { probe, label: "Cursor", limits: CURSOR_IMAGE_LIMITS });
    const { prompt, count } = taskPrompt({ input, probe, instructions, skillText, references, schema });
    if (Buffer.byteLength(prompt) > MAX_PROMPT) throw new Error("任务说明与技能资料过长，Cursor 无法在一次调用中接收。");
    // Cursor reads MCP servers only from ~/.cursor/mcp.json and the workspace's .cursor/mcp.json, not from CURSOR_CONFIG_DIR.
    if (!probe) await writeFile(join(session.cursor, "mcp.json"), JSON.stringify({ mcpServers: { [SERVER]: { command: process.execPath, args: [toolServer, manifest] } } }), { mode: 0o600 });
    const args = ["-p", "--output-format", "stream-json", "--trust", "--workspace", session.workspace, "--model", modelSettings.model,
      ...(probe ? [] : ["--approve-mcps"]), prompt];
    const inspected = new Set();
    // Text before a tool call is narration; the answer is what Cursor says after its last tool call. A todo update after the
    // answer is still bookkeeping, so the text said before it is kept as the answer.
    let init, result, answer = "", beforeBookkeeping = "";
    onProgress({ stage: "Cursor 正在读取图片分析规则…", model: modelSettings.model });
    const { code, stderr } = await invoke({ executable: context.executable, args, cwd: session.workspace, env: session.env, signal, timeoutMs: probe ? 90_000 : 600_000,
      onEvent(event) {
        if (event.type === "system" && event.subtype === "init") {
          init = event;
          if (displayName(event.model) !== displayName(modelSettings.label))
            throw changed("Cursor 实际使用的模型与已选择模型不一致，请刷新模型列表并重新验证。");
        }
        if (event.type === "tool_call") {
          const call = toolName(event.tool_call);
          if (BOOKKEEPING.has(call.kind)) {
            if (answer.trim()) beforeBookkeeping = answer;
            answer = "";
            return;
          }
          answer = beforeBookkeeping = "";
          if (probe || call.kind !== "mcpToolCall" || call.server !== SERVER || !TOOLS.includes(call.tool))
            throw new Error("Cursor 调用了预期之外的工具，已停止任务；请更新插件或 CLI 后重试。");
          const image = call.args.image;
          if (call.tool === TOOLS[1]) onProgress({ stage: "Cursor 正在读取技能参考资料…" });
          else if (event.subtype === "started") onProgress({ stage: `Cursor 正在检查图 ${Number.isInteger(image) ? image : ""}${call.args.bbox ? " 的局部细节" : ""}…` });
          else if (event.subtype === "completed" && Number.isInteger(image) && !call.args.bbox && call.result?.success && !call.result.success.isError) inspected.add(image);
        }
        if (event.type === "assistant") {
          answer += (event.message?.content || []).filter(part => part?.type === "text" && typeof part.text === "string").map(part => part.text).join("");
          onProgress({ stage: "Cursor 正在整理提示词…" });
        }
        if (event.type === "result") result = event;
      } });
    signal?.throwIfAborted();
    if (/Cannot use this model\b/.test(stderr))
      throw Object.assign(new Error("Cursor 无法使用所选模型，请刷新模型列表并重新验证。"), { modelUnavailable: true, recovery: "models" });
    if (/\bAuthentication required\b|\bnot (?:logged in|authenticated)\b/i.test(stderr)) throw loginRequired(context.executable);
    if (!result) throw new Error(`Cursor 未完成任务${stderr ? `：${stderr.slice(-1200)}` : code ? `（${code}）。` : "。"}`);
    if (result.is_error || result.subtype !== "success")
      throw new Error(`Cursor 未完成任务：${String(typeof result.result === "string" && result.result ? result.result : result.subtype || "未知错误").slice(0, 1200)}`);
    if (!init) throw new Error("Cursor 未报告会话初始化信息，请更新 CLI 后重试。");
    for (let image = 1; image <= count; image++)
      if (!inspected.has(image)) throw new Error("Cursor 未查看全部输入图片，已停止任务；请重试或换用其他模型。");
    // `result.result` joins every assistant message of the run, so the answer comes from the messages after the last tool call.
    let text = answer.trim() || beforeBookkeeping.trim();
    finalText(text, "Cursor");
    if (schema) text = jsonText(text);
    signal?.throwIfAborted();
    return { text, images: [] };
  });
}

/** `cursor-agent models` in the private session, with the plan from `cursor-agent about`; effort is part of each model id. */
export async function readCursorCatalog(_cwd, { env = process.env, signal } = {}) {
  await supported(env);
  return withCursorHome(env, "reframe-cursor-catalog-", async session => {
    const context = await cursorContext(env, session, signal);
    const run = args => invoke({ executable: context.executable, args, cwd: session.workspace, env: session.env, signal, timeoutMs: 45_000 });
    const [list, about] = await Promise.all([run(["models"]), run(["about", "--format", "json"])]);
    const lines = list.stdout.split(/\r?\n/);
    if (list.code || !/^Available models\b/.test(lines[0]?.trim() || "")) throw new Error("无法读取 Cursor 模型目录，请更新 CLI 后重试。");
    const models = new Map();
    for (const line of lines.slice(1)) {
      const match = line.match(/^([\w.[\]:-]{1,200}) - (.+)$/);
      if (!match || models.has(match[1])) continue;
      const label = displayName(match[2]);
      models.set(match[1], { model: match[1], label: label || match[1], reasoningEffort: undefined, supportedReasoningEfforts: [], isDefault: /\(default\)\s*$/i.test(match[2].replace(/[​-‍﻿]/g, "")) });
    }
    if (!models.size) throw new Error("无法读取 Cursor 模型目录，请更新 CLI 后重试。");
    let tier;
    try { tier = JSON.parse(about.stdout)?.subscriptionTier; } catch {}
    return { accountKey: context.accountKey, accountLabel: typeof tier === "string" && /^[\w .-]{1,40}$/.test(tier) ? `Cursor · ${tier}` : "Cursor", provider: "cursor", models: [...models.values()] };
  });
}

export async function verifyCursorModel({ selection, signal, env }) {
  const result = await runCursor({ signal, env, modelSettings: selection, probe: true,
    instructions: "这是模型连接检查。仅按用户要求回复文字，不调用任何工具，不读取文件，不执行其他任务。", input: [{ type: "text", text: "仅回复 OK。" }] });
  if (!result.text.trim()) throw new Error("Cursor 未返回有效响应，请重新验证。");
}
