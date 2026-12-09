// Build + preview, then /workspace.html?state=alignment&mode=recreate&group=4&deleteFailures=1&generationDelay=60000&resultDeleteRegression=1
// Runs the real React bundle with fake extension messages; no CLI/model calls.
// Scenario: user deletes result groups from the board and undoes it
//   Given a version with a group of 4 results and an older single result
//   When the user deletes the group from its object bar, Then it and its flow line leave the board, the single keeps 「第 1 次」,
//     the stored record marks every image deleted, the task center no longer lists it, and a 「撤销」 notice brings the group back at its old place
//   When the user presses Delete on a selected result, Then that result is deleted the same way; Backspace in a text field deletes nothing
// Failure paths: a delete the service refuses leaves the group on the board with the error shown;
//   a group still generating offers no delete (button and keys) and keeps running.
const find = selector => document.querySelector(selector);
const assert = (value, message) => { if (!value) throw new Error(message); };
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const until = async (check, message, timeout = 8000) => {
  const deadline = Date.now() + timeout;
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(typeof message === 'function' ? message() : message);
    await frame();
  }
};
const send = message => chrome.runtime.sendMessage(message);
const setValue = (element, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
  element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};
const groups = () => [...document.querySelectorAll('.generated-pane .generation-grid')];
const labels = () => groups().map(group => group.querySelector('.editor-node-label').textContent.split(' · ')[0]).join(',');
const edges = () => document.querySelectorAll('.editor-edges path').length;
const objectBar = group => group.querySelector('[aria-label="图片操作"][data-shown="true"]');
const deleteButton = group => objectBar(group)?.querySelector('[aria-label="删除结果"]');
const undo = () => [...document.querySelectorAll('.editor-notices button')].find(button => button.textContent === '撤销');
const key = (element, name) => element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
const GROUP = '00000000-0000-4000-8000-0000000000ff';
const storedJob = async () => (await send({ type: 'alchemy:query', path: '/jobs' })).value.find(job => job.generations?.some(item => item.group?.id === GROUP));
const select = async group => {
  const cell = group.querySelector('.generation-cell');
  cell.focus(); cell.click();
  await until(() => objectBar(group), '选中的结果应显示图片操作');
};
const mode = () => find('[aria-label="逆向模式"]');
try {
  await until(() => mode(), '工作台应就绪');
  if (mode().value !== 'recreate') setValue(mode(), 'recreate');
  await until(() => find('.editor-world')?.dataset.shown === 'true' && groups().length === 2, '示例应有一组 4 张与一张旧结果');
  assert(labels() === '第 2 次,第 1 次', `结果应按次序标注，实际 ${labels()}`);
  const lines = edges(), groupNode = () => find(`[data-board-node="output:${GROUP}"]`);

  // Failure path: the service refuses the first delete; the group stays and the error is shown.
  await select(groupNode());
  deleteButton(groupNode()).click();
  await until(() => find('.editor-notices [role="alert"]')?.textContent.includes('示例：删除失败'), '删除失败应显示原因');
  assert(groupNode() && groups().length === 2 && !undo(), '删除失败时结果应留在画布上，且不提供撤销');

  const groupTasks = async () => {
    find('[aria-label="任务中心"]').click();
    await until(() => find('dialog.task-center[open] .task-item') && !find('dialog.task-center')?.textContent.includes('正在读取任务…'), '任务中心应完成读取');
    const count = [...document.querySelectorAll('dialog.task-center .task-list > ul .task-item')].filter(row => row.textContent.includes('生成 4 张图片')).length;
    find('dialog.task-center [aria-label="关闭窗口"]').click();
    await until(() => !find('dialog.task-center'), '任务中心应关闭');
    return count;
  };
  assert(await groupTasks() === 1, '删除前任务中心应列出这组生图');
  // When the user deletes the group from its object bar
  const place = () => `${groupNode().style.left},${groupNode().style.top}`, before = place();
  await select(groupNode());
  deleteButton(groupNode()).click();
  await until(() => !groupNode() && groups().length === 1, '删除后这组结果应离开画布');
  await until(() => edges() === lines - 1, () => `连到它的连线应一起移除，实际 ${edges()} 条`);
  assert(labels() === '第 1 次', `留下的结果应保持「第 1 次」，实际 ${labels()}`);
  assert(!find('.editor-notices [role="alert"]'), '成功删除后不应再显示旧错误');
  const deleted = await storedJob();
  assert(deleted.generations.filter(item => item.group).every(item => item.deletedAt) && deleted.generations.filter(item => !item.group).every(item => !item.deletedAt), '保存的记录应只把这组图片标为已删除');
  assert(await groupTasks() === 0, '删除后任务中心不应再列出这组生图');
  // Then 撤销 brings it back at its old place.
  await until(() => undo(), '删除后应提供撤销');
  assert(find('.editor-notices').textContent.includes('已删除'), '提示应说明已删除');
  undo().click();
  await until(() => groupNode() && groups().length === 2 && !undo(), '撤销后这组结果应回到画布');
  await until(() => edges() === lines, '撤销后连线应恢复');
  assert(labels() === '第 2 次,第 1 次', `撤销后次序应不变，实际 ${labels()}`);
  assert(place() === before, `撤销后这组应回到原来的位置 ${before}，实际 ${place()}`);
  assert((await storedJob()).generations.every(item => !item.deletedAt), '撤销后保存的记录不应再标为已删除');

  // When the user presses Delete on the selected older result, Then it is deleted the same way.
  const single = () => groups().find(group => group !== groupNode());
  await select(single());
  key(single().querySelector('.generation-cell'), 'Delete');
  await until(() => groups().length === 1 && groupNode() && undo(), '按 Delete 应删除选中的结果并提供撤销');
  undo().click();
  await until(() => groups().length === 2, '撤销后旧结果应回来');
  // Backspace inside a text field edits text and deletes nothing.
  await select(groupNode());
  const field = find('.canvas-composer textarea');
  field.focus(); key(field, 'Backspace');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert(groups().length === 2 && !undo(), '在文本框里按退格不应删除结果');

  // Failure path: a group still generating offers no delete and keeps running.
  const generate = () => find('.editor-primary .generate-button');
  await until(() => generate() && !generate().disabled, '应能再生成');
  setValue(find('select[aria-label="生图数量"]'), '2');
  generate().click();
  await until(() => groups().length === 3 && groups()[0].querySelector('.generation-cell[data-status="running"]'), '新的一组应在生成中');
  const running = () => groups()[0];
  await select(running());
  const button = deleteButton(running());
  assert(button?.getAttribute('aria-disabled') === 'true' && /生成中.*不能删除/.test(button.title), '生成中的结果应说明不能删除');
  button.click();
  key(running().querySelector('.generation-cell'), 'Delete');
  key(running().querySelector('.generation-cell'), 'Backspace');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert(groups().length === 3 && running().querySelector('.generation-cell[data-status="running"]') && !undo(), '生成中的结果不应被删除');
  document.documentElement.dataset.resultDeleteRegression = 'passed';
} catch (error) {
  document.documentElement.dataset.resultDeleteRegression = 'failed';
  document.documentElement.dataset.resultDeleteError = error.message;
  throw error;
}
