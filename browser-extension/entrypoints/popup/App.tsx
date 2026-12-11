import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { browser } from "wxt/browser";
import GenerationSizeFields from "./GenerationSizeFields";
import GenerationModelField from "./GenerationModelField";
import { MODE_LABELS, takesSubject } from "../../lib/creation-modes.ts";
import SpriteBoard from "../workspace/SpriteNodes";
import { spriteSummary } from "../../lib/sprite.ts";
import { createCreationSurface, type CreationSurface } from "../../lib/creation-surface";
import RecoveryAction, { RecoveryContext } from "./RecoveryAction";
import { taskRecovery } from "../../lib/recovery";
import ProjectVisibilityToast from "./ProjectVisibilityToast";
import { ReminderToast, useTaskReminders } from "./TaskReminders";
import { primaryPlacement } from "../../lib/editor-board";
import { sizeLabel } from "../../lib/generation-size";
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
import EditorBoard, { type BoardSlots } from "../workspace/EditorBoard";
import PromptEditor from "../workspace/PromptEditor";
import RecentProject from "../workspace/RecentProject";
import ResultGallery from "../workspace/ResultGallery";
import BoardsView from "../workspace/BoardsView";
import AddToBoard from "../workspace/AddToBoard";
import SettingsCenter from "./SettingsCenter";
import TaskCenter from "./TaskCenter";
import HiddenProjectsToggle from "./HiddenProjectsToggle";
import { query, readState, request } from "../../lib/client";
import type { ProjectSummary, ReenactVariant } from "../../lib/types";
import { jobActive } from "../../lib/reverse-action";
import { runtimeSummary } from "../../lib/runtime-switch";
import RuntimeSwitch from "./RuntimeSwitch";
import ChannelSwitch from "./ChannelSwitch";
import ProjectHistory from "./ProjectHistory";
import GenerationPanel from "./GenerationPanel";
import Icon from "./Icon";
import SelectField from "./SelectField";
import { logo } from "../../lib/brand";
import { Button } from "./ui/button";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "./ui/empty";

/**
 * The workspace's composition root. The creation surface owns the state, the actions and the effect bodies;
 * App subscribes to its store, lays out what it derives and keeps only layout, focus, media-query and portal
 * state of its own.
 */
export default function App() {
  const { reduced } = useMotion();
  const reminderRoot = useRef<HTMLDivElement>(null);
  // The reminder hook polls through the ref; the toast portal reads the mounted element during render.
  const [appRoot, setAppRoot] = useState<HTMLDivElement | null>(null);
  const attachAppRoot = useCallback((node: HTMLDivElement | null) => { reminderRoot.current = node; setAppRoot(node); }, []);
  const reminders = useTaskReminders(reminderRoot);
  // One surface per mount; it focuses the visibility feedback element through the holder it is created with.
  const [{ surface, visibilityFeedback }] = useState<{ surface: CreationSurface; visibilityFeedback: { current: HTMLDivElement | null } }>(() => {
    const visibilityFeedback = { current: null };
    return { visibilityFeedback, surface: createCreationSurface({
      request, query, readState, pollWhileVisible, location, history, window, document, normalizeImage,
      requestAnimationFrame: callback => requestAnimationFrame(callback), readImage: async url => (await fetch(url)).blob(),
      extensionVersion: browser.runtime.getManifest().version, visibilityFeedback,
    }) };
  });
  const { store, inputs } = surface, { update } = store;
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const facts = store.derived(state);
  const { selection, activeProject, mode, preferences, showHidden, context, job, contextKey, running, loadingProject, promptDraft,
    reading, referenceError, restoring, blocked, generationBlocked, subjectUnavailable, cancelling, targetSize, reverseAction } = facts;
  const { busy, opening, error, view, settings, settingsTarget, newProjectOpen, tasksOpen, targetGeneration, targetPrompt, drawers, lang,
    hiddenProjectIds, visibilityNotice, visibilityError, service, channel, serviceBusy, activeCount, dataRevision,
    savingPrompt, project, continuousJobId, restored } = state;
  const [sessionPicker, setSessionPicker] = useState<string>();
  const [projectSearchTarget, setProjectSearchTarget] = useState<HTMLDivElement | null>(null);
  const [slots, setSlots] = useState<BoardSlots>({});
  const [sidebarExpanded, setSidebarExpanded] = useState<boolean>();
  const [smallSidebar, setSmallSidebar] = useState(() => matchMedia("(max-width: 860px)").matches);
  const sidebarCollapsed = smallSidebar || !(sidebarExpanded ?? true);
  const referenceInput = useRef<HTMLInputElement>(null);
  const [canvasSelections, setCanvasSelections] = useState<Record<string, string>>({});
  // A copy confirmation belongs to the prompt it copied: another version, language or draft shows none.
  const [copiedPrompt, setCopiedPrompt] = useState<{ jobId?: string; lang: string; promptDraft: typeof promptDraft }>();
  const [boardProject, setBoardProject] = useState<string>();
  const historyOpen = view === "history", galleryOpen = view === "gallery", boardsOpen = view === "boards";
  // The gallery and mood boards are pages of their own: no editor board behind them.
  const pageOpen = galleryOpen || boardsOpen;
  // Until a refresh has restored the project, the editor stays blank instead of passing through empty and loading layouts.
  const editorRestoring = !historyOpen && !pageOpen && !restored;
  const library = useProjectLibrary(preferences.paired, historyOpen, dataRevision, showHidden, state.libraryReload);
  const visibleProject = (item: ProjectSummary) => showHidden || (!item.hidden && !hiddenProjectIds.includes(item.id));
  const recentProjects = library.recent.items.filter(visibleProject);
  const { connected, connectionText, cliBusy, cliStatus, modelBusy, reverseAgent, selectedModel } = service;
  const upgrade = useUpgradeHint(connected);
  const runtime = runtimeSummary(service, channel);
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
  const result = job?.result;
  const setLang = (value: "zh" | "en") => update({ lang: value });

  const copied = !!copiedPrompt && copiedPrompt.jobId === job?.id && copiedPrompt.lang === lang && copiedPrompt.promptDraft === promptDraft;
  useEffect(() => {
    if (!copiedPrompt) return;
    const timer = setTimeout(() => setCopiedPrompt(undefined), 1800);
    return () => clearTimeout(timer);
  }, [copiedPrompt]);
  const selectionHasImage = !!selection?.image;
  const [hydrationProject, hydrationRevision, hydrationViewsReady, hydrationSelection, hydrationReload] = hydrationDependencies(state, facts);
  useEffect(() => surface.start(), [surface]);
  useEffect(() => surface.ensureProject(), [surface, preferences.paired, selection?.id, selectionHasImage, selection?.projectId]);
  useEffect(() => surface.pollHealth(selection?.projectId), [surface, preferences.paired, selection?.projectId, state.refreshNonce, showHidden]);
  useEffect(() => surface.restoreReference(), [surface, job?.id, referenceError]);
  useEffect(() => surface.hydrateInput(), [surface, hydrationProject, hydrationRevision, hydrationViewsReady, hydrationSelection, hydrationReload]);
  const projectView = surface.projectView(state);
  useEffect(() => surface.saveProjectView(), [surface, state.viewsReady, state.draftReady, selection?.projectId, activeProject?.id, projectView]);

  const showHistory = () => update(current => ({ view: current.view === "history" ? "editor" : "history", error: "" }));
  const openProject = (item: ProjectSummary) => surface.openProject(item.id);
  const toggleHiddenProjects = () => void surface.toggleHiddenProjects();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(
        lang === "zh" ? (promptDraft || result)!.promptZh : (promptDraft || result)!.promptEn,
      );
      setCopiedPrompt({ jobId: job?.id, lang, promptDraft });
    } catch {
      update({ error: "复制失败，请手动复制" });
    }
  };

  const reverseStatus = reading ? selection?.stage || "正在读取图片…" : running ? `${job?.autoGeneration?.status === "pending" ? job.result ? "正在准备生图…" : "正在逆向，完成后自动生图…" : job?.stage || "正在逆向提示词…"} · 完成后会提醒你`
    : restoring ? "正在恢复原图…" : loadingProject ? "正在读取模板项目…" : cliBusy ? "Agent CLI 正在安装、更新或登录…"
    : modelBusy ? "正在验证模型…" : busy && !opening ? "正在提交…" : undefined;
  const { instructionStale, genericPrompt, needsPrompt, subjectError, genericHint, reverseHint, reverseDisabled, chainDisabled } = reverseAction;

  const versionSelector = modeJobs.length > 0 && <SelectField className="version-select" label="" aria-label="提示词版本" value={job?.id || "new"} disabled={busy}
              onChange={e => surface.selectVersion(e.target.value)}>
              <option value="new">当前输入</option>
              {modeJobs.map((item, i, items) => <option key={item.id} value={item.id}>{`版本 ${items.length - i}${i === 0 ? " · 最新" : ""}`}</option>)}
            </SelectField>;
  const generationRequest = drawers[contextKey];
  useEffect(() => {
    const sidebarMedia = matchMedia("(max-width: 860px)");
    const update = () => setSmallSidebar(sidebarMedia.matches);
    sidebarMedia.addEventListener("change", update);
    return () => sidebarMedia.removeEventListener("change", update);
  }, []);
  const generationModelBusy = serviceBusy || busy || Object.values(drawers).some(item => item.pending)
    || !!project?.jobs.some(jobActive);
  const generationModelControl = magpie ? <GenerationModelField model={generationModel} settingsRevision={imageSettingsRevision} disabled={!connected || generationSettingsPending || generationModelBusy} onSave={surface.saveImageSettings} /> : undefined;
  const runtimeControl = runtime && <RuntimeSwitch label={runtime.reverse} agent={reverseAgent} disabled={!connected || serviceBusy || modelBusy || cliBusy || busy}
    onSwitch={surface.switchRuntime} onSettings={() => surface.openRecovery({ section: "models" })} />;
  const channelControl = runtime && <ChannelSwitch label={runtime.generation} provider={channel.provider} disabled={!connected || generationSettingsPending || generationModelBusy}
    onSave={surface.saveImageSettings} onSettings={() => surface.openRecovery({ section: "generation" })} />;
  const continuous = !!job?.autoGeneration || job?.id === continuousJobId;
  const placement = primaryPlacement({ hasPrompt: !!result, running: !!running, continuous });
  // 互动精灵 generates by plan (定稿帧, then each frame), not from a prompt at a chosen size: its own nodes take the panel's place.
  const sprite = mode === "sprite";
  const generationPanel = sprite ? <SpriteBoard job={job?.mode === "sprite" && job.result?.sprite ? job : undefined} back={job?.mode === "sprite" && job.sprite?.back === true} lang={lang} disabled={blocked || !connected} onJob={surface.applyGeneration} />
    : job?.result ? <GenerationPanel modelControl={generationModelControl} generationModel={generationModel} pixelSize={magpie} key={`${job.id}:${magpie}`} onTargetSelected={() => update({ targetGeneration: undefined })} targetGeneration={targetGeneration?.jobId === job.id ? targetGeneration.id : undefined} job={job} lang={lang} modeLabel={MODE_LABELS[job.mode]} onAspectRatioChange={size => update({ chainSize: { key: contextKey, pixelSize: false, size } })} onImageSizeChange={size => update({ chainSize: { key: contextKey, pixelSize: true, size } })}
                  requestError={generationRequest?.error} requestPending={generationRequest?.pending}
                  onRequestState={(pending, error) => store.drawer({ type: pending ? "request" : "settled", key: contextKey, error })} slots={slots} actionShown={placement.generate === "main"} disabledReason={promptDraft ? "编辑未保存，请保存或取消提示词修改。" : needsPrompt ? reverseHint || genericHint || "输入已修改，请更新提示词。" : ""} disabled={generationBlocked || subjectUnavailable || !!promptDraft || needsPrompt || (job.mode === "multi-reenact" && multiStale)}
                  subjectImage={takesSubject(job.mode) ? facts.contextFor(job.mode).subjectImage : undefined}
                  reference={state.references[job.id]?.image} referenceError={referenceError}
                  subjects={job.mode === "multi-reenact" ? multiSubjects : undefined}
                  onUpdate={surface.applyGeneration} /> : null;
  const shownKey = context.key;
  const controls = {
    contextKey, mode, referenceIndex: context.referenceIndex, subjectImage: context.subjectImage, instruction: context.instruction,
    disabled: blocked || !!promptDraft, modeDisabled: facts.modeDisabled, reverseDisabled, cancelling, chainDisabled, variant: context.variant,
    continuous, submitting: busy && store.starting.current, versions: versionSelector,
    revealPrompt: targetPrompt?.jobId === job?.id ? targetPrompt?.request : undefined,
    onMode: surface.saveMode, onInstruction: surface.changeInstruction, sprite: context.sprite, onSprite: inputs.changeSprite,
    onSubject: (image: string, onSaved?: () => void) => inputs.save(mode, { subjectImage: image, onSaved }),
    onVariant: (variant: ReenactVariant, onSaved?: () => void) => inputs.save("reenact", { variant, onSaved }),
    onAvailability: (available: boolean) => surface.setSubjectAvailable(shownKey, available),
    onReferenceRotate: inputs.rotateReference, onSwap: (id?: string) => void inputs.swapImages(id),
    onReverse: () => surface.reverse(), onGenerate: () => surface.reverse(true), onCancel: surface.cancel,
  };

  return (
    <RecoveryContext.Provider value={surface.openRecovery}>
    <div ref={attachAppRoot} className={`app workspace-app${mode === "multi-reenact" ? " multi-mode" : ""}`} data-motion={reduced ? "reduce" : "full"} data-motion-input="keyboard" data-sidebar-collapsed={sidebarCollapsed}
      onPointerDownCapture={event => { event.currentTarget.dataset.motionInput = "pointer"; }}
      onKeyDownCapture={event => { event.currentTarget.dataset.motionInput = "keyboard"; }}
      onClickCapture={event => { if (!event.detail) event.currentTarget.dataset.motionInput = "keyboard"; }}
>
      {reminders.toast.length > 0 && <ReminderToast container={appRoot?.querySelector("dialog[open]") || appRoot} notices={reminders.toast} onClose={reminders.dismiss} onOpen={surface.openNotice} />}
      <aside id="workspace-sidebar" className="sidebar" aria-label="工作台导航">
        <div className="logo-row"><img src={logo} alt="QC-Reframe" /><div><strong>QC-Reframe</strong></div><Button variant="ghost" size="icon-sm" className="sidebar-toggle" aria-label={sidebarCollapsed ? "展开项目栏" : "收起项目栏"} title={sidebarCollapsed ? "展开项目栏" : "收起项目栏"} aria-expanded={!sidebarCollapsed} aria-controls="workspace-sidebar" onClick={() => setSidebarExpanded(sidebarCollapsed)}><Icon name="sidebar" /></Button></div>
        <Button className="new-project" aria-label="新建项目" disabled={busy || !connected} onClick={() => update({ error: "", newProjectOpen: true })}><Icon name="plus" /><span>新建项目</span></Button>
        <input ref={referenceInput} hidden type="file" accept="image/png,image/jpeg,image/webp" aria-label="上传参考图新建项目" onChange={(e) => { void inputs.uploadReference(e.target.files?.[0]); e.target.value = ""; }} />
        <button className={`nav-action ${galleryOpen ? "active" : ""}`} aria-label="作品画廊" onClick={() => update({ view: "gallery", error: "" })}><Icon name="image" /><span>作品画廊</span></button>
        <button className={`nav-action ${boardsOpen ? "active" : ""}`} aria-label="灵感板" onClick={() => update({ view: "boards", error: "" })}><Icon name="compare" /><span>灵感板</span></button>
        <button className={`nav-action ${historyOpen ? "active" : ""}`} aria-label="全部项目" disabled={busy || !connected} onClick={showHistory}><Icon name="grid" /><span>全部项目</span><span className="count">{library.recent.total}</span></button>
        <button className="nav-action" aria-label="任务中心" disabled={!connected} onClick={() => update({ tasksOpen: true })}><Icon name="clock" /><span>任务中心</span>{reminders.unread.length > 0 && <span className="reminder-dot" data-failed={reminders.unread.some(item => item.status === "failed")} role="img" aria-label={`${reminders.unread.length} 项结果未查看`} />}{activeCount > 0 && <span className="count">{activeCount}</span>}</button>
        <div className="sidebar-label">最近项目</div>
        <div className="project-nav">{recentProjects.map(item => <RecentProject key={item.id} project={item} currentMode={mode} active={!historyOpen && !pageOpen && activeProject?.id === item.id} disabled={busy} onOpen={() => openProject(item)} />)}</div>
        <div className="sidebar-bottom"><button className="nav-action" aria-label="设置中心" onClick={() => update({ settings: true })}><Icon name="settings" /><span>设置中心</span></button><div className="connection-state"><i className={`online-dot ${connected ? "" : "offline"}`} />{connected ? "本机服务已连接" : "本机未连接"}{connected && upgrade.hint ? <Button variant="ghost" size="xs" onClick={() => surface.openRecovery({ section: "connection" })}>{upgrade.hint === "reload" ? "需重新加载" : "新版本"}</Button>
          : connected && cliStatus?.updateAvailable && <Button variant="ghost" size="xs" onClick={() => surface.openRecovery({ section: "cli", agent: LEGACY_AGENT })}>{cliStatus.comparisonReference ? "版本参考" : "可更新"}</Button>}</div></div>
      </aside>
      <div className="workspace-main" data-view={pageOpen ? "page" : historyOpen ? "library" : "editor"}>
      {!pageOpen && <header className="workspace-head"><div><h1>{historyOpen ? "全部项目" : editorRestoring ? "" : activeProject?.title || "新项目"}</h1></div><div className="head-actions">
        {!editorRestoring && <>
        {historyOpen && <div ref={setProjectSearchTarget} />}
        {!historyOpen && activeProject && <Button variant="ghost" size="xs" disabled={busy || !connected} onClick={() => setBoardProject(activeProject.id)}>加入灵感板</Button>}
        {historyOpen ? <HiddenProjectsToggle shown={showHidden} disabled={busy || !connected} onToggle={toggleHiddenProjects} /> : activeProject && <Button variant="ghost" size="xs" className="project-visibility-action" disabled={busy || !connected}
          onClick={() => void surface.setProjectsHidden([activeProject.id], !activeProject.hidden).catch((error: unknown) => update({ visibilityError: error instanceof Error ? error.message : String(error) }))}>{activeProject.hidden ? "恢复项目" : "隐藏项目"}</Button>}
        </>}
      </div></header>}
      {error && (
        <div className="error" role="alert">
          {error} <RecoveryAction error={error} />
        </div>
      )}
      {!settings && connectionText !== initialServiceStatus.connectionText && (!connected || connectionText === "未找到图片逆向技能") && (
        <div className="error" role="alert">{connectionText} <RecoveryAction error={connectionText} /></div>
      )}
      {!settings && !connected && connectionText !== initialServiceStatus.connectionText && <StartCommand />}
      {banner && !settings && <div className="model-notice">
        <span>{banner.text}</span>
        <Button variant="ghost" size="xs" onClick={() => surface.openRecovery(banner.target)}>{banner.action}</Button>
      </div>}

      {(visibilityNotice || (!tasksOpen && visibilityError)) && <ProjectVisibilityToast notice={visibilityNotice} error={tasksOpen ? "" : visibilityError} busy={busy} containerRef={visibilityFeedback}
        onDismiss={() => update({ visibilityNotice: undefined, visibilityError: "" })}
        onUndo={() => { if (visibilityNotice) void surface.setProjectsHidden(visibilityNotice.ids, !visibilityNotice.hidden, true).catch((error: unknown) => update({ visibilityError: error instanceof Error ? error.message : String(error) })); }} />}
      {sessionPicker === contextKey && mode === "session" && <SessionPicker value={selectedSessions} onClose={() => setSessionPicker(undefined)} onConfirm={inputs.chooseSessions} />}
      {boardProject && <AddToBoard projectIds={[boardProject]} onClose={() => setBoardProject(undefined)} onAdded={board => { setBoardProject(undefined); update({ view: "boards", boardTarget: { boardId: board.id }, error: "" }); }} />}
      {newProjectOpen && <NewProject busy={busy} error={error} onClose={() => update({ newProjectOpen: false })} onUpload={() => referenceInput.current?.click()} />}
      {settings && <SettingsCenter target={settingsTarget} onTargetChange={target => update({ settingsTarget: target })} connected={connected} serviceVersion={service.serviceVersion} serviceBusy={serviceBusy} cliBusy={cliBusy} onClose={() => update({ settings: false })} onConnected={() => update(current => ({ preferences: { ...current.preferences, paired: true } }))} onUpgradeStatus={upgrade.update} onSaveImageSettings={surface.saveImageSettings} onImageKeys={surface.updateImageKeys} imageSettingsRevision={imageSettingsRevision} />}
      {tasksOpen && <TaskCenter visibilityError={visibilityError} unread={reminders.unread} onNoticeOpen={surface.openNotice} showHidden={showHidden} hiddenProjectIds={hiddenProjectIds} busy={busy} onToggleHidden={toggleHiddenProjects} onClose={() => update({ tasksOpen: false })} onUpdate={surface.updateJob}
        onOpen={surface.openTask} onOpenRun={surface.openRun} />}
      {boardsOpen ? <BoardsView connected={connected} magpie={magpie} generationModel={generationModel} target={state.boardTarget} onTargetTaken={() => update({ boardTarget: undefined })} onOpenChange={boardOpen => update({ boardOpen })}
        currentProject={activeProject ? { id: activeProject.id, title: activeProject.title } : undefined} onOpenWork={surface.openWork} />
      : galleryOpen ? <ResultGallery connected={connected} revision={dataRevision} showHidden={showHidden} hiddenProjectIds={hiddenProjectIds}
        visibilityToggle={<HiddenProjectsToggle shown={showHidden} disabled={busy || !connected} onToggle={toggleHiddenProjects} />}
        onOpen={surface.openWork} />
      : editorRestoring ? <div key="restoring" className="workspace-body" aria-busy="true" />
      : historyOpen ? <div className="workspace-body" data-history="true"><div className="workspace-editor">
        {generationSettingsError && <p className="error" role="alert">{generationSettingsError}</p>}
        <main>
          <ProjectHistory generationModel={generationModel} hiddenProjectIds={hiddenProjectIds} pixelSize={magpie} batchDisabled={!connected || !selectedModel || generationSettingsPending || !generationReady || modelBusy || cliBusy} onTasks={() => update({ tasksOpen: true })} onOpenBoard={boardId => update({ view: "boards", boardTarget: { boardId }, error: "" })} searchTarget={projectSearchTarget} projects={library.data.items.filter(visibleProject)} page={library.page} total={library.data.total} pageSize={library.data.pageSize} search={library.search} status={library.status} onStatus={library.setStatus} loading={library.loading} loadError={library.error} onPage={library.setPage} onSearch={library.setSearch} onRetry={library.refresh} busy={busy} onOpen={openProject} onDelete={surface.deleteProjects} showHidden={showHidden} onSetHidden={surface.setProjectsHidden} />
        </main>
      </div></div>
      : selection ? <div className="workspace-body">
        <EditorBoard scope={contextKey} onSlots={setSlots} models={<>{runtimeControl}{channelControl}</>}>
          <CanvasWorkspace {...controls} slots={slots} onPromptRevealed={() => update({ targetPrompt: undefined })}
            sessionTitle={selectedSessions.length === 1 ? selectedSessions[0]!.title : selectedSessions.length ? `已选 ${selectedSessions.length} 个会话` : undefined} onSessions={() => setSessionPicker(contextKey)}
            image={displayImage} subjects={multiSubjects} onImageOrder={(referenceIndex, subjects, onSaved) => inputs.save(mode, { referenceIndex, subjects, onSaved })}
            selected={canvasSelections[shownKey] || "reference"} onSelect={id => setCanvasSelections(items => ({ ...items, [shownKey]: id }))}
            running={!!running}
            status={reverseStatus || (promptDraft ? "编辑未保存" : reverseHint || genericHint || (mode === "session" && job?.sessionContext?.attachmentCount ? `会话含 ${job.sessionContext.attachmentCount} 个附件，未读取附件内容` : "") || (job?.status === "cancelled" ? "已取消" : ""))}
            error={referenceError || subjectError || selection.error || job?.error || job?.autoGeneration?.error} errorTaskId={!referenceError && !subjectError && !selection.error && job?.status === "failed" ? job.id : undefined}
            errorSource={!referenceError && !subjectError && !selection.error && job?.error ? taskRecovery(job) : undefined} stale={instructionStale || (mode === "multi-reenact" && multiStale) || genericPrompt}
            hasPrompt={!!result} promptEditing={!!promptDraft}
            onSubjects={inputs.changeSubjects}
            onReference={(image, onSaved) => inputs.save(mode, { image, onSaved })}
            onRetryReference={referenceError && job ? () => surface.retryReference(job.id) : undefined}
            prompt={result && job && <PromptEditor taskId={job.id} sheet result={result} draft={promptDraft} lang={lang} copied={copied} saving={!!savingPrompt} disabled={!connected} versionSelector={null} onExport={() => downloadPromptMarkdown(job)}
              onLanguage={setLang} onCopy={() => void copy()} onEdit={() => surface.editPrompt(job)}
              onDraft={draft => surface.draftPrompt(job.id, draft)} onSave={() => void surface.savePrompt()} onCancel={() => surface.discardPrompt(job.id)} />}
          />
          {generationPanel}
        </EditorBoard>
        {slots.notices && createPortal(<>{generationSettingsError && <p className="error" role="alert">{generationSettingsError}</p>}{magpieHint && <p className="hint" role="status">{magpieHint}</p>}</>, slots.notices)}
        {!result && !sprite && slots.generationSettings && createPortal(<GenerationSizeFields modelControl={generationModelControl} generationModel={generationModel} key={`${contextKey}:${magpie}`} pixelSize={magpie} label="目标尺寸" value={targetSize} onChange={size => update({ chainSize: { key: contextKey, pixelSize: magpie, size } })} disabled={blocked || !!running} />, slots.generationSettings)}
        {(!result || sprite) && slots.summary && createPortal(sprite ? `${MODE_LABELS[mode]} · ${spriteSummary(context.sprite)}` : `${MODE_LABELS[mode]} · ${sizeLabel(targetSize, magpie)}`, slots.summary)}
      </div>
      : <div className="workspace-body"><main><Empty className="empty"><EmptyHeader><EmptyMedia variant="icon"><Icon name="image" /></EmptyMedia><EmptyTitle className="text-base font-semibold" role="heading" aria-level={1}>选择一张参考图</EmptyTitle></EmptyHeader></Empty></main></div>}
      </div>
    </div>
    </RecoveryContext.Provider>
  );
}
