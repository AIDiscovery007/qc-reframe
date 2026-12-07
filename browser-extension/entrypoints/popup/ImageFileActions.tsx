import { useRef, useState } from "react";
import { request } from "../../lib/client";
import Icon from "./Icon";

export default function ImageFileActions({ jobId, generationId, disabled, compact = false, iconOnly = false }: { jobId: string; generationId?: string; disabled: boolean; compact?: boolean; iconOnly?: boolean }) {
  const pending = useRef(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const act = async (action: "open" | "reveal") => {
    if (pending.current || disabled || !generationId) return;
    pending.current = true;
    setBusy(action); setError("");
    try {
      await request({ type: "alchemy:generation-file-action", id: jobId, generationId, action });
    } catch (error) { setError((error as Error).message); }
    finally { pending.current = false; setBusy(""); }
  };
  return <>
    <button className={`outline-button secondary${iconOnly ? " result-icon-action" : ""}`} aria-label="打开图片" title="打开图片" disabled={disabled || !!busy} aria-busy={busy === "open"} onClick={() => void act("open")}><Icon name="image" />{!iconOnly && "打开图片"}</button>
    <button className={`outline-button secondary${compact ? " result-icon-action" : ""}`} aria-label="在文件夹中显示" title="在文件夹中显示" disabled={disabled || !!busy} aria-busy={busy === "reveal"} onClick={() => void act("reveal")}><Icon name="history" />{!compact && "在文件夹中显示"}</button>
    {error && <p className="image-file-notice error" role="alert">{error}</p>}
  </>;
}
