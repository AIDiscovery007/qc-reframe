// Production plugin instruction settings, synthetic messages only; no bridge or model calls.
// user: Given the built-in instruction When the user edits, saves, reopens and restores it Then each step is saved explicitly and a failed save keeps the draft.
const wait = async predicate => {
  const end = Date.now() + 6000;
  while (!predicate()) { if (Date.now() > end) throw new Error('等待插件指令超时'); await new Promise(resolve => setTimeout(resolve, 20)); }
};
const assert = (value, message) => { if (!value) throw new Error(message); };
const section = () => document.querySelector('.plugin-instructions');
const editor = () => section()?.querySelector('textarea');
const button = label => [...section().querySelectorAll('button')].find(item => item.textContent === label);
const status = () => section().querySelector('[role="status"]').textContent;
const fill = value => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor(), value); editor().dispatchEvent(new Event('input', { bubbles: true })); };
const open = async () => {
  document.querySelector('[aria-label="设置中心"]').click(); await wait(() => document.querySelector('.settings-center-nav'));
  [...document.querySelectorAll('.settings-center-nav [role=tab]')].find(item => item.textContent === '指令').click();
};
const close = async () => { document.querySelector('[aria-label="关闭设置"]').click(); await wait(() => !section()); };
const scenario = new URLSearchParams(location.search).get('pluginInstructionsRegression');
try {
  await wait(() => document.querySelector('.connection-state')?.textContent.includes('已连接'));
  await open(); await wait(section);
  await wait(() => !editor().disabled);
  const builtin = editor().value;
  assert(builtin.includes('资深视觉设计师'), '首次显示内置指令');
  assert(!button('保存') && !button('放弃') && !button('恢复内置'), '未修改的内置指令没有保存、放弃或恢复操作');
  assert(section().textContent.includes(`${builtin.length} / `), '显示字数与上限');
  fill('只用摄影术语描述光线。');
  await wait(() => button('保存') && !button('保存').disabled);
  assert(button('放弃'), '草稿可放弃');
  if (scenario === 'failure') {
    button('保存').click(); await wait(() => section().querySelector('[role="alert"]'));
    assert(editor().value === '只用摄影术语描述光线。' && button('保存') && !button('恢复内置'), '保存失败保留草稿，已保存的仍是内置指令');
  }
  button('保存').click(); await wait(() => status() === '已保存');
  assert(!section().querySelector('[role="alert"]') && !button('保存') && button('恢复内置'), '保存成功后可恢复内置');
  await close(); await open(); await wait(() => editor() && !editor().disabled);
  assert(editor().value === '只用摄影术语描述光线。', '重开读取已保存指令');
  fill('临时草稿');
  await wait(() => button('放弃'));
  button('放弃').click();
  await wait(() => editor().value === '只用摄影术语描述光线。' && !button('保存'));
  button('恢复内置').click();
  await wait(() => status() === '已恢复内置');
  assert(editor().value === builtin && !button('恢复内置') && !button('保存'), '恢复内置立即保存，之后随插件更新');
  const content = document.querySelector('.settings-center-content');
  assert(content.scrollWidth <= content.clientWidth + 1, '设置内容不能横向溢出');
  document.documentElement.dataset.pluginInstructionsRegression = 'passed';
  document.querySelector('#preview-notice').textContent = '插件指令回归：PASS';
} catch (error) {
  document.documentElement.dataset.pluginInstructionsRegression = 'failed';
  document.querySelector('#preview-notice').textContent = `插件指令回归：FAIL · ${error.message}`;
  console.error(error);
}
