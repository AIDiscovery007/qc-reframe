import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { browser } from "wxt/browser";
import GenerationSizeFields from "./GenerationSizeFields";
import GenerationModelField from "./GenerationModelField";
import { takesSubject } from "../../lib/creation-modes.mjs";
import { createCreationSurface, type CreationSurface } from "../../lib/creation-surface";
import RecoveryAction, { RecoveryContext } from "./RecoveryAction";
import { taskRecovery } from "../../lib/recovery";
import ProjectVisibilityToast from "./ProjectVisibilityToast";
import { ReminderToast, useTaskReminders } from "./TaskReminders";
import { resultDrawerView } from "../../lib/result-drawer";
import { initialServiceStatus } from "../../lib/service-health";
import StartCommand from "./StartCommand";
import { hydrationDependencies } from "../../lib/project-inputs";
import { downloadPromptMarkdown } from "../../lib/prompt-export";
import useProjectLibrary from "./useProjectLibrary";
import { useMotion } from "../../lib/use-motion";
import { pollWhileVisible } from "../../lib/visible-poll";
import { useUpgradeHint } from "../../lib/use-upgrade-hint";
import { serviceUpdateNotice } from "../../lib/service-upgrade";
import { useAgentDetection } from "../../lib/use-agent-detection";
import { LEGACY_AGENT, setupNotice } from "../../lib/agents";
import { normalizeImage } from "../../lib/image";
import NewProject from "../workspace/NewProject";
import SessionPicker from "../workspace/SessionPicker";
import CanvasWorkspace from "../workspace/CanvasWorkspace";
import PromptEditor from "../workspace/PromptEditor";
import RecentProject from "../workspace/RecentProject";
import ResultGallery from "../workspace/ResultGallery";
import SettingsCenter from "./SettingsCenter";
import TaskCenter from "./TaskCenter";
import HiddenProjectsToggle from "./HiddenProjectsToggle";
import { query, readState, request } from "../../lib/client";
import type { ProjectSummary, ReenactVariant } from "../../lib/types";
import { jobActive, shownPartialPrompt } from "../../lib/reverse-action";
import ProjectHistory from "./ProjectHistory";
import QuickWorkspace from "./QuickWorkspace";
import MultiInputPreview from "./MultiInputPreview";
import GenerationPanel from "./GenerationPanel";
import Icon from "./Icon";
import SelectField from "./SelectField";
import { logo } from "../../lib/brand";

/**
 * The composition root shared by the quick panel and the workspace. The creation surface owns the state, the
 * actions and the effect bodies; App subscribes to its store, lays out what it derives and keeps only layout,
 * focus, media-query and portal state of its own.
 */
export default function App({ embedded = false, workspace = false }: { embedded?: boolean; workspace?: boolean }) {
  const { reduced } = useMotion();
  const reminderRoot = useRef<HTMLDivElement>(null);
  const reminders = useTaskReminders(reminderRoot);
  const visibilityFeedback = useRef<HTMLDivElement>(null);
  const created = useRef<CreationSurface | undefined>(undefined);
  created.current ??= createCreationSurface({
    request, query, readState, pollWhileVisible, location, history, window, document, normalizeImage,
    requestAnimationFrame: callback => requestAnimationFrame(callback), readImage: async url => (await fetch(url)).blob(),
    extensionVersion: browser.runtime.getManifest().version, visibilityFeedback,
  }, workspace);
  const surface = created.current, { store, inputs } = surface, { update } = store;
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const facts = store.derived(state);
  const { selection, activeProject, mode, preferences, showHidden, context, job, contextKey, running, loadingProject, promptDraft,
    reading, referenceError, restoring, blocked, generationBlocked, subjectUnavailable, cancelling, targetSize, reverseAction } = facts;
  const { busy, error, view, settings, settingsTarget, newProjectOpen, tasksOpen, targetGeneration, targetPrompt, drawers, lang,
    draftError, hiddenProjectIds, visibilityNotice, visibilityError, service, channel, serviceBusy, activeCount, dataRevision,
    savingPrompt, translatingPrompt, project, continuousJobId, creation } = state;
  const [sessionPicker, setSessionPicker] = useState<string>();
  const [projectSearchTarget, setProjectSearchTarget] = useState<HTMLDivElement | null>(null);
  const [resultPane, setResultPane] = useState<HTMLElement | null>(null);
  const [generationActions, setGenerationActions] = useState<HTMLDivElement | null>(null);
  const [reverseActions, setReverseActions] = useState<HTMLDivElement | null>(null);
  const resultReturn = useRef<HTMLButtonElement>(null);
  const wasDrawerOpen = useRef(false);
  const editor = useRef<HTMLDivElement>(null);
  const [sidebarExpanded, setSidebarExpanded] = useState<boolean>();
  const [smallSidebar, setSmallSidebar] = useState(() => matchMedia("(max-width: 860px)").matches);
  const sidebarCollapsed = smallSidebar || !(sidebarExpanded ?? true);
  const [narrow, setNarrow] = useState(() => matchMedia("(max-width: 650px)").matches);
  const referenceInput = useRef<HTMLInputElement>(null);
  const [canvasSelections, setCanvasSelections] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const historyOpen = view === "history", galleryOpen = view === "gallery";
  const library = useProjectLibrary(preferences.paired, historyOpen, workspace, dataRevision, showHidden, state.libraryReload);
  const visibleProject = (item: ProjectSummary) => showHidden || (!item.hidden && !hiddenProjectIds.includes(item.id));
  const recentProjects = library.recent.items.filter(visibleProject);
  const { connected, connectionText, cliBusy, cliStatus, modelBusy, reverseAgent, selectedModel } = service;
  const upgrade = useUpgradeHint(workspace && connected);
  const codexMissing = reverseAgent === "codex" && !!cliStatus && !cliStatus.installed;
  // Nothing beyond its version is read from an older service, so its notice replaces the setup checks.
  const outdated = connected ? serviceUpdateNotice(browser.runtime.getManifest().version, service.serviceVersion) : undefined;
  const setupIncomplete = connected && !outdated && (!selectedModel || codexMissing);
  const detectedCli = useAgentDetection(setupIncomplete && !settings, reverseAgent);
  const notice = setupNotice(detectedCli ?? (codexMissing ? { agent: "codex", label: "Codex", alternatives: [] } : undefined));
  const banner = outdated ?? (setupIncomplete ? notice : undefined);
  const { magpie, model: generationModel, ready: generationReady, pending: generationSettingsPending,
    error: generationSettingsError, revision: imageSettingsRevision } = channel;
  const magpieHint = magpie ? "Magpie 按所选模型适配尺寸；附图支持取决于所选模型。" : "";
  const modeJobs = context.jobs;
  const selectedSessions = facts.contextFor("session").sessions;
  const multiContext = facts.contextFor("multi-reenact");
  const multiSubjects = multiContext.subjects;
  const multiStale = multiContext.multiStale;
  const displayImage = context.image;
  const displaySelection = selection && { ...selection, image: displayImage };
  const result = job?.result;
  const setLang = (value: "zh" | "en") => update({ lang: value });

  useEffect(() => {
    setCopied(false);
    return () => clearTimeout(copyTimer.current);
  }, [job?.id, lang, promptDraft]);
  useEffect(() => surface.start(), []);
  useEffect(() => surface.ensureProject(), [preferences.paired, selection?.id, !!selection?.image, selection?.projectId]);
  useEffect(() => surface.pollHealth(selection?.projectId), [preferences.paired, selection?.projectId, state.refreshNonce, showHidden]);
  useEffect(() => surface.restoreReference(), [job?.id, referenceError]);
  useEffect(() => surface.hydrateInput(), hydrationDependencies(state, facts));
  const projectView = surface.projectView(state);
  useEffect(() => surface.saveProjectView(), [state.viewsReady, state.draftReady, selection?.projectId, activeProject?.id, projectView]);
  useEffect(() => surface.saveQuickDraft(), [workspace, state.draftReady, creation.multiSubjectDrafts, creation.subjectDrafts, creation.instructions,
    state.promptDrafts, lang, creation.versions, job?.id, activeProject?.id, selection?.id, selection?.projectId, mode]);

  const showHistory = () => update(current => ({ view: current.view === "history" ? "editor" : "history", error: "" }));
  const openProject = (item: ProjectSummary) => surface.openProject(item.id);
  const toggleHiddenProjects = () => void surface.toggleHiddenProjects();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(
        lang === "zh" ? (promptDraft || result)!.promptZh : (promptDraft || result)!.promptEn,
      );
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      update({ error: "复制失败，请选中提示词手动复制" });
    }
  };

  const reverseStatus = reading ? selection?.stage || "正在读取图片…" : running ? `${job?.autoGeneration?.status === "pending" ? job.result ? "正在准备生图…" : "正在逆向，完成后自动生图…" : job?.stage || "正在逆向提示词…"} · 完成后会提醒你`
    : restoring ? "正在恢复原图…" : loadingProject ? "正在读取模板项目…" : cliBusy ? "Agent CLI 正在安装或更新…"
    : modelBusy ? "正在验证模型…" : busy ? "正在提交…" : undefined;
  const { instructionStale, genericPrompt, needsPrompt, subjectError, genericHint, reverseHint, reverseDisabled, chainDisabled } = reverseAction;

  const versionSelector = modeJobs.length > 0 && <SelectField className="version-select" label="" aria-label="提示词版本" value={job?.id || "new"} disabled={busy}
              onChange={e => surface.selectVersion(e.target.value)}>
              <option value="new">当前输入</option>
              {modeJobs.map((item, i, items) => <option key={item.id} value={item.id}>{`版本 ${items.length - i}${i === 0 ? " · 最新" : ""}`}</option>)}
            </SelectField>;
  const multiPreview = mode === "multi-reenact" ? <MultiInputPreview image={displayImage} subjects={multiSubjects} referenceIndex={multiContext.referenceIndex} /> : undefined;
  const drawer = resultDrawerView(drawers, contextKey, job?.generations);
  const drawerOpen = workspace && !historyOpen && !galleryOpen && drawer.open;
  const openResults = () => store.drawer({ type: "toggle", key: contextKey, open: true, seen: drawer.completed });
  const closeResults = () => {
    store.drawer({ type: "toggle", key: contextKey, open: false, seen: drawer.completed });
    requestAnimationFrame(() => resultReturn.current?.focus({ preventScroll: true }));
  };
  useEffect(() => {
    const media = matchMedia("(max-width: 650px)");
    const sidebarMedia = matchMedia("(max-width: 860px)");
    const update = () => { setNarrow(media.matches); setSmallSidebar(sidebarMedia.matches); };
    media.addEventListener("change", update);
    sidebarMedia.addEventListener("change", update);
    return () => { media.removeEventListener("change", update); sidebarMedia.removeEventListener("change", update); };
  }, []);
  useEffect(() => {
    const closed = wasDrawerOpen.current && !drawerOpen;
    wasDrawerOpen.current = drawerOpen;
    if (!workspace || !closed || !(resultPane?.contains(document.activeElement) || document.activeElement === document.body)) return;
    (resultReturn.current || generationActions?.querySelector<HTMLButtonElement>(".generate-button"))?.focus({ preventScroll: true });
  }, [workspace, drawerOpen, resultPane, generationActions]);
  useEffect(() => {
    if (!workspace || !narrow || !drawerOpen) return;
    if (editor.current?.contains(document.activeElement) || document.activeElement === document.body) resultReturn.current?.focus({ preventScroll: true });
  }, [workspace, narrow, drawerOpen, resultPane]);
  const generationModelBusy = serviceBusy || busy || Object.values(drawers).some(item => item.pending)
    || !!project?.jobs.some(jobActive);
  const generationModelControl = workspace && magpie ? <GenerationModelField model={generationModel} settingsRevision={imageSettingsRevision} disabled={!connected || generationSettingsPending || generationModelBusy} onSave={surface.saveImageSettings} /> : undefined;
  const generationPanel = job?.result ? <GenerationPanel modelControl={generationModelControl} generationModel={generationModel} pixelSize={magpie} key={`${job.id}:${magpie}`} onTargetSelected={() => update({ targetGeneration: undefined })} targetGeneration={targetGeneration?.jobId === job.id ? targetGeneration.id : undefined} job={job} lang={lang} workspace={workspace} onAspectRatioChange={size => update({ chainSize: { key: contextKey, pixelSize: false, size } })} onImageSizeChange={size => update({ chainSize: { key: contextKey, pixelSize: true, size } })}
                  drawerOpen={drawerOpen} requestError={drawer.error} requestPending={drawer.pending}
                  onRequestState={(pending, error) => store.drawer({ type: pending ? "request" : "settled", key: contextKey, error })} versionNumber={modeJobs.length - modeJobs.findIndex(item => item.id === job.id)} actionsTarget={generationActions} disabledReason={workspace ? promptDraft ? "编辑未保存，请保存或取消提示词修改。" : needsPrompt ? reverseHint || genericHint || "输入已修改，请更新提示词。" : "" : ""} disabled={generationBlocked || subjectUnavailable || !!promptDraft || (workspace && needsPrompt) || (job.mode === "multi-reenact" && multiStale)}
                  subjectImage={takesSubject(job.mode) ? facts.contextFor(job.mode).subjectImage : undefined}
                  inputPreview={multiPreview}
                  subjects={job.mode === "multi-reenact" ? multiSubjects : undefined}
                  onUpdate={surface.applyGeneration} /> : null;
  // What both editors take alike; each adds its own layout, status and image-order props.
  const shownKey = context.key;
  const controls = {
    contextKey, mode, referenceIndex: context.referenceIndex, subjectImage: context.subjectImage, instruction: context.instruction,
    disabled: blocked || !!promptDraft, modeDisabled: facts.modeDisabled, reverseDisabled, cancelling, chainDisabled, variant: context.variant,
    continuous: !!job?.autoGeneration || job?.id === continuousJobId, submitting: busy && store.starting.current, versions: versionSelector,
    revealPrompt: targetPrompt?.jobId === job?.id ? targetPrompt?.request : undefined,
    onMode: surface.saveMode, onInstruction: surface.changeInstruction,
    onSubject: (image: string, onSaved?: () => void) => inputs.save(mode, { subjectImage: image, onSaved }),
    onVariant: (variant: ReenactVariant, onSaved?: () => void) => inputs.save("reenact", { variant, onSaved }),
    onAvailability: (available: boolean) => surface.setSubjectAvailable(shownKey, available),
    onReferenceRotate: inputs.rotateReference, onSwap: (id?: string) => void inputs.swapImages(id),
    onReverse: () => surface.reverse(), onGenerate: () => surface.reverse(true), onCancel: surface.cancel,
  };

  return (
    <RecoveryContext.Provider value={surface.openRecovery}>
    <div ref={reminderRoot} className={`${workspace ? "app workspace-app" : "app"}${mode === "multi-reenact" ? " multi-mode" : ""}`} data-motion={reduced ? "reduce" : "full"} data-motion-input="keyboard" data-sidebar-collapsed={sidebarCollapsed}
      onPointerDownCapture={event => { event.currentTarget.dataset.motionInput = "pointer"; }}
      onKeyDownCapture={event => { event.currentTarget.dataset.motionInput = "keyboard"; }}
      onClickCapture={event => { if (!event.detail) event.currentTarget.dataset.motionInput = "keyboard"; }}
      onKeyDown={event => {
        if (event.key === "Escape" && drawerOpen && !event.defaultPrevented && !(event.target as Element).closest('dialog, .canvas-workspace[data-prompt-open="true"]')) { event.stopPropagation(); closeResults(); }
      }}>
      {reminders.toast.length > 0 && <ReminderToast container={reminderRoot.current?.querySelector("dialog[open]") || reminderRoot.current} notices={reminders.toast} onClose={reminders.dismiss} onOpen={surface.openNotice} />}
      {!workspace && reminders.unread.length > 0 && <button className="text-button" onClick={() => surface.openNotice(reminders.unread.length === 1 ? reminders.unread[0] : undefined)}><span className="reminder-dot" data-failed={reminders.unread.some(item => item.status === "failed")} />{reminders.unread.length} 项结果未查看</button>}
      {workspace && <aside id="workspace-sidebar" className="sidebar" aria-label="工作台导航">
        <div className="logo-row"><img src={logo} alt="QC-Reframe" /><div><strong>QC-Reframe</strong></div><button className="quiet-button sidebar-toggle" aria-label={sidebarCollapsed ? "展开项目栏" : "收起项目栏"} title={sidebarCollapsed ? "展开项目栏" : "收起项目栏"} aria-expanded={!sidebarCollapsed} aria-controls="workspace-sidebar" onClick={() => setSidebarExpanded(sidebarCollapsed)}><Icon name="sidebar" /></button></div>
        <button className="new-project" aria-label="新建项目" disabled={busy || !connected} onClick={() => update({ error: "", newProjectOpen: true })}><Icon name="plus" /><span>新建项目</span></button>
        <input ref={referenceInput} hidden type="file" accept="image/png,image/jpeg,image/webp" aria-label="上传参考图新建项目" onChange={(e) => { void inputs.uploadReference(e.target.files?.[0]); e.target.value = ""; }} />
        <button className={`nav-action ${galleryOpen ? "active" : ""}`} aria-label="作品画廊" onClick={() => update({ view: "gallery", error: "" })}><Icon name="image" /><span>作品画廊</span></button>
        <button className={`nav-action ${historyOpen ? "active" : ""}`} aria-label="全部项目" disabled={busy || !connected} onClick={showHistory}><Icon name="grid" /><span>全部项目</span><span className="count">{library.recent.total}</span></button>
        <button className="nav-action" aria-label="任务中心" disabled={!connected} onClick={() => update({ tasksOpen: true })}><Icon name="clock" /><span>任务中心</span>{reminders.unread.length > 0 && <span className="reminder-dot" data-failed={reminders.unread.some(item => item.status === "failed")} role="img" aria-label={`${reminders.unread.length} 项结果未查看`} />}{activeCount > 0 && <span className="count">{activeCount}</span>}</button>
        <div className="sidebar-label">最近项目</div>
        <div className="project-nav">{recentProjects.map(item => <RecentProject key={item.id} project={item} currentMode={mode} active={!historyOpen && !galleryOpen && activeProject?.id === item.id} disabled={busy} onOpen={() => openProject(item)} />)}</div>
        <div className="sidebar-bottom"><button className="nav-action" aria-label="设置中心" onClick={() => update({ settings: true })}><Icon name="settings" /><span>设置中心</span></button><div className="connection-state"><i className={`online-dot ${connected ? "" : "offline"}`} />{connected ? "本机服务已连接" : "本机未连接"}{connected && upgrade.hint ? <button className="text-button" onClick={() => surface.openRecovery({ section: "connection" })}>{upgrade.hint === "reload" ? "需重新加载" : "新版本"}</button>
          : connected && cliStatus?.updateAvailable && <button className="text-button" onClick={() => surface.openRecovery({ section: "cli", agent: LEGACY_AGENT })}>{cliStatus.comparisonReference ? "版本参考" : "可更新"}</button>}</div></div>
      </aside>}
      <div className={workspace ? "workspace-main" : "compact-main"}>
      {workspace && !galleryOpen && <header className="workspace-head"><div><h1>{historyOpen ? "全部项目" : activeProject?.title || "新项目"}</h1></div><div className="head-actions">
        {historyOpen && <div ref={setProjectSearchTarget} />}
        {!historyOpen && drawer.content && <button ref={narrow ? undefined : resultReturn} className="outline-button result-return" aria-controls="workspace-results" aria-expanded={drawerOpen} aria-label={drawerOpen ? "收起生成结果" : drawer.label} onClick={drawerOpen ? closeResults : openResults}><Icon name="image" />{drawerOpen ? "收起结果" : drawer.label}</button>}
        {historyOpen ? <HiddenProjectsToggle shown={showHidden} disabled={busy || !connected} onToggle={toggleHiddenProjects} /> : activeProject && <button type="button" className="text-button project-visibility-action" disabled={busy || !connected}
          onClick={() => void surface.setProjectsHidden([activeProject.id], !activeProject.hidden).catch(error => update({ visibilityError: error.message }))}>{activeProject.hidden ? "恢复项目" : "隐藏项目"}</button>}
      </div></header>}
      {workspace && !historyOpen && !galleryOpen && drawer.content && <div className="workspace-canvas-tabs" role="group" aria-label="画布视图">
        <button ref={narrow && !drawerOpen ? resultReturn : undefined} aria-pressed={!drawerOpen} onClick={closeResults}>输入画布</button>
        <button ref={narrow && drawerOpen ? resultReturn : undefined} aria-pressed={drawerOpen} onClick={openResults}>生成结果</button>
      </div>}
      {!workspace && !embedded && <header>
        <div className="brand">
          <img className="brand-mark" src={logo} alt="" />
          <strong>QC-Reframe</strong>
        </div>
      </header>}
      {!workspace && <div className="connection">
        <span className={`dot ${connected ? "online" : ""}`} />
        <span title={connectionText}>
          {connected ? "本机服务已连接" : "本机未连接"}
        </span>
        {activeCount > 0 && <button className="text-button" onClick={() => surface.openNotice()}>{activeCount} 个任务</button>}
        <button className="text-button workspace-entry" disabled={busy || subjectUnavailable} onClick={() => void surface.openWorkspace()} title="在工作台继续"><Icon name="expand" />工作台</button>
        <button
          className="icon-button"
          title="设置"
          aria-label="设置"
          aria-expanded={settings}
          onClick={() => update({ settings: !settings, error: "" })}
        >
          <Icon name="settings" />
        </button>
      </div>}

      {!workspace && settings && (
        <section className="settings card">
          <button className="text-button" onClick={() => void surface.openWorkspace("settings")}>在工作台管理模型与设置<Icon name="arrow" /></button>
        </section>
      )}
      {error && (
        <div className="error" role="alert">
          {error} <RecoveryAction error={error} />
        </div>
      )}
      {!settings && (!connected || connectionText === "未找到图片逆向技能") && (
        <div className="error" role="alert">{connectionText} <RecoveryAction error={connectionText} /></div>
      )}
      {!settings && !embedded && !connected && connectionText !== initialServiceStatus.connectionText && <StartCommand />}
      {banner && !settings && <div className="model-notice">
        <span>{banner.text}</span>
        <button className="text-button" onClick={() => surface.openRecovery(banner.target)}>{banner.action}</button>
      </div>}

      {(visibilityNotice || (!tasksOpen && visibilityError)) && <ProjectVisibilityToast notice={visibilityNotice} error={tasksOpen ? "" : visibilityError} busy={busy} containerRef={visibilityFeedback}
        onDismiss={() => update({ visibilityNotice: undefined, visibilityError: "" })}
        onUndo={() => { if (visibilityNotice) void surface.setProjectsHidden(visibilityNotice.ids, !visibilityNotice.hidden, true).catch(error => update({ visibilityError: error.message })); }} />}
      {workspace && sessionPicker === contextKey && mode === "session" && <SessionPicker value={selectedSessions} onClose={() => setSessionPicker(undefined)} onConfirm={inputs.chooseSessions} />}
      {workspace && newProjectOpen && <NewProject busy={busy} error={error} onClose={() => update({ newProjectOpen: false })} onUpload={() => referenceInput.current?.click()} />}
      {workspace && settings && <SettingsCenter target={settingsTarget} onTargetChange={target => update({ settingsTarget: target })} connected={connected} serviceVersion={service.serviceVersion} serviceBusy={serviceBusy} cliBusy={cliBusy} onClose={() => update({ settings: false })} onConnected={() => update(current => ({ preferences: { ...current.preferences, paired: true } }))} onUpgradeStatus={upgrade.update} onSaveImageSettings={surface.saveImageSettings} imageSettingsRevision={imageSettingsRevision} />}
      {tasksOpen && <TaskCenter workspace={workspace} visibilityError={visibilityError} unread={reminders.unread} onNoticeOpen={surface.openNotice} showHidden={showHidden} hiddenProjectIds={hiddenProjectIds} busy={busy} onToggleHidden={toggleHiddenProjects} onClose={() => update({ tasksOpen: false })} onUpdate={surface.updateJob}
        onOpen={surface.openTask} />}
      {workspace && galleryOpen ? <ResultGallery connected={connected} revision={dataRevision} showHidden={showHidden} hiddenProjectIds={hiddenProjectIds}
        visibilityToggle={<HiddenProjectsToggle shown={showHidden} disabled={busy || !connected} onToggle={toggleHiddenProjects} />}
        onOpen={surface.openWork} /> : <div className={workspace ? "workspace-body" : undefined} data-results-open={drawerOpen} data-history={historyOpen}>
      <div ref={editor} className={workspace ? "workspace-editor" : undefined} inert={workspace && narrow && drawerOpen}>
      {!workspace && draftError && <p className="error" role="alert">{draftError}</p>}
      {generationSettingsError && <p className="error" role="alert">{generationSettingsError}</p>}
      {magpieHint && !galleryOpen && <p className="hint" role="status">{magpieHint}</p>}
      <main className={workspace && !historyOpen && !galleryOpen && selection ? "canvas-main" : undefined}>
        {historyOpen ? (
          <ProjectHistory generationModel={generationModel} hiddenProjectIds={hiddenProjectIds} pixelSize={magpie} batchDisabled={!connected || !selectedModel || generationSettingsPending || !generationReady || modelBusy || cliBusy} onTasks={() => update({ tasksOpen: true })} searchTarget={projectSearchTarget} workspace={workspace} projects={library.data.items.filter(visibleProject)} page={library.page} total={library.data.total} pageSize={library.data.pageSize} search={library.search} status={library.status} onStatus={library.setStatus} loading={library.loading} loadError={library.error} onPage={library.setPage} onSearch={library.setSearch} onRetry={library.refresh} busy={busy} onOpen={openProject} onDelete={surface.deleteProjects} showHidden={showHidden} onSetHidden={surface.setProjectsHidden} onToggleHidden={toggleHiddenProjects} />
        ) : workspace && selection ? <CanvasWorkspace {...controls} onPromptRevealed={() => update({ targetPrompt: undefined })}
          sessionTitle={selectedSessions.length === 1 ? selectedSessions[0]!.title : selectedSessions.length ? `已选 ${selectedSessions.length} 个会话` : undefined} onSessions={() => setSessionPicker(contextKey)}
          image={displayImage} subjects={multiSubjects} onImageOrder={(referenceIndex, subjects, onSaved) => inputs.save(mode, { referenceIndex, subjects, onSaved })}
          selected={canvasSelections[shownKey] || "reference"} onSelect={id => setCanvasSelections(items => ({ ...items, [shownKey]: id }))}
          running={!!running}
          status={reverseStatus || (promptDraft ? "编辑未保存" : reverseHint || genericHint || (mode === "session" && job?.sessionContext?.attachmentCount ? `会话含 ${job.sessionContext.attachmentCount} 个附件，未读取附件内容` : "") || (job?.status === "cancelled" ? "已取消" : ""))}
          error={referenceError || subjectError || selection.error || job?.error || job?.autoGeneration?.error} errorTaskId={!referenceError && !subjectError && !selection.error && job?.status === "failed" ? job.id : undefined}
          errorSource={!referenceError && !subjectError && !selection.error && job?.error ? taskRecovery(job) : undefined} stale={instructionStale || (mode === "multi-reenact" && multiStale) || genericPrompt}
          hasPrompt={!!result} promptEditing={!!promptDraft} reduced={reduced} partialPrompt={shownPartialPrompt(job)} actionsTarget={reverseActions}
          onSubjects={inputs.changeSubjects}
          onReference={(image, onSaved) => inputs.save(mode, { image, onSaved })}
          onRetryReference={referenceError && job ? () => surface.retryReference(job.id) : undefined}
          prompt={result && job && <PromptEditor taskId={job.id} sheet result={result} draft={promptDraft} lang={lang} copied={copied} saving={!!savingPrompt} translating={translatingPrompt === job.id} onTranslate={() => void surface.translatePrompt()} disabled={!connected} versionSelector={null} onExport={() => downloadPromptMarkdown(job)}
            onLanguage={setLang} onCopy={copy} onEdit={() => surface.editPrompt(job)}
            onDraft={draft => surface.draftPrompt(job.id, draft)} onSave={surface.savePrompt} onCancel={() => surface.discardPrompt(job.id)} />}
        /> : !workspace ? <QuickWorkspace {...controls} pixelSize={magpie} targetGeneration={targetGeneration?.jobId === job?.id ? targetGeneration?.id : undefined} selection={displaySelection} title={activeProject?.title}
          onImageOrder={(referenceIndex, onSaved) => inputs.save(mode, { referenceIndex, onSaved })} job={job}
          status={reverseStatus || reverseHint} stale={instructionStale || (mode === "multi-reenact" && multiStale)} copied={copied} lang={lang}
          onReference={file => void inputs.replaceReference(file)}
          onCopy={copy} onLanguage={setLang} onWorkspace={() => void surface.openWorkspace()} onUpdate={surface.updateJob} onGenerationViewUpdate={surface.revealer()}
          translating={!!job && translatingPrompt === job.id} onTranslate={connected ? () => void surface.translatePrompt() : undefined}
          generationHint={promptDraft ? "未保存的提示词请在工作台继续编辑" : instructionStale ? "输入已修改，请重新生成提示词" : reverseStatus || (!connected ? "请先连接服务" : !generationReady ? "请在工作台配置生图渠道" : "")}
          generationDisabled={generationBlocked || !!promptDraft || needsPrompt || subjectUnavailable}
        /> : <section className="empty"><span className="empty-mark"><Icon name="image" /></span><h1>选择一张参考图</h1></section>}

      </main>
      {workspace && !historyOpen && !galleryOpen && resultPane && generationPanel && createPortal(generationPanel, resultPane)}
      </div>
      {workspace && !historyOpen && !galleryOpen && <div className="result-drawer-slot"><aside id="workspace-results" className="workspace-results" ref={setResultPane} aria-label="生成结果抽屉" aria-hidden={!drawerOpen} inert={!drawerOpen} /></div>}
      </div>}
      {workspace && !historyOpen && !galleryOpen && selection && <div className="canvas-primary-actions" role="group" aria-label="生成操作">
        <div className="canvas-reverse-actions" ref={setReverseActions} />
        <div className="canvas-generation-actions" ref={setGenerationActions} role="group" aria-label="图片生成操作">
          {!result && <><GenerationSizeFields modelControl={generationModelControl} generationModel={generationModel} key={`${contextKey}:${magpie}`} pixelSize={magpie} workspace value={targetSize} onChange={size => update({ chainSize: { key: contextKey, pixelSize: magpie, size } })} disabled={blocked || !!running} /><button className="primary generate-button" disabled><Icon name="image" />生成图片</button></>}
        </div>
      </div>}
      </div>
    </div>
    </RecoveryContext.Provider>
  );
}
