import { showMotionDialog } from "../../lib/motion-dialog";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import type { Batch, ProjectSummary } from "../../lib/types";
import BatchRecreate from "./BatchRecreate";
import AddToBoard from "../workspace/AddToBoard";
import ProjectItem from "./ProjectItem";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "./ui/table";
import Icon from "./Icon";
import { Button } from "./ui/button";
import { Toggle } from "./ui/toggle";
import { Pagination, PaginationContent, PaginationEllipsis, PaginationItem, PaginationLink } from "./ui/pagination";
import { ChevronLeftIcon, ChevronRightIcon, EyeIcon, EyeOffIcon, ImagePlusIcon } from "lucide-react";
import { pageWindow } from "../../lib/page-window";
import { segment } from "./segmented";

// Matches the squeeze transition in project-library.css.
const squeezeMs = 320;

export default function ProjectHistory({ generationModel, projects, busy, onOpen, onDelete, searchTarget, page, total, pageSize, search, status, loading, loadError, onPage, onSearch, onStatus, onRetry, showHidden, hiddenProjectIds, onSetHidden, batchDisabled = false, pixelSize = false, onTasks, onOpenBoard }: {
  generationModel?: string; batchDisabled?: boolean; pixelSize?: boolean; onTasks?(): void;
  /** Opens a mood board after projects were added to it. */
  onOpenBoard?(boardId: string): void;
  page: number; total: number; pageSize: number; search: string; loading: boolean; loadError: string;
  status?: "unstarted"; onStatus(value: "unstarted" | undefined): void;
  onPage(page: number): void; onSearch(value: string): void; onRetry(): void;
  projects: ProjectSummary[]; busy: boolean; onOpen(project: ProjectSummary): void;
  onDelete(ids: string[]): Promise<void>;
  showHidden: boolean; hiddenProjectIds: string[]; onSetHidden(ids: string[], hidden: boolean): Promise<string[]>;
  searchTarget?: HTMLElement | null;
}) {
  const [view, setView] = useState<"grid" | "list">(() => {
    try { return localStorage.getItem("reframe:project-view") === "list" ? "list" : "grid"; }
    catch { return "grid"; }
  });
  // Checked projects across pages: paging keeps them; another search, filter or hidden scope clears them.
  const [selected, setSelected] = useState<ProjectSummary[]>([]);
  const [batchProjects, setBatchProjects] = useState<ProjectSummary[]>();
  const [batchStarted, setBatchStarted] = useState(false);
  const [boardProjects, setBoardProjects] = useState<string[]>();
  const [addedBoard, setAddedBoard] = useState<string>();
  const [pending, setPending] = useState<ProjectSummary[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [visibilityAction, setVisibilityAction] = useState<boolean>();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const selectAll = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const taskButton = useRef<HTMLButtonElement>(null);
  const restoreBatchFocus = useRef(false);
  const visible = projects;
  const pages = Math.max(1, Math.ceil(total / pageSize)), paged = pages > 1 || page > 1;
  const unavailable = busy || loading || !!loadError;
  const listView = view === "list";
  const changeView = (value: "grid" | "list") => {
    setView(value);
    try { localStorage.setItem("reframe:project-view", value); }
    catch { /* Keep switching available when browser storage is unavailable. */ }
  };
  // Another page starts without a notice or open batch; another search, filter or hidden scope also drops the selection.
  const [listing, setListing] = useState({ page, search, status, showHidden });
  if (listing.page !== page || listing.search !== search || listing.status !== status || listing.showHidden !== showHidden) {
    if (listing.search !== search || listing.status !== status || listing.showHidden !== showHidden) setSelected([]);
    setListing({ page, search, status, showHidden });
    setNotice(""); setBatchProjects(undefined); setBatchStarted(false); setAddedBoard(undefined);
  }
  useEffect(() => {
    if (batchProjects || !restoreBatchFocus.current) return;
    restoreBatchFocus.current = false;
    (taskButton.current || heading.current)?.focus({ preventScroll: true });
  }, [batchProjects, batchStarted]);
  const eligible = visible;
  // A checked project on this page uses its fresh summary (busy, hidden); others keep the one from when they were checked.
  const checked = selected.map(project => visible.find(item => item.id === project.id) || project);
  const isChecked = (id: string) => selected.some(project => project.id === id);
  const pageChecked = eligible.filter(project => isChecked(project.id)).length;
  const drop = (ids: string[]) => setSelected(previous => previous.filter(project => !ids.includes(project.id)));
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = pageChecked > 0 && pageChecked < eligible.length;
  }, [pageChecked, eligible.length]);
  useEffect(() => {
    if (!pending.length) return;
    const closeDialog = showMotionDialog(dialog.current!);
    cancel.current?.focus({ preventScroll: true });
    return closeDialog;
  }, [pending]);
  const confirm = (items: ProjectSummary[]) => { setError(""); setNotice(""); setPending(items); };
  const started = (batch: Batch) => {
    restoreBatchFocus.current = true;
    const accepted = batch.items.filter(item => item.status !== "rejected").map(item => item.projectId);
    drop(accepted);
    setNotice(`已受理 ${accepted.length} 个项目`);
    setError(batch.items.filter(item => item.status === "rejected" && (showHidden || !hiddenProjectIds.includes(item.projectId))).map(item => `${item.title}：${item.error || "未受理"}`).join("；"));
    setBatchStarted(accepted.length > 0);
    setBatchProjects(undefined);
    onRetry();
  };
  const remove = async () => {
    try {
      await onDelete(pending.map((project) => project.id));
      drop(pending.map(project => project.id));
      setNotice(`已删除 ${pending.length} 个项目`);
      dialog.current?.close();
      setPending([]);
      heading.current?.focus();
    } catch (error) { setError((error as Error).message); }
  };
  const setHidden = async (hidden: boolean, items = checked) => {
    setError(""); setNotice("");
    setVisibilityAction(hidden);
    const ids = items.filter(project => !!project.hidden !== hidden).map(project => project.id);
    try {
      const updated = await onSetHidden(ids, hidden);
      drop(updated);
      const remaining = ids.filter(id => !updated.includes(id)).length;
      if (remaining) setError(`还有 ${remaining} 个项目未更新，请重试。`);
    } catch (error) { setError((error as Error).message); }
    finally { setVisibilityAction(undefined); }
  };
  const selectAllBox = <input ref={selectAll} className="project-checkbox" type="checkbox" aria-label="选择本页" title="选择本页"
    checked={!!eligible.length && pageChecked === eligible.length} disabled={unavailable || !eligible.length}
    onChange={(event) => setSelected(previous => [...previous.filter(project => !eligible.some(item => item.id === project.id)), ...event.target.checked ? eligible : []])} />;
  // Checked projects put the batch actions beside the pager. It is all layout, never transforms: the batch island grows from zero
  // width while the pager's other page numbers and labels collapse in place, on the same curve, so the dock squeezes smoothly.
  // Unchecking keeps the island mounted (inert, last count) while it shrinks back to nothing, then removes it.
  const compact = !!checked.length;
  const [barShown, setBarShown] = useState(compact);
  const [barCount, setBarCount] = useState(checked.length);
  if (compact && !barShown) setBarShown(true);
  if (compact && barCount !== checked.length) setBarCount(checked.length);
  const leaving = barShown && !compact;
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setBarShown(false), matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : squeezeMs);
    return () => clearTimeout(timer);
  }, [leaving]);
  const countLabel = <><span className="project-batch-wide">已选 </span><span className="history-selection-count">{compact ? checked.length : barCount}</span></>;
  const items = visible.map((project) => <ProjectItem key={project.id} project={project} row={listView} disabled={unavailable} selected={isChecked(project.id)}
    onSelect={() => isChecked(project.id) ? drop([project.id]) : setSelected(previous => [...previous, project])}
    onOpen={() => onOpen(project)} onSetHidden={() => void setHidden(!project.hidden, [project])} onDelete={() => confirm([project])} />);
  const searchInput = <input className="workspace-project-search" aria-label="搜索项目" type="search" value={search} maxLength={200} placeholder={status ? "搜索待逆向项目" : "搜索全部项目"} disabled={busy}
        onChange={(event) => { onSearch(event.target.value); setSelected([]); }} />;
  const statusFilter = <div className="project-status-filter segmented" role="group" aria-label="项目状态筛选">
      <Toggle size="sm" className={segment} pressed={!status} disabled={busy} onClick={() => onStatus(undefined)}>全部</Toggle>
      <Toggle size="sm" className={segment} pressed={status === "unstarted"} disabled={busy} onClick={() => onStatus("unstarted")}>待逆向</Toggle>
    </div>;
  return <section className="history workspace-project-library">
    <h2 ref={heading} className="workspace-library-heading" tabIndex={-1}>项目记录</h2>
    <div className="workspace-library-controls">
    <div className="workspace-library-toolbar">
      {statusFilter}
      <div className="workspace-library-actions">{searchTarget ? createPortal(searchInput, searchTarget) : searchInput}
      <div className="workspace-project-view segmented" role="group" aria-label="项目显示方式">
        <Toggle size="sm" className={segment} aria-label="卡片视图" pressed={view === "grid"} onClick={() => changeView("grid")}><Icon name="grid" />卡片</Toggle>
        <Toggle size="sm" className={segment} aria-label="列表视图" pressed={view === "list"} onClick={() => changeView("list")}><Icon name="list" />列表</Toggle>
      </div>
      </div>
    </div>
    </div>
    <div className="workspace-library-content" data-paged={paged || !!checked.length || undefined} tabIndex={0} role="region" aria-label="项目内容">
    <p className="history-notice" role="status">{notice}</p>
    {batchStarted && onTasks && <Button variant="ghost" size="xs" ref={taskButton} onClick={onTasks}>查看任务</Button>}
    {addedBoard && onOpenBoard && <Button variant="ghost" size="xs" onClick={() => onOpenBoard(addedBoard)}>打开灵感板</Button>}
    {error && !pending.length && <p className="error" role="alert">{error}</p>}
    {!loading && !loadError && !projects.length && !search.trim() && <p className="muted">{status ? "暂无待逆向项目。" : "暂无可见项目。"}</p>}
    {!loading && !loadError && !visible.length && !!search.trim() && <p className="muted">{status ? "没有匹配的待逆向项目。" : "没有匹配的项目。"}</p>}
    <div className="project-page-status" role="status" aria-live="polite">{loading ? `正在读取第 ${page} 页…` : loadError ? "项目读取失败" : total ? `共 ${total} 个${status ? "待逆向" : ""}项目` : ""}</div>
    {loadError && <div className="error" role="alert">{loadError}<Button variant="ghost" size="xs" onClick={onRetry}>重试</Button></div>}
    {listView && !!items.length ? <Table className="workspace-project-table" aria-label="项目" aria-busy={loading} data-loading={loading}>
      <colgroup><col className="workspace-project-select" /><col /><col className="workspace-project-source" /><col className="workspace-project-status" />
        <col className="workspace-project-time" /><col className="workspace-project-row-actions" /></colgroup>
      <TableHeader><TableRow>
        <TableHead className="workspace-project-select">{selectAllBox}</TableHead>
        <TableHead>项目</TableHead><TableHead className="workspace-project-source">来源</TableHead><TableHead className="workspace-project-status">状态</TableHead>
        <TableHead className="workspace-project-time">更新时间</TableHead><TableHead className="workspace-project-row-actions" aria-label="操作" />
      </TableRow></TableHeader>
      <TableBody>{items}</TableBody>
    </Table>
      : <div className={listView ? "workspace-project-list" : "workspace-project-grid"} role="list" aria-label="项目" aria-busy={loading} data-loading={loading}>{items}</div>}
    </div>
    {(paged || barShown) && <div className="project-dock">
      {paged && <div className="project-pager-shell"><Pagination className="project-pagination w-fit" aria-label="项目分页">
      <PaginationContent>
        <PaginationItem><Button variant="ghost" size="sm" aria-label="上一页" disabled={busy || page <= 1} onClick={() => onPage(page - 1)}><ChevronLeftIcon /><span className="project-pager-label max-sm:hidden" data-collapsed={compact || undefined}>上一页</span></Button></PaginationItem>
        {pageWindow(page, pages).map((slot, index) => <PaginationItem key={slot === "gap" ? `gap-${index}` : slot} className="project-pager-slot"
          data-collapsed={(compact && slot !== page) || undefined} inert={compact && slot !== page} aria-hidden={(compact && slot !== page) || undefined}>{slot === "gap" ? <PaginationEllipsis />
          : <PaginationLink isActive={slot === page} aria-label={`第 ${slot} 页`} render={<Button type="button" variant={slot === page ? "outline" : "ghost"} size="icon-sm" disabled={busy && slot !== page} onClick={() => { if (slot !== page) onPage(slot); }} />}>{slot}</PaginationLink>}</PaginationItem>)}
        <PaginationItem><Button variant="ghost" size="sm" aria-label="下一页" disabled={busy || page >= pages} onClick={() => onPage(page + 1)}><span className="project-pager-label max-sm:hidden" data-collapsed={compact || undefined}>下一页</span><ChevronRightIcon /></Button></PaginationItem>
      </PaginationContent>
    </Pagination></div>}
    {barShown && <div className="project-batch-bar" data-leaving={leaving || undefined} inert={leaving} aria-hidden={leaving || undefined} role="toolbar" aria-label="批量操作">
      {listView ? <span className="project-batch-count">{countLabel}</span> : <label className="project-batch-count">{selectAllBox}{countLabel}</label>}
      <Button size="sm" className="primary-action" aria-label="批量完整复刻" disabled={unavailable || batchDisabled} onClick={() => setBatchProjects([...checked])}>
        <span><span className="project-batch-wide">批量完整</span>复刻</span></Button>
      <Button variant="ghost" size="sm" aria-label="加入灵感板" disabled={unavailable} onClick={() => { setNotice(""); setAddedBoard(undefined); setBoardProjects(checked.map(project => project.id)); }}>
        <ImagePlusIcon /><span className="project-batch-wide">加入灵感板</span></Button>
      <Button variant="ghost" size="sm" aria-label="隐藏所选" aria-busy={visibilityAction === true || undefined} disabled={unavailable || !checked.some(project => !project.hidden)} onClick={() => void setHidden(true)}>
        <EyeOffIcon /><span className="project-batch-wide">隐藏</span></Button>
      {showHidden && <Button variant="ghost" size="sm" aria-label="恢复所选" aria-busy={visibilityAction === false || undefined} disabled={unavailable || !checked.some(project => project.hidden)} onClick={() => void setHidden(false)}>
        <EyeIcon /><span className="project-batch-wide">恢复</span></Button>}
      <Button variant="ghost" size="sm" aria-label="删除所选" className="text-destructive-foreground" disabled={unavailable || checked.some(project => project.busy)} onClick={() => confirm(checked)}>
        <Icon name="trash" /><span className="project-batch-wide">删除</span></Button>
    </div>}
    </div>}
    {boardProjects && <AddToBoard projectIds={boardProjects} onClose={() => setBoardProjects(undefined)} onAdded={(board, added) => {
      setBoardProjects(undefined); setSelected([]); setAddedBoard(board.id);
      setNotice(added ? `已把 ${added} 张参考图加入灵感板「${board.name}」` : `所选项目已在灵感板「${board.name}」里`);
    }} />}
    {batchProjects && <BatchRecreate generationModel={generationModel} pixelSize={pixelSize} projects={batchProjects} showHidden={showHidden} hiddenProjectIds={hiddenProjectIds} onClose={() => setBatchProjects(undefined)} onStarted={started} />}
    <dialog ref={dialog} className="result-dialog modal dialog-small" aria-labelledby="delete-title" aria-describedby="delete-description"
      onCancel={(event) => { event.stopPropagation(); event.preventDefault(); if (!busy) setPending([]); }}
      onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}>
      <div className="modal-head">
      <h2 id="delete-title">{pending.length === 1 ? "删除这个项目？" : `删除 ${pending.length} 个项目？`}</h2>
      <Button variant="ghost" size="icon-sm" disabled={busy} aria-label="关闭窗口" onClick={() => setPending([])}><Icon name="close" /></Button></div>
      <div className="dialog-content">
      {pending.length === 1 && <strong className="delete-project-name">{pending[0]?.title}</strong>}
      <p id="delete-description">将删除提示词、生成记录和图片，无法撤销。</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <Button variant="outline" ref={cancel} disabled={busy} onClick={() => setPending([])}>取消</Button>
        <Button variant="destructive" className="danger-fill" disabled={busy} onClick={() => void remove()}>{busy ? "正在删除…" : "确认删除"}</Button>
      </div>
      </div>
    </dialog>
  </section>;
}
