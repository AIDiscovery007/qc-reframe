// Build + preview, then /workspace.html?state=alignment&mode=recreate&generationGroupsRegression=1&generationDelay=1000&generationStagger=4000
// Runs the real React bundle with fake extension messages; no CLI/model calls.
const find = selector => document.querySelector(selector);
const assert = (value, message) => { if (!value) throw new Error(message); };
const waitFor = async (predicate, message, timeout = 8000) => {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
const setValue = (element, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
  element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};
const count = () => find('select[aria-label="生图数量"]');
const generate = () => find('.editor-primary .generate-button');
// Groups are on the board newest first.
const groups = () => [...document.querySelectorAll('.generated-pane .generation-grid')];
const cellsOf = group => [...(group?.querySelectorAll('.generation-cell') || [])];
const cells = () => cellsOf(groups()[0]);
const statuses = () => cells().map(cell => cell.dataset.status).join(',');
try {
  await waitFor(() => find('[aria-label="逆向模式"]'), '工作台应就绪');
  setValue(find('[aria-label="逆向模式"]'), 'recreate');
  await waitFor(() => generate() && !generate().disabled && count(), '生图数量应在目标尺寸旁可选');
  // Given a version whose latest record is one image, Then the count offers 1–8 and starts at 1.
  assert([...count().options].map(option => option.value).join() === '1,2,3,4,5,6,7,8' && count().value === '1', '生图数量应为 1–8，查看单张记录时为 1');
  assert(count().closest('.generation-ratio-fields')?.contains(find('select[aria-label="目标尺寸"], .generation-ratio-fields select')), '生图数量应与目标尺寸同排');
  const before = groups().length;
  // When the user asks for 3 images, Then one grid of 3 placeholders appears at once, each the soft CSS waiting surface, without canvas.
  setValue(count(), '3');
  generate().click();
  await waitFor(() => cells().length === 3, '提交后应显示 3 格宫格');
  assert(statuses() === 'running,running,running', `3 张应同时生成，实际 ${statuses()}`);
  assert(cells().every(cell => cell.tagName === 'BUTTON' && cell.querySelector('.loading-effect')) && !groups()[0].querySelector('canvas, .generation-effect'), '生成中的格子应是原生按钮与等待效果，不用 canvas');
  assert(count().disabled, '生成中不能改数量');
  assert(find('[aria-label="取消剩余 3 张"]'), '应只有一个「取消剩余 3 张」');
  assert(groups().length === before + 1 && groups()[0].getAttribute('aria-label').endsWith('的 3 张图片') && groups()[0].querySelector('.editor-node-label').textContent.includes('3 张'), '生成记录应一组一项并标出张数');
  // Then each image shows as soon as it finishes, before the others.
  await waitFor(() => statuses() === 'completed,running,running', '第一张完成时应先显示，其余仍在生成');
  await waitFor(() => cells()[0].querySelector('img'), '完成的格子应显示图片');
  assert(find('[aria-label="取消剩余 2 张"]'), '取消按钮应随剩余张数变化');
  // When the user selects one image, Then it is pressed in its group and carries the image actions, named by its place in the group.
  cells()[0].focus(); cells()[0].click();
  await waitFor(() => cells()[0].getAttribute('aria-pressed') === 'true' && cells()[0].parentElement.querySelector('[aria-label="图片操作"]')?.dataset.shown === 'true', '选中的图片应带图片操作');
  assert(cells()[0].getAttribute('aria-label').startsWith('查看第 1 张图片'), '格子应标出组内位置');
  // When the user switches to the earlier single record and back, Then the count follows the record being viewed.
  cellsOf(groups()[1])[0].click();
  await waitFor(() => groups().length === before + 1 && count().value === '1', '查看单张记录时数量应为 1');
  cells()[0].click();
  await waitFor(() => cells().length === 3 && count().value === '3', '查看组记录时数量应为该组张数');
  // When the user cancels the rest, Then every running image stops, finished ones stay and the group stays in view.
  const remaining = cells().filter(cell => cell.dataset.status === 'running').length;
  assert(remaining > 0, '取消前应仍有图片在生成');
  find(`[aria-label="取消剩余 ${remaining} 张"]`).click();
  await waitFor(() => !statuses().includes('running'), '取消后不应再有生成中的格子');
  assert(statuses().startsWith('completed') && statuses().endsWith('cancelled') && !statuses().includes('failed'), `已完成的应保留、剩余的应取消，实际 ${statuses()}`);
  assert(cells().length === 3 && !count().disabled && !generate().disabled, '取消后应仍显示该组并可再次生成');
  document.documentElement.dataset.generationGroupsRegression = 'passed';
  console.info('generation groups regression passed');
} catch (error) {
  document.documentElement.dataset.generationGroupsRegression = 'failed';
  console.error(error);
}
