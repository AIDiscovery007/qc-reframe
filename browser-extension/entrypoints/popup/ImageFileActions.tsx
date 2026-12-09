import { useRef, useState } from "react";
import { request } from "../../lib/client";
import Icon from "./Icon";
import { Button } from "./ui/button";

export default function ImageFileActions({ jobId, generationId, disabled }: { jobId: string; generationId?: string; disabled: boolean }) {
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
    <Button variant="ghost" size="icon-sm" aria-label="打开图片" title="打开图片" disabled={disabled || !!busy} aria-busy={busy === "open"} onClick={() => void act("open")}><Icon name="image" /></Button>
    <Button variant="ghost" size="icon-sm" aria-label="在文件夹中显示" title="在文件夹中显示" disabled={disabled || !!busy} aria-busy={busy === "reveal"} onClick={() => void act("reveal")}><Icon name="history" /></Button>
    {error && <p className="image-file-notice error" role="alert">{error}</p>}
  </>;
}
