import { withCodex } from "./codex-rpc.mjs";
import { createModelStore } from "./models.mjs";
import { createCliManager } from "./cli.mjs";
import { withPrivateFolder } from "./agent-process.mjs";
import { createImageInspection } from "./inspection.mjs";
import { assertModelContext, modelError, generationContextError } from "./model-context.mjs";
import { taskResources, taskSystemPrompt, referenceToolSpec, readReference } from "./skill-resources.mjs";
import { NO_METRICS, timedTool } from "./reverse-metrics.mjs";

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

const referenceTool = references => ({
  spec: { type: "function", ...referenceToolSpec, description: `${referenceToolSpec.description}\nWhen called via functions.exec, pass the returned text to text().` },
  call: async args => ({ success: true, contentItems: [{ type: "inputText", text: readReference(references, args) }] }),
});

/**
 * Codex reverses through its app-server, so the compatibility report gates it. Updating its CLI clears model trust, re-checks
 * compatibility and restarts session reading, which Codex also hosts; see agent-catalog.mjs.
 */
export async function createAgent({ cwd, configDir, compatibility, resetSessions = () => {} }, { models, cli } = {}) {
  models ||= await createModelStore({ dataDir: configDir, cwd });
  cli ||= createCliManager({ onUpdated: async () => {
    try {
      await models.reset();
      const report = await compatibility.getCompatibility({ force: true });
      if (report.error) throw new Error(report.error);
    } finally { resetSessions(); }
  } });
  return { models, cli, run: runCodex, compatibility: true };
}

/**
 * Codex app-server runner: one ephemeral read-only thread per call in a private folder, with Reframe's instructions in place
 * of Codex's base prompt. Reverse adds its skill snapshot and tools; generation adds only the built-in image tool.
 */
export async function runCodex(options) {
  return withPrivateFolder("reframe-codex-", async dir => {
    if (options.generation) return runThread({ ...options, cwd: dir, dynamicTools: [] });
    const { references, skillText, preload } = await taskResources(options.input, dir, { probe: options.probe, label: "Codex" });
    return runThread({ ...options, cwd: dir, input: options.input.filter(item => item.type !== "skill"),
      instructions: options.probe ? options.instructions : taskSystemPrompt({ instructions: options.instructions, skillText, references, preload, schemaRule: false }),
      dynamicTools: options.probe ? [] : [createImageInspection(options.input.filter(item => item.type === "localImage").map(item => item.path)), referenceTool(references)]
        .map(tool => timedTool(tool, options.metrics ?? NO_METRICS)) });
  });
}

async function runThread({ input, schema, cwd, signal, onProgress = () => {}, instructions, generation = false, modelSettings, probe = false, dynamicTools = [], metrics = NO_METRICS }) {
  let threadId;
  let finalText = "";
  // The answer streamed so far, for progress only; the result is still read from the completed answer.
  let answerId, answer = "";
  const images = [];
  let finish, fail;
  const completed = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  completed.catch(() => {});
  const onNotification = (message) => {
    const p = message.params || {};
    if (threadId && p.threadId && p.threadId !== threadId) return;
    if (message.method === "item/started" && p.item?.type === "dynamicToolCall" && p.item.tool === referenceToolSpec.name)
      onProgress({ stage: "正在读取技能参考资料…" });
    if (message.method === "thread/tokenUsage/updated" && p.tokenUsage) {
      const { last, total } = p.tokenUsage;
      metrics.call({ input: last?.inputTokens, cached: last?.cachedInputTokens, output: last?.outputTokens, reasoning: last?.reasoningOutputTokens });
      metrics.usage({ input: total?.inputTokens, cached: total?.cachedInputTokens, output: total?.outputTokens, reasoning: total?.reasoningOutputTokens });
    }
    if (message.method === "item/started" && p.item?.type === "agentMessage" && p.item.phase !== "commentary") {
      metrics.mark("firstOutput");
      answerId = p.item.id;
      answer = "";
    }
    if (message.method === "item/agentMessage/delta") {
      const streamed = !generation && p.itemId === answerId;
      if (streamed) answer += p.delta;
      onProgress({ stage: generation ? "Codex 正在处理生图任务…" : "正在整理提示词…", ...(streamed ? { output: answer } : {}) });
    }
    if (p.item?.type === "dynamicToolCall" && p.item.tool === "alchemy_inspect_image") {
      if (message.method === "item/started") {
        const args = p.item.arguments || {};
        const label = Number.isInteger(args.image) ? `图 ${args.image}` : "图片";
        onProgress({ stage: Array.isArray(args.regions)
          ? `正在检查${label}的 ${args.regions.length} 处局部…`
          : args.bbox ? `正在检查${label}局部 · 目标放大 ${args.scale ?? 1} 倍…` : `正在查看${label}整体…` });
      }
      if (message.method === "item/completed" && p.item.success === false) {
        const reason = p.item.contentItems?.find(item => item.type === "inputText")?.text;
        onProgress({ stage: `图片检查失败${reason ? `：${reason.slice(0, 180)}` : "，正在处理…"}` });
      }
    }
    if (p.item?.type === "imageGeneration") {
      if (message.method === "item/started") onProgress({ stage: "正在生成图片…" });
      if (message.method === "item/completed") images.push(p.item);
    }
    if (
      message.method === "item/completed" &&
      p.item?.type === "agentMessage" &&
      p.item.phase !== "commentary"
    )
      finalText = p.item.text;
    if (message.method === "turn/completed") {
      metrics.mark("turnEnd");
      if (p.turn.status === "completed") finish();
      else
        fail(
          new Error(
            p.turn.error?.message ||
              `Codex 任务${p.turn.status === "interrupted" ? "已中断" : "失败"}`,
          ),
        );
    }
    if (message.method === "error" && !p.willRetry)
      fail(new Error(p.error?.message || "Codex 请求失败"));
  };
  try {
    metrics.mark("process");
    return await withCodex({ cwd, signal, onNotification, dynamicTools, timeoutMs: probe ? 90_000 : 600_000 }, async (request, initialized) => {
      metrics.mark("ready");
      const cli = initialized?.userAgent?.match(/^[^/\s]+\/(\d[\w.+-]*)/)?.[1];
      if (cli) metrics.set({ cli });
      const config = await assertModelContext(request, cwd, modelSettings);
      if (generation) {
        const capabilities = await request("modelProvider/capabilities/read", {});
        if (!capabilities.imageGeneration) throw new Error("当前账号或模型提供方未开放内置生图，请检查 Codex 登录与提供方。");
      }
      const started = await request("thread/start", {
        cwd, sandbox: "read-only", approvalPolicy: "never",
        baseInstructions: instructions,
        model: modelSettings.model,
        modelProvider: modelSettings.provider,
        config: { model_reasoning_effort: modelSettings.reasoningEffort, ...ISOLATION,
          features: { ...ISOLATION.features, image_generation: generation },
          // A table per server: names may contain dots, which a dotted override key would split.
          mcp_servers: Object.fromEntries(Object.keys(config.mcp_servers || {}).map(name => [name, { enabled: false }])) },
        ...(dynamicTools.length ? { dynamicTools: dynamicTools.map(tool => tool.spec) } : {}),
        ephemeral: probe || process.env.ALCHEMY_PERSIST_CODEX_SESSIONS !== "1",
      });
      if (started.model !== modelSettings.model || started.modelProvider !== modelSettings.provider)
        throw new Error(generation ? "Codex 未采用本次生图的执行模型或提供方，请检查 CLI 配置后重新提交。" : "Codex 未采用所选模型或提供方，请刷新模型列表后重试。");
      threadId = started.thread.id;
      metrics.mark("thread");
      onProgress({ threadId, model: started.model, stage: generation ? "Codex 正在准备生图…" : "Codex 正在观察图片…" });
      await request("turn/start", {
        threadId, input, model: modelSettings.model, effort: modelSettings.reasoningEffort,
        ...(schema ? { outputSchema: schema } : {}),
      });
      metrics.mark("turn");
      await completed;
      return { text: finalText, images };
    });
  } catch (error) {
    const failure = modelError(error, modelSettings?.model);
    throw generation ? generationContextError(failure) : failure;
  }
}
