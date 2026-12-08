import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from "react";
import { request } from "../../lib/client";
import { pollWhileVisible } from "../../lib/visible-poll";
import { normalizeImage } from "../../lib/image";
import { showMotionDialog } from "../../lib/motion-dialog";
import { boardInstruction, boardManySubjects, boardReference, boardRunBlocked, boardSubjectMode, createBoardSession, runActive, runCellPhase, runSummary } from "../../lib/board-session";
import { BOARD_DIRECTIONS, BOARD_DIRECTION_LABELS, BOARD_MODES, MAX_BATCH_REVERSES, MAX_BOARD_NAME, MAX_BOARD_REFERENCES, MAX_BOARD_SUBJECTS, SUBJECT_LIST_MODES, boardRunGenerates, type BoardDirection, type BoardMode } from "../../lib/boards.ts";
import { MODE_LABELS, VARIANT_LABELS } from "../../lib/creation-modes.ts";
import { MAX_GENERATION_COUNT } from "../../lib/generation-request.ts";
import type { Batch, BatchItem, Board, BoardDetail, ImageSize, Mode, ProjectPage, ProjectSubject, ProjectSummary } from "../../lib/types";
import GenerationSizeFields from "../popup/GenerationSizeFields";
import TaskInstruction from "../popup/TaskInstruction";
import SelectField from "../popup/SelectField";
import Icon from "../popup/Icon";
import { Button } from "../popup/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../popup/ui/empty";

type Work = { projectId: string; mode: Mode; jobId: string; generationId: string };
const when = (value: string) => new Date(value).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const runStatus = { running: "进行中", completed: "已完成", failed: "失败", cancelled: "已取消" };

// One cache per page for reference and result thumbnails; a data URL is read once while the page stays open.
function imageCache() {
  const saved = new Map<string, Promise<string>>();
  return (key: string, read: () => Promise<{ image: string }>) => {
    let value = saved.get(key);
    if (!value) {
      value = read().then(({ image }) => { if (!image) throw new Error("图片暂不可用"); return image; });
      value.catch(() => saved.delete(key));
      saved.set(key, value);
      if (saved.size > 300) saved.delete(saved.keys().next().value!);
    }
    return value;
  };
}
type Cache = ReturnType<typeof imageCache>;
/** A project's current reference; `imageAsset` names that image, so a reference replaced elsewhere reads again. */
const referenceImage = (cache: Cache, projectId: string, imageAsset = "") =>
  cache(`p:${projectId}:${imageAsset}`, () => request({ type: "alchemy:project-thumbnail", id: projectId, reference: true }));
/** The reference a run reversed, as the run froze it; the project's own reference may have changed since. */
const runReference = (cache: Cache, runId: string, projectId: string) => cache(`r:${runId}:${projectId}`, () => request({ type: "alchemy:run-reference", id: runId, projectId }));
const resultImage = (cache: Cache, jobId: string, generationId: string) => cache(`g:${generationId}`, () => request({ type: "alchemy:generation-thumbnail", id: jobId, generationId }));
/** A subject image by its content: the same image reads once, whether the board's list or a run's item asked for it. */
const boardSubjectImage = (cache: Cache, boardId: string, asset: string) => cache(`s:${asset}`, () => request({ type: "alchemy:board-subject-image", id: boardId, asset }));
const runSubject = (cache: Cache, runId: string, asset: string) => cache(`s:${asset}`, () => request({ type: "alchemy:run-subject", id: runId, asset }));
/** A run's item: in a run of many subjects every item has the reference's project, so its subject and job tell it apart. */
const itemKey = (item: BatchItem) => `${item.projectId}:${item.subject?.asset ?? ""}:${item.jobId ?? ""}`;

/** An image read when it scrolls into view; `id` names what it shows, so a new render with the same image keeps it. */
function LazyImage({ id, load, alt, className = "" }: { id: string; load: () => Promise<string>; alt: string; className?: string }) {
  const host = useRef<HTMLSpanElement>(null);
  const readImage = useEffectEvent(() => load());
  const [image, setImage] = useState(""), [error, setError] = useState("");
  // Another image starts empty and without an error.
  const [shownId, setShownId] = useState(id);
  if (shownId !== id) { setShownId(id); setImage(""); setError(""); }
  useEffect(() => {
    let alive = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      readImage().then(value => { if (alive) setImage(value); }, reason => { if (alive) setError((reason as Error).message); });
    }, { rootMargin: "200px" });
    if (host.current) observer.observe(host.current);
    return () => { alive = false; observer.disconnect(); };
  }, [id]);
  return <span ref={host} className={`board-image ${className}`}>{image ? <img src={image} alt={alt} decoding="async" /> : <span className="board-image-status">{error || <Icon name="image" />}</span>}</span>;
}

/**
 * 灵感板 page: the list of boards, and one board's references, run settings and runs. The board session owns every
 * request and its state; this page keeps only what is being typed and which dialog is open.
 */
export default function BoardsView({ connected, magpie, generationModel, target, onTargetTaken, onOpenChange, currentProject, onOpenWork }: {
  connected: boolean; magpie: boolean; generationModel?: string;
  target?: { boardId: string; runId?: string }; onTargetTaken(): void;
  /** Reports the board shown, or none on the list, so the surface can keep it across a reload. */
  onOpenChange(boardId?: string): void;
  currentProject?: { id: string; title: string };
  onOpenWork(work: Work): Promise<void>;
}) {
  const session = useMemo(() => createBoardSession({ request, pollWhileVisible, randomId: () => crypto.randomUUID() }), []);
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const cache = useMemo(() => imageCache(), []);
  useEffect(() => connected ? session.watch() : undefined, [session, connected]);
  const takeTarget = useEffectEvent(() => onTargetTaken());
  const reportOpen = useEffectEvent((boardId?: string) => onOpenChange(boardId));
  useEffect(() => { reportOpen(state.openId); }, [state.openId]);
  useEffect(() => {
    if (!target) return;
    void session.open(target.boardId, target.runId);
    takeTarget();
  }, [session, target]);

  return <section className="boards-main" aria-label="灵感板">
    {state.openId ? <BoardDetailView session={session} cache={cache} connected={connected} magpie={magpie} generationModel={generationModel} currentProject={currentProject} onOpenWork={onOpenWork} />
      : <BoardList session={session} cache={cache} connected={connected} currentProject={currentProject} />}
  </section>;
}

type Session = ReturnType<typeof createBoardSession>;

function BoardList({ session, cache, connected, currentProject }: { session: Session; cache: Cache; connected: boolean; currentProject?: { id: string; title: string } }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const [naming, setNaming] = useState(false), [name, setName] = useState("");
  const [withCurrent, setWithCurrent] = useState(false);
  const create = async () => {
    const value = name.trim();
    if (!value || state.pending) return;
    const created = await session.create(value, withCurrent && currentProject ? [currentProject.id] : []);
    if (created) { setNaming(false); setName(""); }
  };
  return <>
    <header className="workspace-head"><div><h1>灵感板</h1></div><div className="head-actions">
      <Button variant="outline" disabled={!connected || naming} onClick={() => { setNaming(true); setWithCurrent(!!currentProject); }}><Icon name="plus" />新建灵感板</Button>
    </div></header>
    <div className="boards-content">
      <p className="hint">把参考图与主体放进灵感板，批量逆向并生图。</p>
      {naming && <form className="board-create" onSubmit={event => { event.preventDefault(); void create(); }}>
        <label className="board-name-field"><span>灵感板名称</span><input autoFocus maxLength={MAX_BOARD_NAME} value={name} placeholder="例如：夏日海边" onChange={event => setName(event.target.value)} /></label>
        {currentProject && <label className="board-check"><input type="checkbox" checked={withCurrent} onChange={event => setWithCurrent(event.target.checked)} />加入当前项目「{currentProject.title}」</label>}
        <div className="board-create-actions"><Button variant="ghost" size="xs" onClick={() => { setNaming(false); setName(""); }}>取消</Button>
          <Button type="submit" disabled={!name.trim() || state.pending === "create"} aria-busy={state.pending === "create"}>{state.pending === "create" ? "正在创建…" : "创建"}</Button></div>
      </form>}
      {state.actionError && <p className="error" role="alert">{state.actionError}</p>}
      {!connected ? <Empty className="gallery-empty"><EmptyHeader><EmptyMedia><Icon name="grid" /></EmptyMedia><EmptyTitle className="text-base font-semibold" role="heading" aria-level={2}>本机服务未连接</EmptyTitle><EmptyDescription>请先连接本机服务。</EmptyDescription></EmptyHeader></Empty>
        : !state.boards.length ? <Empty className="gallery-empty"><EmptyHeader><EmptyMedia><Icon name="grid" /></EmptyMedia><EmptyTitle className="text-base font-semibold" role="heading" aria-level={2}>{state.listError ? "暂时无法读取灵感板" : state.listLoaded ? "还没有灵感板" : "正在读取灵感板…"}</EmptyTitle>
          <EmptyDescription>{state.listError || (state.listLoaded ? "把想参考的图片放在一起。" : "")}</EmptyDescription></EmptyHeader>{state.listError && <EmptyContent><Button variant="outline" size="sm" onClick={() => void session.refresh()}>重新加载</Button></EmptyContent>}</Empty>
        : <ul className="board-cards">{state.boards.map(board => <li key={board.id}><BoardCard board={board} cache={cache} onOpen={() => void session.open(board.id)} /></li>)}</ul>}
    </div>
  </>;
}

function BoardCard({ board, cache, onOpen }: { board: Board; cache: Cache; onOpen(): void }) {
  const cover: NonNullable<Board["cover"]> = board.cover ?? board.projectIds.slice(0, 4).map(projectId => ({ projectId }));
  return <button className="board-card" onClick={onOpen} aria-label={`打开灵感板：${board.name}，${board.projectIds.length} 张参考图${board.running ? "，运行中" : ""}`}>
    <span className="board-cover" data-count={cover.length}>{cover.length ? cover.map(({ projectId, imageAsset }) => <LazyImage key={projectId} id={`${projectId}:${imageAsset ?? ""}`} alt="" load={() => referenceImage(cache, projectId, imageAsset)} />) : <span className="board-image-status"><Icon name="image" /></span>}</span>
    <span className="board-card-caption"><strong>{board.name}</strong><small>{board.projectIds.length} 张参考图{boardManySubjects(board) ? ` · ${board.subjectList.length} 个主体` : ""} · {MODE_LABELS[board.settings.mode]}{board.running ? " · 运行中" : ""}</small></span>
  </button>;
}

function BoardDetailView({ session, cache, connected, magpie, generationModel, currentProject, onOpenWork }: {
  session: Session; cache: Cache; connected: boolean; magpie: boolean; generationModel?: string; currentProject?: { id: string; title: string }; onOpenWork(work: Work): Promise<void>;
}) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const { detail } = state;
  const [renaming, setRenaming] = useState(false), [name, setName] = useState("");
  const deleteDialog = useRef<HTMLDialogElement>(null), [deleting, setDeleting] = useState(false);
  useEffect(() => deleting ? showMotionDialog(deleteDialog.current!) : undefined, [deleting]);
  if (!detail) return <>
    <header className="workspace-head"><div className="board-title"><Button variant="ghost" size="icon-sm" aria-label="返回灵感板列表" onClick={() => void session.close()}><Icon name="back" /></Button><h1>灵感板</h1></div></header>
    <div className="boards-content">{state.detailError ? <Empty className="gallery-empty"><EmptyHeader><EmptyTitle className="text-base font-semibold" role="heading" aria-level={2}>无法打开灵感板</EmptyTitle><EmptyDescription>{state.detailError}</EmptyDescription></EmptyHeader><EmptyContent><Button variant="outline" size="sm" onClick={() => void session.close()}>返回列表</Button></EmptyContent></Empty> : <p role="status" className="hint">正在读取灵感板…</p>}</div>
  </>;
  const run = detail.runs.find(item => item.id === state.runId);
  const saveName = () => { const value = name.trim(); setRenaming(false); if (value && value !== detail.name) void session.rename(value); };
  return <>
    <header className="workspace-head"><div className="board-title"><Button variant="ghost" size="icon-sm" aria-label="返回灵感板列表" onClick={() => void session.close()}><Icon name="back" /></Button>
      {renaming ? <input className="board-rename" aria-label="灵感板名称" autoFocus maxLength={MAX_BOARD_NAME} value={name} onChange={event => setName(event.target.value)} onBlur={saveName}
        onKeyDown={event => { if (event.key === "Enter") saveName(); if (event.key === "Escape") { event.stopPropagation(); setRenaming(false); } }} />
        : <h1>{detail.name}</h1>}
    </div><div className="head-actions">
      {state.saving > 0 && <span className="hint" role="status">正在保存…</span>}
      <Button variant="ghost" size="xs" disabled={!connected || renaming} onClick={() => { setName(detail.name); setRenaming(true); }}>重命名</Button>
      <Button variant="ghost" size="sm" className="text-destructive-foreground" disabled={!connected || !!state.pending} onClick={() => setDeleting(true)}>删除灵感板</Button>
    </div></header>
    <div className="boards-content board-detail">
      {state.actionError && <p className="error" role="alert">{state.actionError}<Button variant="ghost" size="xs" onClick={session.dismissError}>知道了</Button></p>}
      <RunSettings session={session} detail={detail} connected={connected} magpie={magpie} generationModel={generationModel} />
      {boardManySubjects(detail) && <Subjects session={session} detail={detail} cache={cache} connected={connected} />}
      <References session={session} detail={detail} cache={cache} connected={connected} currentProject={currentProject} />
      <Runs session={session} detail={detail} run={run} cache={cache} connected={connected} onOpenWork={onOpenWork} />
    </div>
    {state.preview && <RunPreview session={session} />}
    {deleting && <dialog ref={deleteDialog} className="result-dialog modal dialog-small" aria-labelledby="board-delete-title" onCancel={event => { event.preventDefault(); if (state.pending !== "delete") setDeleting(false); }}>
      <div className="modal-head"><h2 id="board-delete-title">删除灵感板「{detail.name}」？</h2></div>
      <div className="dialog-content"><p>{detail.running ? "进行中的运行会取消；" : "将"}删除灵感板和运行记录；项目与图片保留。</p>
        <div className="dialog-actions"><Button variant="outline" disabled={state.pending === "delete"} onClick={() => setDeleting(false)}>取消</Button>
          <Button variant="destructive" disabled={state.pending === "delete"} aria-busy={state.pending === "delete"} onClick={() => void session.remove().then(() => setDeleting(false))}>{state.pending === "delete" ? "正在删除…" : "删除"}</Button></div></div>
    </dialog>}
  </>;
}

function RunSettings({ session, detail, connected, magpie, generationModel }: { session: Session; detail: BoardDetail; connected: boolean; magpie: boolean; generationModel?: string }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const { settings } = detail, mode = settings.mode, subjectMode = boardSubjectMode(mode), many = boardManySubjects(detail);
  const saved = boardInstruction(detail);
  const [draft, setDraft] = useState<{ key: string; value: string }>();
  const draftKey = `${detail.id}:${settings.direction}:${mode}:${settings.paths.reenact.variant ?? ""}`;
  const instruction = draft?.key === draftKey ? draft.value : saved;
  const subjectInput = useRef<HTMLInputElement>(null);
  const [subjectError, setSubjectError] = useState("");
  const blocked = boardRunBlocked({ ...detail, settings: { ...settings, paths: { ...settings.paths, [mode]: { ...settings.paths[mode], instruction } } } });
  const commitInstruction = () => { if (draft?.key === draftKey && draft.value !== saved) void session.setInstruction(draft.value, mode); };
  const uniform = settings.size.mode !== "reference";
  const size: ImageSize | undefined = settings.size.mode === "ratio" ? settings.size.aspectRatio : settings.size.mode === "pixels" ? settings.size.imageSize : undefined;
  const setSize = (value?: ImageSize) => void session.setSize(!value ? { mode: "reference" } : magpie ? { mode: "pixels", imageSize: value } : { mode: "ratio", aspectRatio: value });
  const uploadSubject = async (file?: File) => {
    if (!file || !subjectMode) return;
    setSubjectError("");
    try { await session.setSubject(subjectMode, normalizeImage(file).then(image => ({ image }))); }
    catch (reason) { setSubjectError((reason as Error).message); }
  };
  const locked = !connected || state.pending === "preview" || state.pending === "run";
  return <section className="board-settings" aria-label="运行设置">
    <div className="board-settings-row">
      <SelectField label="运行方式" aria-label="运行方式" value={settings.direction} disabled={locked} onChange={event => { commitInstruction(); void session.setDirection(event.target.value as BoardDirection); }}>
        {BOARD_DIRECTIONS.map(value => <option key={value} value={value}>{BOARD_DIRECTION_LABELS[value]}</option>)}
      </SelectField>
      <SelectField label="创作路径" aria-label="创作路径" value={mode} disabled={locked} onChange={event => { commitInstruction(); void session.setMode(event.target.value as BoardMode); }}>
        {(many ? SUBJECT_LIST_MODES : BOARD_MODES).map(value => <option key={value} value={value}>{MODE_LABELS[value]}</option>)}
      </SelectField>
      {mode === "reenact" && <SelectField label="生成方式" aria-label="生成方式" value={settings.paths.reenact.variant ?? "template"} disabled={locked}
        onChange={event => { commitInstruction(); void session.setVariant(event.target.value === "figure" ? "figure" : undefined); }}>
        <option value="template">{VARIANT_LABELS.template}</option><option value="figure">{VARIANT_LABELS.figure}</option>
      </SelectField>}
      <SelectField label={many ? "每个主体生成" : "每张参考图生成"} aria-label={many ? "每个主体生成数量" : "每张参考图生成数量"} value={settings.count} disabled={locked} onChange={event => void session.setCount(Number(event.target.value))}>
        {Array.from({ length: MAX_GENERATION_COUNT }, (_, index) => <option key={index} value={index + 1}>{index + 1} 张</option>)}
      </SelectField>
      <SelectField label="尺寸" aria-label="尺寸来源" value={uniform ? "uniform" : "reference"} disabled={locked}
        onChange={event => setSize(event.target.value === "uniform" ? magpie ? { width: 1024, height: 1024 } : { width: 1, height: 1 } : undefined)}>
        <option value="reference">{many ? "跟随参考图比例" : "跟随每张参考图比例"}</option><option value="uniform">统一尺寸</option>
      </SelectField>
      {uniform && <GenerationSizeFields key={`${magpie}:${settings.size.mode}`} generationModel={generationModel} pixelSize={magpie} label={magpie ? "目标尺寸" : "图片比例"} value={size} onChange={setSize} disabled={locked} />}
      <SelectField label="提示词语言" aria-label="提示词语言" value={settings.language} disabled={locked} onChange={event => void session.setLanguage(event.target.value as "zh" | "en")}>
        <option value="zh">中文</option><option value="en">英文</option>
      </SelectField>
    </div>
    {subjectMode && !many && <div className="board-subject">
      <span className="board-subject-label">主体图{mode === "style" ? "（可选）" : ""}</span>
      {detail.subjects[subjectMode] ? <SubjectImage key={detail.subjects[subjectMode]} boardId={detail.id} mode={subjectMode} /> : <span className="board-image board-subject-empty"><Icon name="image" /></span>}
      <input ref={subjectInput} hidden type="file" accept="image/png,image/jpeg,image/webp" aria-label="上传主体图" onChange={event => { void uploadSubject(event.target.files?.[0]); event.target.value = ""; }} />
      <div className="board-subject-actions"><Button variant="outline" disabled={locked} onClick={() => subjectInput.current?.click()}>{detail.subjects[subjectMode] ? "更换主体图" : "上传主体图"}</Button>
        {detail.subjects[subjectMode] && <Button variant="ghost" size="xs" disabled={locked} onClick={() => void session.setSubject(subjectMode, { clear: true })}>移除</Button>}
        <small>也可以在下方参考图上选「设为主体」。{mode === "style" && !detail.subjects.style ? "没有主体图时只逆向通用风格提示词，不生图。" : ""}</small></div>
      {subjectError && <p className="error" role="alert">{subjectError}</p>}
    </div>}
    <div className="board-instruction"><span className="board-subject-label">{many ? "任务指令 · 参考图是图 1，主体是图 2" : "任务指令 · 每张参考图都是图 1"}</span>
      <TaskInstruction value={instruction} disabled={locked} onChange={value => setDraft({ key: draftKey, value })} />
      <div className="board-instruction-actions">{instruction !== saved && <Button variant="ghost" size="xs" onMouseDown={event => event.preventDefault()} onClick={() => setDraft(undefined)}>撤销修改</Button>}
        {instruction !== saved && <Button variant="ghost" size="xs" onMouseDown={event => event.preventDefault()} onClick={commitInstruction}>保存指令</Button>}</div>
    </div>
    <div className="board-run-bar">
      <p className="hint" role="status">{blocked || (many ? `1 张参考图 × ${detail.subjectList.length} 个主体，逐个逆向后各生成 ${settings.count} 张`
        : `${detail.projectIds.length} 张参考图，逐张逆向${boardRunGenerates(mode, !!(subjectMode && detail.subjects[subjectMode])) ? `后各生成 ${settings.count} 张` : "，不生图"}`)}</p>
      <Button className="board-run" disabled={locked || !!blocked || !!state.pending || state.uploading > 0} aria-busy={state.pending === "preview"}
        onClick={() => { commitInstruction(); void session.preview(); }}><Icon name="image" />{state.pending === "preview" ? "正在检查…" : "运行灵感板"}</Button>
    </div>
  </section>;
}

function SubjectImage({ boardId, mode }: { boardId: string; mode: "reenact" | "style" }) {
  return <LazyImage id={`${boardId}:${mode}`} className="board-subject-image" alt="主体图" load={() => request<{ image: string }>({ type: "alchemy:board-subject", id: boardId, mode }).then(value => value.image)} />;
}

function References({ session, detail, cache, connected, currentProject }: { session: Session; detail: BoardDetail; cache: Cache; connected: boolean; currentProject?: { id: string; title: string } }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false), [uploadError, setUploadError] = useState("");
  const [picking, setPicking] = useState(false);
  const many = boardManySubjects(detail), chosen = many ? boardReference(detail) : undefined;
  const subjectMode = many ? undefined : boardSubjectMode(detail.settings.mode);
  const room = MAX_BOARD_REFERENCES - detail.projectIds.length;
  const upload = async (files: File[]) => {
    const images = files.filter(file => /^image\/(png|jpeg|webp)$/.test(file.type));
    setUploadError(images.length < files.length ? "仅支持 PNG、JPEG、WebP" : images.length > room ? `最多 ${MAX_BOARD_REFERENCES} 张参考图` : "");
    const accepted = images.slice(0, Math.max(0, room));
    if (!accepted.length) return;
    // The session takes the board now, before decoding: leaving it meanwhile saves nothing elsewhere.
    await session.upload((async () => {
      const normalized: string[] = [];
      for (const file of accepted) {
        try { normalized.push(await normalizeImage(file)); }
        catch (reason) { setUploadError((reason as Error).message); }
      }
      return normalized;
    })());
  };
  const drop = (event: DragEvent) => { event.preventDefault(); setDragging(false); if (connected) void upload([...event.dataTransfer.files]); };
  const canAddCurrent = currentProject && !detail.projectIds.includes(currentProject.id) && room > 0;
  return <section className="board-references" aria-label="参考图" data-dragging={dragging || undefined}
    onDragOver={event => { if ([...event.dataTransfer.types].includes("Files")) { event.preventDefault(); setDragging(true); } }} onDragLeave={() => setDragging(false)} onDrop={drop}>
    <div className="board-section-head"><h2>参考图 <small>{detail.projectIds.length} / {MAX_BOARD_REFERENCES}</small></h2>
      <div className="head-actions">{state.uploading > 0 && <span className="hint" role="status">正在上传 {state.uploading} 张…</span>}
        {canAddCurrent && <Button variant="ghost" size="xs" disabled={!connected} onClick={() => void session.add([currentProject.id])}>加入当前项目</Button>}
        <input ref={input} hidden multiple type="file" accept="image/png,image/jpeg,image/webp" aria-label="上传参考图到灵感板" onChange={event => { void upload([...event.target.files ?? []]); event.target.value = ""; }} />
        <Button variant="outline" disabled={!connected || room <= 0} onClick={() => setPicking(true)}><Icon name="grid" />从项目添加</Button>
        <Button variant="outline" disabled={!connected || room <= 0} onClick={() => input.current?.click()}><Icon name="plus" />上传参考图</Button></div></div>
    {uploadError && <p className="error" role="alert">{uploadError}</p>}
    {many && detail.members.length > 0 && <p className="hint board-section-hint">{chosen ? "这次运行用选中的参考图，每个主体都和它各自逆向。" : "在下面选一张「设为参考图」，每个主体都和它各自逆向。"}</p>}
    {!detail.members.length ? <p className="board-drop-hint">拖入图片，或从项目添加。</p>
      : <ol className="board-members">{detail.members.map((member, index) => <li key={member.projectId} className="board-member" data-missing={member.missing || undefined} data-chosen={chosen === member.projectId || undefined}>
        <LazyImage id={`${member.projectId}:${member.imageAsset ?? ""}`} alt={`参考图 ${index + 1}：${member.title}`} load={() => referenceImage(cache, member.projectId, member.imageAsset)} />
        <span className="board-member-title"><b>{index + 1}</b>{member.title}</span>
        <span className="board-member-actions" role="group" aria-label={`调整参考图 ${index + 1}`}>
          <Button variant="ghost" size="icon-sm" aria-label={`前移：${member.title}`} disabled={!connected || index === 0} onClick={() => void session.move(member.projectId, -1)}><Icon name="back" /></Button>
          <Button variant="ghost" size="icon-sm" aria-label={`后移：${member.title}`} disabled={!connected || index === detail.members.length - 1} onClick={() => void session.move(member.projectId, 1)}><Icon name="arrow" /></Button>
          {subjectMode && !member.missing && <Button variant="ghost" size="xs" disabled={!connected} onClick={() => void session.setSubject(subjectMode, { projectId: member.projectId })}>设为主体</Button>}
          {many && !member.missing && <Button variant="ghost" size="xs" aria-pressed={chosen === member.projectId} disabled={!connected}
            onClick={() => void session.setReference(chosen === member.projectId ? undefined : member.projectId)}>{chosen === member.projectId ? "已选参考" : "设为参考图"}</Button>}
          <Button variant="ghost" size="icon-sm" aria-label={`移出灵感板：${member.title}`} disabled={!connected} onClick={() => void session.removeReference(member.projectId)}><Icon name="close" /></Button>
        </span>
      </li>)}</ol>}
    {picking && <ProjectPicker session={session} detail={detail} cache={cache} onClose={() => setPicking(false)} />}
  </section>;
}

/**
 * The subject list of 「一张参考 · 多个主体」: uploads, drops and images picked from projects, each once, in the order a
 * run reverses them. Each is stored as an image of its own, so changing the project it came from changes nothing here.
 */
function Subjects({ session, detail, cache, connected }: { session: Session; detail: BoardDetail; cache: Cache; connected: boolean }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false), [uploadError, setUploadError] = useState("");
  const [picking, setPicking] = useState(false);
  const list = detail.subjectList, room = MAX_BOARD_SUBJECTS - list.length;
  const upload = async (files: File[]) => {
    const images = files.filter(file => /^image\/(png|jpeg|webp)$/.test(file.type));
    setUploadError(images.length < files.length ? "仅支持 PNG、JPEG、WebP" : images.length > room ? `最多 ${MAX_BOARD_SUBJECTS} 个主体` : "");
    const accepted = images.slice(0, Math.max(0, room));
    if (!accepted.length) return;
    await session.uploadSubjects((async () => {
      const normalized: string[] = [];
      for (const file of accepted) {
        try { normalized.push(await normalizeImage(file)); }
        catch (reason) { setUploadError((reason as Error).message); }
      }
      return normalized;
    })());
  };
  const drop = (event: DragEvent) => { event.preventDefault(); event.stopPropagation(); setDragging(false); if (connected) void upload([...event.dataTransfer.files]); };
  return <section className="board-references board-subject-list" aria-label="主体" data-dragging={dragging || undefined}
    onDragOver={event => { if ([...event.dataTransfer.types].includes("Files")) { event.preventDefault(); setDragging(true); } }} onDragLeave={() => setDragging(false)} onDrop={drop}>
    <div className="board-section-head"><h2>主体 <small>{list.length} / {MAX_BOARD_SUBJECTS}</small></h2>
      <div className="head-actions">{state.uploading > 0 && <span className="hint" role="status">正在上传 {state.uploading} 张…</span>}
        <input ref={input} hidden multiple type="file" accept="image/png,image/jpeg,image/webp" aria-label="上传主体到灵感板" onChange={event => { void upload([...event.target.files ?? []]); event.target.value = ""; }} />
        <Button variant="outline" disabled={!connected || room <= 0} onClick={() => setPicking(true)}><Icon name="grid" />从项目选</Button>
        <Button variant="outline" disabled={!connected || room <= 0} onClick={() => input.current?.click()}><Icon name="plus" />上传主体</Button></div></div>
    {uploadError && <p className="error" role="alert">{uploadError}</p>}
    {!list.length ? <p className="board-drop-hint">拖入主体图，或从项目选。</p>
      : <ol className="board-members">{list.map((asset, index) => <li key={asset} className="board-member">
        <LazyImage id={asset} alt={`主体 ${index + 1}`} load={() => boardSubjectImage(cache, detail.id, asset)} />
        <span className="board-member-title"><b>{index + 1}</b>主体 {index + 1}</span>
        <span className="board-member-actions" role="group" aria-label={`调整主体 ${index + 1}`}>
          <Button variant="ghost" size="icon-sm" aria-label={`前移：主体 ${index + 1}`} disabled={!connected || index === 0} onClick={() => void session.moveSubject(asset, -1)}><Icon name="back" /></Button>
          <Button variant="ghost" size="icon-sm" aria-label={`后移：主体 ${index + 1}`} disabled={!connected || index === list.length - 1} onClick={() => void session.moveSubject(asset, 1)}><Icon name="arrow" /></Button>
          <Button variant="ghost" size="icon-sm" aria-label={`移除：主体 ${index + 1}`} disabled={!connected} onClick={() => void session.removeSubject(asset)}><Icon name="close" /></Button>
        </span>
      </li>)}</ol>}
    {picking && <SubjectPicker session={session} detail={detail} cache={cache} onClose={() => setPicking(false)} />}
  </section>;
}

type SubjectPick = { projectId: string; asset: string };

/**
 * Picks subjects from projects: open a project to see the images it can lend (its reference and the subjects saved on
 * its paths), pick any of them across projects, and add them in the order picked. An image already on the list shows as
 * added, and a pick that another window added meanwhile drops out of the selection; picks stop at the list's room. The dialog
 * closes once the board saved them; a refused add keeps it open with the reason.
 */
function SubjectPicker({ session, detail, cache, onClose }: { session: Session; detail: BoardDetail; cache: Cache; onClose(): void }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false), opens = useRef(0);
  const { query, setQuery, search, shown, loading, error, read } = useProjectSearch();
  const [opened, setOpened] = useState<{ project: ProjectSummary; items?: ProjectSubject[]; error?: string }>();
  const [picked, setPicked] = useState<SubjectPick[]>([]);
  const [busy, setBusy] = useState(false), [refused, setRefused] = useState(false);
  useEffect(() => showMotionDialog(dialog.current!), []);
  // A project's lendable images; only the project opened last applies.
  const open = (project: ProjectSummary) => {
    const ticket = ++opens.current;
    setOpened({ project });
    request<ProjectSubject[]>({ type: "alchemy:project-subjects", id: project.id }).then(items => { if (ticket === opens.current) setOpened({ project, items }); },
      reason => { if (ticket === opens.current) setOpened({ project, error: (reason as Error).message }); });
  };
  const back = () => { opens.current++; setOpened(undefined); };
  const room = MAX_BOARD_SUBJECTS - detail.subjectList.length;
  const fresh = picked.filter(item => !detail.subjectList.includes(item.asset));
  const isPicked = (asset: string) => fresh.some(item => item.asset === asset);
  const toggle = (pick: SubjectPick) => setPicked(current => current.some(item => item.asset === pick.asset) ? current.filter(item => item.asset !== pick.asset) : fresh.length < room ? [...current, pick] : current);
  const close = () => { if (!pending.current) onClose(); };
  const submit = async () => {
    if (pending.current || !fresh.length) return;
    pending.current = true; setBusy(true); setRefused(false);
    const saved = await session.pickSubjects(fresh);
    pending.current = false; setBusy(false);
    if (saved) onClose(); else setRefused(true);
  };
  return <dialog ref={dialog} className="result-dialog modal board-project-picker" aria-labelledby="board-subject-picker-heading"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}
    onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}>
    <div className="modal-head"><h2 id="board-subject-picker-heading">从项目选主体</h2><Button variant="ghost" size="icon-sm" aria-label="关闭窗口" disabled={busy} onClick={close}><Icon name="close" /></Button></div>
    <div className="dialog-content">
      {opened ? <div className="board-picker-bar"><Button variant="ghost" size="xs" className="board-picker-back" disabled={busy} onClick={back}><Icon name="back" />返回项目列表</Button>
        <p>「{opened.project.title}」可用作主体；加入的是图片本身，项目之后换图不受影响。</p></div>
        : <div className="board-picker-bar"><p>打开一个项目，选它的参考图或保存过的主体，可以跨项目多选。</p>
          <input className="workspace-project-search" type="search" aria-label="搜索项目" placeholder="搜索项目" value={query} onChange={event => setQuery(event.target.value)} /></div>}
      <div className="board-picker-list">
        {opened ? opened.items?.length ? <ul className="board-picker-grid">{opened.items.map(item => {
          const added = detail.subjectList.includes(item.asset), chosen = !added && isPicked(item.asset);
          return <li key={item.asset}><button type="button" className="board-picker-card" aria-pressed={added ? undefined : chosen}
            disabled={added || busy || (!chosen && fresh.length >= room)} onClick={() => toggle({ projectId: opened.project.id, asset: item.asset })}>
            <span className="board-image"><img src={item.image} alt="" decoding="async" /></span>
            <span className="board-picker-title">{item.label}</span>
            <span className="board-picker-state">{added ? "已加入" : chosen ? <><Icon name="check" />已选</> : null}</span>
          </button></li>;
        })}</ul> : opened.error ? <p className="error" role="alert">{opened.error}<Button variant="ghost" size="xs" onClick={() => open(opened.project)}>重试</Button></p>
          : <p role="status" className="hint">{opened.items ? "这个项目没有可用的图片" : "正在读取图片…"}</p>
          : <>{shown?.items.length ? <ul className="board-picker-grid">{shown.items.map(project => <li key={project.id}>
            <button type="button" className="board-picker-card" disabled={busy} onClick={() => open(project)} aria-label={`打开项目：${project.title}`}>
              <LazyImage id={`${project.id}:${project.imageAsset ?? ""}`} alt="" load={() => referenceImage(cache, project.id, project.imageAsset)} />
              <span className="board-picker-title">{project.title}</span>
              <span className="board-picker-state">{fresh.filter(item => item.projectId === project.id).length ? <><Icon name="check" />已选 {fresh.filter(item => item.projectId === project.id).length} 张</> : null}</span>
            </button></li>)}</ul> : !error && <p role="status" className="hint">{loading || !shown ? "正在读取项目…" : search ? "没有匹配的项目" : "还没有项目"}</p>}
            {error && <p className="error" role="alert">{error}<Button variant="ghost" size="xs" onClick={() => read(search, shown ? shown.page + 1 : 1)}>重试</Button></p>}
            {shown && shown.items.length < shown.total && !error && <Button variant="outline" className="board-picker-more" disabled={loading} onClick={() => read(search, shown.page + 1)}>{loading ? "正在读取…" : "加载更多"}</Button>}</>}
      </div>
      <p className="hint" role="status">{room <= 0 ? `灵感板已有 ${MAX_BOARD_SUBJECTS} 个主体` : fresh.length ? `已选 ${fresh.length} 张，还可加入 ${room - fresh.length} 个主体` : `还可加入 ${room} 个主体`}</p>
      {refused && state.actionError && <p className="error" role="alert">{state.actionError}</p>}
      <div className="dialog-actions"><Button variant="outline" disabled={busy} onClick={close}>取消</Button>
        <Button disabled={busy || !fresh.length} aria-busy={busy} onClick={() => void submit()}>{busy ? "正在加入…" : fresh.length ? `加入 ${fresh.length} 个主体` : "加入"}</Button></div>
    </div>
  </dialog>;
}

const PICKER_PAGE = 24;

/** Pages of projects matching what the user types, for a picker dialog: a later page appends, only the newest read applies. */
function useProjectSearch() {
  const reads = useRef(0);
  const [query, setQuery] = useState("");
  const [list, setList] = useState<{ query: string; items: ProjectSummary[]; total: number; page: number }>();
  const [loading, setLoading] = useState(true), [error, setError] = useState("");
  const read = (q: string, page: number) => {
    const ticket = ++reads.current;
    setLoading(true); setError("");
    void request<ProjectPage>({ type: "alchemy:projects", page, limit: PICKER_PAGE, q }).then(value => {
      if (ticket !== reads.current) return;
      setList(current => ({ query: q, total: value.total, page: value.page,
        items: page > 1 && current?.query === q ? [...current.items, ...value.items.filter(item => !current.items.some(seen => seen.id === item.id))] : value.items }));
    }, reason => { if (ticket === reads.current) setError((reason as Error).message); }).finally(() => { if (ticket === reads.current) setLoading(false); });
  };
  const search = query.trim();
  useEffect(() => {
    const timer = setTimeout(() => read(search, 1), search ? 180 : 0);
    const tickets = reads;
    return () => { clearTimeout(timer); tickets.current++; };
  }, [search]);
  return { query, setQuery, search, shown: list?.query === search ? list : undefined, loading, error, read };
}

/**
 * Picks existing projects to add to the open board, a page at a time and searchable. A project already on the board
 * shows as added and cannot be picked, and picks stop at the board's room. The dialog closes once the board saved
 * them; a refused add keeps it open with the reason.
 */
function ProjectPicker({ session, detail, cache, onClose }: { session: Session; detail: BoardDetail; cache: Cache; onClose(): void }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const { query, setQuery, search, shown, loading, error, read } = useProjectSearch();
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false), [refused, setRefused] = useState(false);
  useEffect(() => showMotionDialog(dialog.current!), []);
  const room = MAX_BOARD_REFERENCES - detail.projectIds.length;
  const fresh = picked.filter(id => !detail.projectIds.includes(id));
  const toggle = (id: string) => setPicked(current => current.includes(id) ? current.filter(item => item !== id) : fresh.length < room ? [...current, id] : current);
  const close = () => { if (!pending.current) onClose(); };
  const submit = async () => {
    if (pending.current || !fresh.length) return;
    pending.current = true; setBusy(true); setRefused(false);
    const saved = await session.add(fresh);
    pending.current = false; setBusy(false);
    if (saved) onClose(); else setRefused(true);
  };
  return <dialog ref={dialog} className="result-dialog modal board-project-picker" aria-labelledby="board-picker-heading"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}
    onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}>
    <div className="modal-head"><h2 id="board-picker-heading">从项目添加</h2><Button variant="ghost" size="icon-sm" aria-label="关闭窗口" disabled={busy} onClick={close}><Icon name="close" /></Button></div>
    <div className="dialog-content">
      <div className="board-picker-bar"><p>选择项目，加入其参考图；只引用，不复制。</p>
        <input className="workspace-project-search" type="search" aria-label="搜索项目" placeholder="搜索项目" value={query} onChange={event => setQuery(event.target.value)} /></div>
      <div className="board-picker-list">
        {shown?.items.length ? <ul className="board-picker-grid">{shown.items.map(project => {
          const added = detail.projectIds.includes(project.id), chosen = !added && picked.includes(project.id);
          return <li key={project.id}><button type="button" className="board-picker-card" aria-pressed={added ? undefined : chosen}
            disabled={added || busy || (!chosen && fresh.length >= room)} onClick={() => toggle(project.id)}>
            <LazyImage id={`${project.id}:${project.imageAsset ?? ""}`} alt="" load={() => referenceImage(cache, project.id, project.imageAsset)} />
            <span className="board-picker-title">{project.title}</span>
            <span className="board-picker-state">{added ? "已加入" : chosen ? <><Icon name="check" />已选</> : null}</span>
          </button></li>;
        })}</ul> : !error && <p role="status" className="hint">{loading || !shown ? "正在读取项目…" : search ? "没有匹配的项目" : "还没有项目"}</p>}
        {error && <p className="error" role="alert">{error}<Button variant="ghost" size="xs" onClick={() => read(search, shown ? shown.page + 1 : 1)}>重试</Button></p>}
        {shown && shown.items.length < shown.total && !error && <Button variant="outline" className="board-picker-more" disabled={loading} onClick={() => read(search, shown.page + 1)}>{loading ? "正在读取…" : "加载更多"}</Button>}
      </div>
      <p className="hint" role="status">{room <= 0 ? `灵感板已有 ${MAX_BOARD_REFERENCES} 张参考图` : fresh.length ? `已选 ${fresh.length} 个项目，还可加入 ${room - fresh.length} 张` : `还可加入 ${room} 张参考图`}</p>
      {refused && state.actionError && <p className="error" role="alert">{state.actionError}</p>}
      <div className="dialog-actions"><Button variant="outline" disabled={busy} onClick={close}>取消</Button>
        <Button disabled={busy || !fresh.length} aria-busy={busy} onClick={() => void submit()}>{busy ? "正在加入…" : fresh.length ? `加入 ${fresh.length} 个项目` : "加入"}</Button></div>
    </div>
  </dialog>;
}

function Runs({ session, detail, run, cache, connected, onOpenWork }: { session: Session; detail: BoardDetail; run?: Batch; cache: Cache; connected: boolean; onOpenWork(work: Work): Promise<void> }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const [compare, setCompare] = useState<{ item: BatchItem; generationId: string }>();
  if (!detail.runs.length) return <section className="board-runs" aria-label="运行记录"><div className="board-section-head"><h2>运行记录</h2></div><p className="hint">还没有运行记录。</p></section>;
  const summary = run && runSummary(run);
  // A run of many subjects shows its one reference once, and each item's subject on its results.
  const many = run?.direction === "subjects", reference = many ? run.items[0] : undefined;
  return <section className="board-runs" aria-label="运行记录">
    <div className="board-section-head"><h2>运行记录</h2>
      <SelectField label="" aria-label="选择运行" value={run?.id ?? ""} onChange={event => session.showRun(event.target.value)}>
        {detail.runs.map((item, index) => <option key={item.id} value={item.id}>{`第 ${item.ordinal ?? detail.runs.length - index} 次 · ${when(item.createdAt)} · ${MODE_LABELS[item.mode ?? "recreate"]}${item.direction === "subjects" ? " · 多个主体" : ""}${runActive(item) ? " · 进行中" : ""}`}</option>)}
      </SelectField></div>
    {run && summary && <>
      <div className="board-run-summary" role="status"><strong>{summary.status === "completed" && summary.failed ? "部分失败" : runStatus[summary.status]}</strong>
        <span>{summary.completed}/{summary.size} 项完成{summary.failed ? ` · ${summary.failed} 项失败` : ""}{summary.imageTotal ? ` · 图片 ${summary.images}/${summary.imageTotal}` : " · 只逆向"}</span>
        <span className="board-run-actions">{runActive(run) && <Button variant="outline" disabled={!connected || !!state.pending} aria-busy={state.pending === "cancel"} onClick={() => void session.cancelRun(run.id)}>{state.pending === "cancel" ? "正在取消…" : "取消剩余"}</Button>}
          {!runActive(run) && summary.failed > 0 && <Button variant="outline" disabled={!connected || !!state.pending} aria-busy={state.pending === "retry"} title="按当前设置重试失败项" onClick={() => void session.retry(run.id)}>{state.pending === "retry" ? "正在提交…" : "重试失败项"}</Button>}</span>
      </div>
      {reference && <div className="board-run-reference"><LazyImage id={`${run.id}:${reference.projectId}`} alt="这次运行的参考图" load={() => runReference(cache, run.id, reference.projectId)} />
        <span>这次运行的参考图 · {run.items.filter(item => item.status !== "rejected").length} 个主体各自配它逆向</span></div>}
      <ul className="board-results">{run.items.map(item => <li key={itemKey(item)} className="board-result" data-status={item.status}>
        <div className="board-result-images">{item.images?.length ? item.images.map(image => image.status === "completed" && item.jobId
          ? <button key={image.id} className="board-result-image" aria-label={`${many ? "对比主体、参考图与结果" : "对比参考图与结果"}：${item.title}`} onClick={() => setCompare({ item, generationId: image.id })}><LazyImage id={image.id} alt={`${item.title} · 生成结果`} load={() => resultImage(cache, item.jobId!, image.id)} /></button>
          : <span key={image.id} className="board-result-image board-result-pending" data-status={image.status}>{image.status === "running" ? image.stage || "生图中" : image.status === "failed" ? "生图失败" : "已取消"}</span>)
          : <span className="board-result-image board-result-pending">{runCellPhase(item)}</span>}
          {item.subject ? <LazyImage id={`s:${item.subject.asset}`} className="board-result-reference" alt={`主体：${item.title}`} load={() => runSubject(cache, run.id, item.subject!.asset)} />
            : <LazyImage id={`${run.id}:${item.projectId}`} className="board-result-reference" alt={`参考图：${item.title}`} load={() => runReference(cache, run.id, item.projectId)} />}</div>
        <div className="board-result-meta"><strong>{item.title}</strong><small>{runCellPhase(item)}</small>{item.error && <small className="task-error">{item.error}</small>}</div>
      </li>)}</ul>
    </>}
    {compare && run && <Compare run={run} item={compare.item} generationId={compare.generationId} cache={cache} connected={connected} onOpenWork={onOpenWork} onClose={() => setCompare(undefined)} />}
  </section>;
}

function Compare({ run, item, generationId, cache, connected, onOpenWork, onClose }: { run: Batch; item: BatchItem; generationId: string; cache: Cache; connected: boolean; onOpenWork(work: Work): Promise<void>; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [opening, setOpening] = useState(false), [error, setError] = useState("");
  useEffect(() => showMotionDialog(dialog.current!), []);
  const open = async () => {
    if (opening || !item.jobId) return;
    setOpening(true); setError("");
    try { await onOpenWork({ projectId: item.projectId, mode: run.mode ?? "recreate", jobId: item.jobId, generationId }); }
    catch (reason) { setError((reason as Error).message); setOpening(false); }
  };
  const subject = item.subject;
  return <dialog ref={dialog} className="gallery-preview board-compare" aria-label={`${subject ? "主体、参考与结果" : "参考与结果"}：${item.title}`} onCancel={event => { event.preventDefault(); onClose(); }}>
    <Button variant="ghost" size="icon-sm" className="preview-close absolute" aria-label="关闭对比" onClick={onClose}><Icon name="close" /></Button>
    <div className="board-compare-pair" data-count={subject ? 3 : 2}>
      {subject && <figure><LazyImage id={`s:${subject.asset}`} alt={`主体：${item.title}`} load={() => runSubject(cache, run.id, subject.asset)} /><figcaption>主体</figcaption></figure>}
      <figure><LazyImage id={`${run.id}:${item.projectId}`} alt={`参考图：${item.title}`} load={() => runReference(cache, run.id, item.projectId)} /><figcaption>参考</figcaption></figure>
      <figure><LazyImage id={generationId} alt={`${item.title} · 生成结果`} load={() => resultImage(cache, item.jobId!, generationId)} /><figcaption>结果</figcaption></figure>
    </div>
    <div className="board-compare-actions"><strong>{item.title}</strong>{error && <span className="error" role="alert">{error}</span>}
      <Button className="view-project" disabled={opening || !connected} onClick={() => void open()}>{opening ? "正在打开…" : "在工作台打开"}<Icon name="arrow" /></Button></div>
  </dialog>;
}

function RunPreview({ session }: { session: Session }) {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => showMotionDialog(dialog.current!), []);
  const preview = state.preview!;
  const rejected = preview.items.filter(item => !item.eligible);
  const busy = state.pending === "run", many = preview.direction === "subjects";
  return <dialog ref={dialog} className="result-dialog modal dialog-small board-preview" aria-labelledby="board-preview-title" onCancel={event => { event.preventDefault(); if (!busy) session.dismissPreview(); }}>
    <div className="modal-head"><h2 id="board-preview-title">运行灵感板 · {MODE_LABELS[preview.mode]}</h2><Button variant="ghost" size="icon-sm" aria-label="关闭窗口" disabled={busy} onClick={session.dismissPreview}><Icon name="close" /></Button></div>
    <div className="dialog-content">
      <p role="status">{many ? `将用 1 张参考图逆向 ${preview.reverses} 个主体` : `将逆向 ${preview.reverses} 张参考图`}{preview.images ? `，生成 ${preview.images} 张图片` : "，不生图"}。</p>
      <p className="hint">逆向模型：{preview.model} · 最多同时逆向 {MAX_BATCH_REVERSES} 个，这次运行的逆向全部结束后才开始生图。结果只进入{many ? "参考图项目" : "各项目"}的历史版本。</p>
      {rejected.length > 0 && <ul className="batch-checks">{rejected.map(item => <li key={`${item.projectId}:${item.subject?.asset ?? ""}`}><strong>{item.title}</strong><span>{item.error || "暂不能运行"}</span></li>)}</ul>}
      {state.actionError && <p className="error" role="alert">{state.actionError}</p>}
      <div className="dialog-actions"><Button variant="outline" disabled={busy} onClick={session.dismissPreview}>取消</Button>
        <Button disabled={busy || !preview.reverses} aria-busy={busy} onClick={() => void session.run()}>{busy ? "正在提交…" : `开始运行 ${preview.reverses} ${many ? "个主体" : "张"}`}</Button></div>
    </div>
  </dialog>;
}

