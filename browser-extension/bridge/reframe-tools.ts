/**
 * Reframe's two tools for one reverse task, the same for every CLI Agent: read-only image inspection and skill reference
 * reading over the task's private manifest (`taskResources`), so paths never come from tool arguments. An Agent that speaks
 * MCP launches this file as a stdio server (`node reframe-tools.ts <manifest>`); one with its own tool API registers
 * `tools` and forwards to `call` (pi-extension.ts). The manifest's `limits` cap inspection output for the Agent's
 * image size limits; without them inspection uses Codex's.
 */
import { readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Readable, Writable } from "node:stream";
import { errorMessage } from "./errors.ts";
import { createImageInspection } from "./inspection.ts";
import { referenceToolSpec, readReference, parseTaskManifest, type TaskManifest } from "./skill-resources.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";

/** An MCP tool result item; Pi's tool API takes the same shapes. */
export type ToolContent = { type: "text"; text: string } | { type: "image"; mimeType: string; data: string };
export type ReframeTools = ReturnType<typeof createReframeTools>;

/** The path an Agent launches as its MCP server, with the task manifest as the only argument. */
export const toolServer = fileURLToPath(import.meta.url);

/** `tools` are MCP tool definitions ({ name, title, description, inputSchema }); `call` returns MCP content items. */
export function createReframeTools({ images, references, limits }: TaskManifest) {
  const inspection = createImageInspection(images, limits);
  const tools = [
    { name: inspection.spec.name, title: "检查输入图片", description: inspection.spec.description.split("\nWhen called via functions.exec")[0] ?? "", inputSchema: inspection.spec.inputSchema },
    { ...referenceToolSpec, title: "读取技能参考" },
  ];
  async function call(name: unknown, args: unknown, { signal }: { signal?: AbortSignal } = {}): Promise<ToolContent[]> {
    signal?.throwIfAborted();
    if (name === inspection.spec.name) {
      const result = await inspection.call(args, { signal });
      return result.contentItems.map((item): ToolContent => item.type === "inputText" ? { type: "text", text: item.text }
        : { type: "image", mimeType: "image/png", data: item.imageUrl.slice(item.imageUrl.indexOf(",") + 1) });
    }
    if (name === referenceToolSpec.name) return [{ type: "text", text: readReference(references, args) }];
    throw new Error("未知工具。");
  }
  return { tools, call };
}

/** Serves newline-delimited JSON-RPC 2.0 until input ends. */
export function serve({ tools, call }: ReframeTools, input: Readable = process.stdin, output: Writable = process.stdout) {
  const running = new Map<unknown, AbortController>();
  const send = (message: object) => output.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const lines = createInterface({ input, crlfDelay: Infinity });
  // Each line answers its own failures with a JSON-RPC error or tool error.
  lines.on("line", line => void (async () => {
    if (!line.trim()) return;
    let message: unknown;
    try { message = parseJson(line); } catch { return send({ id: null, error: { code: -32700, message: "Parse error" } }); }
    // A line that is not a request object names no id to answer.
    if (!isRecord(message)) return;
    const { id, method } = message;
    const params = isRecord(message.params) ? message.params : undefined;
    if (method === "notifications/cancelled") { running.get(params?.requestId)?.abort(); return; }
    if (id === undefined || id === null) return;
    if (method === "initialize") return send({ id, result: { protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
      capabilities: { tools: {} }, serverInfo: { name: "reframe", version: "1.0.0" } } });
    if (method === "ping") return send({ id, result: {} });
    if (method === "tools/list") return send({ id, result: { tools } });
    if (method !== "tools/call") return send({ id, error: { code: -32601, message: "Method not found" } });
    const controller = new AbortController();
    running.set(id, controller);
    try { send({ id, result: { content: await call(params?.name, params?.arguments ?? {}, { signal: controller.signal }) } }); }
    catch (error) { if (!controller.signal.aborted) send({ id, result: { content: [{ type: "text", text: errorMessage(error) || "工具执行失败。" }], isError: true } }); }
    finally { running.delete(id); }
  })());
  return lines;
}

const main = (() => { try { return realpathSync(process.argv[1] ?? "") === realpathSync(toolServer); } catch { return false; } })();
if (main) {
  try {
    serve(createReframeTools(parseTaskManifest(await readFile(process.argv[2] ?? "", "utf8"))));
  } catch {
    process.stderr.write("无法读取 Reframe 任务资料。\n");
    process.exit(1);
  }
}
