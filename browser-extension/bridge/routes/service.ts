import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { bad, readBody } from "../http.ts";
import { LEGACY_AGENT } from "../agents.ts";
import { errorCode, errorMessage, errorStatus } from "../errors.ts";
import type { App, RouteRequest } from "./context.ts";

/** Service status, sessions, Agent/model/CLI management, image settings and service lifecycle routes. Returns true when the request was handled. */
export async function serviceRoutes(request: RouteRequest, app: App): Promise<boolean> {
  const { req, res, path, query, json, validateQuery, includeHidden, submission, readSessions } = request;
  const { root, version, channel, dataDir, startDataDir, skillPath, instanceId, restartId, allowShutdown, restart, server, state, agents, codexHost, compatibility, requireFeature, cliBusy, gate, imageSettings, pluginInstructions, magpieInspector, sessions, projects, scheduler, runtime, taskFeed, upgrade } = app;
  // Stopping and restarting end the same way: answer task-feed reads now instead of after their wait, then stop listening.
  const close = () => { taskFeed.close(); server.close(); server.closeIdleConnections(); };
  if (req.method === "GET" && path === "/health") {
    validateQuery(["includeHidden"]);
    // The service manager polls readiness passively; only client health checks refresh CLI state.
    // A header keeps older services, which reject unknown query keys, compatible with newer managers.
    const passive = req.headers["x-reframe-probe"] === "passive";
    const showHidden = includeHidden();
    let skill;
    try {
      skill = (await readFile(skillPath, "utf8"))
        .match(/^name:\s*(.+)$/m)?.[1]
        ?.trim();
    } catch { /* An unreadable skill is reported as missing (skill stays undefined). */ }
    if (!passive) {
      void codexHost.cli?.status?.().catch(() => {});
      if (!cliBusy()) void compatibility.getCompatibility().catch(() => {});
    }
    const cliState = codexHost.cli?.peek?.();
    const cliSummary = cliState ? Object.fromEntries((["installed", "version", "source", "updateAvailable", "latestVersion", "checkError", "reason", "comparisonReference"] as const).map(key => [key, cliState[key]])) : null;
    json(200, {
      service: "qc-alchemy",
      version,
      // Which identity this service has; the extension compares it with its own build before trusting the hints below.
      channel,
      // Lets the extension offer `cd <installDir> && npm start` while the service is offline. dataDir appears only when
      // this service uses a folder other than the installation's own .local, so that command reopens the same data.
      installDir: root,
      dataDir: startDataDir,
      projectsRevision: projects.revision,
      managed: allowShutdown,
      instanceId, restartId, canRestart: allowShutdown && !!restart,
      skill: skill || null,
      ready: Boolean(skill),
      serviceReady: true, skillReady: Boolean(skill), cli: cliSummary,
      compatibility: compatibility.snapshot(),
      active: runtime.count + scheduler.waiting() + Number(agents.busy) + Number(cliBusy()),
      visibleActive: runtime.visibleCount(id => showHidden || id === undefined || !projects.isHidden(id)) + scheduler.waiting(id => showHidden || !projects.isHidden(id)) + Number(agents.busy) + Number(cliBusy()),
      hiddenProjectIds: projects.hiddenProjectIds,
      cliBusy: cliBusy(),
      modelBusy: agents.busy,
      agent: agents.selected,
      agentLabel: agents.get().label,
      model: agents.get().models.selectedModel,
      reasoningEffort: agents.get().models.selectedEffort ?? null,
      generationReady: imageSettings.ready(),
      generationModel: imageSettings.summary().model,
      generationKeyLabel: imageSettings.summary().keyLabel,
      generationProvider: imageSettings.view().provider,
    });
    return true;
  }
  if (req.method === "POST" && path === "/sessions/list") {
    gate.assert("agent");
    const body = await readBody(req);
    try { json(200, await readSessions(signal => sessions.list(body, signal))); }
    catch (error) { throw errorStatus(error) ? error : bad("无法读取本机 Codex 会话，请检查 CLI 后重试", 503); }
    return true;
  }
  if (req.method === "POST" && path === "/sessions/index") {
    gate.assert("agent");
    const body = await readBody(req);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => key !== "action") || typeof body.action !== "string" || !["refresh", "clear", "status"].includes(body.action)) throw bad("无效的索引操作");
    try { json(200, await readSessions(() => sessions.index(body.action), body.action === "refresh")); }
    catch (error) { throw errorStatus(error) ? error : bad("无法访问本地会话索引，请重试", 503); }
    return true;
  }
  if (req.method === "POST" && path === "/image-models") {
    validateQuery([]);
    const body = await readBody(req);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => key !== "baseUrl") || typeof body.baseUrl !== "string") throw bad("无效 Magpie 连接参数");
    json(200, await magpieInspector({ baseUrl: body.baseUrl, signal: submission.signal }));
    return true;
  }
  if (path === "/image-settings" && (req.method === "GET" || req.method === "POST")) {
    validateQuery([]);
    json(200, req.method === "GET" ? imageSettings.view() : await imageSettings.save(await readBody(req)));
    return true;
  }
  if (req.method === "POST" && path === "/image-settings/keys") {
    validateQuery([]);
    json(200, await imageSettings.updateKeys(await readBody(req), { signal: submission.signal, unlocked: request.unlocked }));
    return true;
  }
  if (path === "/plugin-instructions" && (req.method === "GET" || req.method === "POST")) {
    validateQuery([]);
    json(200, req.method === "GET" ? pluginInstructions.view() : await pluginInstructions.save(await readBody(req)));
    return true;
  }
  if (req.method === "GET" && path === "/agents") {
    validateQuery(["detect"]);
    const detect = query.get("detect");
    if (detect !== null && detect !== "1") throw bad("无效查询参数");
    json(200, detect ? await agents.detect() : agents.view()); return true;
  }
  if (req.method === "POST" && path === "/agents/select") {
    const body = await readBody(req);
    if (!body || Object.keys(body).some(key => key !== "agent")) throw bad("无效 Agent 设置");
    gate.assert("switchAgent");
    json(200, await agents.select(body.agent)); return true;
  }
  if (req.method === "GET" && path === "/models") {
    validateQuery(["agent"]);
    const { models: store, compatibility: gated } = agents.get(query.get("agent") ?? LEGACY_AGENT);
    gate.assert("agent");
    if (gated) await requireFeature("models");
    try { json(200, await store.list()); } catch (error) { throw Object.assign(error instanceof Error ? error : new Error(errorMessage(error)), { status: errorStatus(error) || 503 }); }
    return true;
  }
  if (path.startsWith("/cli/") && (req.method === "GET" && path === "/cli/status" || req.method === "POST" && ["/cli/check", "/cli/update", "/cli/install"].includes(path))) {
    validateQuery(["agent"]);
    const target = query.get("agent") ?? LEGACY_AGENT;
    const adapter = agents.get(target), manager = adapter.cli;
    if (!manager) throw bad("此 Agent 不提供 CLI 管理。", 409);
    if (req.method === "GET") {
      const status = await manager.status();
      json(200, { ...status, agent: target, ...(adapter.compatibility ? { compatibility: cliBusy() ? compatibility.snapshot() : await compatibility.getCompatibility() } : {}) });
      return true;
    }
    const body = await readBody(req);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length) throw bad("Agent 管理操作不接受命令或路径参数。");
    gate.assert(path === "/cli/check" ? "agent" : "maintain");
    if (path !== "/cli/check") {
      const action = path.endsWith("/install") ? "install" : "update";
      if (!manager[action]) throw bad("此 Agent 请按官方安装说明安装后重新检测。", 409);
      state.cliStarting = true;
      try { json(202, { ...await manager[action](), agent: target }); }
      finally { state.cliStarting = false; }
    } else {
      const status = await manager.check();
      if (!adapter.compatibility) json(200, { ...status, agent: target });
      else {
        const report = cliBusy() ? compatibility.snapshot() : await compatibility.getCompatibility({ force: true });
        if (!cliBusy() && !runtime.reading && !sessions.busy) sessions.resetReader?.();
        json(200, { ...status, agent: target, compatibility: report });
      }
    }
    return true;
  }
  if (req.method === "GET" && path === "/cli/account" || req.method === "POST" && ["/cli/login", "/cli/login/cancel", "/cli/login/code", "/cli/logout"].includes(path)) {
    validateQuery(["agent"]);
    const target = query.get("agent") ?? LEGACY_AGENT;
    const login = agents.get(target).login;
    if (!login) throw bad("此 Agent 不支持在插件内登录。", 409);
    if (req.method === "GET") { json(200, { ...await login.status(), agent: target }); return true; }
    const body = await readBody(req);
    if (path === "/cli/login/cancel") json(200, { ...login.cancel(body), agent: target });
    else if (path === "/cli/login/code") json(200, { ...login.submit(body), agent: target });
    else {
      // Signing in or out changes the account every task of this Agent runs under.
      gate.assert("maintain");
      json(path === "/cli/login" ? 202 : 200, { ...await (path === "/cli/login" ? login.start(body) : login.logout(body)), agent: target });
    }
    return true;
  }
  if (req.method === "POST" && ["/models/refresh", "/models/verify"].includes(path)) {
    validateQuery(["agent"]);
    const store = agents.get(query.get("agent") ?? LEGACY_AGENT).models;
    gate.assert("maintain");
    const body = await readBody(req);
    if (path.endsWith("/verify") && (typeof body.model !== "string" || body.model.length > 200)) throw bad("请选择有效模型");
    try { json(path.endsWith("/verify") ? 202 : 200, path.endsWith("/verify") ? await store.start(body.model, body.reasoningEffort) : await store.refresh()); }
    catch (error) { throw Object.assign(error instanceof Error ? error : new Error(errorMessage(error)), { status: errorStatus(error) || 503 }); }
    return true;
  }
  if (req.method === "GET" && path === "/upgrade") {
    validateQuery(["check"]);
    json(200, await upgrade.status(query.get("check")));
    return true;
  }
  if (req.method === "POST" && path === "/upgrade/settings") {
    validateQuery([]);
    json(200, await upgrade.settings(await readBody(req)));
    return true;
  }
  if (req.method === "POST" && path === "/upgrade") {
    validateQuery([]);
    json(202, await upgrade.start(await readBody(req)));
    return true;
  }
  if (req.method === "POST" && path === "/restart") {
    if (!allowShutdown || !restart) throw bad("此服务不支持插件内重启。请在原终端停止，再在插件目录运行 npm start。", 409);
    gate.assert("restart");
    const nextRestartId = randomUUID();
    let prepared: Awaited<ReturnType<typeof restart>>;
    try { prepared = await restart({ root, dataDir, port: app.port(), instanceId, restartId: nextRestartId, skillPath, channel }); }
    catch (error) { throw bad(errorCode(error) === "EXTENSION_BUILD" ? errorMessage(error) : "重启准备失败，原服务仍在运行。请查看本机服务日志后重试。", 503); }
    state.shuttingDown = true;
    let committed = false;
    const finishRestart = () => {
      if (committed) return;
      committed = true;
      close();
      prepared.commit();
    };
    res.once("finish", finishRestart);
    res.once("close", finishRestart);
    json(202, { previousInstanceId: instanceId, restartId: nextRestartId, extensionRebuilt: prepared.rebuilt });
    if (res.destroyed) finishRestart();
    return true;
  }
  if (req.method === "POST" && path === "/shutdown" && allowShutdown) {
    gate.assert("stop");
    state.shuttingDown = true;
    json(200, { stopped: true });
    close();
    return true;
  }
  return false;
}
