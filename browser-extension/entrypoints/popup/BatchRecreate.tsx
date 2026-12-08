import { useEffect, useRef, useState } from "react";
import { request } from "../../lib/client";
import { showMotionDialog } from "../../lib/motion-dialog";
import type { AspectRatio, Batch, BatchPreview, BatchProject, ProjectSummary } from "../../lib/types";
import SelectField from "./SelectField";
import GenerationSizeFields from "./GenerationSizeFields";
import { inheritedGenerationSize } from "../../lib/generation-size";
import { requestedImageSize, validImageSizeRequest } from "../../lib/image-size.ts";
import { validAspectRatio } from "../../lib/generation-request.ts";
import { isRecord, parseJson } from "../../lib/unknown-value.ts";
import Icon from "./Icon";
import { Button } from "./ui/button";

type Submission = { generationModel?: string; requestId: string; projects: BatchProject[]; language: "zh" | "en"; aspectRatio?: AspectRatio; imageSize?: AspectRatio; pixelSize?: boolean };

const sizeShape = (value: unknown): value is AspectRatio | undefined =>
  value === undefined || isRecord(value) && typeof value.width === "number" && typeof value.height === "number";

/** The request retained in session storage; anything that is not one is ignored. */
function storedSubmission(text: string | null): Submission | undefined {
  const value = parseJson(text || "null");
  if (!isRecord(value)) return undefined;
  const { requestId, projects, language, generationModel, pixelSize, aspectRatio, imageSize } = value;
  if (typeof requestId !== "string" || (language !== "zh" && language !== "en") || !Array.isArray(projects)
    || !projects.every((item: unknown) => isRecord(item) && typeof item.projectId === "string" && typeof item.inputRevision === "number")
    || !(generationModel === undefined || typeof generationModel === "string") || !(pixelSize === undefined || typeof pixelSize === "boolean")
    || !sizeShape(aspectRatio) || !sizeShape(imageSize)) return undefined;
  // Checked field by field above; the retained request is sent back exactly as it was stored.
  return value as Submission;
}

export default function BatchRecreate({ generationModel, pixelSize = false, projects, showHidden, hiddenProjectIds, onClose, onStarted }: {
  generationModel?: string; pixelSize?: boolean; projects: ProjectSummary[]; showHidden: boolean; hiddenProjectIds: string[]; onClose(): void; onStarted(batch: Batch): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const alive = useRef(false);
  const pending = useRef(false);
  const started = useRef(onStarted);
  useEffect(() => { started.current = onStarted; });
  const storageKey = `reframe:batch-pending:${projects.map(item => item.id).sort().join(",")}`;
  const [submission, setSubmission] = useState<Submission | undefined>(() => {
    try { return storedSubmission(sessionStorage.getItem(storageKey)); }
    catch { return undefined; }
  });
  const [language, setLanguage] = useState<"zh" | "en">(submission?.language || "zh");
  const usePixels = submission ? !!submission.pixelSize : pixelSize;
  const [sizeDraft, setSizeDraft] = useState(() => ({ pixelSize: usePixels, size: inheritedGenerationSize(usePixels, submission) }));
  const size = sizeDraft.pixelSize === usePixels ? sizeDraft.size : undefined;
  const setSize = (size?: AspectRatio) => setSizeDraft({ pixelSize: usePixels, size });
  const validSize = usePixels ? validImageSizeRequest(size) : validAspectRatio(size);
  const [preview, setPreview] = useState<BatchPreview>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    alive.current = true;
    const close = showMotionDialog(dialog.current!);
    return () => { alive.current = false; close(); };
  }, []);
  // A new project list or retry starts from an empty preview without an error.
  const [previewRequest, setPreviewRequest] = useState({ projects, retry });
  if (previewRequest.projects !== projects || previewRequest.retry !== retry) { setPreviewRequest({ projects, retry }); setPreview(undefined); setError(""); }
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const value = await request<BatchPreview>({ type: "alchemy:batch-preview", projects: projects.map(item => ({ projectId: item.id, inputRevision: item.inputRevision || 0 })) });
        if (!cancelled) setPreview(value);
      } catch (reason) { if (!cancelled) setError((reason as Error).message); }
    })();
    return () => { cancelled = true; };
  }, [projects, retry]);
  const visible = (id: string) => showHidden || !hiddenProjectIds.includes(id);
  const previewItems = preview?.items.filter(item => visible(item.projectId)) || [];
  const eligible = previewItems.filter(item => item.eligible);
  const start = async () => {
    if (pending.current || (!submission && (!eligible.length || !validSize))) return;
    const requestedSize = pixelSize ? requestedImageSize(size) : size;
    const body = submission || { requestId: crypto.randomUUID(), projects: eligible.map(({ projectId, inputRevision }) => ({ projectId, inputRevision })), language,
      generationModel, pixelSize, ...(requestedSize ? pixelSize ? { imageSize: { ...requestedSize } } : { aspectRatio: { ...requestedSize } } : {}) };
    pending.current = true; setBusy(true); setError(""); setSubmission(body);
    // Retain the exact request after an uncertain response, including across a page reload.
    try { sessionStorage.setItem(storageKey, JSON.stringify(body)); } catch { /* The open dialog still retains the request. */ }
    try {
      const snapshot: Record<string, unknown> = { ...body };
      delete snapshot.pixelSize; delete snapshot.generationModel;
      const batch = await request<Batch>({ type: "alchemy:batch-start", ...snapshot });
      try { sessionStorage.removeItem(storageKey); } catch { /* A repeated request is still idempotent. */ }
      if (alive.current) started.current(batch);
    } catch (reason) { if (alive.current) setError((reason as Error).message); }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  };
  return <dialog ref={dialog} className="result-dialog modal dialog-small batch-recreate" aria-labelledby="batch-recreate-title"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!pending.current) onClose(); }}
    onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}>
    <div className="modal-head"><h2 id="batch-recreate-title">批量完整复刻</h2><Button variant="ghost" size="icon-sm" aria-label="关闭窗口" disabled={busy} onClick={onClose}><Icon name="close" /></Button></div>
    <div className="dialog-content">
      <p>每个项目使用已保存的参考图和完整复刻指令，生成新提示词后自动生图。</p>
      {preview && <p className="hint">模型：{preview.model} · 最多同时逆向 8 个项目</p>}
      <div className="batch-options">
        <SelectField label="提示词语言" aria-label="提示词语言" value={language} disabled={busy || !!submission} onChange={event => setLanguage(event.target.value as "zh" | "en")}>
          <option value="zh">中文</option><option value="en">英文</option>
        </SelectField>
        <GenerationSizeFields generationModel={submission ? submission.generationModel : generationModel} key={String(usePixels)} pixelSize={usePixels} value={size} onChange={setSize} disabled={busy || !!submission} />
      </div>
      {submission && !busy && <p role="status">上次提交未确认；重试不会重复启动。</p>}
      {!preview && !error && <p role="status">正在检查 {projects.filter(item => visible(item.id)).length} 个项目…</p>}
      {preview && <><p role="status">可启动 {eligible.length} 个，共 {previewItems.length} 个项目</p>
        <ul className="batch-checks">{previewItems.map(item => <li key={item.projectId}><strong>{item.title}</strong><span>{item.eligible ? "可以启动" : item.error || "暂不能启动"}</span></li>)}</ul></>}
      {error && <p className="error" role="alert">{error}{!submission && <Button variant="ghost" size="xs" onClick={() => setRetry(value => value + 1)}>重新检查</Button>}</p>}
      <div className="dialog-actions"><Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
        <Button disabled={busy || (!submission && (!eligible.length || !validSize))} aria-busy={busy} onClick={() => void start()}>{busy ? "正在提交…" : submission ? "重试提交" : `启动 ${eligible.length} 个项目`}</Button>
      </div>
    </div>
  </dialog>;
}
