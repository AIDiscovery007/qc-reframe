// Production App with the preview's synthetic health; never calls a real CLI or model.
// user sees the current reverse Agent, model and effort with the image channel in the sidebar
//   Given a connected service (Codex · preview-vision · medium, or no verified model, or the Magpie channel)
//   When the workspace sidebar is shown
//   Then it names the reverse Agent, model and effort and only the image channel, and each line opens its settings page.
const scenario = new URLSearchParams(location.search).get('runtimeSummaryRegression');
const expected = {
  selected: ['Codex · preview-vision · medium', 'Codex 内置'],
  unselected: ['Codex · 未选择模型', 'Codex 内置'],
  magpie: ['Codex · preview-vision · medium', 'Magpie'],
}[scenario];
const waitFor = async (predicate, message) => {
  const deadline = Date.now() + 6000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
const assert = (value, message) => { if (!value) throw new Error(message); };
const lines = () => [...document.querySelectorAll('.runtime-summary button')];
const active = () => document.querySelector('.settings-center-nav [aria-current="page"]')?.textContent;
try {
  assert(expected, `未知场景 ${scenario}`);
  await waitFor(() => lines().length === 2 && lines()[0].textContent.includes(expected[0].split(' · ').at(-1)), '侧栏未显示当前配置');
  const [reverse, generation] = lines();
  assert(reverse.textContent === `逆向${expected[0]}`, `逆向配置应为「${expected[0]}」，实际「${reverse.textContent}」`);
  assert(generation.textContent === `生图${expected[1]}`, `生图渠道应为「${expected[1]}」，实际「${generation.textContent}」`);
  const sidebar = document.querySelector('#workspace-sidebar');
  assert(lines().every(line => line.getBoundingClientRect().right <= sidebar.getBoundingClientRect().right + 0.5 && line.scrollWidth <= line.clientWidth + 1), '配置行不应横向溢出侧栏');
  for (const [line, label] of [[reverse, '插件模型'], [generation, '生图渠道']]) {
    line.click();
    await waitFor(() => active() === label, `点击后应打开「${label}」`);
    document.querySelector('.settings-close').click();
    await waitFor(() => !document.querySelector('.settings-center[open]'), '设置中心应可关闭');
  }
  document.documentElement.dataset.runtimeSummaryRegression = 'passed';
  document.querySelector('#preview-notice').textContent = '当前配置摘要回归：PASS';
} catch (error) {
  document.documentElement.dataset.runtimeSummaryRegression = 'failed';
  document.querySelector('#preview-notice').textContent = `当前配置摘要回归：FAIL · ${error.message}`;
  console.error(error);
}
