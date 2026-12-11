import { useEffect, useRef, useState, type ReactNode } from "react";
import { LIMITS, SPRITE_VIEW_LABELS, SPRITE_VIEWS, type SpriteSettings, type SpriteView } from "../../lib/creation-modes.ts";
import { SPRITE_ACTION_PRESETS, SPRITE_EXAMPLES, SPRITE_PLAYBACK_LABELS, SPRITE_PLAYBACKS, spriteExportNames, spritePixelArt, spritePlannedPlayback, spritePlayback, spritePlaybackHint, spriteProgress, spriteRetry, type SpriteDraft, type SpritePlayback, type SpriteFrame, type SpriteFrameRequest } from "../../lib/sprite.ts";
import { isDeleted } from "../../lib/generation-groups.ts";
import { atlasForSheet, readSpriteAtlas, type SpriteAtlasPlayback } from "../../lib/sprite-atlas.ts";
import { createPlayground, playgroundPlacement, setFps, setPaused, setPlayback, stepFrame, stepPlayground, type PlaygroundKeys, type PlaygroundState } from "../../lib/sprite-playground.ts";
import { request } from "../../lib/client";
import type { Job } from "../../lib/types";
import Icon from "../popup/Icon";
import SelectField from "../popup/SelectField";
import LoadingPlaceholder from "../popup/LoadingPlaceholder";
import { Button } from "../popup/ui/button";
import { BoardNode, ObjectBar, useBoard } from "./EditorBoard";

const FRAME_COUNTS = Array.from({ length: LIMITS.sprite.frames.max - LIMITS.sprite.frames.min + 1 }, (_, index) => LIMITS.sprite.frames.min + index);

/**
 * 精灵设置: the sprite path's settings in place of the task instruction. Every edit is kept at once and saved as the
 * project's draft (lib/project-inputs.ts changeSprite); the reverse sends them admitted (lib/reverse-action.ts).
 */
export function SpriteSettingsNode({ value, disabled, versions, message, onChange }: {
  value: SpriteDraft; disabled: boolean; versions?: ReactNode; message?: ReactNode; onChange(patch: Partial<SpriteSettings>): void;
}) {
  const [examples, setExamples] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null), drawer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!examples) return;
    drawer.current?.querySelector("button")?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !drawer.current?.contains(event.target) && !trigger.current?.contains(event.target)) setExamples(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [examples]);
  const close = () => { setExamples(false); trigger.current?.focus({ preventScroll: true }); };
  return <BoardNode id="sprite-settings" className="sprite-settings" label={<>精灵设置{versions && <span className="canvas-versions" data-no-drag>{versions}</span>}</>}>
    <div className="sprite-views" role="group" aria-label="视角">
      {SPRITE_VIEWS.map(view => <Button key={view} variant={value.view === view ? "default" : "ghost"} size="xs" aria-pressed={value.view === view} disabled={disabled}
        onClick={() => onChange({ view })}>{SPRITE_VIEW_LABELS[view]}</Button>)}
    </div>
    <label className="sprite-field"><span>动作</span>
      <input aria-label="动作" placeholder="角色要做的一个动作，如 收伞甩水" maxLength={LIMITS.sprite.action} disabled={disabled} value={value.action}
        onChange={event => onChange({ action: event.target.value })} />
    </label>
    <div className="sprite-chips" data-no-drag>
      {SPRITE_ACTION_PRESETS.map(chip => <button key={chip} type="button" className="sprite-chip" aria-pressed={value.action === chip} disabled={disabled} onClick={() => onChange({ action: chip })}>{chip}</button>)}
      <Button ref={trigger} variant="ghost" size="xs" aria-expanded={examples} aria-haspopup="dialog" disabled={disabled} onClick={() => setExamples(!examples)}><Icon name="list" />示例</Button>
    </div>
    <div className="sprite-row">
      <SelectField label="帧数" aria-label="帧数" value={value.frameCount} disabled={disabled} onChange={event => onChange({ frameCount: Number(event.target.value) })}>
        {/* A saved count outside the range is shown as it is, so it can be seen and changed rather than silently replaced. */}
        {(FRAME_COUNTS.includes(value.frameCount) ? FRAME_COUNTS : [value.frameCount, ...FRAME_COUNTS]).map(count => <option key={count} value={count}>{count} 帧</option>)}
      </SelectField>
      <label className="sprite-field"><span>风格</span>
        <input aria-label="风格" placeholder="可选，如 像素风" maxLength={LIMITS.sprite.style} disabled={disabled} value={value.style}
          onChange={event => onChange({ style: event.target.value })} />
      </label>
    </div>
    {message}
    {examples && <div ref={drawer} className="sprite-examples" role="dialog" aria-label="动作示例" data-no-drag
      onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <div className="sprite-examples-head"><strong>动作示例</strong><Button variant="ghost" size="icon-sm" aria-label="关闭动作示例" onClick={close}><Icon name="close" /></Button></div>
      {SPRITE_EXAMPLES.map(example => <button key={example.action} type="button" className="sprite-example" onClick={() => {
        onChange({ view: example.view, action: example.action, frameCount: example.frameCount, style: "style" in example ? example.style : "" });
        close();
      }}>
        <strong>{example.action}</strong>
        <span>{SPRITE_VIEW_LABELS[example.view]} · {example.frameCount} 帧{"style" in example ? ` · ${example.style}` : ""}</span>
      </button>)}
    </div>}
  </BoardNode>;
}

const isJob = (value: unknown): value is Job => !!value && typeof value === "object" && typeof (value as Job).id === "string" && Array.isArray((value as Job).generations);
const errorText = (error: unknown) => error instanceof Error ? error.message : typeof error === "object" && error && typeof (error as { message?: unknown }).message === "string" ? (error as { message: string }).message : String(error);

// Finished images never change, so each is read once per page.
const images = new Map<string, Promise<string>>();
function readImage(jobId: string, generationId: string) {
  const key = `${jobId}:${generationId}`;
  let read = images.get(key);
  if (!read) {
    read = request<{ image: string }>({ type: "alchemy:generation-image", id: jobId, generationId }).then(asset => asset.image);
    // A failed read is not kept, so the image is read again the next time it is shown.
    read.catch(() => images.delete(key));
    images.set(key, read);
  }
  return read;
}
/**
 * Reads one sprite image. A failed read stays failed until the user asks for it again (`reread`): nothing reads by itself,
 * and a reread reads the same image once more, never generating it again.
 */
function useImage(jobId: string, generationId?: string) {
  const [shown, setShown] = useState<{ key: string; attempt: number; src?: string; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const key = generationId ? `${jobId}:${generationId}` : "";
  useEffect(() => {
    if (!generationId) return;
    let live = true;
    readImage(jobId, generationId).then(src => { if (live) setShown({ key, attempt, src }); },
      error => { if (live) setShown({ key, attempt, error: errorText(error) }); });
    return () => { live = false; };
  }, [jobId, generationId, key, attempt]);
  const current = shown?.key === key ? shown : undefined;
  return { ...current, rereading: !!current?.error && current.attempt !== attempt, reread: () => setAttempt(value => value + 1) };
}

function SpriteImage({ jobId, generationId, alt, className = "" }: { jobId: string; generationId?: string; alt: string; className?: string }) {
  const image = useImage(jobId, generationId);
  if (!generationId) return null;
  if (image.error) return <span className="sprite-image-error" data-no-drag>
    <span title={image.error}>图片读取失败</span>
    <Button variant="ghost" size="xs" disabled={image.rereading} onClick={image.reread}><Icon name="retry" />重新读取</Button>
  </span>;
  return image.src ? <img className={className} src={image.src} alt={alt} draggable={false} /> : null;
}

type SheetRead = { sheet: string; atlas: unknown; image: HTMLImageElement; playback: SpriteAtlasPlayback };

/**
 * The sprite path after its reverse: 定稿帧 → 帧条 → 试玩. Each image request names its frame; nothing retries by itself —
 * a failed 定稿帧, frame or sheet read waits for the user's own button.
 */
export default function SpriteBoard({ job, lang, disabled, onJob }: {
  job?: Job; lang: "zh" | "en"; disabled: boolean; onJob(job: Job): void;
}) {
  const board = useBoard();
  const progress = job ? spriteProgress(job) : undefined;
  const [error, setError] = useState<{ jobId: string; message: string }>();
  const [busy, setBusy] = useState<string[]>([]);
  const locks = useRef(new Set<string>());
  const [onion, setOnion] = useState(false);
  const shownError = error && error.jobId === job?.id ? error.message : "";

  // One request per action at a time: a second click before the reply sends nothing.
  const run = async (name: string, task: () => Promise<void>) => {
    if (locks.current.has(name) || !job) return;
    locks.current.add(name); setBusy([...locks.current]); setError(undefined);
    const jobId = job.id;
    try { await task(); }
    catch (failure) { setError({ jobId, message: errorText(failure) }); }
    finally { locks.current.delete(name); setBusy([...locks.current]); }
  };
  const record = (value: unknown) => { if (isJob(value)) onJob(value); };
  const generate = (spriteFrame: SpriteFrameRequest) => run(`frame:${spriteFrame}`, async () => {
    record(await request({ type: "alchemy:generate", id: job!.id, spriteFrame, language: lang }));
  });
  // A run whose image was made but not saved is saved again; any other is drawn again. Shares the frame's lock.
  const retry = (frame: SpriteFrame, last: { generationId?: string; savePending?: boolean }) => run(`frame:${frame}`, async () => {
    record(await request(spriteRetry(job!.id, frame, last, lang)));
  });
  // Confirming fixes the 定稿帧 the frames follow, then asks for every planned frame.
  const confirm = (generationId: string) => run("confirm", async () => {
    record(await request({ type: "alchemy:sprite-anchor", id: job!.id, generationId }));
    record(await request({ type: "alchemy:generate", id: job!.id, spriteFrame: "all", language: lang }));
  });

  const anchor = progress?.anchor;
  const completedAnchor = job?.generations?.findLast(item => item.spriteFrame === "anchor" && item.status === "completed" && !isDeleted(item))?.id;
  // A failed, cancelled or running latest run has no image of its own: the latest finished 定稿帧 stays in view.
  const shownAnchor = anchor?.status === "completed" || anchor?.status === "confirmed" ? anchor.generationId : completedAnchor;
  const anchorRun: { generationId?: string; savePending?: boolean } = anchor?.status === "failed" ? anchor : {};
  const confirmed = anchor?.status === "confirmed";
  const anchorRunning = anchor?.status === "running" || busy.includes("frame:anchor");
  const framesRunning = !!progress?.frames.some(frame => frame.status === "running");
  const nothingRan = !!progress?.frames.every(frame => !frame.generationId);
  const planned = progress?.frames.length ?? job?.sprite?.frameCount;

  return <>
    <BoardNode id="sprite-anchor" className="sprite-node sprite-anchor" label={<>定稿帧{confirmed && <span className="sprite-badge">已确认</span>}</>}>
      <div className="sprite-stage" data-background="checker">
        {!progress ? <p className="sprite-empty" role="status">逆向后先出一张定稿帧，确认后再出各帧</p>
          : shownAnchor ? <SpriteImage jobId={job!.id} generationId={shownAnchor} alt="定稿帧" />
          : anchorRunning ? <LoadingPlaceholder>正在生成定稿帧…</LoadingPlaceholder>
          : anchor?.status === "none" || anchor?.status === "cancelled" ? <Button disabled={disabled || anchorRunning} onClick={() => void generate("anchor")}><Icon name="image" />生成定稿帧</Button>
          : null}
        {shownAnchor && anchorRunning && <span className="sprite-stage-status" role="status">正在重新生成…</span>}
      </div>
      {anchor?.status === "failed" && <p className="sprite-alert" role="alert">{anchor.error || "定稿帧生成失败"}，{anchor.savePending ? "可重试保存" : "可重新生成"}</p>}
      {anchor?.status === "cancelled" && <p className="sprite-empty" role="status">定稿帧已取消，可重新生成</p>}
      {shownError && <p className="sprite-alert" role="alert">{shownError}</p>}
      {progress && anchor?.status !== "none" && !confirmed && <ObjectBar label="定稿帧操作" shown={board.selected === "sprite-anchor" || anchor?.status === "completed" || anchor?.status === "failed" || anchor?.status === "cancelled"}>
        <Button variant="ghost" size="xs" disabled={disabled || anchor?.status !== "completed" || busy.includes("confirm")}
          onClick={() => anchor?.status === "completed" && void confirm(anchor.generationId)}><Icon name="check" />确认并出帧</Button>
        <Button variant="ghost" size="xs" disabled={disabled || anchorRunning || busy.includes("confirm")} onClick={() => void retry("anchor", anchorRun)}><Icon name="retry" />{anchorRun.savePending ? "重试保存" : "重生成"}</Button>
      </ObjectBar>}
    </BoardNode>
    <BoardNode id="sprite-frames" className="sprite-node sprite-frames" label={<>帧{planned ? ` · ${planned}` : ""}{progress && confirmed && <span className="sprite-badge">{planned! - progress.missing}/{planned}</span>}</>}>
      <div className="sprite-strip-tools" data-no-drag>
        <Button variant="ghost" size="xs" aria-pressed={onion} disabled={!confirmed} onClick={() => setOnion(!onion)}><Icon name="compare" />洋葱皮</Button>
        {/* The service takes no new generation while an image waits to be saved, so the whole set waits for that save. */}
        {confirmed && nothingRan && !framesRunning && !progress?.frames.some(frame => frame.savePending) && <Button variant="ghost" size="xs" disabled={disabled || busy.includes("frame:all")} onClick={() => void generate("all")}><Icon name="image" />生成全部帧</Button>}
      </div>
      {!progress || !confirmed ? <p className="sprite-empty" role="status">确认定稿帧后，按计划逐帧生成</p>
        : <ol className="sprite-strip" data-onion={onion} data-board-scroll>
          {progress.frames.map((frame, index) => {
            const previous = index > 0 ? progress.frames[index - 1]?.completedId : undefined;
            return <li key={frame.index} className="sprite-tile" data-sprite-frame={frame.index} data-status={frame.status}>
              <div className="sprite-tile-image" data-background="checker">
                {onion && previous && <SpriteImage className="sprite-onion" jobId={job!.id} generationId={previous} alt="" />}
                {frame.completedId ? <SpriteImage jobId={job!.id} generationId={frame.completedId} alt={`第 ${index + 1} 帧 ${frame.name}`} />
                  : frame.status === "running" ? <LoadingPlaceholder>生成中</LoadingPlaceholder> : frame.status === "waiting" ? <span className="sprite-wait">待生成</span>
                  : frame.status === "cancelled" ? <span className="sprite-wait">已取消</span> : null}
              </div>
              <span className="sprite-tile-name" title={frame.name}>{index + 1} · {frame.name}</span>
              {(frame.status === "failed" || frame.status === "cancelled") && <>
                {frame.status === "failed" && <span className="sprite-tile-error" title={frame.error}>{frame.error || "生成失败"}</span>}
                <Button variant="ghost" size="xs" aria-label={`${frame.savePending ? "重试保存" : "重试"}第 ${index + 1} 帧`} disabled={disabled || busy.includes(`frame:${frame.index}`)}
                  onClick={() => void retry(frame.index, frame)}><Icon name="retry" />{frame.savePending ? "重试保存" : "重试"}</Button>
              </>}
            </li>;
          })}
        </ol>}
    </BoardNode>
    <SpritePlay job={job} ready={!!progress?.ready} disabled={disabled} />
  </>;
}

/** Splits a PNG data URL into its bytes; anything else is refused rather than saved under the wrong type. */
function pngBlob(dataUrl: string) {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) throw new Error("精灵表不是 PNG 图片");
  return new Blob([Uint8Array.from(atob(match[1]!), char => char.charCodeAt(0))], { type: "image/png" });
}
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = name; link.click();
  // The download reads the URL after the click; it is released once that has surely happened.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const BACKGROUNDS = [["checker", "棋盘格"], ["light", "浅色"], ["dark", "深色"]] as const;
type Background = typeof BACKGROUNDS[number][0];
const STAGE = { width: 320, height: 240 };

/** 试玩: reads the packed sheet once the frames are all in (and again only on 重试), then plays it on a canvas. */
function SpritePlay({ job, ready, disabled }: { job?: Job; ready: boolean; disabled: boolean }) {
  const board = useBoard();
  const progress = job && ready ? spriteProgress(job) : undefined;
  // A sheet belongs to the frames it was packed from: other finished frames are another sheet.
  const key = job && progress ? `${job.id}:${progress.anchor.status === "confirmed" ? progress.anchor.generationId : ""}:${progress.frames.map(frame => frame.completedId).join(",")}` : "";
  const reads = useRef(new Map<string, Promise<SheetRead>>());
  const [attempt, setAttempt] = useState(0);
  const [sheet, setSheet] = useState<{ key: string; value?: SheetRead; error?: string }>();
  useEffect(() => {
    if (!key || !job) return;
    let live = true, read = reads.current.get(key);
    if (!read) {
      read = request<{ sheet: string; atlas: unknown }>({ type: "alchemy:sprite-sheet", id: job.id }).then(async ({ sheet, atlas }) => {
        const playback = readSpriteAtlas(atlas);
        if (typeof sheet !== "string") throw new Error("精灵表无效");
        const image = new Image();
        image.src = sheet;
        await image.decode();
        return { sheet, atlas, image, playback };
      });
      reads.current.set(key, read);
    }
    read.then(value => { if (live) setSheet({ key, value }); }, error => { if (live) setSheet({ key, error: errorText(error) }); });
    return () => { live = false; };
  }, [key, job, attempt]);
  const shown = sheet?.key === key ? sheet : undefined;
  const [exportError, setExportError] = useState("");
  const retry = () => { reads.current.delete(key); setSheet(undefined); setAttempt(attempt + 1); };
  const exportSprite = () => {
    if (!shown?.value || !job) return;
    try {
      const names = spriteExportNames(job.result?.sprite?.title || "");
      const sheetBlob = pngBlob(shown.value.sheet);
      const atlas = new Blob([JSON.stringify(atlasForSheet(shown.value.atlas, names.sheet), null, 2)], { type: "application/json" });
      setExportError("");
      download(sheetBlob, names.sheet);
      download(atlas, names.atlas);
    } catch (error) { setExportError(errorText(error)); }
  };

  return <BoardNode id="sprite-play" className="sprite-node sprite-play" label="试玩">
    {!key ? <p className="sprite-empty" role="status">各帧齐全后可试玩与导出</p>
      : shown?.error ? <p className="sprite-alert" role="alert">精灵表读取失败：{shown.error}<Button variant="ghost" size="xs" onClick={retry}>重试</Button></p>
      : shown?.value ? <Playground key={key} read={shown.value} view={job!.sprite?.view ?? "platformer"} pixelArt={spritePixelArt(job!.sprite)} playback={spritePlayback(job!.result?.sprite)} planned={spritePlannedPlayback(job!.result?.sprite)} />
      : <LoadingPlaceholder>正在拼合精灵表…</LoadingPlaceholder>}
    {exportError && <p className="sprite-alert" role="alert">{exportError}</p>}
    {key && <ObjectBar label="试玩操作" shown={board.selected === "sprite-play" || !!shown?.value}>
      <Button variant="ghost" size="xs" disabled={disabled || !shown?.value} onClick={exportSprite}><Icon name="download" />导出精灵</Button>
    </ObjectBar>}
  </BoardNode>;
}

const KEYS: Record<string, keyof PlaygroundKeys> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
const FPS_CHOICES = [6, 8, 12, 24] as const;

/**
 * The playground canvas: lib/sprite-playground.ts decides each step; this only feeds it keys and time and draws the frame.
 * `playback` is how it starts (once for a plan made before playback modes); `planned` is the plan's own choice, if it made one.
 */
function Playground({ read, view, pixelArt, playback: initial, planned }: { read: SheetRead; view: SpriteView; pixelArt: boolean; playback: SpritePlayback; planned: SpritePlayback | undefined }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const state = useRef<PlaygroundState>(undefined);
  const keys = useRef<PlaygroundKeys>({});
  const pendingAction = useRef(false);
  const [paused, setPausedShown] = useState(false);
  const [fps, setFpsShown] = useState("");
  // Starts as the plan says; switching is for trying it out here and is not saved.
  const [playback, setPlaybackShown] = useState<SpritePlayback>(initial);
  const [showPivot, setShowPivot] = useState(false);
  const [showBox, setShowBox] = useState(false);
  const [background, setBackground] = useState<Background>("checker");
  const marks = useRef({ pivot: false, box: false });
  useEffect(() => { marks.current = { pivot: showPivot, box: showBox }; }, [showPivot, showBox]);
  const [problem, setProblem] = useState("");
  // The parent keys this by sheet, so the start is made once; a sheet the playground refuses is shown, not played.
  const [start] = useState(() => {
    try {
      const state = createPlayground({ view, frames: read.playback.frames, bounds: STAGE, playback: initial });
      const cells = read.playback.frames.map(({ frame, pivot }) => ({ w: frame.w, h: frame.h, pivot }));
      playgroundPlacement(state, cells, { pixelArt });
      return { state, cells };
    }
    catch (error) { return { error: errorText(error) }; }
  });

  useEffect(() => {
    const element = canvas.current, context = element?.getContext("2d");
    if (!element || !context || !start.state || !start.cells) return;
    const cells = start.cells;
    state.current = start.state;
    let frame = 0, last = performance.now();
    const draw = () => {
      const current = state.current!, cell = read.playback.frames[current.frame]!;
      const { w, h } = cell.frame;
      context.imageSmoothingEnabled = !pixelArt;
      context.clearRect(0, 0, STAGE.width, STAGE.height);
      // lib/sprite-playground.ts keeps the whole frame on the stage at one scale for the sheet.
      const { x, y, scale } = playgroundPlacement(current, cells, { pixelArt });
      context.save();
      context.translate(x, y);
      context.scale(current.facing * scale, scale);
      context.drawImage(read.image, cell.frame.x, cell.frame.y, w, h, -cell.pivot.x * w, -cell.pivot.y * h, w, h);
      if (marks.current.box) {
        context.strokeStyle = "#3b82f6"; context.lineWidth = 1 / scale;
        context.strokeRect(-cell.pivot.x * w, -cell.pivot.y * h, w, h);
      }
      context.restore();
      if (marks.current.pivot) {
        context.strokeStyle = "#ef4444"; context.lineWidth = 1;
        context.beginPath(); context.moveTo(x - 6, y); context.lineTo(x + 6, y); context.moveTo(x, y - 6); context.lineTo(x, y + 6); context.stroke();
      }
      element.dataset.state = current.phase;
      element.dataset.frame = String(current.frame);
    };
    const tick = (now: number) => {
      const dt = Math.min(Math.max(now - last, 0), 100);
      last = now;
      state.current = stepPlayground(state.current!, { ...keys.current, action: pendingAction.current }, dt);
      pendingAction.current = false;
      draw();
      frame = requestAnimationFrame(tick);
    };
    draw();
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [read, view, pixelArt, start]);

  const change = (next: (current: PlaygroundState) => PlaygroundState) => {
    if (!state.current) return;
    try { state.current = next(state.current); setProblem(""); } catch (error) { setProblem(errorText(error)); }
  };
  const onKey = (event: React.KeyboardEvent, down: boolean) => {
    const name = KEYS[event.key];
    if (name) { event.preventDefault(); keys.current = { ...keys.current, [name]: down }; return; }
    if (event.key === " " || event.code === "Space") { event.preventDefault(); if (down && !event.repeat) pendingAction.current = true; }
  };

  return <div className="sprite-playground">
    <canvas ref={canvas} className="sprite-canvas" data-background={background} data-no-drag width={STAGE.width} height={STAGE.height} tabIndex={0}
      aria-label="试玩画布" aria-description={spritePlaybackHint(playback)}
      onKeyDown={event => onKey(event, true)} onKeyUp={event => onKey(event, false)} onBlur={() => { keys.current = {}; }} />
    {(problem || start.error) && <p className="sprite-alert" role="alert">{problem || start.error}</p>}
    <div className="sprite-controls" data-no-drag>
      <div className="sprite-playbacks" role="group" aria-label="播放方式">
        {SPRITE_PLAYBACKS.map(value => <Button key={value} variant="ghost" size="xs" aria-pressed={playback === value} title={spritePlaybackHint(value, planned)}
          onClick={() => { change(current => setPlayback(current, value)); setPlaybackShown(value); }}>{SPRITE_PLAYBACK_LABELS[value]}</Button>)}
      </div>
      <SelectField label="帧率" aria-label="帧率" value={fps} onChange={event => {
        setFpsShown(event.target.value);
        change(current => setFps(current, event.target.value ? Number(event.target.value) : undefined));
      }}>
        <option value="">按计划</option>
        {FPS_CHOICES.map(value => <option key={value} value={value}>{value} fps</option>)}
      </SelectField>
      <Button variant="ghost" size="xs" aria-label={paused ? "播放" : "暂停"} onClick={() => { change(current => setPaused(current, !paused)); setPausedShown(!paused); }}>
        {paused ? "播放" : "暂停"}</Button>
      <Button variant="ghost" size="xs" aria-label="下一帧" onClick={() => { change(current => stepFrame(current, 1)); setPausedShown(true); }}><Icon name="arrow" />下一帧</Button>
      <Button variant="ghost" size="xs" aria-pressed={showPivot} onClick={() => setShowPivot(!showPivot)}>锚点</Button>
      <Button variant="ghost" size="xs" aria-pressed={showBox} onClick={() => setShowBox(!showBox)}>包围盒</Button>
      <div className="sprite-backgrounds" role="group" aria-label="背景">
        {BACKGROUNDS.map(([value, name]) => <Button key={value} variant="ghost" size="xs" aria-pressed={background === value} onClick={() => setBackground(value)}>{name}</Button>)}
      </div>
    </div>
  </div>;
}
