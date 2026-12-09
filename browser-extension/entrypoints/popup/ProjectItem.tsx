import { useEffect, useRef, useState } from "react";
import { request } from "../../lib/client";
import type { ImageThumbnail, ProjectSummary } from "../../lib/types";
import Icon from "./Icon";
import { Button } from "./ui/button";

export default function ProjectItem({ project, disabled, selected, onSelect, onDelete, onOpen, onSetHidden, selectable = true }: {
  project: ProjectSummary; disabled: boolean; selected: boolean;
  onSelect(): void; onDelete(): void; onOpen(): void; onSetHidden(): void;
  selectable?: boolean;
}) {
  const element = useRef<HTMLDivElement>(null);
  const [thumbnail, setThumbnail] = useState<ImageThumbnail>();
  const image = thumbnail?.image || "";
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setThumbnail(undefined);
    setFailed(false);
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void request<ImageThumbnail>({ type: "alchemy:project-thumbnail", id: project.id, reference: false }).then(
        value => { if (!cancelled) { setThumbnail(value); setFailed(false); } },
        () => { if (!cancelled) setFailed(true); },
      );
    });
    if (element.current) observer.observe(element.current);
    return () => { cancelled = true; observer.disconnect(); };
  }, [project.id, project.cover?.generationId]);
  const meta = `${project.jobCount ? `${project.jobCount} 次逆向` : "待逆向"}${project.busy ? " · 任务进行中" : ""}${project.hidden ? " · 已隐藏" : ""}`;
  const visibilityButton = <Button variant="ghost" size="xs" className="project-visibility-action" disabled={disabled} onClick={onSetHidden}
    aria-label={`${project.hidden ? "恢复" : "隐藏"}项目：${project.title}`}>{project.hidden ? "恢复" : "隐藏"}</Button>;
  let source = "上传参考图";
  try { source = new URL(project.sourceUrl).hostname.replace(/^www\./, "") || source; } catch { /* Local uploads have no website. */ }
  return <div ref={element} className="workspace-project-card" role="listitem" data-selected={selected}>
    {selectable && <input className="project-checkbox" type="checkbox" checked={selected} disabled={disabled}
      aria-label={`选择项目：${project.title}`} title="选择项目" onChange={onSelect} />}
    <button className="workspace-project-open" disabled={disabled} onClick={onOpen} aria-label={`打开项目：${project.title}`}>
      <div className="workspace-project-cover">{image ? <img src={image} alt={project.title} decoding="async" /> : <span>{failed ? "封面暂不可用" : "正在读取封面…"}</span>}</div>
      <div className="workspace-project-info"><strong>{project.title}</strong><small>{source} · {meta}</small>
        <small className="workspace-project-updated">更新于 {new Date(project.updatedAt).toLocaleString("zh-CN")}</small></div>
    </button>
    <div className="workspace-project-actions">
      {visibilityButton}
      <Button variant="ghost" size="icon-sm" className="text-muted-foreground hover:text-destructive-foreground" disabled={disabled || project.busy} onClick={onDelete}
        title={project.busy ? "任务结束后可删除" : "删除项目"} aria-label={`删除项目：${project.title}`}><Icon name="trash" /></Button>
    </div>
  </div>;
}
