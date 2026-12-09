// Production settings UI, synthetic messages only; no credentials or API calls.
// user picks the image channel and its Magpie model (imageSettingsRegression=wide|narrow)
//   Given Codex is saved and Magpie has no model yet
//   When OpenAI or Magpie is picked without a model, Then nothing is saved until a model is chosen;
//   When the Magpie address is empty, unreachable or replaced while reading, Then the model row says so and late catalogs are ignored;
//   When choosing a model fails to save, Then the choice stays, the error offers 重试 and nothing is retried by itself;
//   When the gateway stops listing the saved model, Then it stays shown as invalid and is never replaced automatically.
const requests = [], send = chrome.runtime.sendMessage;
chrome.runtime.sendMessage = message => { requests.push(structuredClone(message)); return send(message); };
const saves = () => requests.filter(message => message.type === 'alchemy:image-settings-save').map(message => message.settings);
const wait = async (predicate, message = '等待生图设置超时') => {
  const end = Date.now() + 6000;
  while (!predicate()) { if (Date.now() > end) throw new Error(message); await new Promise(resolve => setTimeout(resolve, 20)); }
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const assert = (value, message) => { if (!value) throw new Error(message); };
const section = () => document.querySelector('.image-generation-settings');
const chip = label => section()?.querySelector(`[aria-label="生图渠道"] button[aria-label="${label}"]`);
const pressed = () => [...section().querySelectorAll('[aria-label="生图渠道"] button')].find(item => item.getAttribute('aria-pressed') === 'true')?.getAttribute('aria-label');
const address = () => section().querySelector('input[aria-label="Magpie 地址"]');
const hint = () => section().querySelector('#magpie-model-status');
const modelSelect = () => section().querySelector('[aria-label="生图模型"]');
const refresh = () => section().querySelector('[aria-label="刷新模型"]');
const alert = () => section().querySelector('.image-problem [role="alert"]');
const retry = () => [...section().querySelectorAll('button')].find(item => item.textContent === '重试');
const commit = value => {
  const node = address(); node.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, value);
  node.dispatchEvent(new Event('input', { bubbles: true }));
  node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
};
const options = async () => {
  modelSelect().click();
  await wait(() => modelSelect().getAttribute('aria-expanded') === 'true', '模型菜单未打开');
  await wait(() => document.querySelectorAll('[role="option"]').length, '模型选项未出现');
  return [...document.querySelectorAll('[role="option"]')];
};
const closeOptions = async () => {
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(() => modelSelect().getAttribute('aria-expanded') === 'false', '模型菜单未关闭');
};
const choose = async label => { (await options()).find(item => item.textContent.includes(label)).click(); await wait(() => modelSelect().getAttribute('aria-expanded') === 'false', '模型菜单未关闭'); };
const open = async () => { document.querySelector('[aria-label="设置中心"]').click(); await wait(() => document.querySelector('.settings-center-nav')); [...document.querySelectorAll('.settings-center-nav [role=tab]')].find(button => button.textContent === '生图').click(); };
const close = async () => { document.querySelector('[aria-label="关闭设置"]').click(); await wait(() => !section()); };
try {
  await wait(() => document.querySelector('.connection-state')?.textContent.includes('已连接'));
  await open(); await wait(() => chip('Codex') && chip('Codex').getAttribute('aria-disabled') !== 'true');
  assert(pressed() === 'Codex', '旧配置默认 Codex');
  assert(!section().querySelector('.model-settings') && !/管理 (?:Codex|Agent) CLI/.test(section().textContent), '内置生图不展示文字模型配置或管理入口');

  chip('OpenAI').click(); await wait(() => section().querySelector('.api-key-settings'));
  assert(section().querySelector('#image-api-model-status').textContent === '先添加 Key' && section().querySelector('input[type="password"]').value === '', 'API 渠道先添加 Key，不回显密钥');
  assert(modelSelect().disabled || modelSelect().hasAttribute('data-disabled'), '没有 Key 时不能选模型');

  chip('Magpie').click(); await wait(() => address()?.value.includes('3425'));
  assert(!section().querySelector('input[type="password"]'), 'Magpie 不索要供应商密钥');
  await wait(() => hint()?.textContent === '选择模型后生效', '首次读取后提示选择模型');
  assert(saves().length === 0, '没有模型的渠道只切换显示，不保存');

  commit('http://127.0.0.1:3428');
  await wait(() => hint().textContent === 'Magpie 中没有可用的生图模型');
  assert(hint().getAttribute('role') === 'alert' && modelSelect().disabled && !refresh().disabled, '空目录明确提示并可刷新');
  commit('http://127.0.0.1:3427');
  await wait(() => hint().textContent.includes('Magpie 连接失败'));
  assert(hint().getAttribute('role') === 'alert', '连接失败在模型旁提示');
  refresh().click(); await wait(() => refresh().disabled);
  assert(modelSelect().disabled, '读取期间不能选择');
  await wait(() => !refresh().disabled);
  commit('http://127.0.0.1:3426');
  await wait(() => refresh().disabled);
  await sleep(300);
  commit('http://127.0.0.1:3425');
  await wait(() => hint().textContent === '选择模型后生效');
  await sleep(700);
  assert(!(await options()).some(item => item.textContent.includes('old/image')), '旧地址迟到目录不能覆盖新连接');
  await closeOptions();
  assert(saves().length === 0, '改地址不保存未选模型的渠道');

  await choose('fixture/image');
  await wait(() => alert()?.textContent.includes('Magpie 保存失败'), '保存失败应提示');
  assert(saves().length === 1 && pressed() === 'Magpie' && modelSelect().textContent.includes('fixture/image') && retry(), '保存失败保留选择并提供重试');
  await sleep(500);
  assert(saves().length === 1, '失败后不自动重试');
  retry().click();
  await wait(() => !alert() && section().querySelector('.image-saved')?.textContent === '已保存', '重试后应保存');
  assert(JSON.stringify(saves()[1]) === '{"provider":"magpie","baseUrl":"http://127.0.0.1:3425","model":"fixture/image"}', '保存渠道、地址与模型');
  await wait(() => hint().textContent === 'Magpie fixture', '保存后显示网关版本');

  await close(); await open(); await wait(() => modelSelect()?.textContent.includes('fixture/image') && hint()?.textContent === 'Magpie fixture');
  assert(pressed() === 'Magpie', '重开保留 Magpie');
  commit('http://127.0.0.1:3426'); await wait(() => refresh().disabled);
  await sleep(300);
  await close(); await open(); await wait(() => hint()?.textContent === 'Magpie fixture');
  await sleep(700);
  assert(address().value.endsWith(':3425') && !(await options()).some(item => item.textContent.includes('old/image')), '关闭再打开后不能接收旧面板目录');
  await closeOptions();
  assert(!saves().some(item => item.baseUrl?.endsWith(':3426')), '未读完的地址不保存');

  const before = saves().length;
  commit('http://127.0.0.1:3429');
  await wait(() => saves().length === before + 1, '新地址列出已选模型时应随之保存');
  assert(JSON.stringify(saves().at(-1)) === '{"provider":"magpie","baseUrl":"http://127.0.0.1:3429","model":"fixture/image"}', '改地址保留仍可用的模型');
  await wait(() => hint().textContent === 'Magpie fixture');
  // The preview's :3429 gateway drops fixture/image from its third read on.
  for (let reads = 0; reads < 3 && !hint().textContent.includes('已选模型不在当前目录'); reads++) {
    await wait(() => !refresh().disabled); refresh().click(); await wait(() => refresh().disabled); await wait(() => !refresh().disabled);
  }
  assert(hint().textContent === '已选模型不在当前目录，请重选' && hint().getAttribute('role') === 'alert', '失效模型明确提示');
  assert(modelSelect().getAttribute('aria-invalid') === 'true' && modelSelect().textContent.includes('fixture/image'), '失效的已保存模型保留展示');
  const listed = await options();
  assert(listed.some(item => item.textContent.includes('fixture/replacement')), '失效模型可由用户重新选择');
  await closeOptions();
  assert(saves().length === before + 1, '不能自动换模型');

  commit('http://127.0.0.1:3426'); await wait(() => refresh().disabled);
  await sleep(300);
  chip('OpenAI').click(); await wait(() => section().querySelector('.api-key-settings'));
  await sleep(700);
  assert(section().querySelector('#image-api-model-status').textContent === '先添加 Key', 'Magpie 不改写 API 渠道的 Key');
  assert(!hint(), '切换渠道后迟到目录不能泄漏到其他渠道');
  chip('Magpie').click(); await wait(() => hint()?.textContent.includes('已选模型不在当前目录'));
  assert(address().value.endsWith(':3429'), '切回后显示已保存的地址');
  assert(document.querySelector('.settings-center-content').scrollWidth <= document.querySelector('.settings-center-content').clientWidth + 1, '设置内容不能横向溢出');
  document.documentElement.dataset.imageSettingsRegression = 'passed';
  document.querySelector('#preview-notice').textContent = '生图设置回归：PASS';
} catch (error) {
  document.documentElement.dataset.imageSettingsRegression = 'failed';
  document.querySelector('#preview-notice').textContent = `生图设置回归：FAIL · ${error.message}`;
  console.error(error);
}
