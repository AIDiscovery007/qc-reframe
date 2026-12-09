// Build + preview, then /workspace.html?state=alignment&mode=recreate&group=4&task=…&generation=…&boardStackingRegression=1 (agent-tool/ui/catalog.mjs)
// Runs the real React bundle with fake extension messages; no CLI/model calls.
// Scenario: user drops one node onto another and clicks the empty board
//   Given the board shows a prompt node and a result node side by side
//   When the user drags the result by its label until it covers part of the prompt, including the prompt's tool row
//   And clicks the empty board, dropping the selection
//   Then the result is drawn whole above the prompt: every point they share shows the result, none the prompt's tools
//   When the user then picks the prompt and clicks the empty board again
//   Then the prompt is drawn whole above the result
//   Failure path: a node never shows through another in pieces; each point they share belongs to exactly one of them.
const find = selector => document.querySelector(selector);
const assert = (value, message) => { if (!value) throw new Error(message); };
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const until = async (check, message, timeout = 10000) => {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(message);
    await frame();
  }
};
const settle = async () => { for (let i = 0; i < 6; i++) await frame(); };
const node = id => find(`[data-board-node="${CSS.escape(id)}"]`);
const pointer = (target, type, x, y) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 1, isPrimary: true, clientX: x, clientY: y }));
const clickEmpty = async () => {
  const surface = find('.editor-surface');
  surface.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  surface.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  await settle();
  assert(!find('[data-board-node][data-selected="true"]'), '点击画布空白后不应再有选中节点');
};
// Points spread over the area two nodes share, and which node each one shows.
const shared = (a, b) => {
  const one = a.getBoundingClientRect(), two = b.getBoundingClientRect();
  // 14px in: a rounded corner (12px at most) is outside its node for hit testing, as it is to the eye.
  const left = Math.max(one.left, two.left) + 14, right = Math.min(one.right, two.right) - 14;
  const top = Math.max(one.top, two.top) + 14, bottom = Math.min(one.bottom, two.bottom) - 14;
  assert(right - left > 20 && bottom - top > 20, '两个节点应有足够的重叠区域');
  const points = [];
  for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) points.push({ x: left + (right - left) * i / 6, y: top + (bottom - top) * j / 6 });
  return points.map(point => ({ ...point, id: document.elementFromPoint(point.x, point.y)?.closest('[data-board-node]')?.dataset.boardNode }));
};
const onTop = (upper, lower, message) => {
  const hits = shared(node(upper), node(lower)), wrong = hits.filter(hit => hit.id !== upper);
  const where = wrong.map(hit => `${hit.id}@${Math.round(hit.x)},${Math.round(hit.y)}:${document.elementFromPoint(hit.x, hit.y)?.className}`).join(' ');
  assert(!wrong.length, `${message}：${wrong.length}/${hits.length} 个重叠点显示的是 ${where}`);
};
try {
  await until(() => find('.editor-world')?.dataset.shown === 'true' && node('prompt') && find('[data-board-node^="output:"] .editor-node-label'), '画布应显示提示词与结果节点');
  for (let i = 0; i < 40; i++) await frame();
  const result = find('[data-board-node^="output:"]'), resultId = result.dataset.boardNode;
  const prompt = node('prompt'), tools = prompt.querySelector('.prompt-tools');
  assert(tools, '提示词节点应有工具行');
  // When the user drags the result by its label so it covers the prompt's right half, its tool row included.
  const label = result.querySelector('.editor-node-label').getBoundingClientRect(), from = { x: label.left + 8, y: label.top + label.height / 2 };
  const box = result.getBoundingClientRect(), goal = prompt.getBoundingClientRect();
  const to = { x: from.x + (goal.left + goal.width / 2 - box.left), y: from.y + (goal.top - 4 - box.top) };
  pointer(result.querySelector('.editor-node-label'), 'pointerdown', from.x, from.y);
  for (let step = 1; step <= 8; step++) { pointer(window, 'pointermove', from.x + (to.x - from.x) * step / 8, from.y + (to.y - from.y) * step / 8); await frame(); }
  pointer(window, 'pointerup', to.x, to.y);
  await settle();
  const toolsBox = tools.getBoundingClientRect(), moved = result.getBoundingClientRect();
  assert(moved.left < toolsBox.right && moved.top < toolsBox.bottom && moved.bottom > toolsBox.top, '拖动后的结果应盖住提示词的工具行');
  onTop(resultId, 'prompt', '拖动中结果应在提示词之上');
  // And clicks the empty board: Then the result stays whole above the prompt.
  await clickEmpty();
  onTop(resultId, 'prompt', '点击空白后，刚拖到上面的结果应仍完整显示在提示词之上');
  // When the user picks the prompt (a press and release on its text, no drag) and clicks the empty board again.
  const text = prompt.querySelector('.prompt-text') || prompt;
  const spot = shared(prompt, result).at(-1);
  const at = { x: text.getBoundingClientRect().left + 6, y: Math.min(text.getBoundingClientRect().bottom - 4, spot.y) };
  pointer(document.elementFromPoint(at.x, at.y), 'pointerdown', at.x, at.y);
  pointer(window, 'pointerup', at.x, at.y);
  await settle();
  assert(node('prompt').dataset.selected === 'true', '按下提示词应选中它');
  onTop('prompt', resultId, '选中提示词后它应在结果之上');
  await clickEmpty();
  onTop('prompt', resultId, '点击空白后，刚选中的提示词应仍完整显示在结果之上');
  document.documentElement.dataset.boardStackingRegression = 'passed';
} catch (error) {
  document.documentElement.dataset.boardStackingRegression = 'failed';
  document.documentElement.dataset.boardStackingRegressionError = error.message;
  console.error(error);
}
