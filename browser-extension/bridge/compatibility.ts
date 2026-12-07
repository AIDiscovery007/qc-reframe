import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveCodexExecutable, runCliCommand, type Located } from "./cli.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";

const labels = { models: "模型连接", reverse: "图片逆向", generation: "图片生成", sessions: "会话读取" };
export type Feature = keyof typeof labels;
export type FeatureState = { status: "supported" | "unknown" } | { status: "unsupported"; message: string };
export type Features = Record<Feature, FeatureState>;
/** What the installed Codex CLI's app-server supports; `error` when it could not be checked. */
export type CompatibilityReport = { checkedAt: string | null; features: Features; error?: string };
export type CompatibilityChecker = ReturnType<typeof createCompatibilityChecker>;
/**
 * The parts of a JSON Schema this reads. The schema is the CLI's own output, read as data: a node of another shape
 * leaves the feature unknown.
 */
type SchemaNode = {
  $ref?: string; oneOf?: SchemaNode[]; anyOf?: SchemaNode[]; const?: unknown; enum?: unknown[]; type?: unknown;
  properties?: Record<string, SchemaNode | undefined>; items?: SchemaNode;
};
const features = Object.keys(labels) as Feature[];
const unknownFeatures = (): Features => Object.fromEntries(features.map(key => [key, { status: "unknown" }])) as Features;
const methods: Record<string, string[]> = {
  initialize: ["clientInfo"],
  "account/read": ["refreshToken"], "config/read": ["cwd", "includeLayers"], "model/list": ["limit", "cursor", "includeHidden"],
  "thread/start": ["cwd", "sandbox", "approvalPolicy", "model", "modelProvider", "config", "ephemeral"],
  "turn/start": ["threadId", "input", "model", "effort"],
  "thread/list": ["limit", "cursor", "sortKey", "modelProviders", "sourceKinds", "archived"],
  "thread/read": ["threadId", "includeTurns"],
  "thread/turns/list": ["threadId", "limit", "cursor", "sortDirection", "itemsView"],
  "modelProvider/capabilities/read": [],
};

// Read only public JSON Schema. Unrecognized layouts remain unknown, never incompatible.
export function inspectProtocol(schema: unknown): Features {
  const resolve = (node: unknown, seen = new Set<string>()): SchemaNode | undefined => {
    if (!node || typeof node !== "object") return undefined;
    const ref = (node as SchemaNode).$ref;
    if (!ref) return node;
    if (!ref.startsWith("#/") || seen.has(ref)) return undefined;
    seen.add(ref);
    return resolve(ref.slice(2).split("/").reduce((value: unknown, key) => (value as Record<string, unknown> | undefined)?.[key.replaceAll("~1", "/").replaceAll("~0", "~")], schema), seen);
  };
  const alternatives = (start: unknown): SchemaNode[] => {
    const node = resolve(start);
    return node?.oneOf || node?.anyOf || (node ? [node] : []);
  };
  const enumIncludes = (start: unknown, value: string, depth = 0): boolean | null => {
    const node = resolve(start);
    if (!node || depth > 16) return null;
    if (node.const === value || node.enum?.includes(value)) return true;
    const variants = node.oneOf || node.anyOf;
    if (variants) {
      const values = variants.map(item => enumIncludes(item, value, depth + 1));
      return values.includes(true) ? true : values.every(item => item === false) ? false : null;
    }
    return node.enum || "const" in node || ["null", "object", "number", "integer", "boolean"].includes(String(node.type)) ? false : null;
  };
  const found = alternatives(schema).map(node => resolve(node));
  const requests: (SchemaNode & { properties: Record<string, SchemaNode | undefined> })[] = [];
  for (const node of found) if (node?.properties?.method) requests.push(node as SchemaNode & { properties: Record<string, SchemaNode | undefined> });
  if (!requests.length || requests.length !== found.length) return unknownFeatures();
  const request = (method: string) => requests.find(node => enumIncludes(node.properties.method, method) === true);
  const field = (method: string, name: string) => resolve(request(method)?.properties.params)?.properties?.[name];
  const hasMethod = (method: string) => {
    const node = request(method);
    if (!node) return requests.every(node => Array.isArray(resolve(node.properties.method)?.enum) || resolve(node.properties.method)?.const) ? false : null;
    const params = resolve(node.properties.params);
    const required = methods[method] ?? [];
    if (!required.length) return true;
    const properties = params?.properties;
    return properties ? required.every(key => key in properties) : null;
  };
  const hasField = (method: string, name: string) => resolve(request(method)?.properties.params)?.properties ? !!field(method, name) : null;
  const inputType = (type: string) => {
    const input = resolve(field("turn/start", "input"));
    const variants = alternatives(input?.items).map(node => resolve(node));
    if (!variants.length || variants.some(item => !item?.properties?.type)) return null;
    const values = variants.map(item => enumIncludes(item?.properties?.type, type));
    return values.includes(true) ? true : values.every(value => value === false) ? false : null;
  };
  const experimental = () => {
    if (!hasField("initialize", "capabilities")) return hasField("initialize", "capabilities");
    const variants = alternatives(field("initialize", "capabilities")).map(node => resolve(node)).filter(node => node?.type !== "null");
    return variants.length && variants.every(node => node?.properties) ? variants.some(node => "experimentalApi" in (node?.properties ?? {})) : null;
  };
  const models = ["initialize", "account/read", "config/read", "model/list"].map(hasMethod);
  const inference = [...models, hasMethod("thread/start"), hasMethod("turn/start"), inputType("text"),
    enumIncludes(field("thread/start", "sandbox"), "read-only"), enumIncludes(field("thread/start", "approvalPolicy"), "never")];
  const checks: Record<Feature, (boolean | null | 0)[]> = {
    models,
    // Reverse and generation replace Codex's base prompt with Reframe's instructions; neither sends a skill input.
    reverse: [...inference, experimental(), hasField("thread/start", "dynamicTools"), hasField("thread/start", "baseInstructions"), hasField("turn/start", "outputSchema"), inputType("localImage")],
    generation: [...inference, hasMethod("modelProvider/capabilities/read"), hasField("thread/start", "baseInstructions"), inputType("localImage")],
    // Older servers return complete embedded turns; pagination is checked only when requested.
    sessions: [hasMethod("initialize"), ...["thread/list", "thread/read"].map(hasMethod)],
  };
  return Object.fromEntries(features.map(key => [key, checks[key].includes(false)
    ? { status: "unsupported", message: `当前 Codex CLI 不支持 Reframe 所需的${labels[key]}接口，请在设置中心检查 CLI 更新后重新检测。` }
    : { status: checks[key].every(value => value === true) ? "supported" : "unknown" }])) as Features;
}

async function executableIdentity(): Promise<(Located & { key: string }) | null> {
  const located = await resolveCodexExecutable();
  if (!located) return null;
  const info = await stat(located.resolved);
  const packageRoot = located.resolved.match(/^(.*[\\/]node_modules[\\/]@openai[\\/]codex)[\\/]/)?.[1];
  const version = packageRoot ? await readFile(join(packageRoot, "package.json"), "utf8").then(text => { const manifest = parseJson(text); return isRecord(manifest) ? manifest.version : undefined; }).catch(() => null) : null;
  return { ...located, key: JSON.stringify([located.executable, located.resolved, info.ino, info.size, info.mtimeMs, info.ctimeMs, version]) };
}

async function readProtocol(executable: string): Promise<unknown> {
  const directory = await mkdtemp(join(tmpdir(), "reframe-protocol-"));
  try {
    await runCliCommand(executable, ["app-server", "generate-json-schema", "--experimental", "--out", directory], { timeout: 8_000 });
    const path = join(directory, "ClientRequest.json");
    if ((await stat(path)).size > 16 * 1024 * 1024) throw new Error("Protocol schema too large");
    return JSON.parse(await readFile(path, "utf8"));
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export function createCompatibilityChecker({ identify = executableIdentity, probe = readProtocol, now = Date.now }: {
  identify?: () => Promise<{ executable: string; key: string } | null>; probe?: (executable: string) => Promise<unknown>; now?: () => number;
} = {}) {
  let report: CompatibilityReport = { checkedAt: null, features: unknownFeatures() }, identity: string | undefined, checking: Promise<CompatibilityReport> | undefined, attemptedAt = 0;
  const checker = {
    snapshot(): CompatibilityReport { return structuredClone(report); },
    async getCompatibility({ force = false } = {}): Promise<CompatibilityReport> {
      if (checking) {
        if (!force) return checking;
        await checking;
        return checker.getCompatibility({ force: true });
      }
      checking = (async () => {
        const located = await identify().catch(() => null);
        if (!force && identity === located?.key && report.checkedAt && (!report.error || now() - attemptedAt < 30_000)) return structuredClone(report);
        identity = located?.key;
        attemptedAt = now();
        report = { checkedAt: new Date(attemptedAt).toISOString(), features: unknownFeatures() };
        if (!located) report.error = "未找到可运行的 Codex CLI，请在设置中心检查安装路径后重新检测。";
        else {
          try { report.features = inspectProtocol(await probe(located.executable)); }
          catch { report.error = "暂时无法检查 CLI 接口能力；可继续尝试使用，或在设置中心检查更新后重新检测。"; }
        }
        return structuredClone(report);
      })().finally(() => { checking = undefined; });
      return checking;
    },
  };
  return checker;
}

export function assertFeatureSupported(report: CompatibilityReport | undefined, feature: Feature) {
  const state = report?.features?.[feature];
  if (state?.status === "unsupported") throw Object.assign(new Error(state.message), { status: 409, code: "CLI_INCOMPATIBLE", recovery: "cli" });
}
