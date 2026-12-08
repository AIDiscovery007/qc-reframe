// Build + preview, then /workspace.html?state=alignment&mode=recreate&generationActionsRegression=1&generationDelay=60000&generationStartDelay=200
// Runs the real React bundle with fake extension messages; no CLI/model calls.
const find = selector => document.querySelector(selector);
const assert = (value, message) => { if (!value) throw new Error(message); };
const waitFor = async (predicate, message) => {
  const deadline = Date.now() + 6000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
const setValue = (element, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
  element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};
// The board toolbar: one main action, the others behind its caret; settings in their own popover.
const generate = () => find('.editor-primary .generate-button');
const actions = () => find('.canvas-primary-actions[aria-label="生成操作"]');
const reverse = () => [...document.querySelectorAll('.canvas-generate')].find(button => !/逆向并生图|取消流程/.test(button.textContent));
const chain = () => [...document.querySelectorAll('.canvas-generate')].find(button => /逆向并生图|取消流程/.test(button.textContent));
const ratio = () => find('#editor-settings .generation-ratio-fields select');
const notices = () => find('.editor-notices').textContent;
const prompt = () => find('[data-board-node="prompt"]');
try {
  await waitFor(() => find('[aria-label="逆向模式"]'), '工作台应就绪');
  setValue(find('[aria-label="逆向模式"]'), 'recreate');
  await waitFor(() => generate() && !generate().disabled, '主操作应直接可用');
  const sizeSelect = ratio();
  assert(document.querySelectorAll('.generate-button').length === 1, '只能存在一套生图操作');
  assert(actions().contains(reverse()) && actions().contains(generate()), '两个生成动作必须在同一操作栏');
  assert(reverse().textContent === '更新提示词' && generate().textContent === '再生成图片', '两个动作名称必须明确区分');
  assert(find('.editor-primary').children.length === 1 && find('#editor-more').contains(reverse()), '有提示词时主按钮只有生图，更新提示词在更多菜单');
  assert(!generate().closest('[inert]') && !reverse().closest('[inert]') && prompt() && !prompt().closest('[inert]'), '提示词不能阻断统一操作栏');
  setValue(ratio(), 'custom');
  await waitFor(() => find('[aria-label="比例宽"]'), '应显示自定义比例');
  setValue(find('[aria-label="比例宽"]'), '0');
  await waitFor(() => generate().disabled, '无效比例必须阻止生成');
  assert(find('.ratio-hint').textContent === '宽高须为 1–10000 的整数，比例须在 1:20 至 20:1 之间。', '比例提示应与扩展和本机服务的提示同一措辞');
  setValue(find('[aria-label="比例宽"]'), '7');
  setValue(find('[aria-label="比例高"]'), '5');
  await waitFor(() => !generate().disabled, '合法比例应可生成');
  find('[aria-label="编辑提示词"]').click();
  await waitFor(() => generate().disabled && notices().includes('编辑未保存') && prompt().dataset.editing === 'true', '未保存编辑应禁用生图并解释原因');
  find('.prompt-save button:first-child').click(); // 取消
  await waitFor(() => !generate().disabled && prompt().dataset.editing === 'false', '取消编辑应恢复生图');
  assert(sizeSelect === ratio() && find('[aria-label="比例宽"]').value === '7', '编辑提示词应复用尺寸控件并保留比例');
  const instruction = find('[aria-label="任务指令"]');
  const original = instruction.value;
  setValue(instruction, original + ' 修改');
  await waitFor(() => generate().disabled && notices().includes('更新提示词'), '过期输入必须禁用并提示更新');
  setValue(instruction, original);
  await waitFor(() => !generate().disabled, '还原输入应恢复生图');
  generate().click();
  await waitFor(() => generate().textContent.includes('正在提交'), '请求提交期间应锁定');
  assert(ratio().disabled, '提交期间尺寸不能更改');
  await waitFor(() => find('[aria-label="取消生图"]'), '运行中应保留取消入口');
  assert(generate() === find('[aria-label="取消生图"]') && ![...document.querySelectorAll('button')].some(button => /再生成图片|生成图片/.test(button.textContent) && !button.disabled), '运行中主按钮只能取消，防止重复提交');
  assert(reverse() && actions().contains(reverse()) && !reverse().closest('[inert]'), '结果页两个动作应可达');
  find('[aria-label="取消生图"]').click();
  await waitFor(() => generate() && !generate().disabled && generate().textContent === '再生成图片', '取消后应恢复主操作');
  const versions = find('[aria-label="提示词版本"]');
  const current = versions.value;
  setValue(versions, 'older-style');
  await waitFor(() => generate()?.textContent === '生成图片', '未生成版本应显示首次生图操作');
  assert(ratio().value === 'auto', '版本之间不能泄漏临时比例');
  setValue(versions, current);
  await waitFor(() => generate()?.textContent === '再生成图片', '切回版本应恢复其生图历史');
  setValue(versions, 'new');
  await waitFor(() => !generate() && chain() && find('.editor-primary').contains(chain()), '无结果时不能生图，主按钮应为逆向并生图');
  assert(reverse().textContent === '仅逆向' && find('#editor-more').contains(reverse()) && !reverse().disabled, '无结果时仅逆向仍可见且可用');
  reverse().click();
  await waitFor(() => reverse()?.getAttribute('aria-busy') === 'true', '应开始逆向');
  assert(!generate() && reverse().textContent === '取消提示词' && find('.editor-primary').contains(reverse()), '提示词运行中保留明确取消动作');
  await waitFor(() => reverse()?.getAttribute('aria-busy') === 'false' && generate() && !generate().disabled, '逆向完成应直接激活主操作');
  setValue(find('[aria-label="提示词版本"]'), 'new');
  await waitFor(() => !generate() && reverse()?.textContent === '仅逆向', '新输入应回到生图未就绪状态');
  reverse().click();
  await waitFor(() => reverse()?.textContent === '取消提示词', '提示词任务应有取消入口');
  reverse().click();
  await waitFor(() => reverse()?.getAttribute('aria-busy') === 'false', '提示词取消应恢复');
  assert(!generate(), '取消提示词不能直接生图');
  document.documentElement.dataset.generationActionsRegression = 'passed';
  find('#preview-notice').textContent = '主操作行为回归：PASS · 双动作 / 无结果 / 比例 / 编辑 / 提交取消 / 版本隔离';
} catch (error) {
  document.documentElement.dataset.generationActionsRegression = 'failed';
  find('#preview-notice').textContent = `主操作行为回归：FAIL · ${error.message}`;
  console.error(error);
}
