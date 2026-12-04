import { createGenerationPreparation } from "./generation-preparation.mjs";
import { createGenerationAdmission } from "./generation-admission.mjs";
import { createImageCollection } from "./image-collection.mjs";
import { createBatchStore } from "./batches.mjs";
import { createBatchScheduler } from "./batch-scheduler.mjs";
import { createBatchAdmission } from "./batch-admission.mjs";
import { createBoardStore } from "./boards.mjs";
import { createJobAdmission } from "./job-admission.mjs";
import { createSessionStore } from "./sessions.mjs";
import { prepareRestart } from "./restart.mjs";
import { createTaskFeed } from "./task-feed.mjs";
import { createTaskRecords } from "./task-records.mjs";
import { createTaskRuntime } from "./task-runtime.mjs";
import { createGenerationOutputs } from "./generation-output.mjs";
import { createGenerationQueue } from "./generation-queue.mjs";
import { withAgentSession } from "./agent-gate.mjs";
import { QUEUED_STAGE } from "../lib/generation-groups.mjs";
import { createServer } from "node:http";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runAgent } from "./agent.mjs";
import { runGeneration, readGenerationSettings } from "./generation.mjs";
import { createProjectStore, recoverProjectDeletion } from "./projects.mjs";
import { inspectMagpie } from "./magpie.mjs";
import { createImageSettingsStore } from "./image-settings.mjs";
import { createPluginInstructionsStore } from "./plugin-instructions.mjs";
import { runImageApi } from "./image-api.mjs";
import { builtinAgents, createAgentRegistry, LEGACY_AGENT } from "./agents.mjs";
import { createCompatibilityChecker, assertFeatureSupported } from "./compatibility.mjs";
import { createImageStore } from "./images.mjs";
import { createThumbnailStore } from "./thumbnails.mjs";
import { createGalleryStore } from "./gallery.mjs";
import { openGeneratedImage } from "./image-actions.mjs";
import { migrateStorage } from "./storage.mjs";
import { connectionOrigins } from "./connection.mjs";
import { removeServiceRecord, writeServiceRecord } from "./service-record.mjs";
import { serviceChannel } from "../lib/channel.mjs";
import { createUpgradeService } from "./upgrade.mjs";
import { createServiceGate } from "./service-gate.mjs";
import { serviceRoutes } from "./routes/service.mjs";
import { projectRoutes } from "./routes/projects.mjs";
import { jobRoutes } from "./routes/jobs.mjs";
import { boardRoutes } from "./routes/boards.mjs";
import { bad, readBody } from "./http.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const defaultCompatibility = createCompatibilityChecker();

export async function createBridge({
  dataDir = resolve(process.env.ALCHEMY_DATA_DIR || join(root, ".local")),
  extensionId = process.env.ALCHEMY_EXTENSION_ID,
  // The release or dev identity: which extension may connect, and what health reports to the extension.
  channel = serviceChannel(process.env.ALCHEMY_CHANNEL),
  skillPath = resolve(
    process.env.ALCHEMY_SKILL_PATH ||
      join(root, ".agents/skills/alchemy/SKILL.md"),
  ),
  agent = runAgent,
  generator = runGeneration,
  generationContext = readGenerationSettings,
  apiGenerator = runImageApi, magpieInspector = inspectMagpie,
  allowShutdown = false,
  restart,
  restartId,
  imageAction = openGeneratedImage,
  // `{ [agentId]: { models?, cli? } }` replaces an Agent's model store or CLI manager; see builtinAgents.
  agentOverrides = {},
  // Test seam for the Agent gates' limit and timing (bridge/agent-gate.mjs); production uses its defaults.
  agentGate = {},
  compatibility = defaultCompatibility,
  sessions,
  sessionReadTimeoutMs = 120_000,
  // Test seams for the GitHub check and the installer; production uses the defaults in upgrade.mjs.
  upgradeOptions = {},
} = {}) {
  const trustedConnections = connectionOrigins(extensionId, channel);
  const instanceId = randomUUID();
  const paths = await migrateStorage(dataDir);
  // `npm start` in this installation opens <root>/.local; any other data folder must travel with the offline start command.
  // An unresolvable folder is reported, since naming the data folder explicitly is always correct.
  const physical = path => realpath(path).catch(() => null);
  const ownData = await physical(join(root, ".local"));
  const startDataDir = ownData && ownData === await physical(dataDir) ? undefined : dataDir;
  sessions ||= createSessionStore({ cwd: root, dataDir: paths.records });
  const agents = await createAgentRegistry({ dataDir: paths.config, adapters: await builtinAgents({
    cwd: root, dataDir, configDir: paths.config, compatibility, resetSessions: () => sessions.resetReader?.(),
    overrides: agentOverrides,
  }), gateOptions: agentGate });
  // Codex also hosts session reading and built-in generation, so its CLI state is reported regardless of the reverse Agent.
  const codexHost = agents.get("codex");
  const imageSettings = await createImageSettingsStore({ dataDir: paths.config });
  const pluginInstructions = await createPluginInstructionsStore({ dataDir: paths.config });
  const batchGenerationSettings = new Map(); // Secrets live only until the accepted batch settles.
  const requireFeature = async feature => {
    const report = await compatibility.getCompatibility();
    gate.assert("agent");
    assertFeatureSupported(report, feature);
  };
  await recoverProjectDeletion(paths.records, dataDir);
  const images = await createImageStore(dataDir, paths.records);
  await images.migrate();
  const thumbnails = await createThumbnailStore({ dataDir, images });
  const tokenPath = paths.token;
  let token;
  try {
    token = (await readFile(tokenPath, "utf8")).trim();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    token = randomBytes(32).toString("hex");
    await writeFile(tokenPath, token, { mode: 0o600 });
  }
  const taskFeed = createTaskFeed();
  let projects, batches, boards;
  const records = await createTaskRecords({ dataDir: paths.records, onCommit: (job, committed) => {
    projects?.updateJob(job);
    taskFeed.update(committed);
  } });
  const { jobs, save } = records;
  projects = await createProjectStore({ dataDir: paths.records, legacyDir: dataDir, jobs, images, saveJob: save, batchBusy: id => !!batches?.hasProject(id), onBatchCleanup: async () => { await batches.reload(); await boards.reload(); }, readReference: id => images.load(jobs.get(id)) });
  for (const job of jobs.values()) taskFeed.update(job);
  const gallery = createGalleryStore({ projects, images });
  const runtime = createTaskRuntime({ save, onProgress: job => projects.updateJob(job),
    onIdle: async () => { scheduler.kick(); await imageCollection.onIdle(); }, onFailure: (settings, error) => settings?.imageProvider || settings?.codexGeneration ? Promise.resolve() : agents.frozen(settings).models.invalidate(settings, error) });
  const generationQueue = createGenerationQueue();
  const generationOutputs = createGenerationOutputs(images, { directory: join(dataDir, "generation-outputs"), recordsDir: paths.records });
  let mutationTail = Promise.resolve();
  const acquireMutation = async () => {
    const previous = mutationTail;
    let release;
    mutationTail = new Promise((resolve) => { release = resolve; });
    await previous;
    return release;
  };
  // Launch an admitted generation (bridge/generation-admission.mjs): store the images sent with it once, reserve its `count` images,
  // persist all of them on the job in one save (all or none), then run each as its own call that settles and saves on its own.
  // Each call waits for a slot in the service's generation queue at `priority`, a Codex image first for a Codex session too;
  // an image that has to wait shows QUEUED_STAGE.
  const launchGeneration = async (job, record, { automatic = false, signal, priority = "interactive" } = {}) => {
    const { modelSettings, sizeSnapshot, imageSize, language, prompt, negativePrompt, aspectRatio, referenceAspectRatio, edit, imagePath, referenceIndex, count = 1 } = record;
    const subjectAsset = record.subject && (record.subject.asset ?? await images.put(record.subject));
    const subjectImagePath = subjectAsset ? images.path(subjectAsset) : undefined;
    const subjects = record.subjects && await images.putSubjects(record.subjects);
    const subjectImagePaths = subjects?.map((item) => images.path(item.subjectAsset));
    signal?.throwIfAborted();
    const createdAt = new Date().toISOString();
    const group = count > 1 ? { id: randomUUID(), size: count } : undefined;
    const connecting = modelSettings.imageProvider ? "正在连接生图 API…" : "正在连接 Codex 生图…";
    const free = generationQueue.free(priority);
    const launched = Array.from({ length: count }, (_, index) => {
      const id = randomUUID();
      const controller = runtime.reserve(id, job.projectId);
      const next = { id, ...(group ? { group: { ...group, index } } : {}), referenceIndex, ...(modelSettings.imageProvider === "magpie" ? { sizeMode: imageSize ? "explicit" : "gateway-default", ...structuredClone(sizeSnapshot) } : {}), provider: modelSettings.imageProvider || "codex", ...(modelSettings.imageProvider ? { baseUrl: modelSettings.baseUrl } : {}), model: modelSettings.model, reasoningEffort: modelSettings.reasoningEffort, status: "running", stage: index < free ? connecting : QUEUED_STAGE, createdAt, language, prompt, negativePrompt, ...(aspectRatio ? { aspectRatio } : {}), ...(referenceAspectRatio ? { referenceAspectRatio } : {}), ...(edit ? { edit } : {}), ...(record.subject ? { subjectExtension: record.subject.extension, subjectAsset } : {}), ...(subjects ? { subjects: structuredClone(subjects) } : {}) };
      return { next, controller };
    });
    job.generations ||= [];
    job.generations.push(...launched.map(item => item.next));
    if (automatic) Object.assign(job.autoGeneration, { status: "started", generationId: launched[0].next.id });
    try {
      await save(job);
    } catch (error) {
      for (const { next } of launched) runtime.release(next.id);
      job.generations.splice(-count, count);
      if (automatic) { job.autoGeneration.status = "pending"; delete job.autoGeneration.generationId; }
      throw error;
    }
    for (const { next, controller } of launched) {
      if (signal?.aborted) { controller.abort(); Object.assign(next, { status: "cancelled", stage: "已取消" }); }
      void runtime.run(job, next, { modelSettings, completedStage: "图片已生成", failedStage: "生图失败",
        onSaveFailure: () => { if (next.status !== "cancelled") generationOutputs.markPending(next); },
        onSettled: () => generationOutputs.settled(next),
        execute: async ({ signal, progress }) => {
          // A Codex image first waits for a Codex session, then for a generation slot: an image waiting for a session holds no
          // slot, so a manual image goes ahead of waiting batch images in both.
          const output = await withAgentSession({ gate: modelSettings.imageProvider ? undefined : agents.gate("codex"), priority, signal,
            onProgress: progress, waiting: () => QUEUED_STAGE, connecting }, async ({ session, onProgress }) => {
            if (!generationQueue.free(priority)) onProgress({ stage: QUEUED_STAGE });
            const release = await generationQueue.acquire(priority, signal);
            try {
              if (next.stage === QUEUED_STAGE) onProgress({ stage: connecting });
              return await (modelSettings.imageProvider ? apiGenerator : generator)({ ...(modelSettings.imageProvider ? { settings: modelSettings, aspectRatio: aspectRatio || referenceAspectRatio, imageSize } : { session }), mode: job.mode, imagePath, subjectImagePath, subjectImagePaths, subjects, referenceIndex, prompt, negativePrompt: next.negativePrompt,
                signal, modelSettings, onProgress });
            } finally { release(); }
          });
          signal.throwIfAborted();
          if (!["png", "jpeg", "webp"].includes(output.extension)) throw new Error("生图返回了不支持的文件格式");
          generationOutputs.remember(next, output);
          const saved = { id: next.id, provider: next.provider };
          try { await generationOutputs.write(saved, job.id); }
          catch (error) { if (next.status === "running") generationOutputs.markPending(next); throw error; }
          return saved;
        },
      });
    }
    return job;
  };
  const startGeneration = async (job, body, options = {}) => launchGeneration(job, await generationAdmission.admit(job, body, options), options);
  // Start a reverse's automatic generation with the settings and prompt the reverse admitted; a failure to start is saved on the job.
  const startAutoGeneration = async (job, autoGeneration, promptResult, signal) => {
    try {
      await startGeneration(job, autoGeneration.options, { modelSettings: autoGeneration.modelSettings, promptResult, automatic: true, sizeSnapshot: autoGeneration.sizeSnapshot, signal,
        count: autoGeneration.count, followReference: autoGeneration.followReference, priority: job.batchId ? "batch" : "interactive" });
      return;
    } catch (error) { Object.assign(job.autoGeneration, { status: "failed", error: error.message }); }
    await save(job);
  };
  // A batch item's automatic generation does not start when its reverse completes: it is held here, in memory, until no item of
  // its batch is still waiting to reverse or reversing (bridge/batch-scheduler.mjs), so a batch's reverses and images never
  // draw on the model at the same time. A restart fails the pending generation (bridge/task-records.mjs) and the batch item.
  const heldGenerations = new Map();
  // Called under the mutation lock: start the job's held generation while it is still pending, else only forget it.
  const releaseHeldGeneration = async job => {
    const held = heldGenerations.get(job.id);
    heldGenerations.delete(job.id);
    if (job.status !== "completed" || job.autoGeneration?.status !== "pending") return;
    if (held) return startAutoGeneration(job, held.autoGeneration, held.promptResult);
    Object.assign(job.autoGeneration, { status: "failed", error: "自动生图未能启动，请重新生成图片" });
    await save(job);
  };
  // Launch an admitted record (bridge/job-admission.mjs): store its images, persist the job, record the project's
  // current version, then run the Agent and any automatic generation. It reads nothing the record does not carry.
  const launchJob = async (record, { assertSessionRequestActive, signal } = {}) => {
    const { mode, reference, referenceIndex, agent: modelSettings, autoGeneration, sessions: selectedSessions } = record;
    if (selectedSessions) assertSessionRequestActive();
    const projectId = record.projectId ?? (await projects.register(reference, { sourceUrl: record.sourceUrl, capture: record.capture })).id;
    const imageAsset = reference.asset ?? await images.put(reference);
    const subjectAsset = record.subject && (record.subject.asset ?? await images.put(record.subject));
    const reenact = record.reenact && { ...record.reenact, ...(record.subjects ? { subjects: await images.putSubjects(record.subjects) } : {}) };
    if (selectedSessions) assertSessionRequestActive();
    signal?.throwIfAborted();
    const id = record.jobId || randomUUID();
    runtime.reserve(id, projectId);
    const imagePath = images.path(imageAsset);
    const subjectImagePath = subjectAsset ? images.path(subjectAsset) : undefined;
    const job = {
      id,
      projectId,
      imageAsset,
      ...(subjectAsset ? { subjectAsset } : {}),
      mode,
      referenceIndex,
      agent: modelSettings.agent ?? LEGACY_AGENT,
      provider: modelSettings.provider,
      model: modelSettings.model,
      reasoningEffort: modelSettings.reasoningEffort,
      status: "running",
      stage: `正在连接本机 ${agents.frozen(modelSettings).label}…`,
      createdAt: new Date().toISOString(),
      sourceUrl: record.sourceUrl,
      capture: record.capture,
      ...(record.instruction !== undefined ? { instruction: record.instruction } : {}),
      ...(reenact ? { reenact } : {}),
      ...(autoGeneration ? { autoGeneration: { ...autoGeneration.options, ...structuredClone(autoGeneration.sizeSnapshot), provider: autoGeneration.modelSettings.imageProvider || "codex", status: "pending" } } : {}),
      ...(selectedSessions ? { sessionContext: { sources: selectedSessions } } : {}),
      ...(record.batchId ? { batchId: record.batchId } : {}),
    };
    try {
      await save(job);
      if (record.becomesCurrent) await projects.selectInputVersion(projectId, job);
      else if (record.pinCurrent) await projects.pinInputVersion(projectId, job.mode, record.pinCurrent);
    } catch (error) {
      Object.assign(job, { status: "failed", stage: "任务保存失败", error: "任务未启动，请重试" });
      if (job.autoGeneration) Object.assign(job.autoGeneration, { status: "failed", error: job.error });
      await save(job).catch((failure) => console.error("保存失败任务状态失败:", failure.message));
      projects.updateJob(job);
      runtime.release(id);
      throw error;
    }
    let promptSnapshot;
    void runtime.run(job, job, { modelSettings, onSettled: autoGeneration ? async ({ signal }) => {
      const release = await acquireMutation();
      try {
        if (job.autoGeneration.status !== "pending") return;
        if (job.status !== "completed" || signal.aborted) {
          Object.assign(job.autoGeneration, { status: job.status === "cancelled" || signal.aborted ? "cancelled" : "failed", error: job.error });
          await save(job);
        } else if (job.batchId) heldGenerations.set(job.id, { autoGeneration, promptResult: promptSnapshot });
        else await startAutoGeneration(job, autoGeneration, promptSnapshot, signal);
      } finally { release(); }
    } : undefined, completedStage: "逆向完成", failedStage: "逆向失败",
      execute: async ({ signal, progress }) => {
        let sessionContext;
        if (selectedSessions) {
          progress({ stage: "正在读取所选会话…" });
          sessionContext = await sessions.capture(selectedSessions, { jobId: id, signal });
          signal.throwIfAborted();
          const { sources, hash, capturedAt, messageCount, attachmentCount } = sessionContext;
          job.sessionContext = { sources, snapshotId: id, hash, capturedAt, messageCount, attachmentCount };
          await save(job);
        }
        signal.throwIfAborted();
        const adapter = agents.frozen(modelSettings);
        const result = await agent({ run: adapter.run, gate: agents.gate(adapter.id), priority: job.batchId ? "batch" : "interactive", sessionContext, imagePath, subjectImagePath,
          subjectImagePaths: reenact?.subjects?.map((item) => images.path(item.subjectAsset)),
          subjects: reenact?.subjects, referenceIndex, basePrompt: reenact?.basePrompt, variant: reenact?.variant, instruction: job.instruction,
          mode: job.mode, skillPath, cwd: root, dataDir, signal, modelSettings, pluginInstructions: record.pluginInstructions, onProgress: progress });
        promptSnapshot = structuredClone(result);
        return { result };
      },
    });
    return job;
  };
  // Service-level flags that routes and the batch scheduler read and set.
  const state = { shuttingDown: false, deletionFailed: false, cliStarting: false };
  const cliBusy = () => state.cliStarting || agents.cliBusy;
  // Tasks, batches, session reads and model verifications: work a CLI change, stop, restart, upgrade or Agent switch must not cut short.
  const working = () => runtime.busy || !!batches?.active.length || agents.busy || sessions.busy;
  const gate = createServiceGate({ cliChanging: cliBusy, verifying: () => agents.busy, working });
  const upgrade = await createUpgradeService({ root, current: version, channel, paths, allowShutdown, blocked: () => gate.blocked("upgrade"),
    port: () => app.server.address().port, ...upgradeOptions });
  batches = await createBatchStore(join(paths.records, 'batches.json'), ids => { taskFeed.touch(); projects.touch(ids); });
  boards = await createBoardStore(join(paths.records, 'boards.json'));
  const generation = createGenerationPreparation({ imageSettings, generationContext, gate, magpieInspector, requireFeature });
  const generationAdmission = createGenerationAdmission({ images, runtime, generation, gate });
  const jobAdmission = createJobAdmission({ projects, jobs, images, agents, generation, pluginInstructions, sessions, gate, skillPath, batchGenerationSettings });
  const imageCollection = createImageCollection({ images, thumbnails, runtime, records, batches, boards, generationOutputs, jobs, acquireMutation });
  const batchAdmission = createBatchAdmission({
    batches, projects, jobs, runtime, agents, gate, images, skillPath, requireFeature, batchGenerationSettings, generation, pluginInstructions,
  });
  // A retried mood board item whose reverse succeeded generates again on its prompt version, at batch priority:
  // as many images as it is missing (`item.count`), else the run's count, on the prompt the retry froze when accepted.
  const generateItem = async (batch, item) => {
    const job = jobs.get(item.jobId);
    if (!job) throw new Error("提示词版本已不存在，请重新运行");
    const { options, modelSettings, sizeSnapshot, count = 1, followReference } = await jobAdmission.batchGeneration(batch, await images.load(job));
    const before = job.generations?.length || 0;
    await launchGeneration(job, await generationAdmission.admit(job, { ...options, count: item.count ?? count }, { modelSettings, sizeSnapshot, followReference,
      ...(item.snapshot?.promptResult ? { promptResult: item.snapshot.promptResult } : {}) }), { priority: "batch" });
    return job.generations[before].id;
  };
  const scheduler = createBatchScheduler({ batches, jobs, projects, runtime, batchGenerationSettings, jobAdmission, launchJob, generateItem, releaseHeldGeneration, acquireMutation,
    stopped: () => state.shuttingDown || state.deletionFailed, idle: () => !(cliBusy() || agents.busy || runtime.reading || sessions.busy), boardName: id => boards.get(id)?.name });
  const publicBatch = scheduler.view;
  await generationOutputs.recover(jobs, save);
  await imageCollection.collect();

  // Everything the route modules may use; `server` is attached once created.
  const app = { agents, allowShutdown, channel: channel.name, batchAdmission, batchGenerationSettings, batches, boards, scheduler, cliBusy, codexHost, gate, compatibility, dataDir, gallery, generationOutputs, imageAction, imageCollection, imageSettings, images, instanceId, pluginInstructions, jobs, magpieInspector, projects, publicBatch, requireFeature, restart, restartId, root, runtime, startDataDir, save, sessions, skillPath, startGeneration, state, taskFeed, thumbnails, upgrade, version };
  const server = createServer(async (req, res) => {
    const submission = new AbortController();
    const abortSubmission = () => submission.abort(bad("请求已取消", 499));
    res.once("close", abortSubmission);
    let releaseMutation, sessionReadController, sessionReadTimer;
    const abortSessionRead = () => sessionReadController?.abort(bad("会话请求已取消", 499));
    const assertSessionRequestActive = () => {
      if (res.destroyed || req.aborted) throw bad("会话请求已取消", 499);
      sessionReadController?.signal.throwIfAborted();
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const json = (status, value) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        // A stopping service answers and lets go of the connection, so no kept-alive socket holds the process open.
        ...(state.shuttingDown ? { Connection: "close" } : {}),
      });
      res.end(JSON.stringify(value));
    };
    try {
      if (!/^127\.0\.0\.1:\d+$/.test(req.headers.host || ""))
        throw bad("Invalid host", 403);
      const origin = req.headers.origin;
      if (origin && !/^chrome-extension:\/\/[a-p]{32}$/.test(origin))
        throw bad("Origin not allowed", 403);
      const url = new URL(req.url, "http://127.0.0.1");
      const path = url.pathname;
      const query = url.searchParams;
      if (path === "/connection") {
        if (!trustedConnections.has(origin)) throw bad("Origin not allowed", 403);
        if (url.search) throw bad("无效查询参数");
      }
      if (origin) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
      }
      if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        res.setHeader(
          "Access-Control-Allow-Headers",
          "Authorization, Content-Type",
        );
        res.writeHead(204);
        res.end();
        return;
      }
      if (path === "/connection") {
        if (req.method !== "POST") throw bad("Method not allowed", 405);
        if (Object.keys(await readBody(req)).length) throw bad("无效连接请求");
        json(200, { token });
        return;
      }
      const supplied = Buffer.from(
        (req.headers.authorization || "").replace(/^Bearer /, ""),
      );
      const expected = Buffer.from(token);
      if (
        supplied.length !== expected.length ||
        !timingSafeEqual(supplied, expected)
      )
        throw bad("本机连接凭据已失效，请重新打开工作台自动连接", 401);
      const validateQuery = (allowed) => {
        for (const key of query.keys()) if (!allowed.includes(key) || query.getAll(key).length !== 1) throw bad("无效查询参数");
      };
      const includeHidden = () => {
        const value = query.get("includeHidden");
        if (value !== null && value !== "true" && value !== "false") throw bad("无效隐藏项目参数");
        return value === "true";
      };
      const submittedJob = req.method === "POST" && path === "/jobs" ? await readBody(req) : undefined;
      // Probe before taking the mutation lock; all task/revision checks still run under it.
      const feature = req.method !== "POST" ? undefined : path === "/jobs" ? (agents.get().compatibility ? "reverse" : submittedJob?.generation && imageSettings.view().provider === "codex" ? "generation" : undefined)
        : /^\/jobs\/[\da-f-]{36}\/generations$/.test(path) ? (imageSettings.view().provider === "codex" ? "generation" : undefined)
        : ["/models/refresh", "/models/verify"].includes(path) && agents.get(query.get("agent") ?? LEGACY_AGENT).compatibility ? "models" : undefined;
      if (feature) {
        gate.assert("agent");
        const controller = new AbortController();
        const abort = () => controller.abort(bad("请求已取消", 499));
        res.once("close", abort);
        const releaseReader = runtime.read();
        try {
          if (res.destroyed || req.aborted) abort();
          controller.signal.throwIfAborted();
          await Promise.race([Promise.all([requireFeature(feature), ...(submittedJob?.generation !== undefined && imageSettings.view().provider === "codex" ? [requireFeature("generation")] : [])]), new Promise((_, reject) => {
            controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
          })]);
        } finally {
          res.removeListener("close", abort);
          releaseMutation = await acquireMutation();
          releaseReader();
        }
        controller.signal.throwIfAborted();
        if (res.destroyed || req.aborted) throw bad("请求已取消", 499);
      }
      // Keep deletion and task setup from writing the same project concurrently.
      if (req.method === "POST") {
        releaseMutation ||= await acquireMutation();
        if (state.shuttingDown) throw bad("服务正在停止，请重新启动后再试。", 503);
        // The installer stops this service through /shutdown; nothing else may start while it runs.
        if (upgrade.running && path !== "/shutdown") throw bad("正在升级本机服务，完成后会自动重新启动。", 409);
        if (state.deletionFailed) throw bad("项目清理未完成，请重启本机服务后重试", 503);
      }
      const readSessions = async (action, check = true) => {
        const controller = sessionReadController = new AbortController();
        res.once("close", abortSessionRead);
        sessionReadTimer = setTimeout(() => controller.abort(bad("读取会话超时，请重试", 504)), sessionReadTimeoutMs);
        const releaseReader = runtime.read();
        releaseMutation?.(); releaseMutation = undefined;
        let result, abortCompatibility;
        try {
          assertSessionRequestActive();
          if (check) await Promise.race([requireFeature("sessions"), new Promise((_, reject) => {
            abortCompatibility = () => reject(controller.signal.reason);
            controller.signal.addEventListener("abort", abortCompatibility, { once: true });
          })]);
          assertSessionRequestActive();
          result = await action(controller.signal);
        }
        catch (error) { controller.signal.throwIfAborted(); throw error; }
        finally {
          if (abortCompatibility) controller.signal.removeEventListener("abort", abortCompatibility);
          releaseMutation = await acquireMutation();
          releaseReader();
        }
        assertSessionRequestActive();
        if (state.shuttingDown || state.deletionFailed) throw bad("服务状态已变化，请重新打开项目后重试", 503);
        gate.assert("agent");
        return result;
      };
      const request = { req, res, path, query, json, validateQuery, includeHidden, submission, readSessions, assertSessionRequestActive };
      if (await serviceRoutes(request, app) || await projectRoutes(request, app) || await boardRoutes(request, app) || await jobRoutes(request, app)) return;
      if (req.method !== "POST" || path !== "/jobs")
        throw bad("Not found", 404);
      const record = await jobAdmission.fromRequest(submittedJob, { readSessions, signal: submission.signal });
      json(202, await launchJob(record, { assertSessionRequestActive, signal: submission.signal }));
    } catch (error) {
      if (!res.headersSent && !res.destroyed)
        json(error.status || 500, {
          error: error.status ? error.message : "本机服务异常，请检查终端日志",
          ...(error.recovery ? { recovery: error.recovery } : {}),
          ...(error.code ? { code: error.code } : {}),
        });
    } finally {
      clearTimeout(sessionReadTimer);
      res.off("close", abortSessionRead);
      res.off("close", abortSubmission);
      releaseMutation?.();
      scheduler.kick();
    }
  });
  app.server = server;
  server.on("close", () => {
    void sessions.close?.();
    scheduler.close();
    batchGenerationSettings.clear();
    taskFeed.close();
    agents.close();
    runtime.close();
  });
  return { server, token, tokenPath, runtimeDir: paths.runtime };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const channel = serviceChannel(process.env.ALCHEMY_CHANNEL);
  const { server, runtimeDir } = await createBridge({ channel, allowShutdown: process.env.ALCHEMY_MANAGED === "1", restart: prepareRestart, restartId: process.env.ALCHEMY_RESTART_ID });
  const port = Number(process.env.ALCHEMY_PORT || channel.port);
  server.on("error", (error) => {
    console.error(
      error.code === "EADDRINUSE"
        ? `端口 ${port} 已占用，请检查已启动的 bridge。`
        : error.message,
    );
    process.exitCode = 1;
  });
  server.on("close", () => removeServiceRecord(runtimeDir));
  server.listen(port, "127.0.0.1", () => {
    writeServiceRecord(runtimeDir, { port, channel: channel.name });
    console.log(
      `${channel.shortName} ${version} 本机服务：http://127.0.0.1:${port}\n已批准的 Reframe 扩展将自动连接。\n通过已配置的本机 Agent 或生图 API 执行，按 Ctrl+C 停止。`,
    );
  });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      server.close();
      server.closeAllConnections();
    });
}
