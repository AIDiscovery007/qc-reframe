import { showMotionDialog } from "../../lib/motion-dialog";
import { useEffect, useRef } from "react";
import Icon from "../popup/Icon";
import { Button } from "../popup/ui/button";

export default function NewProject({ busy, error, onUpload, onClose }: { busy: boolean; error: string; onUpload(): void; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    return showMotionDialog(element);
  }, []);
  return <dialog ref={dialog} className="result-dialog modal dialog-small" aria-label="从一张参考图开始" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="modal-head"><h2>从一张参考图开始</h2><Button variant="ghost" size="icon-sm" disabled={busy} aria-label="关闭窗口" onClick={onClose}><Icon name="close" /></Button></div>
    <div className="dialog-content"><Button disabled={busy} onClick={onUpload}><Icon name="plus" />{busy ? "正在读取参考图…" : "上传参考图"}</Button>{error && <div className="error" role="alert">{error}</div>}</div>
  </dialog>;
}
