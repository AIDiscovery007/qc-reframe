import test from "node:test";
import assert from "node:assert/strict";
import { NODE_BOUNDS, boundsOf, clampNodeSize, edgePath, fitView, nodeLayer, placeNodes, primaryPlacement, raiseNode, zoomAt } from "../lib/editor-board.ts";

test("user's editor puts one action on the toolbar's main button and the rest behind its caret", () => {
  // Given no prompt yet, When the editor is idle, Then 逆向并生图 is the main action and 仅逆向 waits behind the caret.
  assert.deepEqual(primaryPlacement({ hasPrompt: false, running: false, continuous: false }), { chain: "main", reverse: "more", generate: "none" });
  // Given a prompt, Then generating an image is the main action, and updating the prompt or reversing again sit behind the caret.
  assert.deepEqual(primaryPlacement({ hasPrompt: true, running: false, continuous: false }), { chain: "more", reverse: "more", generate: "main" });
  // When a reverse runs alone, Then its cancel takes the main button and nothing else is offered.
  assert.deepEqual(primaryPlacement({ hasPrompt: true, running: true, continuous: false }), { chain: "none", reverse: "main", generate: "none" });
  // When a reverse-then-generate flow runs, Then the flow's cancel takes the main button.
  assert.deepEqual(primaryPlacement({ hasPrompt: false, running: true, continuous: true }), { chain: "main", reverse: "none", generate: "none" });
});

test("user's prompt and instruction nodes stay between their minimum and maximum size however far they are dragged", () => {
  // Given the prompt and the task instruction, each resizable from its corner on the board
  assert.deepEqual(NODE_BOUNDS.prompt, { min: { width: 240, height: 120 }, max: { width: 560, height: 520 } });
  assert.deepEqual(NODE_BOUNDS.note, { min: { width: 240, height: 96 }, max: { width: 560, height: 480 } });
  // When either is dragged past a bound, Then it stops at that bound; inside the bounds it takes the dragged size
  assert.deepEqual(clampNodeSize("prompt", { width: 100, height: 900 }), { width: 240, height: 520 });
  assert.deepEqual(clampNodeSize("prompt", { width: 400, height: 300 }), { width: 400, height: 300 });
  assert.deepEqual(clampNodeSize("note", { width: 900, height: 40 }), { width: 560, height: 96 });
  assert.deepEqual(clampNodeSize("note", { width: 480, height: 360 }), { width: 480, height: 360 });
  // Failure path: a size that is not a number falls back to the minimum instead of breaking the layout.
  assert.deepEqual(clampNodeSize("prompt", { width: Number.NaN, height: Number.NaN }), { width: 240, height: 120 });
  assert.deepEqual(clampNodeSize("note", { width: Number.NaN, height: Infinity }), { width: 240, height: 96 });
});

test("user's board zooms around the pointer and never past its limits", () => {
  // When zooming in 2× at a point, Then that point stays under the pointer.
  const view = zoomAt({ x: 0, y: 0, k: 1 }, 2, { x: 100, y: 50 });
  assert.deepEqual(view, { x: -100, y: -50, k: 2 });
  assert.equal((100 - view.x) / view.k, 100);
  // Then zoom is clamped to 25%–300%.
  assert.equal(zoomAt({ x: 0, y: 0, k: 2 }, 10, { x: 0, y: 0 }).k, 3);
  assert.equal(zoomAt({ x: 0, y: 0, k: .3 }, .1, { x: 0, y: 0 }).k, .25);
});

test("user's board fits its content above the toolbar, never enlarging past 100%", () => {
  // Given small content in a large board, Then it is centred at 100%.
  assert.deepEqual(fitView({ width: 400, height: 200 }, { width: 1000, height: 800, bottom: 80 }), { x: 300, y: 260, k: 1 });
  // Given content wider than the board, Then it shrinks to fit inside the padding and is centred in the space above the toolbar.
  const fitted = fitView({ width: 2000, height: 500 }, { width: 1000, height: 800, bottom: 80 });
  assert.equal(fitted.k, .48);
  assert.equal(fitted.x, 20);
  assert.equal(Math.round(fitted.y), 240);
  // Failure path: content not measured yet keeps the default view.
  assert.deepEqual(fitView({ width: 0, height: 0 }, { width: 1000, height: 800, bottom: 80 }), { x: 0, y: 0, k: 1 });
});

test("user's flow lines leave a node's right edge and enter the next node's left edge", () => {
  assert.equal(edgePath({ x: 0, y: 10 }, { x: 200, y: 110 }), "M 0 10 C 100 10, 100 110, 200 110");
  // A short or backward edge still bends at least 40px so it never folds into a straight overlap.
  assert.equal(edgePath({ x: 100, y: 0 }, { x: 60, y: 0 }), "M 100 0 C 140 0, 20 0, 60 0");
});

test("user's narrow board stacks the flow, and its lines leave a node's bottom edge and enter the next node's top", () => {
  // Given a phone-width board, When the flow is stacked top to bottom, Then each line bends vertically.
  assert.equal(edgePath({ x: 10, y: 0 }, { x: 110, y: 200 }, "vertical"), "M 10 0 C 10 100, 110 100, 110 200");
  // Failure path: a short or upward edge still bends at least 40px, as the horizontal one does.
  assert.equal(edgePath({ x: 0, y: 100 }, { x: 0, y: 60 }, "vertical"), "M 0 100 C 0 140, 0 20, 0 60");
});

const node = (id, width, height) => ({ id, size: { width, height } });
const lead = [node("input", 240, 320), node("note", 320, 128), node("prompt", 320, 220)];
// Where a node sits; a result's place also remembers its size (placeNodes), which these checks leave aside.
const at = ({ x, y }) => ({ x, y });
const points = places => Object.fromEntries(Object.entries(places).map(([id, place]) => [id, at(place)]));

test("user's board lays a new version out as inputs, then the prompt, then its results, each node at its own place", () => {
  // Given a version's input, note, prompt and two result groups (newest first), When it is first laid out on a wide board
  const placed = placeNodes([...lead, node("output:b", 240, 320), node("output:a", 240, 320)], {}, "horizontal");
  // Then the inputs stack on the left, the prompt sits 96px right of them centred on them, and the results stack 96px further right
  assert.deepEqual(points(placed), {
    input: { x: 40, y: 152 }, note: { x: 40, y: 528 }, prompt: { x: 456, y: 294 },
    "output:b": { x: 872, y: 56 }, "output:a": { x: 872, y: 432 },
  });
  // When the board is narrow, Then the input and note sit side by side, the prompt under them and the results under the prompt, centred
  const narrow = placeNodes([...lead, node("output:a", 240, 320)], {}, "vertical");
  assert.deepEqual(points(narrow), { input: { x: 24, y: 40 }, note: { x: 304, y: 40 }, prompt: { x: 164, y: 456 }, "output:a": { x: 204, y: 748 } });
});

test("user's nodes keep their places when another node changes size or a new result arrives", () => {
  const first = placeNodes([...lead, node("output:a", 240, 320)], {}, "horizontal");
  // Given a laid-out board, When the prompt and note are resized (or any node grows), Then no node moves: placed nodes keep their point
  const resized = placeNodes([node("input", 240, 320), node("note", 560, 480), node("prompt", 560, 520), node("output:a", 240, 320)], first, "horizontal");
  assert.deepEqual(resized, first);
  // When a new result group arrives (listed first, as the newest), Then it is placed above the existing results, which stay put
  const added = placeNodes([...lead, node("output:b", 240, 200), node("output:a", 240, 320)], first, "horizontal");
  assert.deepEqual(added["output:a"], first["output:a"]);
  assert.deepEqual(at(added["output:b"]), { x: first["output:a"].x, y: first["output:a"].y - 56 - 200 });
  // When the first result of a version arrives, Then it sits 96px right of the prompt, centred on it
  const lone = placeNodes([...lead, node("output:a", 240, 320)], placeNodes(lead, {}, "horizontal"), "horizontal");
  const prompt = lone.prompt;
  assert.deepEqual(at(lone["output:a"]), { x: prompt.x + 320 + 96, y: prompt.y + 110 - 160 });
  // On a narrow board a new result goes under the lowest one, centred on the prompt
  const stacked = placeNodes([...lead, node("output:b", 240, 320), node("output:a", 240, 320)], placeNodes([...lead, node("output:a", 240, 320)], {}, "vertical"), "vertical");
  assert.deepEqual(at(stacked["output:b"]), { x: 204, y: 748 + 320 + 56 });
});

test("user's deleted result returns to its own place when the delete is undone", () => {
  // Given a board with two results, the older one dragged away from its first place
  const first = placeNodes([...lead, node("output:b", 240, 320), node("output:a", 240, 320)], {}, "horizontal");
  const dragged = { ...first, "output:a": { x: 1400, y: -300 } };
  // When the older result is deleted, Then the others stay put and its place is kept while it is away
  const removed = placeNodes([...lead, node("output:b", 240, 320)], dragged, "horizontal");
  assert.deepEqual(removed["output:b"], first["output:b"]);
  // When the delete is undone, Then it comes back where it was, not as a newly arrived result
  const restored = placeNodes([...lead, node("output:b", 240, 320), node("output:a", 240, 320)], removed, "horizontal");
  assert.deepEqual(at(restored["output:a"]), { x: 1400, y: -300 });
  // Given the newest result is deleted and a new one arrives while undo is still offered, When the delete is undone,
  // Then the two never overlap, on a wide or a narrow board
  for (const direction of ["horizontal", "vertical"]) {
    const two = placeNodes([...lead, node("output:b", 240, 320), node("output:a", 240, 320)], {}, direction);
    const away = placeNodes([...lead, node("output:a", 240, 320)], two, direction);
    const arrived = placeNodes([...lead, node("output:c", 240, 320), node("output:a", 240, 320)], away, direction);
    const back = placeNodes([...lead, node("output:c", 240, 320), node("output:b", 240, 320), node("output:a", 240, 320)], arrived, direction);
    const box = id => ({ x: back[id].x, y: back[id].y, width: 240, height: 320 });
    const [b, c] = [box("output:b"), box("output:c")];
    assert.ok(b.x + b.width <= c.x || c.x + c.width <= b.x || b.y + b.height <= c.y || c.y + c.height <= b.y, `${direction}: ${JSON.stringify({ b, c })}`);
  }
  // Failure path: the submitting placeholder is not a result; when it returns it is placed afresh beside the results
  const submitting = placeNodes([...lead, node("output:submitting", 240, 120), node("output:b", 240, 320)], removed, "horizontal");
  const gone = placeNodes([...lead, node("output:b", 240, 320)], { ...submitting, "output:submitting": { x: 9999, y: 9999 } }, "horizontal");
  assert.equal(gone["output:submitting"], undefined);
});

test("user's board fits around wherever its nodes are, and a node that cannot be measured never breaks the layout", () => {
  // Given nodes anywhere on the board (one dragged above and left of the origin), When the bounds are taken, Then they cover every node
  assert.deepEqual(boundsOf([{ x: -100, y: -50, width: 240, height: 320 }, { x: 400, y: 300, width: 320, height: 220 }]), { x: -100, y: -50, width: 820, height: 570 });
  assert.equal(boundsOf([]), undefined);
  // Failure path: a node whose size is not a number is laid out as empty, so every other node still gets a finite place
  const placed = placeNodes([node("input", Number.NaN, Infinity), node("prompt", 320, 220)], {}, "horizontal");
  assert.ok(Object.values(placed).every(point => Number.isFinite(point.x) && Number.isFinite(point.y)), JSON.stringify(placed));
});

test("user's board keeps the node they last moved or picked above the nodes it overlaps, after the selection is dropped", () => {
  // Given three nodes nobody has touched, Then they share the base layer and stack in board order.
  const untouched = [];
  assert.deepEqual(["input", "prompt", "output:a"].map(id => nodeLayer(untouched, id)), [0, 0, 0]);
  // When the user drags the result onto the prompt, Then the result is raised above every other node.
  const dragged = raiseNode(untouched, "output:a");
  assert.ok(nodeLayer(dragged, "output:a") > nodeLayer(dragged, "prompt"));
  // When the user then picks the prompt, Then the prompt is raised above the result, and the result above the rest.
  const picked = raiseNode(dragged, "prompt");
  assert.ok(nodeLayer(picked, "prompt") > nodeLayer(picked, "output:a") && nodeLayer(picked, "output:a") > nodeLayer(picked, "input"));
  // The order is the order of the user's own actions; clearing the selection changes nothing (no call clears it).
  assert.deepEqual(picked, ["output:a", "prompt"]);
  // Failure path: raising the node already on top returns the same order, so the board does not redraw for nothing.
  assert.equal(raiseNode(picked, "prompt"), picked);
});
