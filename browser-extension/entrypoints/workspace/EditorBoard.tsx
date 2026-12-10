import { createContext, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type Dispatch, type HTMLAttributes, type PointerEvent as ReactPointerEvent, type ReactNode, type Ref, type SetStateAction } from "react";
import { boundsOf, clampNodeSize, edgePath, fitView, nodeLayer, NODE_BOUNDS, placeNodes, raiseNode, zoomAt, type Box, type FlowDirection, type Point, type ResizableNode, type Size, type View } from "../../lib/editor-board";
import Icon from "../popup/Icon";
import { PopupContainer } from "../popup/popup-container";

/** Places on the board that other components portal into: the outputs column, toolbar parts, settings rows and notices. */
export type BoardSlot = "outputs" | "tools" | "main" | "more" | "inputSettings" | "generationSettings" | "summary" | "notices";
export type BoardSlots = Partial<Record<BoardSlot, HTMLElement | null>>;

type Board = {
  /** The node whose floating object bar is shown; one at a time. */
  selected: string | null; select(id: string | null): void;
  dragging: string | null; scale: number;
  /** Where a node sits on the board; undefined until the board has placed it (it is not drawn meanwhile). */
  place(id: string): Point | undefined;
  /** The node's layer where nodes overlap (raiseNode): the one last picked or dragged is drawn whole above the others. */
  layer(id: string): number;
  /** A press on a node selects it; moving past 3px drags it. */
  grab(id: string, event: ReactPointerEvent): void;
  /** Pans so an element sits in the middle of the board. */
  reveal(element: Element | null): void;
  /** The user took over the layout (a resize): stop fitting, so nothing shifts under the pointer. */
  hold(): void;
};
const BoardContext = createContext<Board | null>(null);
export function useBoard(): Board {
  const board = useContext(BoardContext);
  if (!board) throw new Error("useBoard needs an EditorBoard");
  return board;
}

// A press on these edits or acts; it never starts a drag.
const NO_DRAG = "textarea, input, select, [contenteditable='true'], .editor-objectbar, .image-preview-trigger, [data-no-drag]";
// Empty board: a press here pans, a click clears the selection.
const EMPTY = ".editor-surface, .editor-world, .editor-edges, .editor-edges *";
// Fitting leaves room around the nodes for their labels above and some air on the other sides; a board this narrow lays
// its flow out downwards (editor-board.css narrows its toolbar at the same width).
const TOOLBAR_SPACE = 72, SETTLE_MS = 600, MARGIN = { side: 40, top: 56, bottom: 40 }, NARROW = 640;

/** One thing on the board, at its own place: draggable by its label or body, with a label above it. */
export function BoardNode({ id, label, className = "", children, ref, ...props }: { id: string; label?: ReactNode; className?: string; children: ReactNode; ref?: Ref<HTMLDivElement> } & Omit<HTMLAttributes<HTMLDivElement>, "id">) {
  const board = useBoard(), place = board.place(id);
  return <div {...props} ref={ref} className={`editor-node ${className}`} data-board-node={id} data-selected={board.selected === id} data-dragging={board.dragging === id}
    style={{ ...props.style, zIndex: board.layer(id), ...place ? { left: place.x, top: place.y } : { visibility: "hidden" } }}
    onPointerDown={event => { props.onPointerDown?.(event); board.grab(id, event); }} onFocusCapture={() => board.select(id)}>
    {label && <div className="editor-node-label">{label}</div>}
    {children}
  </div>;
}

/**
 * A node resized from a corner grip, within its bounds. Until first dragged (or given `initial`) the node keeps its natural size;
 * the drag then starts from what is drawn.
 */
export function useNodeResize(node: ResizableNode, initial?: Size) {
  const board = useBoard();
  const [size, setSize] = useState<Size | undefined>(initial), [resizing, setResizing] = useState(false);
  const start = useRef<{ x: number; y: number } & Size | null>(null);
  const label = node === "prompt" ? "提示词" : "任务指令", bounds = NODE_BOUNDS[node];
  const grip = <span className="editor-resize" role="separator" aria-orientation="vertical" aria-label={`拖动调整${label}大小`}
    aria-valuemin={bounds.min.width} aria-valuemax={bounds.max.width} aria-valuenow={Math.round(size?.width ?? bounds.min.width)}
    onPointerDown={event => {
      event.stopPropagation(); board.hold();
      const box = event.currentTarget.parentElement!;
      start.current = { x: event.clientX, y: event.clientY, ...(size ?? { width: box.offsetWidth, height: box.offsetHeight }) }; setResizing(true);
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => { const from = start.current; if (from) setSize(clampNodeSize(node, { width: from.width + (event.clientX - from.x) / board.scale, height: from.height + (event.clientY - from.y) / board.scale })); }}
    onPointerUp={() => { start.current = null; setResizing(false); }} onPointerCancel={() => { start.current = null; setResizing(false); }} />;
  return { size, setSize, resizing, grip };
}

/** A small floating bar of actions just above the selected thing, so the toolbar never carries them. */
export function ObjectBar({ label, shown, children }: { label: string; shown: boolean; children: ReactNode }) {
  return <div className="editor-objectbar" role="toolbar" aria-label={label} data-shown={shown}>{children}</div>;
}

/**
 * The editor as one board: inputs → prompt → generation groups on a canvas that pans and zooms, one floating toolbar at the
 * bottom and every setting in a native popover over it. Each node has its own place on the board (placeNodes): it moves only
 * when dragged, never because another node changed. `scope` is the shown version: a new one is laid out afresh and fitted.
 */
export default function EditorBoard({ scope, onSlots, models, children }: {
  scope: string; onSlots: Dispatch<SetStateAction<BoardSlots>>; models: ReactNode; children: ReactNode;
}) {
  const surface = useRef<HTMLDivElement>(null), world = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  // `glide`: the board moved the view by itself (a fit, a reveal, a zoom button), so it eases there instead of jumping.
  // The user's own pan, wheel and drag stay direct.
  const [glide, setGlide] = useState(false);
  const [hand, setHand] = useState(false);
  // `shown`: a newly opened scope stays invisible until it has settled, so it paints once instead of blinking through loading
  // states; until then it is laid out afresh on every change, afterwards each node keeps its `places` point.
  // `stack`: which node is drawn above which where they overlap (raiseNode); it outlasts the selection and the scope.
  type Local = { scope: string; places: Record<string, Point>; direction: FlowDirection; selected: string | null; stack: readonly string[]; fit: boolean; shown: boolean };
  const [local, setLocal] = useState<Local>({ scope, places: {}, direction: "horizontal", selected: null, stack: [], fit: true, shown: false });
  // The old places stay until the new layout replaces them, so no node is ever unplaced (hidden), which would drop its focus.
  // A selected node every scope has (input, note, prompt) stays selected; a result belongs to its own scope.
  if (local.scope !== scope) setLocal({ scope, places: local.places, direction: local.direction, selected: local.selected?.startsWith("output:") ? null : local.selected, stack: local.stack, fit: true, shown: false });
  const [dragging, setDragging] = useState<string | null>(null);
  const [edges, setEdges] = useState<{ d: string; ports: Point[] }[]>([]);
  // Menus opened from the settings panel portal into this layer: inside the panel's top layer, outside its layout.
  const [menus, setMenus] = useState<HTMLDivElement | null>(null);
  // Every slot shares one stable ref callback that names its slot by attribute and clears it on unmount.
  const [attach] = useState(() => (element: HTMLElement | null) => {
    if (!element) return;
    const name = element.dataset.boardSlot as BoardSlot, set = (value: HTMLElement | null) => onSlots(current => current[name] === value ? current : { ...current, [name]: value });
    set(element);
    return () => set(null);
  });
  const pan = useRef<Point | null>(null), endDrag = useRef<(() => void) | null>(null);
  // Picking a node also raises it above the nodes it overlaps; dropping the selection leaves the order as it is.
  const select = (id: string | null) => setLocal(current => {
    const stack = id ? raiseNode(current.stack, id) : current.stack;
    return current.selected === id && stack === current.stack ? current : { ...current, selected: id, stack };
  });
  // The last reveal, kept for a settle that starts within SETTLE_MS of it (a navigation can change scope a render after
  // its reveal), so the settling fit never undoes it; moving the view by hand drops it.
  const pendingReveal = useRef<{ id: string; at: number } | null>(null);
  const moved = () => {
    pendingReveal.current = null; setLocal(current => current.fit ? { ...current, fit: false } : current);
    // Taking over mid-glide continues from where the view is drawn, not from where it was heading. Read from the DOM: the
    // wheel handler holds the first render's closure.
    if (world.current?.dataset.glide === "true") { const drawn = drawnView(world.current); if (drawn) setView(drawn); setGlide(false); }
  };

  // The nodes as drawn, in board coordinates.
  const nodeBoxes = () => [...world.current?.querySelectorAll<HTMLElement>("[data-board-node]") ?? []]
    .map(element => ({ id: element.dataset.boardNode!, box: { x: element.offsetLeft, y: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight } }));
  const content = () => {
    const bounds = boundsOf(nodeBoxes().map(node => node.box));
    return bounds && { x: bounds.x - MARGIN.side, y: bounds.y - MARGIN.top, width: bounds.width + MARGIN.side * 2, height: bounds.height + MARGIN.top + MARGIN.bottom };
  };
  const fitNow = () => {
    const board = surface.current, box = content();
    if (!board || !box) return null;
    const fitted = fitView(box, { width: board.clientWidth, height: board.clientHeight, bottom: TOOLBAR_SPACE });
    setGlide(local.shown); setView(fitted);
    return fitted;
  };
  // An element's box in board coordinates, measured under the scale it is drawn at (mid-glide that is not yet `view.k`).
  const boxOf = (element: Element): Box => {
    const origin = world.current!.getBoundingClientRect(), rect = element.getBoundingClientRect(), k = drawnView(world.current)!.k;
    return { x: (rect.left - origin.left) / k, y: (rect.top - origin.top) / k, width: rect.width / k, height: rect.height / k };
  };
  // The view at scale `k` that centres a box in the board above the toolbar.
  const centred = (box: Box, k: number): View => {
    const board = surface.current!;
    return { k, x: (board.clientWidth - box.width * k) / 2 - box.x * k, y: (board.clientHeight - TOOLBAR_SPACE - box.height * k) / 2 - box.y * k };
  };
  // Places every node not yet placed; before the board is shown (or when it turns narrow or wide) all of them, afresh.
  const arrange = useEffectEvent(() => {
    const board = surface.current;
    if (!board) return;
    const direction: FlowDirection = board.clientWidth && board.clientWidth <= NARROW ? "vertical" : "horizontal";
    const nodes = nodeBoxes().map(({ id, box }) => ({ id, size: { width: box.width, height: box.height } }));
    setLocal(current => {
      const places = placeNodes(nodes, current.shown && current.direction === direction ? current.places : {}, direction);
      return current.direction === direction && JSON.stringify(places) === JSON.stringify(current.places) ? current : { ...current, places, direction };
    });
  });
  // Placed before paint, so a new node never shows at a wrong place first.
  useLayoutEffect(() => { arrange(); });
  // Fit the content until the user moves the view or a node.
  // The scope whose view a reveal has set: automatic fits leave it alone until 适合画布 or another scope. A ref, since a
  // fit already queued for the next frame would otherwise still read the state from before the reveal.
  const revealedScope = useRef<string | null>(null);
  const fit = useEffectEvent((force = false) => { if (force || (local.fit && revealedScope.current !== scope)) fitNow(); });
  useLayoutEffect(() => { fit(true); }, [scope]);
  // Settled: no image or node still loading ([data-board-pending]) and the layout kept its size for a frame; then fit once
  // and show. A slow image never holds the board back longer than SETTLE_MS.
  const settle = useEffectEvent((started: number, last: string) => {
    const root = world.current;
    if (!root) return { done: true, size: last };
    const size = JSON.stringify(content());
    const pending = !!root.querySelector("[data-board-pending]") || [...root.querySelectorAll("img")].some(image => !image.complete);
    const done = (!pending && size === last) || performance.now() - started > SETTLE_MS;
    if (done) {
      const fitted = fitNow(), pending = pendingReveal.current;
      // Looked up afresh: the node revealed may have been re-rendered as a new element meanwhile.
      const target = pending && pending.at >= started - SETTLE_MS ? root.querySelector(`[data-board-node="${CSS.escape(pending.id)}"]`) : null;
      pendingReveal.current = null;
      const revealed = !!(fitted && target && pending);
      if (revealed) { revealedScope.current = scope; setView(centred(boxOf(target), fitted.k)); }
      // A scope reset during the navigation may have dropped the selection and the stop-fitting made with the reveal; both
      // are set again here, so later resizes keep the revealed node in view instead of fitting.
      setLocal(current => revealed ? { ...current, shown: true, fit: false, selected: pending.id } : current.shown ? current : { ...current, shown: true });
    }
    return { done, size };
  });
  useEffect(() => {
    const started = performance.now();
    let frame = 0, last = "";
    const check = () => { const next = settle(started, last); last = next.size; if (!next.done) frame = requestAnimationFrame(check); };
    frame = requestAnimationFrame(check);
    return () => cancelAnimationFrame(frame);
  }, [scope]);
  // Flow lines join the nodes where they are drawn, so they follow any drag, resize or newly loaded image.
  const measure = useEffectEvent(() => {
    const root = world.current;
    if (!root) return;
    const origin = root.getBoundingClientRect(), k = drawnView(world.current)!.k;
    const box = (element: Element) => { const rect = element.getBoundingClientRect(); return { x: (rect.left - origin.left) / k, y: (rect.top - origin.top) / k, width: rect.width / k, height: rect.height / k }; };
    const nodes = [...root.querySelectorAll<HTMLElement>("[data-board-node]")].map(element => ({ id: element.dataset.boardNode!, box: box(element.querySelector("[data-board-port]") || element) }));
    const find = (id: string) => nodes.find(node => node.id === id)?.box;
    // 互动精灵's settings take the prompt's place; its 定稿帧, frames and playground follow it like outputs.
    const input = find("input"), prompt = find("prompt") || find("sprite-settings");
    const outputs = nodes.filter(node => node.id.startsWith("output:") || (node.id.startsWith("sprite-") && node.id !== "sprite-settings")).map(node => node.box);
    // A narrow board lays the flow out downwards; its lines then run from bottom edges to top edges.
    const { direction } = local;
    type Box = { x: number; y: number; width: number; height: number };
    const out = (b: Box) => direction === "vertical" ? { x: b.x + b.width / 2, y: b.y + b.height } : { x: b.x + b.width, y: b.y + b.height / 2 };
    const into = (b: Box) => direction === "vertical" ? { x: b.x + b.width / 2, y: b.y } : { x: b.x, y: b.y + b.height / 2 };
    const next = [...(input && prompt ? [[out(input), into(prompt)]] : []), ...(prompt ? outputs.map(output => [out(prompt), into(output)]) : [])]
      .map(([from, to]) => ({ d: edgePath(from!, to!, direction), ports: [from!, to!] }));
    setEdges(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
  });
  useEffect(() => {
    const root = world.current, board = surface.current;
    if (!root || !board) return;
    let frame = 0;
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { arrange(); fit(); measure(); }); };
    const sizes = new ResizeObserver(schedule);
    const observe = () => { sizes.disconnect(); sizes.observe(board); for (const node of root.querySelectorAll("[data-board-node]")) sizes.observe(node); };
    const changes = new MutationObserver(() => { observe(); schedule(); });
    changes.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "data-selected"] });
    // A node fading in is drawn scaled; its lines are measured again once it has arrived.
    const arrived = (event: TransitionEvent) => { if (event.propertyName === "scale" && (event.target as Element).matches("[data-board-node]")) schedule(); };
    root.addEventListener("transitionend", arrived);
    observe(); schedule();
    return () => { cancelAnimationFrame(frame); sizes.disconnect(); changes.disconnect(); root.removeEventListener("transitionend", arrived); };
  }, []);
  useLayoutEffect(() => { measure(); });
  useEffect(() => () => endDrag.current?.(), []);
  useEffect(() => {
    const board = surface.current;
    if (!board) return;
    const wheel = (event: WheelEvent) => {
      // A node's own scrolling text (a marked region or any textarea) keeps the wheel while it can scroll.
      if ((event.target as Element).closest("dialog")) return;
      const scroller = (event.target as Element).closest<HTMLElement>("[data-board-scroll], textarea");
      if (scroller && !event.ctrlKey && !event.metaKey && scroller.scrollHeight > scroller.clientHeight) return;
      event.preventDefault(); moved();
      const rect = board.getBoundingClientRect(), point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      if (event.ctrlKey || event.metaKey) setView(current => zoomAt(current, Math.exp(-event.deltaY / 300), point));
      else setView(current => ({ ...current, x: current.x - event.deltaX, y: current.y - event.deltaY }));
    };
    board.addEventListener("wheel", wheel, { passive: false });
    return () => board.removeEventListener("wheel", wheel);
  }, []);

  const grab = (id: string, event: ReactPointerEvent) => {
    // Hand tool and middle button pan; a press inside a portal (a dialog) is not on the board.
    if (hand || event.button !== 0 || !event.currentTarget.contains(event.target as Node)) return;
    event.stopPropagation(); select(id);
    if ((event.target as Element).closest(NO_DRAG)) return;
    endDrag.current?.();
    const from = { x: event.clientX, y: event.clientY }, origin = local.places[id], k = view.k;
    if (!origin) return;
    let travelled = false;
    const move = (next: PointerEvent) => {
      const dx = next.clientX - from.x, dy = next.clientY - from.y;
      if (!travelled && Math.hypot(dx, dy) < 3) return;
      if (!travelled) { travelled = true; setDragging(id); }
      setLocal(current => ({ ...current, fit: false, places: { ...current.places, [id]: { x: origin.x + dx / k, y: origin.y + dy / k } } }));
    };
    const end = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", end); removeEventListener("pointercancel", end);
      endDrag.current = null; setDragging(null);
      // The click that ends a drag does not also press the button it started on.
      if (travelled) addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => removeEventListener("click", swallow, { capture: true }), 0);
    };
    addEventListener("pointermove", move); addEventListener("pointerup", end); addEventListener("pointercancel", end);
    endDrag.current = end;
  };
  const reveal = (element: Element | null) => {
    if (!element || !surface.current || !world.current) return;
    moved();
    const id = element.closest<HTMLElement>("[data-board-node]")?.dataset.boardNode;
    pendingReveal.current = id ? { id, at: performance.now() } : null;
    if (local.shown) { revealedScope.current = scope; setView(centred(boxOf(element), view.k)); setGlide(true); }
  };
  const api: Board = { selected: local.selected, select, dragging, scale: view.k, place: id => local.places[id], layer: id => nodeLayer(local.stack, id), grab, reveal, hold: moved };
  const zoom = (factor: number) => { const board = surface.current; moved(); setGlide(true); setView(current => zoomAt(current, factor, { x: (board?.clientWidth || 0) / 2, y: (board?.clientHeight || 0) / 2 })); };

  return <BoardContext value={api}>
    <section className="editor-board" aria-label="编辑画布" data-hand={hand} data-dragging={!!dragging}>
      <div ref={surface} className="editor-surface"
        onPointerDown={event => {
          const target = event.target as Element;
          if (target.closest("dialog") || (!hand && event.button !== 1 && !target.matches(EMPTY))) return;
          pan.current = { x: event.clientX, y: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => { const last = pan.current; if (!last) return; pan.current = { x: event.clientX, y: event.clientY }; moved(); setView(current => ({ ...current, x: current.x + event.clientX - last.x, y: current.y + event.clientY - last.y })); }}
        onPointerUp={() => { pan.current = null; }} onPointerCancel={() => { pan.current = null; }}
        // A press on empty board pans or deselects; it never starts a text selection that snaps to a nearby node's words.
        // It still does what a click on empty space does: drop the selection and leave the focused field.
        onMouseDown={event => {
          if (!(event.target as Element).matches(EMPTY)) return;
          event.preventDefault(); getSelection()?.removeAllRanges();
          if (event.currentTarget.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
        }}
        onClick={event => { if ((event.target as Element).matches(EMPTY)) select(null); }}>
        <div ref={world} className="editor-world" data-shown={local.shown} data-glide={glide} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
          <svg className="editor-edges" aria-hidden="true">
            {/* Keyed by position: two lines may share a path (nodes not yet placed), and a shared key would strand old lines. */}
            {edges.map((edge, index) => <path key={index} d={edge.d} />)}
            {edges.flatMap(edge => edge.ports).map((port, index) => <circle key={`${index}:${port.x}:${port.y}`} cx={port.x} cy={port.y} r="3.5" />)}
          </svg>
          <div className="editor-flow">
            {children}
            <div ref={attach} data-board-slot="outputs" className="editor-column editor-outputs" />
          </div>
        </div>
      </div>

      <div className="editor-zoom" role="group" aria-label="缩放">
        <button type="button" aria-label="缩小" onClick={() => zoom(1 / 1.2)}><Icon name="minus" /></button>
        <span>{Math.round(view.k * 100)}%</span>
        <button type="button" aria-label="放大" onClick={() => zoom(1.2)}><Icon name="plus" /></button>
        <button type="button" aria-label="适合画布" onClick={() => { revealedScope.current = null; setLocal(current => ({ ...current, fit: true })); fitNow(); }}><Icon name="maximize" /></button>
      </div>

      <div ref={attach} data-board-slot="notices" className="editor-notices" />
      <div className="editor-toolbar" role="toolbar" aria-label="画布工具">
        <button type="button" className="editor-tool" aria-pressed={!hand} aria-label="选择" title="选择" onClick={() => setHand(false)}><Icon name="cursor" /></button>
        <button type="button" className="editor-tool" aria-pressed={hand} aria-label="平移" title="平移" onClick={() => setHand(true)}><Icon name="hand" /></button>
        <span ref={attach} data-board-slot="tools" className="editor-tools" />
        <span className="editor-sep" aria-hidden="true" />
        <button type="button" className="editor-chip" popoverTarget="editor-settings" title="生成参数"><Icon name="sliders" /><span ref={attach} data-board-slot="summary" className="editor-chip-text" /><span className="editor-caret-icon"><Icon name="chevronUp" /></span></button>
        <span className="editor-sep" aria-hidden="true" />
        <div className="canvas-primary-actions" role="group" aria-label="生成操作">
          <div ref={attach} data-board-slot="main" className="editor-primary" />
          <button type="button" className="editor-more-trigger" popoverTarget="editor-more" aria-label="更多生成方式" title="更多生成方式"><Icon name="chevronUp" /></button>
          <div ref={attach} data-board-slot="more" id="editor-more" className="editor-more" popover="auto" role="group" aria-label="更多生成方式"
            onClick={event => { if ((event.target as Element).closest("button")) event.currentTarget.hidePopover(); }} />
        </div>
      </div>
      <div id="editor-settings" className="editor-settings" popover="auto" role="group" aria-label="生成参数">
        <PopupContainer value={menus}>
          <div className="editor-settings-body">
            <div className="editor-field"><span>输入</span><div ref={attach} data-board-slot="inputSettings" /></div>
            <div className="editor-field"><span>生图</span><div ref={attach} data-board-slot="generationSettings" /></div>
            <div className="editor-field"><span>模型</span><div>{models}</div></div>
          </div>
        </PopupContainer>
        <div ref={setMenus} className="editor-menu-layer" />
      </div>
    </section>
  </BoardContext>;
}

// The view as drawn this frame: during a glide it lies between the old view and the one being eased to.
function drawnView(root: HTMLElement | null): View | null {
  if (!root) return null;
  const matrix = new DOMMatrixReadOnly(getComputedStyle(root).transform);
  return { x: matrix.e, y: matrix.f, k: matrix.a };
}
function swallow(event: MouseEvent) { event.stopPropagation(); event.preventDefault(); }
