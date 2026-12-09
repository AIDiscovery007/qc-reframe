// Build + preview, then /workspace.html?state=alignment&mode=recreate&group=4&task=11111111-1111-4111-8111-111111111111&generation=55555555-5555-4555-8555-555555555555&resultRevealRegression=1
// Runs the real React bundle with fake extension messages; no CLI/model calls.
// Scenario: user opens one result from a reminder into a version the board has not shown yet
//   Given the board shows another version of the project
//   When a reminder opens the older, single result of the latest version
//   Then once the board has settled that result is selected and centred in view, not lost to the board's own fit
//   And a reminder for a version without results centres that version's prompt the same way
// Failure path: a reminder naming a result that no longer exists still opens its version and shows the board.
const find = selector => document.querySelector(selector);
const assert = (value, message) => { if (!value) throw new Error(message); };
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const deadline = Date.now() + 10000;
const until = async (check, message) => {
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(typeof message === 'function' ? message() : message);
    await frame();
  }
};
const send = message => chrome.runtime.sendMessage(message);
const setValue = (element, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
  element.dispatchEvent(new Event('change', { bubbles: true }));
};
const mode = () => find('[aria-label="逆向模式"]');
const navigate = (task, generation) => {
  location.hash = 'workspace=' + new URLSearchParams({ task, ...(generation ? { generation } : {}), request: crypto.randomUUID() });
};
const version = () => find('[aria-label="提示词版本"]')?.value;
const shown = () => find('.editor-world')?.dataset.shown === 'true';
// Settling ends within SETTLE_MS (600ms); waiting past it shows where the board finally rests.
const rest = () => new Promise(resolve => setTimeout(resolve, 900));
try {
  await until(() => mode(), '工作台应就绪');
  if (mode().value !== 'recreate') setValue(mode(), 'recreate');
  await until(() => mode()?.value === 'recreate' && version(), '复刻版本应就绪');
  const projects = (await send({ type: 'alchemy:query', path: '/projects' })).value;
  const jobs = (await send({ type: 'alchemy:query', path: `/projects/${projects[0].id}` })).value.jobs;
  const job = jobs.find(item => item.generations?.some(generation => !generation.group) && item.generations.some(generation => generation.group));
  assert(job, '示例需有同时含单张与组图的版本');
  const target = job.generations.find(generation => !generation.group);
  const other = jobs.find(item => item.id !== job.id && !item.generations?.length);
  assert(other, '示例需有另一个无结果的版本');

  // The toolbar's 72px are excluded from the view a node is centred in.
  const offset = element => {
    const board = find('.editor-surface').getBoundingClientRect(), rect = element.getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2 - (board.left + board.width / 2)), y: Math.round(rect.top + rect.height / 2 - (board.top + (board.height - 72) / 2)) };
  };
  const centred = element => { const { x, y } = offset(element); return Math.abs(x) <= 2 && Math.abs(y) <= 2; };

  navigate(other.id);
  await until(() => version() === other.id && shown(), '应切到另一个版本');
  await rest();
  const prompt = find('[data-board-node="prompt"]');
  assert(prompt.dataset.selected === 'true' && centred(prompt), `无结果的版本应居中显示提示词，偏离 ${JSON.stringify(offset(prompt))}`);

  navigate(job.id, target.id);
  const node = () => find(`[data-board-node="output:${target.id}"]`);
  await until(() => version() === job.id && shown() && node(), '提醒应打开目标结果所在版本');
  await rest();
  assert(node().dataset.selected === 'true', '目标结果应被选中');
  assert(centred(node()), `目标结果应居中显示，偏离 ${JSON.stringify(offset(node()))}`);

  // Failure path: the named result is gone; the version still opens and the board is not left hidden.
  navigate(other.id);
  await until(() => version() === other.id && shown(), '应再次切到另一个版本');
  navigate(job.id, crypto.randomUUID());
  await until(() => version() === job.id && shown(), '目标结果不存在时仍应打开其版本并显示画布');
  document.documentElement.dataset.resultRevealRegression = 'passed';
  find('#preview-notice').textContent = '结果定位回归：PASS';
} catch (error) {
  document.documentElement.dataset.resultRevealRegression = 'failed';
  find('#preview-notice').textContent = `结果定位回归：FAIL · ${error.message}`;
  console.error(error);
}
