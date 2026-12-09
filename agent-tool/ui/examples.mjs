import { checkImageViewer } from './image-viewer.mjs';
import { components, exampleScenarios } from './catalog.mjs';
export { exampleScenarios } from './catalog.mjs';

const longInstruction = '保留主体的形状、布局、材质和光影；使用参考图的画法，保持画面关系清楚。\n'.repeat(100);
export const exampleCoverage = components.map(component => ({ component: component.name, source: component.source,
  examples: exampleScenarios.filter(scenario => scenario.components.includes(component.name)).map(({ id, states }) => ({ id, states })),
  scope: 'Representative preview cases; execution results are required to claim verification.',
}));
export const exampleLimitations = [
  '使用构建后的生产组件与预览消息数据，不发送真实模型请求。导航链接打开起始场景，交互准备步骤由下方说明或CLI自动验收执行。',
  '覆盖代表状态，不表示所有组件/路径/状态组合已验收。真实扩展、closed ShadowRoot、系统下拉像素、触屏及屏幕阅读器未覆盖。',
  '图片旋转保存忙碌保护、嵌套dialog及读取失败重试的完整业务闭环尚未覆盖。',
  '原生系统下拉的键盘选值受headless平台支持限制；不支持时明确跳过该项，另用原生select选值事件验证状态保存，不将其冒充键盘证据。',
];

function example(scenario) {
  const value = typeof scenario === 'string' ? exampleScenarios.find(item => item.id === scenario) : scenario;
  if (!value?.example || !exampleScenarios.some(item => item.id === value.id)) throw new Error(`Unknown component example: ${typeof scenario === 'string' ? scenario : scenario?.id}`);
  return value;
}

export function imageTrigger(page, item) {
  // A result previews from its object bar; an input image from the button on its corner.
  return page.locator(item.imageTarget === 'result' ? '[data-board-node^="output:"] .editor-objectbar .image-preview-trigger' : '[data-board-node="input"] .image-preview-trigger').first();
}

// Every node's box in board coordinates (unaffected by pan and zoom).
const worldBoxes = page => page.evaluate(() => {
  const world = document.querySelector('.editor-world'), origin = world.getBoundingClientRect(), k = new DOMMatrix(getComputedStyle(world).transform).a || 1;
  return Object.fromEntries([...document.querySelectorAll('[data-board-node]')].map(element => {
    const rect = element.getBoundingClientRect();
    return [element.dataset.boardNode, [rect.left - origin.left, rect.top - origin.top, rect.width, rect.height].map(value => Math.round(value / k))];
  }));
});

// Drags a board node's corner grip with the real mouse: hover shows it, pointer capture follows the move.
// Records in window.independence which other nodes moved or changed size meanwhile: on a canvas, none may.
async function dragGrip(page, node, distance) {
  const grip = page.locator(`[data-board-node="${node}"] > .editor-resize`);
  const box = await grip.boundingBox();
  if (!box) throw new Error(`${node} has no resize grip`);
  const before = await worldBoxes(page);
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + distance, y + distance, { steps: 8 }); await page.mouse.up();
  const after = await worldBoxes(page);
  const moved = Object.keys(before).filter(id => id !== node && JSON.stringify(before[id]) !== JSON.stringify(after[id])).map(id => ({ id, before: before[id], after: after[id] }));
  await page.evaluate(entry => { (window.independence ||= []).push(entry); }, { resized: node, distance, moved });
}

// The reverse mode sits in the toolbar's settings popover: open it from the chip, choose, close with Escape.
export async function chooseMode(page, mode) {
  await page.locator('.editor-chip').click();
  await page.getByRole('combobox', { name: '逆向模式', exact: true }).selectOption(mode);
  await page.keyboard.press('Escape');
}

// Call after navigating to scenario.path in an isolated preview context.
export async function prepareExample(page, scenario) {
  const item = example(scenario);
  await page.waitForSelector('.app');
  await page.evaluate(() => document.fonts.ready);
  if (item.example === 'image') {
    if (item.imageOpenViewport) await page.setViewportSize(item.imageOpenViewport);
    await page.waitForSelector('.canvas-workspace');
    await chooseMode(page, 'recreate');
    // Selecting a result on the board shows its object bar.
    if (item.imageTarget === 'result') await page.locator('.generated-pane .generation-cell').first().click();
    const trigger = imageTrigger(page, item);
    await trigger.waitFor({ state: 'visible' });
    await trigger.focus(); await trigger.press('Enter');
    await page.waitForFunction(() => { const img = document.querySelector('.image-viewer-stage img'); return img?.complete && img.naturalWidth > 0 && img.style.width; });
    if (item.imageOpenViewport) await page.setViewportSize(item.viewport);
  } else if (item.example === 'empty') await page.waitForSelector('main > .empty');
   else if (item.example === 'loading') {
    await page.waitForSelector('[data-board-node="input"] .loading-placeholder');
    await page.waitForFunction(() => document.querySelector('.editor-primary .canvas-generate')?.disabled);
  } else if (item.example === 'busy') {
    await page.locator('.canvas-generate[aria-busy="true"]').waitFor();
    await page.waitForFunction(() => document.querySelector('.canvas-composer textarea')?.disabled);
  } else if (item.example === 'failed') await page.locator('.canvas-error').waitFor();
  else if (item.example === 'disabled') {
    await page.waitForFunction(() => [...document.querySelectorAll('.canvas-generate')].every(button => button.disabled));
  } else {
    await page.waitForSelector('.canvas-workspace');
    await chooseMode(page, 'recreate');
    // Without its reference the version's input shows why instead of an image.
    if (!item.compareFails) await page.waitForFunction(() => { const image = document.querySelector('[data-board-node="input"] .image-preview img'); return image?.complete && image.naturalWidth > 0; });
    if (item.example === 'long') {
      await page.getByRole('textbox', { name: '任务指令', exact: true }).fill(longInstruction);
      // Double- or triple-clicking empty board selects no text in a nearby node; text inside a node stays selectable.
      const blank = await page.evaluate(() => {
        const note = document.querySelector('[data-board-node="note"]').getBoundingClientRect();
        return { x: note.left + 24, y: note.bottom + 28 };
      });
      const blankTarget = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className?.baseVal ?? document.elementFromPoint(x, y)?.className, blank);
      await page.mouse.dblclick(blank.x, blank.y);
      const afterDouble = await page.evaluate(() => getSelection().toString());
      await page.mouse.click(blank.x, blank.y, { clickCount: 3 });
      const afterTriple = await page.evaluate(() => getSelection().toString());
      await page.locator('[data-board-node="prompt"] .prompt-text').dblclick();
      const inText = await page.evaluate(() => getSelection().toString());
      await page.evaluate(selection => { window.blankSelection = selection; getSelection().removeAllRanges(); }, { blankTarget, afterDouble, afterTriple, inTextSelects: inText.length > 0 });
      // A prompt longer than its node is read by scrolling inside the node; hovering opens nothing beside it.
      // The synthetic prompt is short, so shrink its node to the minimum first, as a user would.
      await dragGrip(page, 'prompt', -400); await page.getByRole('button', { name: '适合画布', exact: true }).click();
      const card = page.locator('[data-board-node="prompt"] .editor-prompt-card');
      const before = await page.evaluate(() => ({ children: document.querySelector('[data-board-node="prompt"]').childElementCount, view: document.querySelector('.editor-world').style.transform }));
      await card.hover(); await page.waitForTimeout(600);
      await page.mouse.wheel(0, 160); await page.waitForTimeout(200);
      await page.evaluate(before => {
        const node = document.querySelector('[data-board-node="prompt"]'), text = node.querySelector('.editor-prompt-card');
        window.promptReading = { addedOnHover: node.childElementCount - before.children, overflowing: text.scrollHeight > text.clientHeight, scrolled: text.scrollTop > 0, boardMoved: document.querySelector('.editor-world').style.transform !== before.view };
      }, before);
      // A long instruction is read by scrolling its textarea under the wheel, as the prompt's text.
      const instruction = page.locator('[data-board-node="note"] textarea');
      const view = await page.evaluate(() => { document.querySelector('[data-board-node="note"] textarea').scrollTop = 0; return document.querySelector('.editor-world').style.transform; });
      await instruction.hover(); await page.mouse.wheel(0, 160); await page.waitForTimeout(200);
      await page.evaluate(view => {
        const text = document.querySelector('[data-board-node="note"] textarea');
        window.instructionReading = { overflowing: text.scrollHeight > text.clientHeight, scrolled: text.scrollTop > 0, boardMoved: document.querySelector('.editor-world').style.transform !== view };
      }, view);
      // A long instruction gets room by dragging the note's corner, as the prompt's; both drags overshoot to reach the bound.
      // A resize stops the board fitting, so nothing moves under the pointer; 适合画布 brings everything back into view.
      for (const node of ['note', 'prompt']) { await dragGrip(page, node, 2000); await page.getByRole('button', { name: '适合画布', exact: true }).click(); }
      await page.locator('[data-board-node="prompt"]').getByRole('button', { name: '编辑提示词', exact: true }).click();
      await page.waitForSelector('[data-board-node="prompt"][data-editing="true"]');
    } else if (item.example === 'compare') {
      // Select the result, then 对照原图 from its object bar.
      await page.locator('.generation-cell img').first().waitFor();
      await page.locator('.generation-cell').first().click();
      await page.getByRole('button', { name: '对照原图', exact: true }).click();
      await page.waitForSelector(item.compareFails ? '.editor-tile .image-compare-note' : '.image-compare img[data-side="reference"]');
    } else if (item.example === 'grid' || item.example === 'switch') {
      await page.waitForFunction(() => {
        const cells = [...document.querySelectorAll('.generation-grid .generation-cell')];
        return cells.length > 1 && cells.filter(cell => cell.dataset.status === 'completed').every(cell => cell.querySelector('img')?.complete && cell.querySelector('img').naturalWidth > 0);
      });
      // A board appears once it has settled (EditorBoard); measure what the user then sees.
      await page.waitForSelector('.editor-world[data-shown="true"]', { state: 'attached' });
    } else if (item.example === 'controls') {
      const trigger = page.getByRole('button', { name: '设置中心', exact: true });
      await trigger.focus(); await trigger.press('Enter');
      await page.getByRole('button', { name: '通用', exact: true }).click();
      await page.getByRole('combobox', { name: '减少动态效果', exact: true }).waitFor();
    }
  }
  return item;
}

async function chooseWithKeyboard(page, select) {
  await select.selectOption('system');
  const initial = await select.inputValue();
  await select.focus();
  for (const key of ['Home', 'ArrowDown', 'Enter']) await page.keyboard.press(key);
  const selected = await select.inputValue();
  await page.keyboard.press('Tab'); // Leave the picker without risking dismissal of its surrounding modal.
  return { initial, selected, changed: selected !== initial && selected === 'reduce' };
}

async function nativeSelectCapability(page) {
  // Separate context excludes product handlers, preview data and runner init scripts.
  const context = await page.context().browser().newContext();
  try {
    const control = await context.newPage();
    await control.setContent('<select><option value="system">System</option><option value="reduce">Reduce</option><option value="full">Full</option></select>');
    return { ...await chooseWithKeyboard(control, control.locator('select')), platform: await control.evaluate(() => navigator.platform), source: 'isolated plain native select in a separate browser context' };
  } finally { await context.close(); }
}

export async function checkExample(page, scenario, capture) {
  const item = example(scenario), checks = [];
  const ruleId = item.example === 'image' || item.example === 'controls' ? 'UI-EXAMPLE-KEYBOARD' : 'UI-EXAMPLE-STATE';
  const sourceFiles = components.filter(component => item.components.includes(component.name)).map(component => component.source);
  const record = (ok, target, expected, actual, message) => checks.push({ ruleId, status: ok ? 'passed' : 'failed', target, expected, actual, sourceFiles, message });
  const visible = async selector => page.locator(selector).first().isVisible();
  const snapshot = async selector => page.locator(selector).first().evaluate(node => ({ disabled: !!node.disabled, length: node.value?.length ?? 0, open: !!node.open, tag: node.tagName }));
  try {
    if (item.example === 'empty') {
      const selector = 'main > .empty', shown = await visible(selector);
      record(shown, selector, 'visible explicit empty state', { visible: shown }, 'No reference selected.');
    } else if (item.example === 'loading') {
      const shown = await visible('[data-board-node="input"] .loading-placeholder'), button = await snapshot('.editor-primary .canvas-generate');
      record(shown && button.disabled, '[data-board-node="input"] / .editor-primary', { placeholder: true, submitDisabled: true }, { placeholder: shown, submitDisabled: button.disabled }, 'Reference loading stays in its canvas and blocks submission.');
    } else if (item.example === 'busy') {
      const input = await snapshot('.canvas-composer textarea'), cancel = page.locator('.canvas-generate[aria-busy="true"]');
      const actual = { inputDisabled: input.disabled, cancelVisible: await cancel.isVisible(), cancelEnabled: await cancel.isEnabled(), statusPresent: !!(await page.locator('.canvas-composer-bar [role="status"]').textContent()) };
      record(Object.values(actual).every(Boolean), '.canvas-composer', { inputDisabled: true, cancelVisible: true, cancelEnabled: true, statusPresent: true }, actual, 'Running fixture preserves progress and cancel while locking the input.');
    } else if (item.example === 'failed') {
      const error = page.locator('.canvas-error');
      const actions = await Promise.all((await error.locator('button').all()).map(async button => await button.isVisible() && await button.isEnabled()));
      const actual = { visible: await error.isVisible(), alert: await error.getAttribute('role') === 'alert', recovery: actions.some(Boolean) };
      record(Object.values(actual).every(Boolean), '.canvas-error', { visible: true, alert: true, recovery: true }, actual, 'Failure has a readable alert and a real recovery action.');
    } else if (item.example === 'disabled') {
      const submit = await page.locator('.canvas-generate').evaluateAll(buttons => buttons.every(button => button.disabled));
      record(submit, '.canvas-generate', { submitDisabled: true }, { submitDisabled: submit }, 'No verified model cannot submit.');
    } else if (item.example === 'long') {
      const value = await page.locator('textarea[aria-label="任务指令"]').inputValue();
      const open = await page.locator('[data-board-node="prompt"]').getAttribute('data-editing') === 'true';
      record(value === longInstruction && open, '[data-board-node="prompt"]', { draftLength: longInstruction.length, promptEditing: true }, { draftLength: value.length, promptEditing: open }, 'Editing the prompt preserves the long instruction draft.');
      const blank = await page.evaluate(() => window.blankSelection);
      record(blank && /editor-(surface|world|flow|lead|column)|canvas-workspace/.test(blank.blankTarget) && blank.afterDouble === '' && blank.afterTriple === '' && blank.inTextSelects, '.editor-surface',
        { blankTarget: 'empty board', afterDouble: '', afterTriple: '', inTextSelects: true }, blank, 'Repeated clicks on empty board select no text; a double-click inside the prompt still selects its words.');
      const reading = await page.evaluate(() => window.promptReading);
      record(reading && reading.addedOnHover === 0 && reading.overflowing && reading.scrolled && !reading.boardMoved, '[data-board-node="prompt"] .editor-prompt-card',
        { addedOnHover: 0, overflowing: true, scrolled: true, boardMoved: false }, reading, 'A long prompt scrolls inside its node under the wheel; hovering adds no preview card and the board stays put.');
      const instructionReading = await page.evaluate(() => window.instructionReading);
      record(instructionReading && instructionReading.overflowing && instructionReading.scrolled && !instructionReading.boardMoved, '[data-board-node="note"] textarea',
        { overflowing: true, scrolled: true, boardMoved: false }, instructionReading, 'A long instruction scrolls inside its textarea under the wheel; the board stays put.');
      const sizes = await page.evaluate(() => {
        const size = node => { const element = document.querySelector(`[data-board-node="${node}"]`); return { width: element.offsetWidth, height: element.offsetHeight }; };
        const text = document.querySelector('[data-board-node="note"] textarea');
        return { note: size('note'), prompt: size('prompt'), instructionHeight: text.clientHeight, instructionScrolls: text.scrollHeight > text.clientHeight };
      });
      const grown = sizes.note.width === 560 && sizes.note.height === 480 && sizes.prompt.width === 560 && sizes.prompt.height === 520 && sizes.instructionHeight > 320;
      record(grown, '[data-board-node="note"], [data-board-node="prompt"]', { note: { width: 560, height: 480 }, prompt: { width: 560, height: 520 }, instructionHeight: '> 320' }, sizes,
        'Dragging a corner past its bound stops at the node\'s maximum, and the enlarged note gives its room to the instruction.');
      const independence = await page.evaluate(() => window.independence || []);
      record(independence.length === 3 && independence.every(entry => entry.moved.length === 0), '[data-board-node]',
        independence.map(entry => ({ resized: entry.resized, distance: entry.distance, moved: [] })), independence,
        'Each node is independent on the canvas: shrinking or enlarging one never moves or resizes another.');
    } else if (item.example === 'compare') {
      if (item.compareFails) {
        const actual = await page.evaluate(() => ({ note: document.querySelector('.editor-tile .image-compare-note')?.textContent, slider: !!document.querySelector('.image-compare input[type="range"]') }));
        record(/读取失败/.test(actual.note || '') && !actual.slider, '.image-compare-note', { note: '…读取失败…', slider: false }, actual, 'Without the reference, comparing says why in place and offers no divider.');
      } else {
        const geometry = () => page.evaluate(() => {
          const tile = document.querySelector('.image-compare').closest('.editor-tile'), cell = tile.querySelector('.generation-cell').getBoundingClientRect();
          const frame = document.querySelector('.image-compare').getBoundingClientRect(), reveal = document.querySelector('.image-compare-reference').getBoundingClientRect();
          const result = document.querySelector('.image-compare img[data-side="result"]').getBoundingClientRect();
          const slider = document.querySelector('.image-compare input[type="range"]');
          const round = box => [box.x, box.y, box.width, box.height].map(Math.round);
          return { overCell: JSON.stringify(round(frame)) === JSON.stringify(round(cell)), resultWhole: JSON.stringify(round(result)) === JSON.stringify(round(frame)),
            reference: Math.round(reveal.width / frame.width * 100), value: Number(slider.getAttribute('aria-valuenow')), label: slider.getAttribute('aria-label'),
            view: document.querySelector('.editor-world').style.transform };
        });
        const sources = await page.evaluate(() => ({ reference: document.querySelector('.image-compare img[data-side="reference"]').src, input: document.querySelector('[data-board-node="input"] .image-preview img').src }));
        const start = await geometry();
        const frame = await page.locator('.image-compare').boundingBox();
        const line = await page.locator('.image-compare-line').boundingBox();
        await page.mouse.move(line.x + line.width / 2, frame.y + frame.height / 2); await page.mouse.down();
        await page.mouse.move(frame.x - 40, frame.y + frame.height / 2, { steps: 6 }); await page.mouse.up();
        const left = await geometry();
        await page.mouse.move(frame.x + 4, frame.y + frame.height / 2); await page.mouse.down();
        await page.mouse.move(frame.x + frame.width + 40, frame.y + frame.height / 2, { steps: 6 }); await page.mouse.up();
        const right = await geometry();
        await page.locator('.image-compare input[type="range"]').focus(); await page.keyboard.press('Home');
        const home = await geometry();
        await page.keyboard.press('End');
        const end = await geometry();
        const actual = { sameReference: sources.reference === sources.input, start: { overCell: start.overCell, resultWhole: start.resultWhole, reference: start.reference, label: start.label },
          left: { value: left.value, reference: left.reference }, right: { value: right.value, reference: right.reference }, home: home.value, end: end.value, boardMoved: right.view !== start.view };
        record(actual.sameReference && start.overCell && start.resultWhole && start.reference === 50 && /参考图/.test(start.label || '') && left.value === 0 && left.reference === 0
          && right.value === 100 && right.reference === 100 && home.value === 0 && end.value === 100 && !actual.boardMoved, '.image-compare',
          { sameReference: true, start: { overCell: true, resultWhole: true, reference: 50, label: '…参考图…' }, left: { value: 0, reference: 0 }, right: { value: 100, reference: 100 }, home: 0, end: 100, boardMoved: false },
          actual, 'Comparing overlays the reference on the result in place; the divider runs from all result (left) to all reference (right), by pointer or keyboard, without panning the board.');
      }
    } else if (item.example === 'switch') {
      // Frame by frame while the user opens another project, comes back, then clicks the open project again: once the opened
      // project shows, it shows once. Each frame's layout includes how many controls are disabled and the note's text, so a
      // control dimming or the note saying 正在提交 counts as the board changing.
      const trips = [];
      const names = await page.locator('[aria-label^="打开项目："]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')));
      const home = await page.locator('.workspace-head h1').textContent();
      const back = names.find(label => label.endsWith(home));
      for (const name of [names.find(label => !label.endsWith(home)), back, back]) {
        await page.evaluate(() => {
          window.switchFrames = []; const start = performance.now();
          const tick = () => {
            const world = document.querySelector('.editor-world');
            const nodes = [...document.querySelectorAll('[data-board-node]')].map(node => {
              const box = node.getBoundingClientRect();
              const cells = [...node.querySelectorAll('.generation-cell')].map(cell => cell.dataset.status === 'completed' ? (cell.querySelector('img')?.complete && cell.querySelector('img').naturalWidth ? 'image' : cell.textContent.trim() || 'empty') : cell.dataset.status);
              return `${node.dataset.boardNode} ${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)} ${cells.join('/')}`;
            });
            // Only controls the user can see: a hidden object bar's disabled buttons cannot blink.
            const disabled = [...document.querySelectorAll('button:disabled, select:disabled, textarea:disabled, input:disabled')].filter(control => control.checkVisibility({ visibilityProperty: true, opacityProperty: true })).map(control => control.getAttribute('aria-label') || control.textContent.trim().slice(0, 12)).join(',');
            const note = document.querySelector('[data-board-node="note"]')?.innerText.replace(/\s+/g, ' ').trim();
            window.switchFrames.push({ title: document.querySelector('.workspace-head h1')?.textContent, shown: !!world && getComputedStyle(world).opacity !== '0' && nodes.length > 0, layout: `${world?.style.transform} | ${nodes.join(' ; ')} | disabled ${disabled} | note ${note}` });
            if (performance.now() - start < 2000) requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
        await page.getByRole('button', { name, exact: true }).click();
        await page.waitForTimeout(2200);
        const title = name.replace('打开项目：', '');
        const shown = (await page.evaluate(() => window.switchFrames)).filter(frame => frame.title === title && frame.shown);
        const layouts = [...new Set(shown.map(frame => frame.layout))];
        trips.push({ to: title, shownFrames: shown.length, layouts: layouts.length, loadingShown: layouts.some(layout => /读取中|empty/.test(layout)), ...(layouts.length > 1 ? { changed: layouts.slice(1).map((layout, index) => {
          const before = layouts[index].split(/ \| | ; /), after = layout.split(/ \| | ; /);
          return { from: before.filter(part => !after.includes(part)), to: after.filter(part => !before.includes(part)) };
        }) } : {}) });
      }
      const steady = trips.every(trip => trip.shownFrames > 0 && trip.layouts === 1 && !trip.loadingShown);
      record(steady, '.editor-world', trips.map(trip => ({ to: trip.to, layouts: 1, loadingShown: false })), trips, 'Opening a project draws its board once: nothing visible moves, resizes or blinks through a loading state.');
    } else if (item.example === 'grid') {
      const actual = await page.evaluate(() => {
        const grid = document.querySelector('.generation-grid'), cells = [...grid.querySelectorAll('.generation-cell')];
        const box = node => node.getBoundingClientRect();
        const overlaps = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
        const rects = cells.map(box), area = box(grid), actions = document.querySelector('.editor-toolbar');
        const byStatus = status => cells.filter(cell => cell.dataset.status === status);
        return {
          cells: cells.length, nativeButtons: cells.every(cell => cell.tagName === 'BUTTON' && cell.type === 'button' && cell.getAttribute('aria-label')),
          runningPlaceholder: byStatus('running').length === 2 && byStatus('running').every(cell => cell.querySelector('.loading-effect') && !cell.querySelector('canvas')),
          queued: byStatus('running').map(cell => cell.querySelector('.generation-cell-queued')?.textContent || '').join(),
          failedReason: byStatus('failed').map(cell => cell.querySelector('.generation-cell-note')?.textContent).join(),
          completedImages: byStatus('completed').every(cell => cell.querySelector('img')?.naturalWidth > 0),
          noWebgl: !grid.querySelector('canvas'),
          cellsSeparate: rects.every((a, i) => rects.every((b, j) => i === j || !overlaps(a, b))),
          insideCanvas: rects.every(rect => rect.left >= area.left - 1 && rect.right <= area.right + 1 && rect.top >= area.top - 1 && rect.bottom <= area.bottom + 1),
          clearOfActions: !actions || rects.every(rect => !overlaps(rect, box(actions))),
        };
      });
      const expected = { cells: 8, nativeButtons: true, runningPlaceholder: true, queued: ',排队中', failedReason: '示例：生图服务暂时不可用', completedImages: true, noWebgl: true, cellsSeparate: true, insideCanvas: true, clearOfActions: true };
      record(JSON.stringify(actual) === JSON.stringify(expected), '.generation-grid', expected, actual, 'A group shows each image as a native button: finished images, static placeholders for the running and the queued image (the queued one says so) and a readable failure, inside its board node and clear of the toolbar.');
    } else {
      const selector = item.example === 'image' ? '.image-preview-dialog' : '.settings-center';
      const modal = await page.locator(selector).evaluate(node => ({ nativeModal: node.matches(':modal'), focusInside: node.contains(document.activeElement) }));
      record(modal.nativeModal && modal.focusInside, selector, { nativeModal: true, focusInside: true }, modal, 'Production dialog uses the native modal focus boundary.');
      if (item.example === 'image') {
        checks.push(...await checkImageViewer(page, capture));
        const output = page.getByRole('status', { name: '缩放比例', exact: true });
        await page.getByRole('button', { name: '放大图片', exact: true }).focus();
        await page.keyboard.press('Enter');
        const zoomed = await output.textContent();
        await page.getByRole('button', { name: '适应窗口', exact: true }).focus();
        await page.keyboard.press('Enter');
        const fitted = await output.textContent();
        record(parseInt(zoomed) > 100 && fitted === '100%', '.image-viewer-tools', { zoomedAbove100: true, fit: '100%' }, { zoomed, fitted }, 'Keyboard zoom and fit use production ImageViewer controls.');
      } else {
        const select = page.getByRole('combobox', { name: '减少动态效果', exact: true });
        const capability = await nativeSelectCapability(page);
        const keyboard = await chooseWithKeyboard(page, select), keyboardSelection = keyboard.changed;
        const keyboardCheck = { ruleId, target: 'native select keyboard picker', expected: 'Home + ArrowDown + Enter changes system to reduce', actual: { ...keyboard, capability }, sourceFiles };
        checks.push({ ...keyboardCheck, status: keyboardSelection ? 'passed' : capability.changed ? 'failed' : 'skipped', message: keyboardSelection ? 'Keyboard changed the production native select from a different initial value.' : capability.changed ? 'The independent native control supports keyboard selection, but the production control did not change.' : 'An independent plain native select also failed this keyboard sequence; OS picker keyboard behavior is unverified on this platform. Picker-specific Escape remains manual.' });
        // Force a separate change event even when keyboard selection already chose reduce.
        await select.selectOption('full');
        await page.waitForFunction(() => document.querySelector('.app')?.dataset.motion === 'full');
        await select.selectOption('reduce');
        await page.waitForFunction(() => document.querySelector('.app')?.dataset.motion === 'reduce');
        const actual = { nativeSelect: await select.evaluate(node => node instanceof HTMLSelectElement), selected: await select.inputValue(), keyboardSelection, motionApplied: await page.locator('.app').getAttribute('data-motion') === 'reduce' };
        record(actual.nativeSelect && actual.selected === 'reduce' && actual.motionApplied, '.settings-center select', { nativeSelect: true, selected: 'reduce', motionApplied: true }, actual, 'Native select change updates the application motion preference.');
        // The 通用 page carries no help text; InlineHelp lives on 指令.
        await page.locator(selector).getByRole('button', { name: '指令', exact: true }).click();
        const summary = page.locator('.inline-help summary').first();
        await summary.focus(); await page.keyboard.press('Enter');
        const opened = await page.locator('.inline-help').first().evaluate(node => node.open);
        await page.keyboard.press('Space');
        const closed = await page.locator('.inline-help').first().evaluate(node => !node.open);
        record(opened && closed, '.inline-help', { enterOpens: true, spaceCloses: true }, { enterOpens: opened, spaceCloses: closed }, 'Native details supports keyboard disclosure without hover.');
      }
      let backgroundControlFocused = false, browserBoundaryStops = 0;
      const stops = await page.locator(selector).locator('button:enabled,select:enabled,input:enabled,summary,[tabindex="0"]').count();
      for (let index = 0; index < Math.min(stops + 2, 30); index++) {
        await page.keyboard.press('Tab');
        const focus = await page.locator(selector).evaluate(node => ({ inside: node.contains(document.activeElement), browserBoundary: document.activeElement === document.body && node.matches(':modal') }));
        if (focus.browserBoundary) browserBoundaryStops++;
        else if (!focus.inside) backgroundControlFocused = true;
      }
      record(!backgroundControlFocused, selector, 'Tab cannot focus page controls behind native modal', { backgroundControlFocused, browserBoundaryStops }, 'Native browser focus boundary stops are allowed; background page controls are not.');
      // The short workspace cannot render its background trigger. Restore the opening size before testing focus return.
      if (item.imageOpenViewport) {
        await page.setViewportSize(item.imageOpenViewport);
        await imageTrigger(page, item).and(page.locator(':enabled')).waitFor({ state: 'visible' });
      }
      await page.keyboard.press('Escape');
      await page.locator(selector).waitFor({ state: 'detached' });
      const trigger = item.example === 'image' ? imageTrigger(page, item) : page.getByRole('button', { name: '设置中心', exact: true });
      const restored = await trigger.evaluate(node => node === document.activeElement);
      record(restored, selector, 'Escape closes and returns focus to its trigger', { closed: !await visible(selector), focusRestored: restored }, 'Dialog closing restores the initiating control.');
    }
  } catch (error) {
    record(false, item.id, 'expected production state and controls available', { error: String(error.message).slice(0, 600) }, 'Example interaction could not complete.');
  }
  return checks;
}

export function renderExamples({ baseURL = 'http://127.0.0.1:43188' } = {}) {
  const url = new URL(baseURL);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password) throw new Error('Examples require a local preview URL at http://127.0.0.1.');
  const escape = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Reframe UIUX 组件状态样例</title><style>body{font:16px/1.6 system-ui;margin:32px;max-width:1200px;color:#26241f;background:#faf9f6}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:12px;border-bottom:1px solid #e5e1d8}a{color:#225a91}code{overflow-wrap:anywhere}.table{overflow:auto}small{display:block}li{margin:8px 0}</style><h1>Reframe UIUX 组件状态样例</h1><p>链接复用生产页面和预览fixture；不复制组件。按标注尺寸打开，依照步骤检查交互。CLI执行结果才构成自动验收证据。</p><div class="table"><table><thead><tr><th>示例 / 状态</th><th>组件</th><th>尺寸 / 准备步骤</th></tr></thead><tbody>${exampleScenarios.map(item => `<tr><td><a href="${escape(new URL(item.path, url).href)}">${escape(item.title)}</a><small><code>${escape(item.id)}</code> · ${escape(item.states.join(', '))}</small></td><td>${escape(item.components.join(', '))}</td><td>${item.viewport.width} × ${item.viewport.height}<br>${escape(item.steps)}</td></tr>`).join('')}</tbody></table></div><h2>边界</h2><ul>${exampleLimitations.map(item => `<li>${escape(item)}</li>`).join('')}</ul></html>`;
}
