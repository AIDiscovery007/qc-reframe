import { readFile, writeFile, readdir, realpath, lstat } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { errorCode } from "./errors.ts";
import type { InspectionLimits } from "./inspection.ts";
import type { AgentInputItem } from "./types.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";

/** Reference text by the name the Agent asks for, e.g. `references/style.md`. */
export type References = Record<string, string>;
/** The private manifest reframe-tools.ts reads: the task's images in input order, its references and inspection limits. */
export type TaskManifest = { images: string[]; references: References; limits?: InspectionLimits };

const LIMIT = 2 * 1024 * 1024;

/** Reads a task manifest written by taskResources; anything else is refused before a tool uses it. */
export function parseTaskManifest(text: string): TaskManifest {
  const manifest = parseJson(text);
  const invalid = () => new Error("Reframe 任务资料无效。");
  if (!isRecord(manifest)) throw invalid();
  const { images, references, limits } = manifest;
  if (!Array.isArray(images) || !images.every((image): image is string => typeof image === "string")) throw invalid();
  if (!isRecord(references) || !Object.values(references).every(text => typeof text === "string")) throw invalid();
  if (limits !== undefined && (!isRecord(limits) || (["maxEdge", "maxPixels", "maxBytes"] as const).some(key => limits[key] !== undefined && typeof limits[key] !== "number"))) throw invalid();
  return { images, references: references as References, ...(limits ? { limits } : {}) };
}

/**
 * Snapshot of one task's local resources for CLI Agents that cannot read the skill themselves.
 * Writes `task.json` ({ images, references, limits? }) with mode 0600 into the private task directory for reframe-tools.ts;
 * tools may read only the listed images and reference names, and `limits` caps inspection output for the Agent's image
 * size limits. Skill text plus references are capped at 2 MB.
 */
export async function taskResources(input: AgentInputItem[], dir: string, { probe = false, label, limits }: { probe?: boolean; label: string; limits?: InspectionLimits }) {
  const images = probe ? [] : input.flatMap(item => item.type === "localImage" ? [resolve(item.path)] : []);
  const references: References = {};
  const skillText: string[] = [];
  let bytes = 0;
  const count = (text: string) => {
    bytes += Buffer.byteLength(text);
    if (bytes > LIMIT) throw new Error(`${label} 技能资料超过大小限制。`);
  };
  if (!probe) for (const skill of input.flatMap(item => item.type === "skill" ? [item] : [])) {
    const path = await realpath(skill.path);
    const text = await readFile(path, "utf8");
    count(text);
    skillText.push(text);
    const root = join(dirname(path), "references");
    const collect = async (directory: string, prefix: string) => {
      for (const entry of await readdir(directory, { withFileTypes: true }).catch((error: unknown) => { if (errorCode(error) === "ENOENT") return []; throw error; })) {
        const key = `${prefix}/${entry.name}`, file = join(directory, entry.name);
        if (entry.isDirectory()) await collect(file, key);
        else if (entry.isFile() && entry.name.endsWith(".md")) {
          const text = await readFile(file, "utf8");
          count(text);
          references[key] = text;
        }
      }
    };
    const info = await lstat(root).catch((error: unknown) => { if (errorCode(error) !== "ENOENT") throw error; });
    if (info?.isDirectory()) await collect(root, "references");
  }
  const manifest = join(dir, "task.json");
  const contents: TaskManifest = { images, references, ...(limits ? { limits } : {}) };
  await writeFile(manifest, JSON.stringify(contents), { mode: 0o600 });
  return { images, references, skillText, manifest };
}

export const referenceToolSpec = {
  name: "alchemy_read_reference",
  description: "Read a reference from the current task's Alchemy skill snapshot. Only the listed reference names are allowed.",
  inputSchema: { type: "object", additionalProperties: false, properties: { path: { type: "string" } }, required: ["path"] },
};

/** Every Agent reads references only by the names in the task snapshot, never by file path. */
export function readReference(references: References, args: unknown): string {
  const path = args && typeof args === "object" && !Array.isArray(args) && Object.keys(args).every(key => key === "path") ? (args as { path?: unknown }).path : undefined;
  if (typeof path !== "string" || !Object.hasOwn(references, path))
    throw new Error("仅允许读取本次技能的参考文档。");
  return references[path] ?? "";
}

/** Shared task system prompt for CLI Agents that load the skill snapshot through Reframe tools. */
export function taskSystemPrompt({ instructions, skillText, references, schema, readTool = "alchemy_read_reference", schemaRule = true }: {
  instructions: string; skillText: string[]; references: References; schema?: object; readTool?: string; schemaRule?: boolean;
}) {
  return [instructions, ...skillText,
    `仅使用本次提供的图片和技能资料。需要参考文档时调用 ${readTool}，path 使用以下名称：`, Object.keys(references).join("\n"),
    schema && schemaRule ? `只返回符合以下 JSON Schema 的 JSON，不使用 Markdown 代码围栏：${JSON.stringify(schema)}` : ""].join("\n\n");
}
