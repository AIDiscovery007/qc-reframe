// Build + preview, then /workspace.html?state=alignment&resultRestoreRegression=1&generationImageDelay=1500
// Runs the real React bundle with fake extension messages; no CLI/model calls.
// Scenario: user opens a project whose latest version already has a finished image
//   Given the board shows a completed generation (the recreate version) whose image is still being read
//   When the workspace waits for that image
//   Then no pixel placeholder of the generation effect appears, which belongs to running generations only
//   And the image appears once it is read
const find = selector => document.querySelector(selector);
const assert = (value, message) => { if (!value) throw new Error(message); };
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const setValue = (element, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
  element.dispatchEvent(new Event('change', { bubbles: true }));
};
const deadline = Date.now() + 8000;
try {
  while (!find('[aria-label="逆向模式"]')) {
    if (Date.now() > deadline) throw new Error('工作台应就绪');
    await frame();
  }
  // The recreate path's latest version has a completed image.
  setValue(find('[aria-label="逆向模式"]'), 'recreate');
  // The generation's full image is read: its preview button is enabled and its real size is captioned.
  const pane = () => find('.generated-pane[aria-label="图片生成"]');
  const cell = () => pane()?.querySelector('.generation-cell[data-status="completed"]');
  const read = () => cell()?.parentElement.querySelector('[aria-label="图片操作"] .image-preview-trigger:not(:disabled)') && pane().querySelector('.editor-caption');
  const placeholder = () => pane()?.querySelector('.static-effect, .loading-effect');
  let waited = 0, boards = 0;
  while (!read()) {
    if (Date.now() > deadline) throw new Error('生成结果图片应在读取后显示');
    if (cell()) {
      waited++;
      if (placeholder()) boards++;
    }
    await frame();
  }
  assert(waited > 0, '应观察到图片读取期间的结果区域');
  assert(boards === 0, `已完成的结果在读取图片时不应显示生图动效的像素底板，出现 ${boards} 帧`);
  assert(cell().querySelector('img'), '已完成的结果应显示图片');
  assert(!placeholder(), '图片显示后不应残留像素底板');
  document.documentElement.dataset.resultRestoreRegression = 'passed';
  console.info('result restore regression passed');
} catch (error) {
  document.documentElement.dataset.resultRestoreRegression = 'failed';
  console.error(error);
}
