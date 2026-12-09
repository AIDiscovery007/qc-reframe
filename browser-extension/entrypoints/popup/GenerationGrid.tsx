import { useEffect, useState, type ReactNode } from "react";
import { request } from "../../lib/client";
import { expectedRatio } from "../../lib/generation-grid";
import { groupProgress, isQueued, QUEUED_STAGE, type GenerationGroup } from "../../lib/generation-groups.ts";
import type { Generation } from "../../lib/types";
import { BoardNode, useBoard } from "../workspace/EditorBoard";
import LoadingEffect from "../workspace/LoadingEffect";

const statusText = { running: "生成中", completed: "已完成", failed: "失败", cancelled: "已取消" } as const;

// Thumbnails already read, with their pixel size, by job and generation: reopening a project shows its results at once,
// in their real shape, instead of reading every one again. Bounded; the oldest entries go first.
type Thumbnail = { image: string; size?: { width: number; height: number } };
const thumbnails = new Map<string, Thumbnail>(), THUMBNAILS = 240;
const remember = (key: string, value: Thumbnail) => {
  thumbnails.delete(key); thumbnails.set(key, value);
  if (thumbnails.size > THUMBNAILS) thumbnails.delete(thumbnails.keys().next().value!);
};

/**
 * One generation group on the board: a frame of its images (a lone image has no frame), each filling in as soon as it
 * finishes. Every image is a native button; the selected one carries `selection` (its object bar) and `effect`.
 * Delete or Backspace on the group (outside a text field) asks to delete it; whether it may is the owner's rule.
 */
export default function GenerationGrid({ jobId, group, index, size, selectedId, selection, effect, onSelect, onDelete }: {
  jobId: string; group: GenerationGroup<Generation>; index: number; size: string; selectedId?: string; selection?: ReactNode; effect?: ReactNode; onSelect(id: string): void; onDelete?(): void;
}) {
  const [returned, setReturned] = useState(() => group.items.map(item => thumbnails.get(`${jobId}:${item.id}`)?.size).find(Boolean));
  const board = useBoard(), id = `output:${group.id}`;
  const progress = groupProgress(group.items), framed = group.size > 1;
  const ratio = expectedRatio(group.items[0], returned);
  const label = `第 ${index + 1} 次 · ${group.size} 张 · ${size}${progress.running ? ` · 生成中 ${progress.completed}/${progress.size}` : ""}`;
  return <BoardNode id={id} label={label} className={`generation-grid${framed ? " editor-group" : ""}`} data-cols={Math.min(group.size, 4)}
    role="group" aria-label={`第 ${index + 1} 次生成的 ${group.size} 张图片`} data-reminder-task={framed && progress.status !== "running" ? group.id : undefined}
    onKeyDown={event => {
      if (!onDelete || (event.key !== "Delete" && event.key !== "Backspace") || event.defaultPrevented) return;
      if ((event.target as HTMLElement).closest("input, textarea, select, [contenteditable], dialog")) return;
      event.preventDefault(); onDelete();
    }}>
    {group.items.map((item, position) => <GridCell key={item.id} jobId={jobId} generation={item} index={position} ratio={ratio} selected={item.id === selectedId} ringed={item.id === selectedId && board.selected === id}
      reminderTask={framed ? undefined : item.id} onSelect={() => onSelect(item.id)} onLoaded={size => setReturned(current => current || size)}>
      {item.id === selectedId && <>{effect}{selection}</>}
    </GridCell>)}
  </BoardNode>;
}

function GridCell({ jobId, generation, index, ratio, selected, ringed, reminderTask, onSelect, onLoaded, children }: {
  jobId: string; generation: Generation; index: number; ratio: number; selected: boolean; ringed: boolean; reminderTask?: string; onSelect(): void; onLoaded(size: { width: number; height: number }): void; children?: ReactNode;
}) {
  const key = `${jobId}:${generation.id}`;
  const [thumbnail, setThumbnail] = useState(() => generation.status === "completed" ? thumbnails.get(key)?.image || "" : "");
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (generation.status !== "completed" || thumbnails.has(key)) return;
    let cancelled = false;
    void request<{ image: string }>({ type: "alchemy:generation-thumbnail", id: jobId, generationId: generation.id }).then(
      value => { remember(key, { image: value.image }); if (!cancelled) setThumbnail(value.image); },
      () => { if (!cancelled) setUnavailable(true); },
    );
    return () => { cancelled = true; };
  }, [jobId, generation.id, generation.status, key]);
  const queued = isQueued(generation);
  const status = generation.status === "completed" && unavailable ? "图片不可用" : queued ? QUEUED_STAGE : statusText[generation.status];
  const note = generation.status === "failed" ? generation.error || "生成失败" : generation.status === "cancelled" ? "已取消" : unavailable ? "图片不可用" : "读取中";
  return <div className="editor-tile" data-selected={ringed}>
    <button type="button" className="generation-cell" data-status={generation.status} data-generation-id={generation.id} data-reminder-task={reminderTask} aria-pressed={selected} onClick={onSelect}
      aria-label={`查看第 ${index + 1} 张图片，${status}`} title={generation.error || generation.stage} style={{ width: `calc(var(--tile) * ${ratio})` }}>
      {thumbnail ? <img src={thumbnail} alt="" draggable={false} onLoad={event => {
        const size = { width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight };
        remember(key, { image: thumbnail, size }); onLoaded(size);
      }} />
        : generation.status === "running" ? <><LoadingEffect className="generation-cell-pending" />{queued && <span className="generation-cell-note generation-cell-queued" aria-hidden="true">{QUEUED_STAGE}</span>}</>
        : <span className="generation-cell-note">{note}</span>}
    </button>
    {children}
  </div>;
}
