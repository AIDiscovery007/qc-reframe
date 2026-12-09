import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { withCodex, fields, text } from "./codex-rpc.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";
import { readModelContext } from "./model-context.ts";
import { runCodex } from "./codex-agent.ts";
import { withPrivateFolder } from "./agent-process.ts";
import { errorCode, errorMessage } from "./errors.ts";
import type { ModelError } from "./model-context.ts";
import type { CatalogModel, ModelCatalog, ModelSelection, ReasoningOption } from "./types.ts";

/** Checks a model by running a short task with it; rejects when it cannot run. */
export type VerifyModel = (options: { cwd?: string; selection: ModelSelection; signal: AbortSignal }) => Promise<void>;
type Verification = { model: string; reasoningEffort?: string; status: "running" | "completed" | "failed"; error?: string };
export type ModelStore = Awaited<ReturnType<typeof createModelStore>>;

const effortOptions = (item: CatalogModel): ReasoningOption[] => item.supportedReasoningEfforts?.length ? item.supportedReasoningEfforts
  : item.reasoningEffort ? [{ reasoningEffort: item.reasoningEffort }] : [];

// Codex lists each effort as `{ reasoningEffort, description? }`; entries of any other shape are not offered.
const reasoningOptions = (value: unknown): ReasoningOption[] | undefined => Array.isArray(value)
  ? value.flatMap((option: unknown) => {
    const { reasoningEffort, description } = fields(option);
    return typeof reasoningEffort === "string" ? [{ reasoningEffort, ...(typeof description === "string" ? { description } : {}) }] : [];
  })
  : undefined;

// The settings file holds a selection this store wrote, or `null` after a reset; any other content counts as no selection.
function savedSelection(value: unknown): ModelSelection | null | undefined {
  if (value === null) return null;
  if (!isRecord(value) || typeof value.model !== "string") return undefined;
  const { model, reasoningEffort, provider, accountKey, verifiedAt, codexGeneration } = value;
  return { model, ...(typeof reasoningEffort === "string" ? { reasoningEffort } : {}), ...(typeof provider === "string" ? { provider } : {}),
    ...(typeof accountKey === "string" ? { accountKey } : {}), ...(typeof verifiedAt === "string" ? { verifiedAt } : {}),
    ...(typeof codexGeneration === "boolean" ? { codexGeneration } : {}) };
}

// Resolved outside the bridge folder, as reverse and model checks run, so a project's Codex settings never change the account key.
export async function readModelCatalog(): Promise<ModelCatalog> {
  return withPrivateFolder("reframe-codex-", cwd => withCodex({ cwd, timeoutMs: 45_000 }, async (request) => {
    const context = await readModelContext(request, cwd);
    const models: CatalogModel[] = [];
    const cursors = new Set<string | undefined>();
    let cursor: string | undefined;
    do {
      const page = fields(await request("model/list", { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }));
      for (const item of Array.isArray(page.data) ? page.data.map(fields) : []) {
        const { model } = item, modalities = item.inputModalities || ["text", "image"];
        if (typeof model !== "string" || item.hidden || !(Array.isArray(modalities) && modalities.includes("image")) || models.some((m) => m.model === model)) continue;
        models.push({ model, label: text(item.displayName) || model,
          reasoningEffort: text(item.defaultReasoningEffort), supportedReasoningEfforts: reasoningOptions(item.supportedReasoningEfforts),
          isDefault: typeof item.isDefault === "boolean" ? item.isDefault : undefined });
      }
      cursor = text(page.nextCursor);
      if (cursor && cursors.has(cursor)) throw new Error("Codex 模型列表分页异常，请更新 CLI 后重试。");
      cursors.add(cursor);
    } while (cursor);
    return { ...context, models };
  }));
}

export const verifyModel: VerifyModel = async ({ cwd, selection, signal }) => {
  const result = await runCodex({ cwd, signal, modelSettings: selection, probe: true,
    instructions: "这是模型连接检查。仅按用户要求回复文字，不调用任何工具，不读取文件，不执行其他任务。",
    input: [{ type: "text", text: "仅回复 OK。" }],
  });
  if (!result.text.trim()) throw new Error("Codex 未返回有效响应，请重新验证。");
};

export async function createModelStore({ dataDir, cwd, readCatalog = readModelCatalog, verify = verifyModel, filename = "model-settings.json" }: {
  dataDir: string; cwd?: string; readCatalog?: (cwd?: string) => Promise<ModelCatalog>; verify?: VerifyModel; filename?: string;
}) {
  const path = join(dataDir, filename);
  // The saved selection, or null after a reset; the file is private configuration written only here.
  let selected: ModelSelection | null | undefined;
  try { selected = savedSelection(parseJson(await readFile(path, "utf8"))); }
  catch (error) { if (errorCode(error) !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
  let catalog: ModelCatalog | undefined;
  // When the catalog was read from the CLI; it lives as long as the catalog, so a restart reads both again.
  let readAt: string | undefined;
  let loading: Promise<ReturnType<typeof view>> | undefined;
  let verification: Verification | undefined;
  let controller: AbortController | undefined;
  const failures = new Map<string, true>();
  const current = () => !catalog || selected?.accountKey === catalog.accountKey ? selected : null;
  const view = () => ({ accountLabel: catalog?.accountLabel, readAt, selected: current()?.model || null,
    reasoningEffort: current()?.reasoningEffort, verifiedAt: current()?.verifiedAt, verification,
    models: (catalog?.models || []).map((item) => ({ model: item.model, label: item.label, isDefault: item.isDefault,
      defaultReasoningEffort: item.reasoningEffort, supportedReasoningEfforts: effortOptions(item),
      status: failures.has(item.model) ? "unavailable" : current()?.model === item.model ? "verified" : "unverified" })),
  });
  const refresh = async () => {
    if (controller) return view();
    loading ||= readCatalog(cwd).then(async (next) => {
      if (catalog?.accountKey !== next.accountKey) { failures.clear(); verification = undefined; }
      catalog = next; readAt = new Date().toISOString();
      const saved = selected;
      if (saved && (!current() || !next.models.some((m) => m.model === saved.model))) {
        selected = undefined;
        await writeFile(path, "null", { mode: 0o600 });
      }
      return view();
    }).finally(() => { loading = undefined; });
    return loading;
  };
  return {
    get busy() { return !!controller || !!loading; },
    get selectedModel() { return current()?.model || null; },
    /** Effort of the verified selection; null with no selection or when the model's default applies. */
    get selectedEffort() { return current()?.model && current()?.reasoningEffort || null; },
    async list() { return catalog ? view() : refresh(); },
    refresh,
    async reset() {
      selected = undefined;
      catalog = undefined; readAt = undefined;
      failures.clear();
      verification = undefined;
      await writeFile(path, "null", { mode: 0o600 });
      return refresh();
    },
    selection() {
      if (!selected?.model) throw Object.assign(new Error("请在连接设置中选择模型，并点击「验证并使用」。"), { status: 409 });
      return { ...selected };
    },
    async start(model: unknown, reasoningEffort: unknown) {
      if (controller) throw Object.assign(new Error("正在验证模型，请稍候。"), { status: 409 });
      await refresh();
      if (controller) throw Object.assign(new Error("正在验证模型，请稍候。"), { status: 409 });
      const known = catalog;
      const item = known?.models.find((m) => m.model === model);
      if (!known || !item) throw Object.assign(new Error("请选择当前列表中的图像输入模型。"), { status: 400 });
      if (reasoningEffort !== undefined && !effortOptions(item).some((option) => option.reasoningEffort === reasoningEffort))
        throw Object.assign(new Error("请选择当前模型支持的推理强度，刷新列表后重试。"), { status: 400 });
      const next: ModelSelection = { model: item.model, reasoningEffort: typeof reasoningEffort === "string" ? reasoningEffort : item.reasoningEffort, provider: item.provider ?? known.provider, accountKey: known.accountKey };
      controller = new AbortController();
      const signal = controller.signal;
      verification = { model: item.model, reasoningEffort: next.reasoningEffort, status: "running" };
      void (async () => {
        try {
          await verify({ cwd, selection: next, signal });
          if (signal.aborted) throw new Error("模型验证已取消。");
          const saved = { ...next, verifiedAt: new Date().toISOString() };
          await writeFile(path + ".tmp", JSON.stringify(saved), { mode: 0o600 });
          await rename(path + ".tmp", path);
          selected = saved;
          failures.delete(item.model);
          verification = { model: item.model, reasoningEffort: next.reasoningEffort, status: "completed" };
        } catch (error) {
          if ((error as ModelError)?.modelUnavailable) {
            failures.set(item.model, true);
            if (selected?.model === item.model) { selected = undefined; await writeFile(path, "null", { mode: 0o600 }).catch(() => {}); }
          }
          verification = { model: item.model, reasoningEffort: next.reasoningEffort, status: "failed", error: errorMessage(error) };
        } finally { controller = undefined; }
      })();
      return view();
    },
    async invalidate(selection: ModelSelection | undefined, thrown: unknown) {
      const error = thrown as ModelError | undefined;
      const saved = selected;
      if ((!error?.modelUnavailable && !error?.modelContextChanged) || !saved || saved.model !== selection?.model || saved.accountKey !== selection?.accountKey) return;
      if (error.modelUnavailable) failures.set(saved.model, true);
      selected = undefined;
      await writeFile(path, "null", { mode: 0o600 });
    },
    close() { controller?.abort(); },
  };
}
