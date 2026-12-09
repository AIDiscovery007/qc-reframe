import { withCodex, retryCodexStartup, fields, text, list, type CodexMessage, type DynamicTool } from "./codex-rpc.ts";
import { codexRateLimitError } from "./errors.ts";
import { createModelStore } from "./models.ts";
import { createCliManager } from "./cli.ts";
import { createLoginManager } from "./agent-login.ts";
import { codexLoginDriver } from "./codex-login.ts";
import { withPrivateFolder } from "./agent-process.ts";
import { createImageInspection } from "./inspection.ts";
import { assertModelContext, modelError, generationContextError } from "./model-context.ts";
import { taskResources, taskSystemPrompt, referenceToolSpec, readReference, type References } from "./skill-resources.ts";
import type { AgentContext, AgentOverride, AgentParts } from "./agent-catalog.ts";
import type { AgentRunOptions, AgentRunResult } from "./types.ts";
import { isRecord } from "../lib/unknown-value.ts";

type ThreadOptions = AgentRunOptions & { cwd: string; dynamicTools: DynamicTool[] };

// Context sources a Reframe task never needs: project and global skills, project AGENTS.md, environment and permission
// notes, apps, plugins, browsers, sub-agents, web search, shell and its environment snapshot, file image viewing and user
// questions. Image generation is on only for generation. Unknown keys are ignored by older CLIs. The user's global AGENTS.md
// and the model's own code-mode tools have no switch and still reach the model.
const ISOLATION = {
  project_doc_max_bytes: 0, include_permissions_instructions: false, include_environment_context: false,
  include_collaboration_mode_instructions: false, include_apps_instructions: false, web_search: "disabled",
  agents: { enabled: false }, skills: { include_instructions: false, bundled: { enabled: false } },
  features: { apps: false, plugins: false, remote_plugin: false, computer_use: false, browser_use: false, browser_use_external: false,
    in_app_browser: false, goals: false, hooks: false, multi_agent_v2: false, shell_tool: false, shell_snapshot: false, sleep_tool: false,
    skill_search: false, tool_suggest: false, image_generation: false, view_image: false },
  tools: { experimental_request_user_input: { enabled: false } },
};

const referenceTool = (references: References): DynamicTool => ({
  spec: { type: "function", ...referenceToolSpec, description: `${referenceToolSpec.description}\nWhen called via functions.exec, pass the returned text to text().` },
  // The executor runs synchronously, so a read failure becomes a rejection exactly as in an async function.
  call: (args: unknown) => new Promise(resolve => resolve({ success: true, contentItems: [{ type: "inputText", text: readReference(references, args) }] })),
});

/**
 * Codex reverses through its app-server, so the compatibility report gates it. Updating its CLI clears model trust, re-checks
 * compatibility and restarts session reading, which Codex also hosts; see agent-catalog.ts.
 */
export async function createAgent({ cwd, configDir, compatibility, resetSessions = () => {} }: AgentContext, { models, cli, login }: AgentOverride = {}): Promise<AgentParts> {
  const store = models || await createModelStore({ dataDir: configDir, cwd });
  cli ||= createCliManager({ onUpdated: async () => {
    try {
      await store.reset();
      const report = await compatibility.getCompatibility({ force: true });
      if (report.error) throw new Error(report.error);
    } finally { resetSessions(); }
  } });
  // Codex also hosts session reading, which reads the account that was signed in when it started.
  login ||= createLoginManager({ label: "Codex", driver: codexLoginDriver(), onChanged: async event => {
    try { await (event === "login" ? store.refresh() : store.reset().catch(() => {})); } finally { resetSessions(); }
  } });
  return { models: store, cli, login, run: runCodex, compatibility: true };
}

/**
 * Codex app-server runner: one ephemeral read-only thread per call in a private folder, with Reframe's instructions in place
 * of Codex's base prompt. Reverse adds its skill snapshot and tools; generation adds only the built-in image tool.
 */
export async function runCodex(options: AgentRunOptions): Promise<AgentRunResult> {
  return withPrivateFolder("reframe-codex-", async dir => {
    if (options.generation) return runThread({ ...options, cwd: dir, dynamicTools: [] });
    const { references, skillText } = await taskResources(options.input, dir, { probe: options.probe, label: "Codex" });
    return runThread({ ...options, cwd: dir, input: options.input.filter(item => item.type !== "skill"),
      instructions: options.probe ? options.instructions : taskSystemPrompt({ instructions: options.instructions ?? "", skillText, references, schemaRule: false }),
      dynamicTools: options.probe ? [] : [createImageInspection(options.input.flatMap(item => item.type === "localImage" ? [item.path] : [])), referenceTool(references)] });
  });
}

// A start that timed out finding the account's workspace route runs once more; see retryCodexStartup.
function runThread(options: ThreadOptions): Promise<AgentRunResult> {
  return retryCodexStartup(inputSent => runTurn({ ...options, inputSent }), { signal: options.signal,
    onRetry: () => options.onProgress?.({ stage: "Codex 连接 ChatGPT 超时，正在重试一次…" }) });
}

// Codex waits out an HTTP 429 for about 10 minutes from the first request, saying nothing; a turn's cap must outlast that wait.
const TURN_TIMEOUT_MS = 900_000;

async function runTurn({ input, schema, cwd, signal, onProgress = () => {}, instructions, generation = false, modelSettings, probe = false, dynamicTools = [], inputSent, session }: ThreadOptions & { inputSent(): void }): Promise<AgentRunResult> {
  let threadId: string | undefined;
  let finalText = "";
  const images: unknown[] = [];
  let finish: () => void = () => {}, fail: (error: unknown) => void = () => {};
  const completed = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
  completed.catch(() => {});
  const onNotification = (message: CodexMessage) => {
    const p = fields(message.params);
    if (threadId && p.threadId && p.threadId !== threadId) return;
    if (threadId) session?.heard();
    const item = isRecord(p.item) ? p.item : undefined;
    if (message.method === "item/started" && item?.type === "dynamicToolCall" && item.tool === referenceToolSpec.name)
      onProgress({ stage: "正在读取技能参考资料…" });
    if (message.method === "item/agentMessage/delta")
      onProgress({ stage: generation ? "Codex 正在处理生图任务…" : "正在整理提示词…" });
    if (item?.type === "dynamicToolCall" && item.tool === "alchemy_inspect_image") {
      if (message.method === "item/started") {
        const args = fields(item.arguments);
        const label = typeof args.image === "number" && Number.isInteger(args.image) ? `图 ${args.image}` : "图片";
        const scale = typeof args.scale === "number" || typeof args.scale === "string" ? args.scale : 1;
        onProgress({ stage: args.bbox
          ? `正在检查${label}局部 · 目标放大 ${scale} 倍…`
          : `正在查看${label}整体…` });
      }
      if (message.method === "item/completed" && item.success === false) {
        const content = list(item.contentItems).find(entry => isRecord(entry) && entry.type === "inputText");
        const reason = text(fields(content).text);
        onProgress({ stage: `图片检查失败${reason ? `：${reason.slice(0, 180)}` : "，正在处理…"}` });
      }
    }
    if (item?.type === "imageGeneration") {
      if (message.method === "item/started") onProgress({ stage: "正在生成图片…" });
      if (message.method === "item/completed") images.push(item);
    }
    if (
      message.method === "item/completed" &&
      item?.type === "agentMessage" &&
      item.phase !== "commentary"
    )
      finalText = text(item.text) ?? "";
    if (message.method === "turn/completed") {
      const turn = fields(p.turn);
      if (turn.status === "completed") finish();
      else
        fail(
          new Error(
            text(fields(turn.error).message) ||
              `Codex 任务${turn.status === "interrupted" ? "已中断" : "失败"}`,
          ),
        );
    }
    const errorText = text(fields(p.error).message);
    if (message.method === "error" && !p.willRetry)
      fail(new Error(errorText || "Codex 请求失败"));
    else if (message.method === "error") {
      // A 429 retry waits out the rate limit (minutes): stop now when Codex says so. Codex 0.173 retries a 429 without this
      // notice; the Agent gate then finds the turn silent. Any other retry is a brief reconnect.
      const limited = codexRateLimitError(p.error);
      if (limited) fail(limited);
      else {
        const attempt = /(\d+)\s*\/\s*(\d+)/.exec(errorText || "");
        onProgress({ stage: `Codex 连接中断，正在重连${attempt ? `（${attempt[1]}/${attempt[2]}）` : ""}…` });
      }
    }
  };
  try {
    return await withCodex({ cwd, signal, onNotification, dynamicTools, timeoutMs: probe ? 90_000 : TURN_TIMEOUT_MS }, async (request) => {
      const config = await assertModelContext(request, cwd, modelSettings);
      if (generation) {
        const capabilities = fields(await request("modelProvider/capabilities/read", {}));
        if (!capabilities.imageGeneration) throw new Error("当前账号或模型提供方未开放内置生图，请检查 Codex 登录与提供方。");
      }
      const started = fields(await request("thread/start", {
        cwd, sandbox: "read-only", approvalPolicy: "never",
        baseInstructions: instructions,
        model: modelSettings.model,
        modelProvider: modelSettings.provider,
        config: { model_reasoning_effort: modelSettings.reasoningEffort, ...ISOLATION,
          features: { ...ISOLATION.features, image_generation: generation },
          // A table per server: names may contain dots, which a dotted override key would split.
          mcp_servers: Object.fromEntries(Object.keys(fields(config.mcp_servers)).map((name: string) => [name, { enabled: false }])) },
        ...(dynamicTools.length ? { dynamicTools: dynamicTools.map(tool => tool.spec) } : {}),
        ephemeral: probe || process.env.ALCHEMY_PERSIST_CODEX_SESSIONS !== "1",
      }));
      if (started.model !== modelSettings.model || started.modelProvider !== modelSettings.provider)
        throw new Error(generation ? "Codex 未采用本次生图的执行模型或提供方，请检查 CLI 配置后重新提交。" : "Codex 未采用所选模型或提供方，请刷新模型列表后重试。");
      threadId = text(fields(started.thread).id);
      if (!threadId) throw new Error("Codex 未返回会话编号，请重试。");
      onProgress({ threadId, model: modelSettings.model, stage: generation ? "Codex 正在准备生图…" : "Codex 正在观察图片…" });
      inputSent();
      session?.heard();
      await request("turn/start", {
        threadId, input, model: modelSettings.model, effort: modelSettings.reasoningEffort,
        ...(schema ? { outputSchema: schema } : {}),
      });
      await completed;
      return { text: finalText, images };
    });
  } catch (error) {
    const failure = modelError(error, modelSettings?.model);
    throw generation ? generationContextError(failure) : failure;
  }
}
