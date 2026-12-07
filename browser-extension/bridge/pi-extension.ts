import { SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFile } from "node:fs/promises";
import { createReframeTools } from "./reframe-tools.ts";
import { parseTaskManifest } from "./skill-resources.ts";

/** Registers the task's Reframe tools (reframe-tools.ts) with Pi, then signals that they are ready. */
export default async function register(pi: ExtensionAPI) {
  if (SettingsManager.create(process.cwd(), process.env.PI_CODING_AGENT_DIR).getBlockImages()) {
    process.stderr.write("Pi 已启用 blockImages，请先在 Pi 设置中允许图片输入后重试。\n");
    process.exit(1);
  }
  const { tools, call } = createReframeTools(parseTaskManifest(await readFile(process.env.REFRAME_PI_MANIFEST ?? "", "utf8")));
  for (const { name, title, description, inputSchema } of tools) pi.registerTool({ name, label: title, description, parameters: inputSchema,
    async execute(_id: string, args: unknown, signal?: AbortSignal) { return { content: await call(name, args, { signal }), details: {} }; } });
  process.stdout.write(JSON.stringify({ type: "reframe_tools_ready" }) + "\n");
}
