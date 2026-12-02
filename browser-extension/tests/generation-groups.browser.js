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
const generate = () => find('.canvas-generation-actions .generate-button');
const cells = () => [...document.querySelectorAll('.generation-grid .generation-cell')];
const statuses = () => cells().map(cell => cell.dataset.status).join(',');
const history = () => [...document.querySelectorAll('.result-history .result-thumb')];
try {
  await waitFor(() => find('[aria-label="逆向模式"]'), '工作台应就绪');
  setValue(find('[aria-label="逆向模式"]'), 'recreate');
  await waitFor(() => generate() && !generate().disabled && count(), '生图数量应在目标尺寸旁可选');
  // Given a version whose latest record is one image, Then the count offers 1–8 and starts at 1.
  assert([...count().options].map(option => option.value).join() === '1,2,3,4,5,6,7,8' && count().value === '1', '生图数量应为 1–8，查看单张记录时为 1');
  assert(count().closest('.generation-ratio-fields')?.contains(find('select[aria-label="目标尺寸"], .generation-ratio-fields select')), '生图数量应与目标尺寸同排');
  const before = history().length;
  // When the user asks for 3 images, Then one grid of 3 placeholders appears at once, without WebGL.
  setValue(count(), '3');
  generate().click();
  await waitFor(() => cells().length === 3, '提交后应显示 3 格宫格');
  assert(statuses() === 'running,running,running', `3 张应同时生成，实际 ${statuses()}`);
  assert(cells().every(cell => cell.tagName === 'BUTTON' && cell.querySelector('.static-effect')) && !find('.generation-grid canvas'), '生成中的格子应是原生按钮与静态占位');
  assert(count().disabled, '生成中不能改数量');
  assert(find('[aria-label="取消剩余 3 张"]'), '应只有一个「取消剩余 3 张」');
  assert(history().length === before + 1 && history().at(-1).textContent.includes('×3'), '生成记录条应一组一项并标出张数');
  // Then each image shows as soon as it finishes, before the others.
  await waitFor(() => statuses() === 'completed,running,running', '第一张完成时应先显示，其余仍在生成');
  await waitFor(() => cells()[0].querySelector('img'), '完成的格子应显示图片');
  assert(find('[aria-label="取消剩余 2 张"]'), '取消按钮应随剩余张数变化');
  // When the user opens one image, Then it shows alone with focus on the way back; going back restores focus to that image.
  cells()[0].click();
  await waitFor(() => !find('.generation-grid') && document.activeElement?.textContent === '返回宫格', '打开单张后焦点应在「返回宫格」');
  assert(find('.workspace-results .result-toolbar').textContent.includes('第 1/3 张'), '单张视图应标出组内位置');
  document.activeElement.click();
  await waitFor(() => find('.generation-grid') && document.activeElement === cells()[0], '返回宫格后焦点应回到原格子');
  // When the user switches to the earlier single record and back, Then the count follows the record being viewed.
  history().at(-2).click();
  await waitFor(() => !find('.generation-grid') && count().value === '1', '查看单张记录时数量应为 1');
  history().at(-1).click();
  await waitFor(() => find('.generation-grid') && count().value === '3', '查看组记录时数量应为该组张数');
  // When the user cancels the rest, Then every running image stops, finished ones stay and the group stays in view.
  const remaining = cells().filter(cell => cell.dataset.status === 'running').length;
  assert(remaining > 0, '取消前应仍有图片在生成');
  find(`[aria-label="取消剩余 ${remaining} 张"]`).click();
  await waitFor(() => !statuses().includes('running'), '取消后不应再有生成中的格子');
  assert(statuses().startsWith('completed') && statuses().endsWith('cancelled') && !statuses().includes('failed'), `已完成的应保留、剩余的应取消，实际 ${statuses()}`);
  assert(find('.generation-grid') && !count().disabled && !generate().disabled, '取消后应仍显示该组并可再次生成');
  document.documentElement.dataset.generationGroupsRegression = 'passed';
  console.info('generation groups regression passed');
} catch (error) {
  document.documentElement.dataset.generationGroupsRegression = 'failed';
  console.error(error);
}
