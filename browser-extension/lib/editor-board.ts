// 编辑画布 Editor Board：参考图 → 提示词 → 生图组，平铺在一块可平移缩放的画布上，底部一条浮动工具栏。
// 这里只放画布的几何与按钮归属规则；画布组件按它摆放与连线。

export type View = { x: number; y: number; k: number };
export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
/** The flow runs left to right, or top to bottom on a narrow board. */
export type FlowDirection = "horizontal" | "vertical";

const ZOOM = { min: .25, max: 3 }, PAD = 20, BEND = 40;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Size bounds of the board's resizable nodes; dragging a corner never goes past them. */
export const NODE_BOUNDS = {
  prompt: { min: { width: 240, height: 120 }, max: { width: 560, height: 520 } },
  note: { min: { width: 240, height: 96 }, max: { width: 560, height: 480 } },
} as const;
export type ResizableNode = keyof typeof NODE_BOUNDS;

export function clampNodeSize(node: ResizableNode, { width, height }: Size): Size {
  const { min, max } = NODE_BOUNDS[node];
  return { width: Number.isFinite(width) ? clamp(width, min.width, max.width) : min.width, height: Number.isFinite(height) ? clamp(height, min.height, max.height) : min.height };
}

export type Box = Point & Size;

/**
 * Where each node sits on the board, in board coordinates. A node is placed once and keeps its point until dragged, so
 * resizing or growing one never moves another. A version is first laid out as a flow: inputs (input over note), then
 * the prompt, then the result groups, newest first; on a narrow board the flow runs downwards. A node arriving later is
 * placed beside what is already there: a new result above the newest one (below the lowest on a narrow board).
 * A result that leaves the board (deleted) keeps its point and holds its space, so a result arriving meanwhile is placed
 * beside it and undoing the delete brings it back where it was. A result's place carries its last size for this.
 */
export function placeNodes(nodes: { id: string; size: Size }[], placed: Readonly<Record<string, Point>>, direction: FlowDirection): Record<string, Point> {
  const sizes = new Map(nodes.map(({ id, size }) => [id, { width: finite(size.width), height: finite(size.height) }]));
  const flow = layOut(nodes.map(({ id }) => id), sizes, direction);
  const result: Record<string, Point> = {};
  for (const { id } of nodes) { const point = placed[id]; if (point) result[id] = { x: point.x, y: point.y }; }
  // A deleted result is away: it keeps its last box, which new results are placed around.
  for (const [id, point] of Object.entries(placed)) if (id.startsWith("output:") && id !== "output:submitting" && !sizes.has(id)) result[id] = point;
  const known = (key: string): Size => sizes.get(key) ?? { width: finite((result[key] as Partial<Size>).width ?? 0), height: finite((result[key] as Partial<Size>).height ?? 0) };
  // Newest results are listed first; placing from the oldest new one keeps the newest outermost.
  for (const { id } of [...nodes].reverse()) {
    if (result[id]) continue;
    const size = sizes.get(id)!, box = (key: string): Box => ({ x: result[key]!.x, y: result[key]!.y, ...known(key) });
    const prompt = result.prompt && box("prompt"), outputs = Object.keys(result).filter(key => key.startsWith("output:")).map(box);
    if (!id.startsWith("output:") || (!outputs.length && !prompt)) { result[id] = flow[id] ?? { x: 0, y: 0 }; continue; }
    if (direction === "horizontal") result[id] = outputs.length
      ? { x: Math.min(...outputs.map(box => box.x)), y: Math.min(...outputs.map(box => box.y)) - STACK - size.height }
      : { x: prompt!.x + prompt!.width + COLUMN, y: prompt!.y + prompt!.height / 2 - size.height / 2 };
    else {
      const centre = prompt ? prompt.x + prompt.width / 2 : outputs[0]!.x + outputs[0]!.width / 2;
      const below = outputs.length ? Math.max(...outputs.map(box => box.y + box.height)) + STACK : prompt!.y + prompt!.height + NARROW.flow;
      result[id] = { x: centre - size.width / 2, y: below };
    }
  }
  // Each result's place remembers its size, for the time it may be away.
  for (const id of Object.keys(result)) if (id.startsWith("output:") && sizes.has(id)) result[id] = { ...result[id]!, ...sizes.get(id)! };
  return result;
}

/**
 * Which node is drawn above which where they overlap: the order of the user's own picks and drags, the last one on top.
 * A node is raised when picked or dragged and stays there after the selection is dropped; a node never touched keeps the
 * base layer, in board order. Raising the node already on top returns the same order, so nothing redraws.
 */
export function raiseNode(stack: readonly string[], id: string): readonly string[] {
  return stack.at(-1) === id ? stack : [...stack.filter(other => other !== id), id];
}

/** A node's layer in `raiseNode`'s order: 0 for a node never raised, higher for one raised later. */
export function nodeLayer(stack: readonly string[], id: string): number {
  return stack.indexOf(id) + 1;
}

/** The smallest box around every given box; undefined when there is none. */
export function boundsOf(boxes: Box[]): Box | undefined {
  if (!boxes.length) return undefined;
  const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
  return { x, y, width: Math.max(...boxes.map(box => box.x + box.width)) - x, height: Math.max(...boxes.map(box => box.y + box.height)) - y };
}

// The first layout's spacing: 96px between columns, 56px between stacked nodes, room above for node labels.
const COLUMN = 96, STACK = 56, WIDE = { left: 40, top: 56 }, NARROW = { side: 24, top: 40, row: 40, flow: 72 };
const finite = (value: number) => Number.isFinite(value) && value > 0 ? value : 0;

function layOut(ids: string[], sizes: Map<string, Size>, direction: FlowDirection): Record<string, Point> {
  const size = (id: string) => sizes.get(id) ?? { width: 0, height: 0 };
  // The lead after the inputs: the prompt, or 互动精灵's settings, which take the prompt's place.
  const lead = ids.includes("prompt") ? "prompt" : ids.includes("sprite-settings") ? "sprite-settings" : undefined, hasPrompt = !!lead;
  const inputs = ["input", "note"].filter(id => ids.includes(id));
  const outputs = ids.filter(id => !inputs.includes(id) && id !== lead), prompt = lead ? size(lead) : { width: 0, height: 0 };
  const sum = (list: string[], side: keyof Size, gap: number) => list.reduce((total, id) => total + size(id)[side], 0) + Math.max(0, list.length - 1) * gap;
  const most = (list: string[], side: keyof Size) => Math.max(0, ...list.map(id => size(id)[side]));
  const placed: Record<string, Point> = {};
  if (direction === "horizontal") {
    const columnWidth = most(inputs, "width"), columnHeight = sum(inputs, "height", STACK);
    const leadHeight = Math.max(columnHeight, hasPrompt ? prompt.height : 0), outputsHeight = sum(outputs, "height", STACK);
    const height = Math.max(leadHeight, outputsHeight), leadTop = WIDE.top + (height - leadHeight) / 2;
    let y = leadTop + (leadHeight - columnHeight) / 2;
    for (const id of inputs) { placed[id] = { x: WIDE.left, y }; y += size(id).height + STACK; }
    let x = WIDE.left + (inputs.length ? columnWidth + COLUMN : 0);
    if (lead) { placed[lead] = { x, y: leadTop + (leadHeight - prompt.height) / 2 }; x += prompt.width + COLUMN; }
    y = WIDE.top + (height - outputsHeight) / 2;
    for (const id of outputs) { placed[id] = { x, y }; y += size(id).height + STACK; }
    return placed;
  }
  const rowWidth = sum(inputs, "width", NARROW.row), rowHeight = most(inputs, "height");
  const leadWidth = Math.max(rowWidth, hasPrompt ? prompt.width : 0);
  const leadHeight = rowHeight + (hasPrompt ? (inputs.length ? COLUMN : 0) + prompt.height : 0);
  const width = Math.max(leadWidth, most(outputs, "width")), left = NARROW.side + (width - leadWidth) / 2;
  let x = left + (leadWidth - rowWidth) / 2;
  for (const id of inputs) { placed[id] = { x, y: NARROW.top }; x += size(id).width + NARROW.row; }
  if (lead) placed[lead] = { x: left + (leadWidth - prompt.width) / 2, y: NARROW.top + leadHeight - prompt.height };
  let y = NARROW.top + leadHeight + NARROW.flow;
  for (const id of outputs) { placed[id] = { x: NARROW.side + (width - size(id).width) / 2, y }; y += size(id).height + STACK; }
  return placed;
}

/** Zooms by `factor` keeping `point` (board pixels) under the pointer, within 25%–300%. */
export function zoomAt(view: View, factor: number, point: Point): View {
  const k = clamp(view.k * factor, ZOOM.min, ZOOM.max);
  return { k, x: point.x - (point.x - view.x) * k / view.k, y: point.y - (point.y - view.y) * k / view.k };
}

/**
 * Centres the content in the board above the toolbar (`bottom` pixels), shrinking to fit but never enlarging past 100%.
 * Content given as a box (its nodes' bounds) is centred wherever it lies on the board.
 */
export function fitView(content: Size | Box, board: Size & { bottom: number }): View {
  if (!content.width || !content.height) return { x: 0, y: 0, k: 1 };
  const height = board.height - board.bottom, origin = "x" in content ? content : { x: 0, y: 0 };
  const k = clamp(Math.min(1, (board.width - PAD * 2) / content.width, (height - PAD * 2) / content.height), ZOOM.min, 1);
  return { k, x: (board.width - content.width * k) / 2 - origin.x * k, y: (height - content.height * k) / 2 - origin.y * k };
}

/** A flow line from one node's right edge to the next node's left edge; stacked, from its bottom edge to the next one's top. */
export function edgePath(from: Point, to: Point, direction: FlowDirection = "horizontal"): string {
  if (direction === "vertical") {
    const bend = Math.max(BEND, (to.y - from.y) / 2);
    return `M ${from.x} ${from.y} C ${from.x} ${from.y + bend}, ${to.x} ${to.y - bend}, ${to.x} ${to.y}`;
  }
  const bend = Math.max(BEND, (to.x - from.x) / 2);
  return `M ${from.x} ${from.y} C ${from.x + bend} ${from.y}, ${to.x - bend} ${to.y}, ${to.x} ${to.y}`;
}

type Place = "main" | "more" | "none";
/**
 * Where each action sits on the toolbar: one main button, the rest behind its caret. Before a prompt exists the main
 * action reverses and generates; once it exists, generating is; a running reverse or flow puts its own cancel there.
 */
export function primaryPlacement({ hasPrompt, running, continuous }: { hasPrompt: boolean; running: boolean; continuous: boolean }): { chain: Place; reverse: Place; generate: Place } {
  if (running) return continuous ? { chain: "main", reverse: "none", generate: "none" } : { chain: "none", reverse: "main", generate: "none" };
  return hasPrompt ? { chain: "more", reverse: "more", generate: "main" } : { chain: "main", reverse: "more", generate: "none" };
}
