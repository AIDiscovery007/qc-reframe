import { useEffect, useRef, useState } from "react";
import { request } from "../../lib/client";
import { expectedRatio, gridLayout } from "../../lib/generation-grid";
import { isQueued, QUEUED_STAGE } from "../../lib/generation-groups.mjs";
import type { Generation } from "../../lib/types";

type Size = { width: number; height: number };
const GAP = 8;
const statusText = { running: "生成中", completed: "已完成", failed: "失败", cancelled: "已取消" } as const;

/**
 * The images of one group, each filling in as soon as it finishes. Rows and columns follow the canvas size and the expected
 * ratio; every image is a native button that opens it alone. Running images show a static placeholder, never WebGL; one that
 * waits for a generation slot also says so.
 */
export default function GenerationGrid({ jobId, items, focusId, reminderTask, onOpen }: {
  jobId: string; items: Generation[]; focusId?: string; reminderTask?: string; onOpen(id: string): void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Size>({ width: 0, height: 0 });
  const [returned, setReturned] = useState<Size>();
  useEffect(() => {
    const node = element.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      setBox(current => current.width === width && current.height === height ? current : { width, height });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    // Coming back from one image returns focus to that image's cell.
    if (focusId) element.current?.querySelector<HTMLButtonElement>(`[data-generation-id="${focusId}"]`)?.focus();
  }, [focusId]);
  const { columns, rows, cellWidth, cellHeight } = gridLayout({ count: items.length, ...box, ratio: expectedRatio(items[0], returned), gap: GAP });
  const track = (size: number) => size ? `${size}px` : "minmax(0, 1fr)";
  return <div ref={element} className="generation-grid" role="group" aria-label={`本次生成的 ${items.length} 张图片`} data-reminder-task={reminderTask}
    style={{ gridTemplateColumns: `repeat(${columns}, ${track(cellWidth)})`, gridTemplateRows: `repeat(${rows}, ${track(cellHeight)})`, gap: GAP }}>
    {items.map((item, index) => <GridCell key={item.id} jobId={jobId} generation={item} index={index}
      onOpen={() => onOpen(item.id)} onLoaded={size => setReturned(current => current || size)} />)}
  </div>;
}

function GridCell({ jobId, generation, index, onOpen, onLoaded }: {
  jobId: string; generation: Generation; index: number; onOpen(): void; onLoaded(size: Size): void;
}) {
  const [thumbnail, setThumbnail] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (generation.status !== "completed") return;
    let cancelled = false;
    void request<{ image: string }>({ type: "alchemy:generation-thumbnail", id: jobId, generationId: generation.id }).then(
      value => { if (!cancelled) setThumbnail(value.image); },
      () => { if (!cancelled) setUnavailable(true); },
    );
    return () => { cancelled = true; };
  }, [jobId, generation.id, generation.status]);
  const queued = isQueued(generation);
  const status = generation.status === "completed" && unavailable ? "图片不可用" : queued ? QUEUED_STAGE : statusText[generation.status];
  const note = generation.status === "failed" ? generation.error || "生成失败" : generation.status === "cancelled" ? "已取消" : unavailable ? "图片不可用" : "读取中";
  return <button type="button" className="generation-cell" data-status={generation.status} data-generation-id={generation.id} onClick={onOpen}
    aria-label={`查看第 ${index + 1} 张图片，${status}`} title={generation.error || generation.stage}>
    {thumbnail ? <img src={thumbnail} alt="" onLoad={event => onLoaded({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
      : generation.status === "running" ? <><span className="static-effect generation-cell-pending" aria-hidden="true" />{queued && <span className="generation-cell-note generation-cell-queued" aria-hidden="true">{QUEUED_STAGE}</span>}</>
      : <span className="generation-cell-note">{note}</span>}
    <small aria-hidden="true">{index + 1}</small>
  </button>;
}
