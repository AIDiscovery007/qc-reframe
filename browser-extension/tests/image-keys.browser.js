// Production settings UI over the preview's synthetic key catalogs; no key reaches any service and no image is generated.
// user manages an API channel's keys and picks a model that follows its key (imageKeysRegression=wide|narrow)
//   Given Gemini current with a migrated 默认 Key whose model was entered by hand
//   When a refused key is added, Then the error shows, nothing is added and the typed name stays for a retry;
//   When a usable key is added, Then its models are listed, the secret input is cleared and only its last four characters show;
//   When 默认 Key is refreshed, a model is added by hand and removed, Then the list follows each change;
//   When a model under the new key is saved, Then provider, key and model are sent together;
//   When that key is renamed and then deleted, Then the selection is cleared and saving needs a new choice;
//   When a key add starts on OpenAI and the user switches back to Gemini before it finishes, Then the late result does not touch the Gemini form;
//   When an OpenAI model save is still pending as the user switches to Gemini, Then its completion does not pull the page back to OpenAI.
const requests = [], send = chrome.runtime.sendMessage;
chrome.runtime.sendMessage = message => { requests.push(structuredClone(message)); return send(message); };
const sent = type => requests.filter(message => message.type === type);
const wait = async (predicate, message = '等待 Key 设置超时') => {
  const end = Date.now() + 6000;
  while (!predicate()) { if (Date.now() > end) throw new Error(message); await new Promise(resolve => setTimeout(resolve, 20)); }
};
const assert = (value, message) => { if (!value) throw new Error(message); };
const section = () => document.querySelector('.image-generation-settings');
const keys = () => [...section().querySelectorAll('.api-key-item')];
const keyItem = name => keys().find(node => node.querySelector('.api-key-head strong, .api-key-head input')?.textContent.startsWith(name) || node.querySelector('.api-key-head input')?.value === name);
const button = (root, name) => { if (!root) throw new Error(`找不到按钮「${name}」所在的 Key`); return button$(root, name); };
const button$ = (root, name) => [...root.querySelectorAll('button')].find(node => node.textContent.trim() === name);
const field = name => [...section().querySelectorAll('.api-key-add label')].find(node => node.textContent.startsWith(name)).querySelector('input');
const status = () => section().querySelector('.api-key-settings > [role=status]').textContent;
const alert = () => section().querySelector('.api-key-settings .settings-error')?.textContent || '';
const fill = (node, value) => { Object.getOwnPropertyDescriptor(node instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value').set.call(node, value); node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })); };
const modelSelect = () => section().querySelector('.api-key-select select');
const option = (key, model) => [...modelSelect().querySelectorAll('optgroup')].find(group => group.label === key)?.querySelector(`option[value$='${JSON.stringify(model)}]']`);
try {
  await wait(() => document.querySelector('.connection-state')?.textContent.includes('已连接'));
  document.querySelector('[aria-label="设置中心"]').click(); await wait(() => document.querySelector('.settings-center-nav'));
  [...document.querySelectorAll('.settings-center-nav button')].find(node => node.textContent === '生图渠道').click();
  await wait(() => section()?.querySelector('.api-key-settings'), 'Gemini 的 Key 管理未显示');
  assert(section().querySelector('select').value === 'gemini', '当前渠道为 Gemini');
  const legacy = keyItem('默认 Key');
  assert(legacy?.textContent.includes('已选') && legacy.textContent.includes('••••0003') && legacy.textContent.includes('未读取目录'), '迁移的默认 Key 显示为已选、只露末四位');
  assert(modelSelect().value === JSON.stringify(['legacy', 'nano-banana-pro']) && section().querySelector('.api-key-select .primary-action').disabled, '当前选择已保存时无需再次保存');

  fill(field('名称'), '被拒 Key'); fill(field('API Key'), 'refused-key');
  button(section(), '读取模型并添加').click();
  await wait(() => alert().includes('HTTP 401'), '被拒 Key 应显示原因');
  assert(keys().length === 1 && field('名称').value === '被拒 Key', '被拒 Key 不保存，输入保留以便重试');

  fill(field('名称'), '备用 Key'); fill(field('API Key'), 'fixture-secret-0004');
  button(section(), '读取模型并添加').click();
  await wait(() => button(section(), '正在读取模型…')?.disabled, '读取模型期间应显示忙碌');
  await wait(() => status().includes('已添加 Key'), '可用 Key 应添加成功');
  assert(field('API Key').value === '' && field('名称').value === '', '添加后清空输入');
  assert(keyItem('备用 Key')?.textContent.includes('••••0004') && !document.body.innerHTML.includes('fixture-secret-0004'), '页面只显示末四位，不含完整密钥');
  assert(option('备用 Key', 'gemini-3-pro-image'), '新 Key 的模型按 Key 分组列出');

  button(keyItem('默认 Key'), '刷新模型').click();
  await wait(() => status().includes('已刷新「默认 Key」'), '刷新应完成');
  assert(keyItem('默认 Key').textContent.includes('目录读取于') && option('默认 Key', 'gemini-3-pro-image'), '刷新后列出目录模型');

  const spare = () => keyItem('备用 Key');
  spare().querySelector('details').open = true;
  fill(spare().querySelector('details input'), 'custom-image'); button(spare(), '添加模型').click();
  await wait(() => spare().textContent.includes('custom-image') && spare().textContent.includes('手动'), '手动模型应列出');
  spare().querySelector('[aria-label="移除手动模型 custom-image"]').click();
  await wait(() => !spare().textContent.includes('custom-image'), '移除后手动模型消失');

  fill(modelSelect(), option('备用 Key', 'gemini-3-pro-image').value);
  section().querySelector('.api-key-select .primary-action').click();
  await wait(() => status().includes('已保存'), '应保存 Key 与模型');
  const saved = sent('alchemy:image-settings-save').at(-1).settings;
  assert(saved.provider === 'gemini' && saved.model === 'gemini-3-pro-image' && saved.keyId && saved.keyId !== 'legacy', '渠道、Key 与模型一起保存');
  await wait(() => spare().textContent.includes('已选'), '已保存的 Key 标为已选');

  button(spare(), '重命名').click(); await wait(() => spare()?.querySelector('.api-key-head input'), '重命名输入框未出现');
  const renaming = spare(); fill(renaming.querySelector('.api-key-head input'), '新名称'); button(renaming, '保存名称').click();
  await wait(() => keyItem('新名称') && status().includes('已重命名'), '重命名后显示新名称');

  button(keyItem('新名称'), '删除').click();
  await wait(() => keyItem('新名称').textContent.includes('当前选择会被清空'), '删除已选 Key 前说明后果');
  button(keyItem('新名称'), '确认删除').click();
  await wait(() => !keyItem('新名称') && status().includes('已删除'), '删除后 Key 消失');
  assert(modelSelect().value === '' && section().querySelector('.api-key-select .primary-action').disabled, '删除已选 Key 后需要重新选择');
  assert(!sent('alchemy:image-key').some(message => JSON.stringify(message).includes('fixture-secret-0004') && message.operation.action !== 'add'), '只有添加时发送密钥');

  fill(section().querySelector('select'), 'openai'); await wait(() => field('API 地址')?.value.includes('openai'), 'OpenAI 表单应显示其默认地址');
  fill(field('名称'), 'OpenAI Key'); fill(field('API Key'), 'fixture-secret-0006'); button(section(), '读取模型并添加').click();
  await wait(() => keyItem('OpenAI Key') && status().includes('已添加'), '浏览 OpenAI 时应能添加 Key');
  button(keyItem('OpenAI Key'), '刷新模型').click();
  await wait(() => status().includes('已刷新「OpenAI Key」'), '浏览 OpenAI 时应能刷新 Key');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert(section().querySelector('select').value === 'openai' && keyItem('OpenAI Key'), 'Key 操作不得把正在浏览的渠道切回已保存的 Gemini');
  fill(field('名称'), '切换中 Key'); fill(field('API Key'), 'fixture-secret-0005'); button(section(), '读取模型并添加').click();
  fill(section().querySelector('select'), 'gemini'); await wait(() => field('API 地址')?.value.includes('googleapis'), 'Gemini 表单应显示其默认地址');
  fill(field('名称'), 'Gemini 草稿');
  await new Promise(resolve => setTimeout(resolve, 700));
  assert(field('API 地址').value.includes('googleapis') && field('名称').value === 'Gemini 草稿' && !alert(), '另一渠道迟到的添加结果不得改写当前表单');
  fill(section().querySelector('select'), 'openai'); await wait(() => option('OpenAI Key', 'gpt-image-2'), 'OpenAI Key 的模型应可选');
  fill(modelSelect(), option('OpenAI Key', 'gpt-image-2').value); section().querySelector('.api-key-select .primary-action').click();
  fill(section().querySelector('select'), 'gemini'); await wait(() => field('API 地址')?.value.includes('googleapis'), '保存未完成时应能切到 Gemini');
  fill(field('名称'), 'Gemini 第二草稿');
  await wait(() => sent('alchemy:image-settings-save').some(message => message.settings.provider === 'openai'), '应发出 OpenAI 保存');
  await new Promise(resolve => setTimeout(resolve, 900));
  button(keyItem('默认 Key'), '刷新模型').click();
  await wait(() => status().includes('已刷新「默认 Key」') || section().querySelector('select').value !== 'gemini', 'Gemini 刷新应完成');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert(section().querySelector('select').value === 'gemini' && field('名称').value === 'Gemini 第二草稿', '迟到的 OpenAI 保存不得让之后的设置刷新把页面切回 OpenAI');
  const content = document.querySelector('.settings-center-content');
  assert(content.scrollWidth <= content.clientWidth + 1, '设置页不能横向溢出');
  document.documentElement.dataset.imageKeysRegression = 'passed';
  document.querySelector('#preview-notice').textContent = 'Key 设置回归：PASS';
} catch (error) {
  document.documentElement.dataset.imageKeysRegression = 'failed';
  document.querySelector('#preview-notice').textContent = `Key 设置回归：FAIL · ${error.message}`;
  console.error(error);
}
