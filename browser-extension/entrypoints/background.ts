import { openWorkspace } from "../lib/workspace-navigation";
import { startReminderService } from "../lib/reminder-background";
import { browser } from "wxt/browser";
import { createServiceConnection } from "../lib/service-connection";
import { createHandoffStore } from "../lib/handoff-store";
import { handoffContext, imageTarget, isRecord, need, validEditRequest } from "../lib/message-validation";
import { admitInput, admitReference, admitSpriteSettings, admitSubject, admitSubjects, imageBytes, isCreationMode, LIMITS, parseImageDataUrl, takesSubject } from "../lib/creation-modes.ts";
import { spriteGenerationBody } from "../lib/sprite.ts";
import { admitAutoGeneration, admitGenerationCount, admitGenerationRequest } from "../lib/generation-request.ts";
import { isImageAsset, isProjectId, isRequestId, isTaskId } from "../lib/ids.ts";
import { admitBoardName, admitBoardProjects, admitBoardSettings, admitBoardSubjectList, MAX_BOARD_SUBJECTS } from "../lib/boards.ts";
import { operationFor, allowsOperation, messageSource, PORT_KEEP_ALIVE, type OperationType } from "../lib/operation-policy";
import { captureImage } from "../lib/capture";
import { splitStartLocation, startCommand, startLocationKey } from "../lib/start-command";
import { extensionChannel } from "../lib/extension-channel";
import { agentQuery, isAgentId } from "../lib/agents";
import { markReopenAfterReload, reopenAfterReload } from "../lib/service-upgrade";
import { recoveryTargetFrom } from "../lib/recovery";
import { startUpgradeReminder } from "../lib/upgrade-reminder";
import type {
  CollectionResult,
  Job,
  Mode,
  Preferences,
  Project,
  Selection,
} from "../lib/types";

type Tab = { id?: number; windowId?: number; url?: string };
// `tab` is the sender's tab, if any.
type OperationContext = { tab?: Tab; signal?: AbortSignal };
// A UI message as it arrives: an object whose fields each handler still has to check.
type OperationMessage = Record<string, unknown>;
// Every catalog operation has exactly one handler; a missing or unknown one fails to compile.
type OperationHandlers = { [T in OperationType]: (message: OperationMessage, context: OperationContext) => Promise<unknown> };
type BridgeCall = [path: string, body?: unknown];

const isOperationType = (type: unknown): type is OperationType => operationFor(type) !== undefined;
const oneOf = <T extends string>(value: unknown, options: readonly T[]): value is T =>
  typeof value === "string" && (options as readonly string[]).includes(value);
// A subject list admitSubjects has already checked, with only the fields the local service reads.
const subjectFields = (subjects: unknown) => (Array.isArray(subjects) ? subjects : []).map((subject: unknown) => {
  const { id, subjectImage, role, detail }: Record<string, unknown> = isRecord(subject) ? subject : {};
  return { id, subjectImage, role, detail };
});
type BatchProject = { projectId: string; inputRevision: number };
const isBatchProject = (item: unknown): item is BatchProject => isRecord(item) && isProjectId(item.projectId)
  && typeof item.inputRevision === "number" && Number.isSafeInteger(item.inputRevision) && item.inputRevision >= 0;

export default defineBackground(() => {
  const connection = createServiceConnection();
  const bridge = connection.request;
  const reminders = startReminderService(bridge);
  const upgrades = startUpgradeReminder({ bridge, extensionVersion: () => browser.runtime.getManifest().version, refreshBadge: reminders.refreshBadge,
    openSettings: async () => { await dispatch("alchemy:open-workspace", { view: "settings", section: "connection" }, {}); } });
  // Health is the one place the installation and data folders arrive; keep them here for the offline hint.
  const openingHealth = async () => {
    const { health, location } = splitStartLocation(await connection.open(async () => `/health${await showsHiddenProjects() ? "?includeHidden=true" : ""}`));
    if (location && startCommand((await browser.storage.local.get(startLocationKey))[startLocationKey]) !== startCommand(location))
      await browser.storage.local.set({ [startLocationKey]: location }).catch(() => {});
    return health;
  };
  void browser.storage.local.setAccessLevel({
    accessLevel: "TRUSTED_CONTEXTS",
  });
  // The workspace opens on the project in the mode last used for it.
  const openProjectWorkspace = async (tabId: number, selection: Selection) => {
    const viewKey = `projectView:${selection.projectId}`;
    const saved = (await browser.storage.local.get(viewKey))[viewKey] as { mode?: Mode } | undefined;
    await dispatch("alchemy:open-workspace", { context: { selection, mode: saved?.mode || "style" } }, { tab: { id: tabId } });
  };
  // The toolbar icon brings the workspace forward without moving an open one off its project.
  browser.action.onClicked.addListener(tab => { void openWorkspace(undefined, tab.id).catch(error => console.error("无法打开工作台", error)); });
  browser.runtime.onInstalled.addListener(() => {
    void (async () => {
      try {
        await browser.contextMenus.removeAll();
        browser.contextMenus.create({
          id: "alchemy-image",
          title: "在 Reframe 工作台打开",
          contexts: ["image"],
        });
        browser.contextMenus.create({ id: "alchemy-collect", title: "加入 Reframe", contexts: ["image"] });
      } catch (error) { console.error("无法创建 Reframe 图片菜单", error); }
    })();
  });
  const storedInput = (selection: Selection): Omit<Selection, "inputs"> => {
    const stored = { ...selection };
    delete stored.inputs;
    return stored;
  };
  const stored = async () => await browser.storage.local.get<{ preferences?: Preferences; selection?: Selection }>(["preferences", "selection"]);
  const token = async () => (await stored()).preferences?.token || "";
  const showsHiddenProjects = async () => (await browser.storage.session.get("showHiddenProjects")).showHiddenProjects === true;
  const hiddenQuery = async (): Promise<Record<string, string>> => await showsHiddenProjects() ? { includeHidden: "true" } : {};
  const requireVisibleProject = async (project: Project) => {
    if (project.hidden && !await showsHiddenProjects()) throw new Error("该项目已隐藏，请先点击小眼睛显示隐藏项目");
  };
  // One change to the selected image or project at a time, so a slow save cannot interleave with another.
  let changing = false;
  const exclusive = async <T>(change: () => Promise<T>) => {
    if (changing) throw new Error("正在处理图片，请稍后重试");
    changing = true;
    try { return await change(); } finally { changing = false; }
  };
  const waking = async <T>(task: Promise<T>) => { const value = await task; void reminders.wake(); return value; };
  // Most operations check their input, then make one call to the local service.
  const forward = (call: (message: OperationMessage) => BridgeCall | Promise<BridgeCall>) =>
    async (message: OperationMessage, { signal }: OperationContext) => {
      const [path, body] = await call(message);
      return bridge(path, await token(), body, signal);
    };
  // Captures the image into its project and opens that project in the workspace; a failure rejects for the page to report.
  const select = async (picked: unknown, tab: { id: number; windowId: number; url?: string }) => {
    const target = imageTarget(picked);
    const selection = await exclusive(async () => {
      const { preferences } = await browser.storage.local.get<{ preferences?: Preferences }>("preferences");
      await browser.tabs.sendMessage(tab.id, { type: "alchemy:hide" }).catch(() => {});
      const captured = await captureImage(target, tab.id, tab.windowId);
      const project = await bridge<Project>("/projects", preferences?.token || "", { ...captured, sourceUrl: tab.url || "" });
      if (project.hidden && !await showsHiddenProjects()) throw new Error("该项目已隐藏，请先点击小眼睛显示隐藏项目");
      const next: Selection = { ...await projectReference(project.id, preferences?.token || ""), id: crypto.randomUUID(), stage: "参考模板已就绪，请选择路径生成提示词" };
      await browser.storage.local.set({ selection: storedInput(next) });
      return next;
    });
    // Open after capture so the floating UI cannot cover the selected image.
    await openProjectWorkspace(tab.id, selection);
  };
  const collect = async (picked: unknown, tab: { id: number; windowId: number; url?: string }): Promise<CollectionResult> => {
    const target = imageTarget(picked);
    const { preferences } = await browser.storage.local.get<{ preferences?: Preferences }>("preferences");
    const captured = await captureImage(target, tab.id, tab.windowId);
    const project = await bridge<Project & { created?: boolean }>("/projects", preferences?.token || "", {
      ...captured, sourceUrl: tab.url || "",
    });
    return { projectId: project.id, created: project.created ?? true };
  };
  const senderTab = (tab: Tab | undefined) => ({ id: tab!.id!, windowId: tab!.windowId!, url: tab!.url });
  const reference = async (id: unknown, token: string) => {
    need(isTaskId(id), "无效任务");
    return bridge<Selection>(`/jobs/${id}/reference`, token);
  };
  const projectReference = async (id: unknown, token: string) => {
    need(isProjectId(id), "无效项目");
    return bridge<Selection>(`/projects/${id}/reference`, token);
  };
  const start = async (message: OperationMessage, signal?: AbortSignal) => {
    const { id, mode, referenceJobId, projectId, instruction, inputRevision, sessionIds, referenceIndex } = message;
    let { reenact } = message;
    const generation = message.generation === undefined ? undefined : admitAutoGeneration(message.generation);
    return exclusive(async () => {
      const stored = await browser.storage.local.get<{ preferences?: Preferences; selection?: Selection }>([
        "preferences",
        "selection",
      ]);
      if (typeof reenact === "object" && reenact !== null && instruction !== undefined) reenact = { ...reenact, basePrompt: instruction };
      // Recreation and sessions use only the reference, so subject inputs are dropped rather than refused.
      if (!takesSubject(mode)) reenact = undefined;
      // Admit what the local service will receive, in its own words, so malformed inputs stay on this side.
      admitInput(mode, { instruction, reenact, sessionIds, referenceIndex, sprite: message.sprite }, { stage: "reverse" });
      const sprite = mode === "sprite" ? admitSpriteSettings(message.sprite) : undefined;
      if (mode === "multi-reenact" && isRecord(reenact)) reenact = { subjects: subjectFields(reenact.subjects), basePrompt: reenact.basePrompt };
      const current = projectId ? await projectReference(projectId, stored.preferences?.token || "") : undefined;
      if (inputRevision !== undefined && current && inputRevision !== (current.inputRevision || 0))
        throw new Error("项目输入已在其他窗口更新，请刷新后重试");
      const selection = referenceJobId ? { ...await reference(referenceJobId, stored.preferences?.token || ""), id: crypto.randomUUID() }
        : current || stored.selection;
      if (projectId && selection?.projectId !== projectId) throw new Error("历史输入不属于当前项目");
      if (!selection?.image || (!projectId && !referenceJobId && selection.id !== id))
        throw new Error("所选图片已变化，请重试");
      const job = await bridge<Job>("/jobs", stored.preferences?.token || "", {
        image: selection.image,
        mode, sessionIds, referenceIndex, generation, sprite,
        sourceUrl: selection.sourceUrl,
        capture: selection.capture,
        instruction,
        projectId: selection.projectId,
        inputRevision: inputRevision ?? current?.inputRevision, referenceJobId,
        reenact,
      }, signal);
      const next = { ...selection, projectId: job.projectId || selection.projectId, jobId: job.id, stage: job.stage, error: undefined, instruction: job.instruction, referenceIndex: job.referenceIndex,
        reenact, subjectError: undefined, generationSubjectImage: undefined, generationSubjects: undefined };
      const currentSelection = await projectReference(job.projectId || selection.projectId!, stored.preferences?.token || "").catch(() => current || selection);
      if (!projectId || stored.selection?.projectId === projectId)
        await browser.storage.local.set({ selection: storedInput(currentSelection) }).catch(() => {});
      void reminders.wake();
      return { selection: next, currentSelection, job };
    });
  };
  const handoffs = createHandoffStore();
  // Every upgrade status the user sees also updates the icon, so it never points out a release already handled.
  const upgradeRequest = async <T>(request: Promise<T>) => {
    const status = await request;
    void upgrades.seen(status).catch(console.error);
    return status;
  };
  const releaseVersion = (value: unknown) => typeof value === "string" && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(value);
  const optionalAgent = (agent: unknown, reason: string) => { need(agent === undefined || isAgentId(agent), reason); return agent; };
  const batchProjects = (projects: unknown): BatchProject[] => {
    need(Array.isArray(projects) && projects.length && projects.length <= 24 && projects.every(isBatchProject)
      && new Set(projects.map(item => item.projectId)).size === projects.length, "无效批量项目");
    return projects.map(({ projectId, inputRevision }) => ({ projectId, inputRevision }));
  };
  const generationPath = (message: OperationMessage) => {
    need(isTaskId(message.id), "无效任务");
    need(isTaskId(message.generationId), "无效生图记录");
    return `/jobs/${message.id}/generations/${message.generationId}`;
  };
  const cli = (action: "check" | "update" | "install") =>
    forward(({ agent }) => [`/cli/${action}${agentQuery(optionalAgent(agent, "无效 Agent"))}`, {}]);
  const QUERY = /^\/(health|agents(?:\?detect=1)?|models(?:\?agent=[a-z][a-z0-9-]{0,31})?|cli\/(?:status|account)(?:\?agent=[a-z][a-z0-9-]{0,31})?|jobs(?:\/[\w-]+)?|projects(?:\/[\da-f]{64})?)$/;

  const handlers: OperationHandlers = {
    "alchemy:query": (message, context) => message.path === "/health" ? openingHealth() : forward(async ({ path }) => {
      need(typeof path === "string" && QUERY.test(path), "无效请求");
      return [`${path}${["/projects", "/jobs"].includes(path) && await showsHiddenProjects() ? "?includeHidden=true" : ""}`];
    })(message, context),
    "alchemy:start-command": async () => ({ command: startCommand((await browser.storage.local.get(startLocationKey))[startLocationKey], extensionChannel.name) }),
    "alchemy:extension-reload": async () => {
      // Chrome reloads an unpacked extension from disk; reply first, then come back on the connection settings.
      await markReopenAfterReload(browser.storage.local);
      setTimeout(() => browser.runtime.reload(), 100);
    },
    "alchemy:select": (message, { tab }) => select(message.target, senderTab(tab)),
    "alchemy:collect": (message, { tab }) => collect(message.target, senderTab(tab)),
    // Expose only this public preference; content scripts cannot read local storage.
    "alchemy:get-motion-preference": async () => {
      const { motionPreference } = await browser.storage.local.get("motionPreference");
      return motionPreference === "full" || motionPreference === "reduce" ? motionPreference : "system";
    },
    "alchemy:set-motion-preference": async message => {
      const { preference } = message;
      need(oneOf(preference, ["system", "reduce", "full"]), "无效动效设置");
      await browser.storage.local.set({ motionPreference: preference });
      const changed = { type: "alchemy:motion-changed" };
      // Re-read on notification so concurrent changes cannot deliver stale values.
      await Promise.allSettled([
        browser.runtime.sendMessage(changed),
        browser.tabs.query({ url: ["http://*/*", "https://*/*"] }).then(tabs => Promise.allSettled(
          tabs.filter(tab => tab.id != null).map(tab => browser.tabs.sendMessage(tab.id!, changed, { frameId: 0 })),
        )),
      ]);
    },
    "alchemy:open-workspace": async (message, { tab }) => {
      const { view } = message;
      need(view === undefined || oneOf(view, ["tasks", "settings"]), "无效工作台页面");
      const linked = message.section !== undefined || message.agent !== undefined;
      const target = linked ? recoveryTargetFrom(message.section, message.agent) : undefined;
      need(!linked || view === "settings" && !!target, "无效设置页面");
      const { preferences, selection } = await stored();
      const id = crypto.randomUUID();
      // Explicit context wins over the global selection and its mode.
      const viewKey = selection?.projectId ? `projectView:${selection.projectId}` : undefined;
      const savedView = !message.context && viewKey ? (await browser.storage.local.get<Record<string, { mode?: Mode } | undefined>>(viewKey))[viewKey] : undefined;
      const context = handoffContext(message.context ?? { mode: viewKey ? savedView?.mode || "style" : preferences?.mode || "style", selection: selection || null });
      await handoffs.store(`workspace:${id}`, { ...context, createdAt: Date.now() });
      try { await openWorkspace(new URLSearchParams({ handoff: id, ...(view ? { view } : {}), ...(target ? { section: target.section } : {}), ...(target?.agent ? { agent: target.agent } : {}) }), tab?.id); }
      catch (error) { await handoffs.consume(`workspace:${id}`); throw error; }
    },
    "alchemy:workspace-handoff": async message => {
      const { id } = message;
      need(typeof id === "string" && /^[\da-f-]{36}$/.test(id), "无效工作台入口");
      return handoffs.consume(`workspace:${id}`);
    },
    "alchemy:state": async message => {
      const { preferences, selection } = await stored();
      const token = preferences?.token || "";
      const showHiddenProjects = await showsHiddenProjects();
      let visibleSelection = selection;
      if (selection && !showHiddenProjects && (selection.projectId || isTaskId(selection.jobId))) {
        try {
          const projectId = selection.projectId || (await bridge<Job>(`/jobs/${selection.jobId}`, token)).projectId;
          const health = await bridge<{ hiddenProjectIds?: string[] }>("/health", token);
          if (projectId && health.hiddenProjectIds?.includes(projectId)) visibleSelection = undefined;
        } catch { visibleSelection = undefined; }
      }
      return {
        preferences: { paired: !!token, mode: preferences?.mode || "style", showHiddenProjects },
        // The workspace already holds this image; avoid resending megabytes each poll.
        selection: visibleSelection && visibleSelection.id === message.selectionId && visibleSelection.jobId === message.selectionJobId
          ? { ...visibleSelection, image: undefined, reenact: undefined, generationSubjectImage: undefined, generationSubjects: undefined } : visibleSelection,
      };
    },
    "alchemy:show-hidden-projects": async message => {
      const { show } = message;
      need(typeof show === "boolean", "无效显示设置");
      await browser.storage.session.set({ showHiddenProjects: show });
      return show;
    },
    "alchemy:project-views": async () => {
      const stored = await browser.storage.local.get(null);
      return Object.fromEntries(Object.entries(stored).filter(([key]) => /^projectView:[a-f0-9]{64}$/.test(key))
        .map(([key, value]) => [key.slice("projectView:".length), value]));
    },
    "alchemy:save-project-view": async ({ projectId, view }) => {
      need(isProjectId(projectId)
        && isRecord(view) && isCreationMode(view.mode) && isRecord(view.versions)
        && Object.entries(view.versions).every(([mode, id]) => isCreationMode(mode) && typeof id === "string" && (id === "new" || isTaskId(id))), "无效项目选择");
      need(view.inputRevision === undefined || typeof view.inputRevision === "number" && Number.isSafeInteger(view.inputRevision) && view.inputRevision >= 0, "无效输入版本");
      await browser.storage.local.set({ [`projectView:${projectId}`]: { mode: view.mode, versions: view.versions, inputRevision: view.inputRevision } });
    },
    "alchemy:projects": forward(async ({ page = 1, limit = 24, q = "", status }) => {
      need(typeof page === "number" && Number.isSafeInteger(page) && page >= 1 && typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 1 && limit <= 100
        && typeof q === "string" && q.length <= 200 && (status === undefined || status === "unstarted"), "无效项目查询");
      return [`/projects?${new URLSearchParams({ page: String(page), limit: String(limit), q, ...(status ? { status } : {}), ...await hiddenQuery() })}`];
    }),
    "alchemy:project": forward(({ id, revision }) => {
      need(isProjectId(id) && (revision === undefined || typeof revision === "string" && revision.length <= 100), "无效项目查询");
      return [`/projects/${id}${revision ? `?revision=${encodeURIComponent(revision)}` : ""}`];
    }),
    "alchemy:project-thumbnail": forward(({ id, reference }) => {
      need(isProjectId(id) && (reference === undefined || typeof reference === "boolean"), "无效项目");
      return [`/projects/${id}/thumbnail${reference ? "?reference=1" : ""}`];
    }),
    "alchemy:gallery": forward(async ({ offset = 0, limit = 100, search = "", projectId, ratio = "all", sort = "newest" }) => {
      need(typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0 && typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 1 && limit <= 100
        && typeof search === "string" && search.length <= 200 && (projectId === undefined || isProjectId(projectId))
        && oneOf(ratio, ["all", "portrait", "landscape", "square"]) && oneOf(sort, ["newest", "oldest"]), "无效画廊查询");
      return [`/gallery?${new URLSearchParams({ offset: String(offset), limit: String(limit), search, ratio, sort,
        ...(projectId ? { projectId } : {}), ...await hiddenQuery() })}`];
    }),
    "alchemy:set-project-hidden": async ({ ids, hidden }) => {
      need(Array.isArray(ids) && ids.length && ids.length <= 1000 && ids.every(isProjectId) && typeof hidden === "boolean", "请选择有效项目和隐藏状态");
      const result = await bridge("/projects/visibility", await token(), { ids, hidden });
      await reminders.projectsChanged(ids, hidden);
      return result;
    },
    "alchemy:delete-projects": async ({ ids }) => {
      need(Array.isArray(ids) && ids.length && ids.length <= 1000 && ids.every(isProjectId), "请选择有效项目");
      return exclusive(async () => {
        const result = await bridge<{ deletedIds: string[] }>("/projects/delete", await token(), { ids });
        const latest = await browser.storage.local.get<{ selection?: Selection }>("selection");
        if (latest.selection?.projectId && result.deletedIds.includes(latest.selection.projectId))
          await browser.storage.local.remove("selection");
        await browser.storage.local.remove(result.deletedIds.map(id => `projectView:${id}`));
        await reminders.projectsChanged(result.deletedIds);
        return result;
      });
    },
    "alchemy:open-project": async ({ id }) => {
      need(isProjectId(id), "无效项目");
      return exclusive(async () => {
        const token_ = await token();
        const project = await bridge<Project>(`/projects/${id}`, token_);
        await requireVisibleProject(project);
        let next: Selection;
        try { next = await projectReference(id, token_); }
        catch (error) { next = { id: project.id, projectId: project.id, sourceUrl: project.sourceUrl, capture: project.capture, inputRevision: project.inputRevision, inputVersions: project.inputVersions, error: (error as Error).message }; }
        await browser.storage.local.set({ selection: storedInput(next) });
        return next;
      });
    },
    "alchemy:ensure-project": async message => {
      const { preferences, selection } = await stored();
      if (!selection?.image || selection.id !== message.id) throw new Error("所选图片已变化，请重试");
      const token = preferences?.token || "";
      return exclusive(async () => {
        const project = await bridge<Project>("/projects", token, { image: selection.image, sourceUrl: selection.sourceUrl, capture: selection.capture });
        const latest = await browser.storage.local.get<{ selection?: Selection }>("selection");
        if (latest.selection?.id !== selection.id) throw new Error("所选图片已变化，请重试");
        try { await requireVisibleProject(project); }
        catch (error) { await browser.storage.local.remove("selection"); throw error; }
        const next = { ...await projectReference(project.id, token), id: selection.id };
        await browser.storage.local.set({ selection: storedInput(next) });
        return next;
      });
    },
    "alchemy:upload-reference": async ({ image }) => {
      // Size first: it is read from the length, so an oversized image is refused before its data is scanned.
      admitReference(imageBytes(image));
      need(parseImageDataUrl(image), "请上传有效的参考图");
      return exclusive(async () => {
        const token_ = await token();
        const project = await bridge<Project>("/projects", token_, { image, sourceUrl: "", capture: "original" });
        await requireVisibleProject(project);
        const next: Selection = { ...await projectReference(project.id, token_), id: crypto.randomUUID() };
        await browser.storage.local.set({ selection: storedInput(next) });
        return next;
      });
    },
    "alchemy:update-project-input": async (message, { signal }) => {
      const { projectId, expectedRevision, mode } = message;
      need(isProjectId(projectId) && typeof expectedRevision === "number" && Number.isSafeInteger(expectedRevision) && expectedRevision >= 0
        && isCreationMode(mode), "无效项目输入");
      admitInput(mode, message, { stage: "input" });
      return exclusive(async () => {
        const next = await bridge<Selection>(`/projects/${projectId}/input`, await token(), {
          expectedRevision, referenceJobId: message.referenceJobId, image: message.image, mode,
          referenceIndex: message.referenceIndex, instruction: message.instruction, subjectImage: message.subjectImage, subjects: message.subjects, sessionIds: message.sessionIds,
          variant: message.variant, sprite: message.sprite,
        }, signal);
        try {
          const latest = (await browser.storage.local.get<{ selection?: Selection }>("selection")).selection;
          if (latest && latest.projectId === projectId && (latest.inputRevision || 0) <= expectedRevision)
            await browser.storage.local.set({ selection: storedInput(next) });
        } catch { /* The bridge already saved the input; local selection is only a cache. */ }
        return next;
      });
    },
    "alchemy:reference": async ({ id }) => reference(id, await token()),
    "alchemy:project-reference": async ({ id }) => projectReference(id, await token()),
    "alchemy:start": (message, { signal }) => start(message, signal),
    "alchemy:cancel": forward(({ id }) => {
      need(isTaskId(id), "无效任务");
      return [`/jobs/${id}/cancel`, {}];
    }),
    "alchemy:save-prompt": forward(message => {
      need(isTaskId(message.id), "无效任务");
      const edits: Record<string, string> = {};
      for (const key of ["promptZh", "promptEn", "negativePrompt"]) {
        const value = message[key];
        need(typeof value === "string" && value.length <= 20000 && (key === "negativePrompt" || value.trim()),
          "中英文提示词不能为空，每项最多 20000 字符");
        edits[key] = value;
      }
      return [`/jobs/${message.id}/prompt`, edits];
    }),
    "alchemy:generate": async message => {
      const { id, subjectImage, edit: editRequest } = message;
      need(isTaskId(id), "无效任务");
      // 互动精灵 asks for its 定稿帧, every planned frame or one frame; the job's plan and photo decide the rest.
      if (message.spriteFrame !== undefined || message.spriteFacing !== undefined) {
        // The frame and, for the back, its facing travel as lib/sprite.ts spriteGenerationBody reads them.
        const sprite = spriteGenerationBody(message);
        need(["count", "aspectRatio", "imageSize", "subjectImage", "subjects", "edit"].every(key => message[key] === undefined),
          "精灵帧只能按计划生成，不能指定张数、尺寸、主体或编辑");
        const { language } = admitGenerationRequest({ language: message.language });
        return waking(bridge(`/jobs/${id}/generations`, await token(), { ...sprite, language }));
      }
      const options = admitGenerationRequest(message);
      const count = admitGenerationCount(message.count);
      if (subjectImage !== undefined) {
        admitSubject(imageBytes(subjectImage));
        need(parseImageDataUrl(subjectImage), "请上传有效的主体图");
      }
      if (message.subjects !== undefined) {
        need(subjectImage === undefined, `请添加 ${LIMITS.subjects.min}–${LIMITS.subjects.max} 张有效主体图`);
        admitSubjects(message.subjects);
      }
      need(editRequest === undefined || validEditRequest(editRequest) && subjectImage === undefined && message.subjects === undefined,
        "无效的原图编辑参数");
      const subjects = message.subjects === undefined ? undefined : subjectFields(message.subjects);
      const edit = editRequest && { changes: editRequest.changes.map(({ id, value }) => ({ id, value })), ...(editRequest.note !== undefined ? { note: editRequest.note } : {}) };
      return waking(bridge(`/jobs/${id}/generations`, await token(), { ...options, ...(count > 1 ? { count } : {}), subjectImage, subjects, ...(edit ? { edit } : {}) }));
    },
    "alchemy:sprite-anchor": async ({ id, generationId }) => {
      need(isTaskId(id) && isTaskId(generationId), "无效定稿帧");
      return bridge(`/jobs/${id}/sprite/anchor`, await token(), { generationId });
    },
    "alchemy:sprite-sheet": forward(({ id }) => {
      need(isTaskId(id), "无效任务");
      return [`/jobs/${id}/sprite/sheet`];
    }),
    "alchemy:save-generation": async ({ jobId, generationId }) => {
      need(isTaskId(jobId) && isTaskId(generationId), "无效生图记录");
      return waking(bridge(`/jobs/${jobId}/generations/${generationId}/save`, await token(), {}));
    },
    "alchemy:generation-cancel": forward(message => [`${generationPath(message)}/cancel`, {}]),
    "alchemy:generation-delete": forward(message => [`${generationPath(message)}/delete`, {}]),
    "alchemy:generation-restore": forward(message => [`${generationPath(message)}/restore`, {}]),
    "alchemy:generation-thumbnail": forward(message => [`${generationPath(message)}/thumbnail`]),
    "alchemy:generation-image": forward(message => [`${generationPath(message)}/image`]),
    "alchemy:generation-file-action": forward(message => {
      const path = generationPath(message);
      const { action } = message;
      need(oneOf(action, ["open", "reveal"]), "无效图片操作");
      return [`${path}/${action}`, {}];
    }),
    "alchemy:batches": forward(async () => [`/batches${await showsHiddenProjects() ? "?includeHidden=true" : ""}`]),
    "alchemy:batch-preview": forward(({ projects }) => ["/batches/preview", { projects: batchProjects(projects) }]),
    "alchemy:batch-start": async (message, { signal }) => {
      const projects = batchProjects(message.projects);
      need(isRequestId(message.requestId), "批量请求编号无效");
      return waking(bridge("/batches", await token(), { requestId: message.requestId, projects, ...admitGenerationRequest(message) }, signal));
    },
    "alchemy:batch-cancel": forward(({ id, projectId }) => {
      need(isTaskId(id) && (projectId === undefined || isProjectId(projectId)), "无效批量任务");
      return [`/batches/${id}/cancel`, projectId ? { projectId } : {}];
    }),
    "alchemy:batch-retry": async ({ id, requestId }, { signal }) => {
      need(isTaskId(id) && isRequestId(requestId), "无效运行");
      return waking(bridge(`/batches/${id}/retry`, await token(), { requestId }, signal));
    },
    "alchemy:boards": forward(() => ["/boards"]),
    "alchemy:board": forward(({ id, run }) => {
      need(isTaskId(id) && (run === undefined || isTaskId(run)), "无效灵感板");
      return [run === undefined ? `/boards/${id}` : `/boards/${id}?run=${run}`];
    }),
    "alchemy:board-create": forward(({ name, projectIds }) => ["/boards", { name: admitBoardName(name), projectIds: admitBoardProjects(projectIds ?? [], isProjectId) }]),
    "alchemy:board-update": forward(({ id, expectedRevision, name, projectIds, settings, subject, subjectList }) => {
      need(isTaskId(id) && Number.isSafeInteger(expectedRevision), "无效灵感板");
      if (subject !== undefined) {
        need(isRecord(subject) && oneOf(subject.mode, ["reenact", "style"]) && [subject.image, subject.projectId, subject.clear].filter(value => value !== undefined).length === 1
          && (subject.projectId === undefined || isProjectId(subject.projectId)) && (subject.clear === undefined || subject.clear === true), "请提供一张主体图");
        if (subject.image !== undefined) { admitSubject(imageBytes(subject.image)); need(parseImageDataUrl(subject.image), "请上传有效的主体图"); }
      }
      return [`/boards/${id}`, { expectedRevision,
        ...(name !== undefined ? { name: admitBoardName(name) } : {}),
        ...(projectIds !== undefined ? { projectIds: admitBoardProjects(projectIds, isProjectId) } : {}),
        ...(settings !== undefined ? { settings: admitBoardSettings(settings) } : {}),
        ...(subjectList !== undefined ? { subjectList: admitBoardSubjectList(subjectList, isImageAsset) } : {}),
        ...(subject !== undefined ? { subject: { mode: subject.mode, ...(subject.image !== undefined ? { image: subject.image } : subject.projectId !== undefined ? { projectId: subject.projectId } : { clear: true }) } } : {}) }];
    }),
    "alchemy:board-add": forward(({ id, projectIds }) => {
      need(isTaskId(id), "无效灵感板");
      return [`/boards/${id}/add`, { projectIds: admitBoardProjects(projectIds, isProjectId) }];
    }),
    // An uploaded reference becomes (or reuses) its project first, then joins the board; the workspace selection does not change.
    "alchemy:board-upload": async ({ id, image }, { signal }) => {
      need(isTaskId(id), "无效灵感板");
      admitReference(imageBytes(image));
      need(parseImageDataUrl(image), "请上传有效的参考图");
      const token_ = await token();
      const project = await bridge<Project>("/projects", token_, { image, sourceUrl: "", capture: "original" }, signal);
      return bridge(`/boards/${id}/add`, token_, { projectIds: [project.id] }, signal);
    },
    "alchemy:board-subject": forward(({ id, mode }) => {
      need(isTaskId(id) && oneOf(mode, ["reenact", "style"]), "无效灵感板主体");
      return [`/boards/${id}/subject?mode=${mode}`];
    }),
    // Subjects join a board's list as uploads or as images a project lends (its reference or a saved subject).
    "alchemy:board-subjects-add": forward(({ id, subjects }) => {
      need(isTaskId(id) && Array.isArray(subjects) && subjects.length > 0 && subjects.length <= MAX_BOARD_SUBJECTS, "请提供要加入的主体");
      return [`/boards/${id}/subjects/add`, { subjects: subjects.map((subject: { image?: unknown; projectId?: unknown; asset?: unknown } | null) => {
        if (subject?.image !== undefined) {
          need(subject.projectId === undefined && subject.asset === undefined && typeof subject.image === "string" && parseImageDataUrl(subject.image), "请上传有效的主体图");
          admitSubject(imageBytes(subject.image));
          return { image: subject.image };
        }
        need(isProjectId(subject?.projectId) && isImageAsset(subject?.asset), "请提供一张主体图");
        return { projectId: subject.projectId, asset: subject.asset };
      }) }];
    }),
    "alchemy:board-subject-image": forward(({ id, asset }) => { need(isTaskId(id) && isImageAsset(asset), "无效灵感板主体"); return [`/boards/${id}/subjects/${asset}/thumbnail`]; }),
    // The images a project can lend as a subject, with their thumbnails.
    "alchemy:project-subjects": forward(({ id }) => { need(isProjectId(id), "无效项目"); return [`/projects/${id}/subjects`]; }),
    // A run item's subject as the run froze it.
    "alchemy:run-subject": forward(({ id, asset }) => { need(isTaskId(id) && isImageAsset(asset), "无效运行主体"); return [`/batches/${id}/subjects/${asset}/thumbnail`]; }),
    // A run's reference as the run froze it, for comparing with its results.
    "alchemy:run-reference": forward(({ id, projectId }) => { need(isTaskId(id) && isProjectId(projectId), "无效运行参考图"); return [`/batches/${id}/references/${projectId}/thumbnail`]; }),
    "alchemy:board-delete": forward(({ id }) => { need(isTaskId(id), "无效灵感板"); return [`/boards/${id}/delete`, {}]; }),
    "alchemy:board-run-preview": forward(({ id, expectedRevision }) => {
      need(isTaskId(id) && Number.isSafeInteger(expectedRevision), "无效灵感板");
      return [`/boards/${id}/runs/preview`, { expectedRevision }];
    }),
    "alchemy:board-run": async ({ id, expectedRevision, requestId }, { signal }) => {
      need(isTaskId(id) && Number.isSafeInteger(expectedRevision) && isRequestId(requestId), "无效灵感板运行");
      return waking(bridge(`/boards/${id}/runs`, await token(), { expectedRevision, requestId }, signal));
    },
    "alchemy:sessions-list": forward(({ searchTerm, cursor, archived, scope }) => ["/sessions/list", { searchTerm, cursor, archived, scope }]),
    "alchemy:sessions-index": forward(({ action }) => ["/sessions/index", { action }]),
    "alchemy:service-restart": forward(() => ["/restart", {}]),
    "alchemy:upgrade-status": async ({ check }) => {
      need(check === undefined || check === "auto" || check === "manual", "无效的检查方式");
      return upgradeRequest(bridge(`/upgrade${check ? `?check=${check}` : ""}`, await token()));
    },
    "alchemy:upgrade-settings": async ({ autoCheck, skippedVersion }) => {
      if (typeof autoCheck === "boolean") return upgradeRequest(bridge("/upgrade/settings", await token(), { autoCheck }));
      need(skippedVersion === null || releaseVersion(skippedVersion), "无效的更新设置");
      return upgradeRequest(bridge("/upgrade/settings", await token(), { skippedVersion }));
    },
    "alchemy:upgrade-start": async ({ version }) => {
      need(releaseVersion(version), "无效的升级版本");
      return upgradeRequest(bridge("/upgrade", await token(), { version }));
    },
    "alchemy:cli-check": cli("check"),
    "alchemy:cli-update": cli("update"),
    "alchemy:cli-install": cli("install"),
    // Sign-in fields are checked by the Agent's login manager; only their types and sizes are checked here.
    "alchemy:cli-login": forward(({ agent, method, provider, apiKey }) => {
      need(typeof method === "string" && /^[a-zA-Z]{1,20}$/.test(method), "无效登录方式");
      need(provider === undefined || typeof provider === "string" && /^[a-z0-9-]{1,40}$/.test(provider), "无效登录提供方");
      need(apiKey === undefined || typeof apiKey === "string" && apiKey.length <= 512, "无效 API Key");
      return [`/cli/login${agentQuery(optionalAgent(agent, "无效 Agent"))}`, { method, provider, apiKey }];
    }),
    "alchemy:cli-login-cancel": forward(({ agent, id }) => {
      need(isTaskId(id), "无效登录");
      return [`/cli/login/cancel${agentQuery(optionalAgent(agent, "无效 Agent"))}`, { id }];
    }),
    "alchemy:cli-login-code": forward(({ agent, id, code }) => {
      need(isTaskId(id), "无效登录");
      need(typeof code === "string" && code.length <= 2048, "无效授权码");
      return [`/cli/login/code${agentQuery(optionalAgent(agent, "无效 Agent"))}`, { id, code }];
    }),
    "alchemy:cli-logout": forward(({ agent, provider }) => {
      need(provider === undefined || typeof provider === "string" && /^[a-z0-9-]{1,40}$/.test(provider), "无效登录提供方");
      return [`/cli/logout${agentQuery(optionalAgent(agent, "无效 Agent"))}`, { provider }];
    }),
    "alchemy:agent-select": forward(({ agent }) => {
      need(isAgentId(agent), "请选择支持的 Agent");
      return ["/agents/select", { agent }];
    }),
    "alchemy:models-refresh": forward(({ agent }) => [`/models/refresh${agentQuery(optionalAgent(agent, "请选择支持的 Agent"))}`, {}]),
    "alchemy:model-verify": forward(({ agent, model, reasoningEffort }) => {
      const query = agentQuery(optionalAgent(agent, "请选择支持的 Agent"));
      need(typeof model === "string" && model && model.length <= 200, "请选择有效模型");
      need(reasoningEffort === undefined || typeof reasoningEffort === "string" && reasoningEffort && reasoningEffort.length <= 50, "请选择有效推理强度");
      return [`/models/verify${query}`, { model, reasoningEffort }];
    }),
    "alchemy:image-models": forward(({ baseUrl }) => {
      need(typeof baseUrl === "string" && baseUrl.length <= 2048, "无效 Magpie 地址");
      return ["/image-models", { baseUrl }];
    }),
    "alchemy:image-settings": forward(() => ["/image-settings"]),
    "alchemy:image-settings-save": forward(({ settings }) => {
      need(settings && typeof settings === "object" && !Array.isArray(settings), "无效生图设置");
      return ["/image-settings", settings];
    }),
    "alchemy:image-key": forward(({ operation }) => {
      need(operation && typeof operation === "object" && !Array.isArray(operation), "无效 Key 操作");
      return ["/image-settings/keys", operation];
    }),
    "alchemy:plugin-instructions": forward(() => ["/plugin-instructions"]),
    "alchemy:plugin-instructions-save": forward(({ text, revision }) => {
      need(typeof text === "string" && text.length <= 20000 && typeof revision === "string" && /^[a-f0-9]{64}$/.test(revision), "无效插件指令");
      return ["/plugin-instructions", { text, revision }];
    }),
  };
  const dispatch = (type: OperationType, message: OperationMessage, context: OperationContext) => handlers[type](message, context);
  const contextFor = (sender: { tab?: Tab } | undefined, signal?: AbortSignal): OperationContext => ({ tab: sender?.tab, signal });
  // Errors may come from another realm (a test VM), so read the message rather than checking instanceof.
  const failure = (error: unknown) => ({ error: isRecord(error) && typeof error.message === "string" ? error.message : String(error) });

  // After a reload that finished an upgrade, return to where the user started it.
  void reopenAfterReload(browser.storage.local, async () => { await dispatch("alchemy:open-workspace", { view: "settings", section: "connection" }, {}); })
    .catch(error => console.error("无法重新打开本机连接设置", error));
  browser.runtime.onConnect.addListener(port => {
    if (port.name !== "alchemy:request") return;
    const sender = port.sender;
    const source = messageSource(sender, browser.runtime.id, browser.runtime.getURL("/"));
    if (!source) { port.disconnect(); return; }
    const controller = new AbortController();
    let started = false;
    let keepAlive: ReturnType<typeof setInterval>;
    port.onDisconnect.addListener(() => { controller.abort(); clearInterval(keepAlive); });
    port.onMessage.addListener((message: unknown) => {
      if (started) return;
      started = true;
      if (!isRecord(message) || !isOperationType(message.type) || !allowsOperation(operationFor(message.type), source, "port")) {
        port.postMessage({ error: "无效请求" }); return;
      }
      const reply = (value: unknown) => { if (!controller.signal.aborted) port.postMessage(value); };
      // Port traffic keeps the MV3 worker alive only while this bounded read runs.
      keepAlive = setInterval(() => reply({ pending: true }), PORT_KEEP_ALIVE);
      void dispatch(message.type, message, contextFor(sender, controller.signal))
        .then(value => reply({ ok: true, value }), error => reply(failure(error)))
        .finally(() => clearInterval(keepAlive));
    });
  });
  browser.runtime.onMessage.addListener((message: unknown, sender, reply) => {
    const source = messageSource(sender, browser.runtime.id, browser.runtime.getURL("/"));
    if (!isRecord(message) || !isOperationType(message.type) || !allowsOperation(operationFor(message.type), source)) return;
    dispatch(message.type, message, contextFor(sender)).then(value => reply({ ok: true, value }), error => reply(failure(error)));
    return true;
  });
  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (!["alchemy-image", "alchemy-collect"].includes(String(info.menuItemId)) || !info.srcUrl || !tab?.id) return;
    if (info.menuItemId === "alchemy-collect") {
      const feedback = (value: Record<string, unknown>) => browser.tabs.sendMessage(tab.id!, { type: "alchemy:collect-feedback", ...value }).catch(() => {});
      void (async () => {
        await feedback({ state: "saving" });
        try {
          const result = await collect({ src: info.srcUrl! }, { id: tab.id!, windowId: tab.windowId, url: tab.url });
          await feedback({ state: "saved", ...result });
        } catch (error) { await feedback({ state: "error", error: error instanceof Error ? error.message : String(error) }); }
      })();
      return;
    }
    void select({ src: info.srcUrl }, { id: tab.id, windowId: tab.windowId, url: tab.url })
      .catch(error => browser.tabs.sendMessage(tab.id!, { type: "alchemy:open-feedback", error: error instanceof Error ? error.message : String(error) }).catch(() => {}));
  });
});
