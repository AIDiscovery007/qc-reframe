import { useEffect, useRef, useState } from "react";
import { request } from "../../lib/client";
import { showMotionDialog } from "../../lib/motion-dialog";
import { MAX_BOARD_NAME, MAX_BOARD_REFERENCES } from "../../lib/boards.ts";
import type { Board, BoardDetail } from "../../lib/types";
import SelectField from "../popup/SelectField";
import Icon from "../popup/Icon";
import { Button } from "../popup/ui/button";

/**
 * Adds projects to a mood board, an existing one or a new one. Projects already on the board are skipped; the board
 * keeps at most `MAX_BOARD_REFERENCES` references.
 */
export default function AddToBoard({ projectIds, onClose, onAdded }: { projectIds: string[]; onClose(): void; onAdded(board: BoardDetail, added: number): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [boards, setBoards] = useState<Board[]>();
  const [choice, setChoice] = useState("new"), [name, setName] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => showMotionDialog(dialog.current!), []);
  useEffect(() => {
    let alive = true;
    request<Board[]>({ type: "alchemy:boards" }).then(values => {
      if (!alive) return;
      setBoards(values);
      if (values.length) setChoice(values[0]!.id);
    }, reason => { if (alive) { setBoards([]); setError((reason as Error).message); } });
    return () => { alive = false; };
  }, []);
  const board = boards?.find(item => item.id === choice);
  const fresh = board ? projectIds.filter(id => !board.projectIds.includes(id)).length : projectIds.length;
  const full = board ? board.projectIds.length + fresh > MAX_BOARD_REFERENCES : projectIds.length > MAX_BOARD_REFERENCES;
  const submit = async () => {
    if (pending.current || full || (!board && !name.trim())) return;
    pending.current = true; setBusy(true); setError("");
    try {
      const saved = board ? await request<BoardDetail>({ type: "alchemy:board-add", id: board.id, projectIds })
        : await request<BoardDetail>({ type: "alchemy:board-create", name: name.trim(), projectIds });
      onAdded(saved, fresh);
    } catch (reason) { setError((reason as Error).message); }
    finally { pending.current = false; setBusy(false); }
  };
  return <dialog ref={dialog} className="result-dialog modal dialog-small add-to-board" aria-labelledby="add-to-board-title"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!pending.current) onClose(); }}
    onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}>
    <div className="modal-head"><h2 id="add-to-board-title">加入灵感板</h2><Button variant="ghost" size="icon-sm" aria-label="关闭窗口" disabled={busy} onClick={onClose}><Icon name="close" /></Button></div>
    <form className="dialog-content" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <p>{projectIds.length === 1 ? "加入参考图。" : `加入 ${projectIds.length} 个项目的参考图。`}只引用，不复制图片。</p>
      {!boards ? <p role="status" className="hint">正在读取灵感板…</p> : <>
        <SelectField label="灵感板" aria-label="选择灵感板" value={choice} disabled={busy} onChange={event => setChoice(event.target.value)}>
          {boards.map(item => <option key={item.id} value={item.id}>{`${item.name}（${item.projectIds.length} 张）`}</option>)}
          <option value="new">新建灵感板…</option>
        </SelectField>
        {!board && <label className="board-name-field"><span>新灵感板名称</span><input autoFocus maxLength={MAX_BOARD_NAME} value={name} disabled={busy} placeholder="例如：夏日海边" onChange={event => setName(event.target.value)} /></label>}
        {board && <p className="hint" role="status">{fresh ? `将加入 ${fresh} 张参考图` : "这些项目已经都在这个灵感板里"}</p>}
        {full && <p className="error" role="alert">一个灵感板最多 {MAX_BOARD_REFERENCES} 张参考图</p>}
      </>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="dialog-actions"><Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button type="submit" disabled={busy || !boards || full || (board ? !fresh : !name.trim())} aria-busy={busy}>{busy ? "正在加入…" : board ? "加入" : "新建并加入"}</Button></div>
    </form>
  </dialog>;
}
