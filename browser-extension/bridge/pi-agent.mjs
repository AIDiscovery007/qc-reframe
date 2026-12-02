import { createHash } from "node:crypto";
import { writeFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createModelStore } from "./models.mjs";
import { createPiCliManager, resolvePiExecutable } from "./pi-cli.mjs";
import { taskResources, taskSystemPrompt } from "./skill-resources.mjs";
import { runAgentProcess, withPrivateFolder, finalText, cliFailure } from "./agent-process.mjs";
import { NO_METRICS, toolDetail } from "./reverse-metrics.mjs";

const extension = fileURLToPath(new URL("./pi-extension.mjs", import.meta.url));
const isolation = ["--no-session", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-themes", "--no-approve", "--offline"];

const missing = () => cliFailure("找不到 Pi CLI，请先安装 Pi 或配置 PI_BIN。");
const changed = message => Object.assign(new Error(message), { modelContextChanged: true, recovery: "models" });
// Pi routes extension stdout through its output guard to stderr.
const TOOLS_READY = '{"type":"reframe_tools_ready"}';

// A non-zero exit fails the run unless an RPC exchange already finished and stopped Pi itself.
async function invoke({ dir, args, rpc, executable, node, dataDir, env = process.env, manifest, onEvent, ...options }) {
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

/** Pi's model store and its CLI manager, which installs Pi when it is missing; see agent-catalog.mjs. */
export async function createAgent({ cwd, dataDir, configDir }, { models, cli } = {}) {
  models ||= await createModelStore({ dataDir: configDir, cwd, filename: "pi-model-settings.json",
    readCatalog: dir => readPiCatalog(dir, dataDir), verify: options => verifyPiModel({ ...options, dataDir }) });
  cli ||= createPiCliManager({ dataDir, onUpdated: () => models.reset() });
  return { models, cli, run: runPi };
}

async function contextKey(dataDir) {
  const configDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  const located = await resolvePiExecutable(process.env, dataDir);
  const executable = located?.resolved || process.env.PI_BIN || "pi";
  const fingerprint = await Promise.all([executable, ...["auth.json", "models.json", "settings.json"].map(name => join(configDir, name))].map(async path => {
    try { const info = await stat(path); return [path, info.ino, info.size, info.mtimeMs, info.ctimeMs]; }
    catch (error) { if (error.code === "ENOENT") return [path, null]; throw error; }
  }));
  return createHash("sha256").update(JSON.stringify([configDir, fingerprint])).digest("hex");
}

export async function runPi({ input, schema, cwd, signal, onProgress = () => {}, instructions = "", modelSettings, probe = false, dataDir, metrics = NO_METRICS }) {
  signal?.throwIfAborted();
  if (!modelSettings?.model) throw new Error("请先在连接设置中选择并验证 Pi 模型。");
  if (modelSettings.accountKey && modelSettings.accountKey !== await contextKey(dataDir)) throw changed("Pi 登录、模型配置或 CLI 已变化，请刷新模型列表并重新验证。");
  return withPrivateFolder("reframe-pi-", async dir => {
    const { images, references, skillText, manifest, preload } = await taskResources(input, dir, { probe, label: "Pi" });
    signal?.throwIfAborted();
    const system = taskSystemPrompt({ instructions, skillText, references, preload, schema });
    const systemPath = join(dir, "system.txt");
    await writeFile(systemPath, system, { mode: 0o600 });
    const args = ["--print", "--mode", "json", ...isolation, "--system-prompt", systemPath, "--append-system-prompt", "",
      ...(probe ? ["--no-tools"] : ["-e", extension, "--tools", "alchemy_inspect_image,alchemy_read_reference"])];
    if (modelSettings?.model) {
      args.push("--model", modelSettings.model);
      if (!modelSettings.model.includes("/") && modelSettings.provider) args.push("--provider", modelSettings.provider);
    }
    if (modelSettings?.reasoningEffort) args.push("--thinking", modelSettings.reasoningEffort);
    args.push(...images.map(path => `@${path}`));
    let final, toolsReady = probe;
    const running = new Map();
    // Pi's JSON mode sends only text increments and marks no narration, so the answer so far is the latest assistant
    // message's text, joined the way the final text is; a new message clears what the last one showed.
    let answer = [];
    metrics.mark("process");
    onProgress({ stage: "Pi 正在读取图片分析规则…", model: modelSettings?.model });
    await invoke({ dir, args, signal, manifest, dataDir, timeoutMs: probe ? 90_000 : 600_000,
      input: input.filter(item => item.type === "text").map(item => item.text).join("\n\n"),
      onEvent(event) {
        if (event.type === "reframe_tools_ready") toolsReady = true;
        if (event.type === "message_end" && event.message?.role === "assistant") {
          final = event.message;
          const usage = event.message.usage;
          metrics.call(usage ? { input: usage.input, cached: usage.cacheRead, cacheWrite: usage.cacheWrite, output: usage.output } : {});
        }
        if (event.type === "tool_execution_start") running.set(event.toolCallId, metrics.tool(event.toolName, toolDetail(event.toolName, event.args)));
        if (event.type === "tool_execution_end") { running.get(event.toolCallId)?.(!event.isError); running.delete(event.toolCallId); }
        if (event.type === "agent_end") metrics.mark("turnEnd");
        if (event.type === "tool_execution_start") onProgress({ stage: event.toolName === "alchemy_inspect_image"
          ? `Pi 正在检查图 ${event.args?.image || ""}${event.args?.regions || event.args?.bbox ? " 的局部细节" : ""}…` : "Pi 正在读取技能参考资料…" });
        if (event.type === "message_start" && event.message?.role === "assistant") {
          if (answer.length) onProgress({ output: "" });
          answer = [];
        }
        if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
          const { contentIndex = 0, delta } = event.assistantMessageEvent;
          metrics.mark("firstOutput");
          if (Number.isInteger(contentIndex) && contentIndex >= 0 && typeof delta === "string") answer[contentIndex] = (answer[contentIndex] ?? "") + delta;
          onProgress({ stage: "Pi 正在整理提示词…", output: answer.filter(Boolean).join("\n") });
        }
      } });
    signal?.throwIfAborted();
    if (!final || final.stopReason !== "stop") throw new Error(final?.stopReason === "length" ? "Pi 输出被截断，请重试。" : `Pi 未完成任务${final?.errorMessage ? `：${String(final.errorMessage).slice(0, 1200)}` : "。"}`);
    if (!toolsReady) throw cliFailure("Pi 未加载 Reframe 图像工具，请更新 Pi 后重试。");
    const expected = modelSettings.model.includes("/") ? modelSettings.model : `${modelSettings.provider}/${modelSettings.model}`;
    if (`${final.provider}/${final.model}` !== expected)
      throw changed("Pi 实际使用的模型与已选择模型不一致，请刷新模型列表并重新验证。");
    const text = finalText((final.content || []).filter(item => item.type === "text").map(item => item.text).join("\n").trim(), "Pi");
    if (schema) { try { JSON.parse(text); } catch { throw new Error("Pi 返回的结果不是有效 JSON，请重试。"); } }
    if (probe && modelSettings.accountKey && modelSettings.accountKey !== await contextKey(dataDir))
      throw changed("Pi 认证或配置已更新，请刷新模型列表并重新验证。");
    signal?.throwIfAborted();
    return { text, images: [] };
  });
}

export async function readPiCatalog(cwd, dataDir) {
  return withPrivateFolder("reframe-pi-catalog-", async dir => {
    const responses = new Map(), rpc = { done: false };
    await invoke({ dir, dataDir, args: ["--mode", "rpc", ...isolation, "--no-tools", "--system-prompt", "Reframe model catalog", "--append-system-prompt", ""],
      timeoutMs: 45_000, rpc, input: '{"id":"models","type":"get_available_models"}\n{"id":"state","type":"get_state"}\n',
      onEvent(event, child) {
        if (event.type !== "response" || !["models", "state"].includes(event.id)) return;
        if (!event.success) throw new Error("无法读取 Pi 模型目录，请检查本机 Pi 配置。");
        responses.set(event.id, event.data);
        if (responses.size === 2) { rpc.done = true; child.stdin.end(); child.kill("SIGTERM"); }
      } });
    if (!rpc.done) throw new Error("Pi 模型目录响应不完整。");
    const current = responses.get("state")?.model;
    const models = (responses.get("models")?.models || []).filter(model => model.input?.includes("image")).map(model => ({
      model: `${model.provider}/${model.id}`, provider: model.provider, label: `${model.name || model.id} · ${model.provider}`,
      reasoningEffort: model.reasoning ? "medium" : "off",
      supportedReasoningEfforts: (model.reasoning ? ["off", "minimal", "low", "medium", "high"] : ["off"]).map(reasoningEffort => ({ reasoningEffort })),
      isDefault: model.id === current?.id && model.provider === current?.provider,
    }));
    const accountKey = await contextKey(dataDir);
    return { accountKey, accountLabel: "Pi 本机配置", provider: "pi", models };
  });
}

export async function verifyPiModel({ cwd, dataDir, selection, signal }) {
  const result = await runPi({ cwd, dataDir, signal, modelSettings: selection, probe: true,
    instructions: "仅按用户要求回复文字，不调用工具。", input: [{ type: "text", text: "仅回复 OK。" }] });
  if (!result.text.trim()) throw new Error("Pi 未返回有效响应，请重新验证。");
}

// Candidate verification loads only our extension and requests metadata; it never sends a prompt.
export async function verifyPiInstallation({ executable, node, env, dir, signal }) {
  const manifest = join(dir, 'verification.json'), system = join(dir, 'verification-system.txt');
  await writeFile(manifest, JSON.stringify({ images: [], references: {} }), { mode: 0o600 });
  await writeFile(system, 'Reframe CLI compatibility check', { mode: 0o600 });
  const replies = new Set(), rpc = { done: false }; let ready = false;
  await invoke({ executable, node, env, dir, signal, manifest, timeoutMs: 30_000, rpc,
    args: ['--mode', 'rpc', ...isolation, '--system-prompt', system, '--append-system-prompt', '', '-e', extension, '--tools', 'alchemy_inspect_image,alchemy_read_reference'],
    input: '{"id":"state","type":"get_state"}\n{"id":"models","type":"get_available_models"}\n',
    onEvent(event, child) {
      if (event.type === 'reframe_tools_ready') ready = true;
      if (event.type === 'response' && ['state', 'models'].includes(event.id)) {
        if (!event.success) throw Error('Pi RPC 兼容检查失败。');
        replies.add(event.id);
      }
      if (ready && replies.size === 2) { rpc.done = true; child.stdin.end(); child.kill('SIGTERM'); }
    } });
  if (!rpc.done) throw Error('Pi 未通过 Reframe 工具与 RPC 兼容检查。');
}
