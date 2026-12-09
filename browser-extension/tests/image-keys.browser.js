// Production settings UI over the preview's synthetic key catalogs; no key reaches any service and no image is generated.
// user manages an API channel's keys and picks a model that follows its key (imageKeysRegression=wide|narrow)
//   Given Gemini current with a migrated 默认 Key whose model was entered by hand
//   When a refused key is added, Then the error shows, nothing is added and the typed name stays for a retry;
//   When a usable key is added, Then its models are listed, the form closes and only its last four characters show;
//   When 默认 Key is re-read, a model is added by hand and removed from its menu, Then the list follows each change;
//   When a model under the new key is chosen, Then provider, key and model are saved together at once;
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
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const assert = (value, message) => { if (!value) throw new Error(message); };
const section = () => document.querySelector('.image-generation-settings');
const keySection = () => section()?.querySelector('.api-key-settings section:last-of-type');
const keys = () => [...section().querySelectorAll('.api-key-item')];
const keyItem = name => keys().find(node => node.querySelector('.whitespace-nowrap')?.textContent === name);
const button$ = (root, name) => [...root.querySelectorAll('button')].find(node => node.textContent.trim() === name);
const button = (root, name) => { if (!root) throw new Error(`找不到按钮「${name}」所在的区域`); return button$(root, name); };
const addForm = () => section().querySelector('form.api-key-add');
const field = name => addForm()?.querySelector(`input[aria-label="${name}"]`);
const alert = () => keySection()?.querySelector('[role="alert"]')?.textContent || '';
const fill = (node, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, value); node.dispatchEvent(new Event('input', { bubbles: true })); };
const chip = label => section().querySelector(`[aria-label="生图渠道"] button[aria-label="${label}"]`);
const pressed = () => [...section().querySelectorAll('[aria-label="生图渠道"] button')].find(item => item.getAttribute('aria-pressed') === 'true')?.getAttribute('aria-label');
const modelSelect = () => section().querySelector('[aria-label="生图模型"]');
const modelHint = () => section().querySelector('#image-api-model-status')?.textContent;
const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')];
async function keyMenu(name, label) {
  section().querySelector(`[aria-label="${name} 更多操作"]`).click();
  await wait(() => menuItems().some(item => item.textContent === label), `「${name}」菜单应有「${label}」`);
  menuItems().find(item => item.textContent === label).click();
  await wait(() => !menuItems().length, '菜单应关闭');
}
async function menuHas(name, label) {
  section().querySelector(`[aria-label="${name} 更多操作"]`).click();
  await wait(() => menuItems().length, `「${name}」菜单未打开`);
  const found = menuItems().some(item => item.textContent === label);
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(() => !menuItems().length, '菜单应关闭');
  return found;
}
// The options of one key's group in the model menu, read with the menu open and closed again.
async function groupOptions(key) {
  modelSelect().click();
  await wait(() => modelSelect().getAttribute('aria-expanded') === 'true', '模型菜单未打开');
  await wait(() => document.querySelectorAll('[role="option"]').length, '模型选项未出现');
  const group = [...document.querySelectorAll('[role="group"]')].find(node => node.firstElementChild?.textContent === key);
  const found = group ? [...group.querySelectorAll('[role="option"]')] : [];
  return { found, close: async () => {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(() => modelSelect().getAttribute('aria-expanded') === 'false', '模型菜单未关闭');
  } };
}
async function modelsOf(key) { const { found, close } = await groupOptions(key); const ids = found.map(node => node.textContent); await close(); return ids; }
async function chooseModel(key, model) {
  const { found } = await groupOptions(key);
  const option = found.find(node => node.textContent === model);
  if (!option) throw new Error(`「${key}」下没有 ${model}`);
  option.click();
  await wait(() => modelSelect().getAttribute('aria-expanded') === 'false', '模型菜单未关闭');
}
const addKey = (name, secret) => { fill(field('名称'), name); fill(field('Key'), secret); button(addForm(), '添加').click(); };
try {
  await wait(() => document.querySelector('.connection-state')?.textContent.includes('已连接'));
  document.querySelector('[aria-label="设置中心"]').click(); await wait(() => document.querySelector('.settings-center-nav'));
  [...document.querySelectorAll('.settings-center-nav [role=tab]')].find(node => node.textContent === '生图').click();
  await wait(() => section()?.querySelector('.api-key-settings'), 'Gemini 的 Key 管理未显示');
  assert(pressed() === 'Gemini', '当前渠道为 Gemini');
  const legacy = keyItem('默认 Key');
  assert(legacy?.textContent.includes('••••0003') && legacy.textContent.includes('1 个模型'), '迁移的默认 Key 只露末四位，列出其模型数');
  assert(modelHint() === '默认 Key' && modelSelect().textContent.includes('nano-banana-pro'), '当前选择显示其 Key 与模型');
  assert(!addForm(), '已有 Key 时添加表单收起');

  button(keySection(), '添加').click(); await wait(addForm, '添加表单未打开');
  addKey('被拒 Key', 'refused-key');
  await wait(() => alert().includes('HTTP 401'), '被拒 Key 应显示原因');
  assert(keys().length === 1 && field('名称').value === '被拒 Key', '被拒 Key 不保存，输入保留以便重试');

  addKey('备用 Key', 'fixture-secret-0004');
  await wait(() => field('Key')?.disabled, '读取模型期间应锁定表单');
  await wait(() => keyItem('备用 Key'), '可用 Key 应添加成功');
  assert(!addForm() && !alert(), '添加后收起表单并清除错误');
  assert(keyItem('备用 Key').textContent.includes('••••0004') && !document.body.innerHTML.includes('fixture-secret-0004'), '页面只显示末四位，不含完整密钥');
  assert((await modelsOf('备用 Key')).join('|') === 'gemini-3-pro-image|nano-banana-pro', '新 Key 的模型按 Key 分组列出');
  assert(sent('alchemy:image-key').at(-1).operation.baseUrl === 'https://generativelanguage.googleapis.com/v1beta', '地址留空时使用渠道默认地址');

  await keyMenu('默认 Key', '重新读取模型');
  await wait(() => keyItem('默认 Key').textContent.includes('2 个模型'), '重新读取后列出目录模型');
  assert((await modelsOf('默认 Key')).includes('gemini-3-pro-image'), '重新读取后模型可选');

  await keyMenu('备用 Key', '手动添加模型');
  const modelInput = () => section().querySelector('input[aria-label="为「备用 Key」添加模型 ID"]');
  await wait(modelInput, '手动模型输入框未出现');
  fill(modelInput(), 'custom-image'); button(modelInput().closest('form'), '添加').click();
  await wait(() => keyItem('备用 Key')?.textContent.includes('3 个模型'), '手动模型应加入');
  assert((await modelsOf('备用 Key')).includes('custom-image'), '手动模型可选');
  await keyMenu('备用 Key', '移除 custom-image');
  await wait(() => keyItem('备用 Key').textContent.includes('2 个模型'), '移除后手动模型消失');
  assert(!(await menuHas('备用 Key', '移除 custom-image')), '移除后菜单不再列出');

  await chooseModel('备用 Key', 'gemini-3-pro-image');
  await wait(() => modelHint() === '备用 Key', '应保存 Key 与模型');
  const saved = sent('alchemy:image-settings-save').at(-1).settings;
  assert(saved.provider === 'gemini' && saved.model === 'gemini-3-pro-image' && saved.keyId && saved.keyId !== 'legacy', '渠道、Key 与模型一起保存');

  await keyMenu('备用 Key', '重命名');
  const rename = () => section().querySelector('input[aria-label="Key 名称"]');
  await wait(rename, '重命名输入框未出现');
  fill(rename(), '新名称'); button(rename().closest('form'), '保存').click();
  await wait(() => keyItem('新名称') && modelHint() === '新名称', '重命名后显示新名称');

  await keyMenu('新名称', '删除');
  const confirm = () => keys().find(node => node.textContent.includes('删除「新名称」？'));
  await wait(() => confirm()?.textContent.includes('当前选择会被清空'), '删除已选 Key 前说明后果');
  button(confirm(), '删除').click();
  await wait(() => !keyItem('新名称') && !confirm(), '删除后 Key 消失');
  assert(modelHint() === '选择模型后生效' && !modelSelect().textContent.includes('gemini-3-pro-image'), '删除已选 Key 后需要重新选择');
  assert(!sent('alchemy:image-key').some(message => JSON.stringify(message).includes('fixture-secret-0004') && message.operation.action !== 'add'), '只有添加时发送密钥');

  chip('OpenAI').click(); await wait(() => addForm() && field('地址')?.value === '', 'OpenAI 没有 Key 时直接显示添加表单');
  addKey('OpenAI Key', 'fixture-secret-0006');
  await wait(() => keyItem('OpenAI Key'), '浏览 OpenAI 时应能添加 Key');
  assert(sent('alchemy:image-key').at(-1).operation.baseUrl === 'https://api.openai.com/v1', 'OpenAI 使用自己的默认地址');
  await keyMenu('OpenAI Key', '重新读取模型');
  await wait(() => sent('alchemy:image-key').at(-1).operation.action === 'refresh' && !keyItem('OpenAI Key').textContent.includes('正在读取'), '浏览 OpenAI 时应能重新读取');
  await sleep(400);
  assert(pressed() === 'OpenAI' && keyItem('OpenAI Key'), 'Key 操作不得把正在浏览的渠道切回已保存的 Gemini');

  button(keySection(), '添加').click(); await wait(addForm);
  addKey('切换中 Key', 'fixture-secret-0005');
  chip('Gemini').click(); await wait(() => keyItem('默认 Key'), '应能切回 Gemini');
  button(keySection(), '添加').click(); await wait(addForm);
  fill(field('名称'), 'Gemini 草稿');
  await sleep(700);
  assert(field('名称').value === 'Gemini 草稿' && field('地址').value === '' && !alert(), '另一渠道迟到的添加结果不得改写当前表单');

  chip('OpenAI').click(); await wait(() => keyItem('OpenAI Key') && modelSelect().getAttribute('data-disabled') === null);
  await chooseModel('OpenAI Key', 'gpt-image-2');
  chip('Gemini').click(); await wait(() => keyItem('默认 Key'), '保存未完成时应能切到 Gemini');
  button(keySection(), '添加').click(); await wait(addForm);
  fill(field('名称'), 'Gemini 第二草稿');
  await wait(() => sent('alchemy:image-settings-save').some(message => message.settings.provider === 'openai'), '应发出 OpenAI 保存');
  await sleep(900);
  await keyMenu('默认 Key', '重新读取模型');
  await sleep(600);
  assert(pressed() === 'Gemini' && field('名称')?.value === 'Gemini 第二草稿', '迟到的 OpenAI 保存不得让之后的设置刷新把页面切回 OpenAI');
  const content = document.querySelector('.settings-center-content');
  assert(content.scrollWidth <= content.clientWidth + 1, '设置页不能横向溢出');
  document.documentElement.dataset.imageKeysRegression = 'passed';
  document.querySelector('#preview-notice').textContent = 'Key 设置回归：PASS';
} catch (error) {
  document.documentElement.dataset.imageKeysRegression = 'failed';
  document.querySelector('#preview-notice').textContent = `Key 设置回归：FAIL · ${error.message}`;
  console.error(error);
}
