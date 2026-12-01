// Build + preview, then /<workspace|popup>.html?state=alignment&mode=recreate&partialPromptRegression=1&reverseDelay=5200
// Runs the real React bundle with fake extension messages; no CLI/model calls.
//
// user watches the prompt being written during a slow reverse:
//   Given a reverse whose final answer streams the prompt for a few seconds
//   When the user starts 仅逆向
//   Then the composer shows the prompt as it grows, labelled as still generating
//   And the partial text cannot be edited, copied or generated from
//   When the reverse completes
//   Then the partial prompt disappears and the saved prompt takes its place
const find = selector => document.querySelector(selector);
const assert = (value, message) => { if (!value) throw new Error(message); };
const waitFor = async (predicate, message) => {
  const deadline = Date.now() + 9000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
const popup = location.pathname.endsWith('/popup.html');
const reverse = () => popup ? [...document.querySelectorAll('.quick-submit button')].find(button => /仅逆向|更新提示词/.test(button.textContent)) : find('.canvas-generate');
const partial = () => find(popup ? '.quick-compose .partial-prompt' : '.canvas-composer .partial-prompt');
const text = () => partial()?.querySelector('.partial-prompt-text')?.textContent || '';

try {
  await waitFor(() => find('.online-dot:not(.offline), .connection .dot.online') && reverse() && !reverse().disabled, '界面应就绪');
  assert(!partial(), '逆向开始前不显示生成中的提示词');
  reverse().click();
  await waitFor(() => text().length > 0, '逆向输出阶段应显示生成中的提示词');
  const first = text();
  assert(partial().textContent.includes('提示词生成中'), '生成中的提示词应标明仍在生成');
  assert(partial().getAttribute('aria-busy') === 'true', '生成中的提示词应声明忙碌');
  assert(!partial().querySelector('textarea, input, button, [contenteditable="true"]'), '生成中的提示词不能编辑或复制');
  await waitFor(() => text().length > first.length && text().startsWith(first), '生成中的提示词应随输出增长');
  await waitFor(() => text().includes('\n'), '生成中的提示词应保留换行');
  await waitFor(() => !partial(), '逆向完成后生成中的提示词应消失');
  await waitFor(() => popup ? find('.quick-prompt-toggle') : find('[aria-label="展开提示词"], [aria-label="收起提示词"]'), '逆向完成后应显示保存的提示词入口');
  document.documentElement.dataset.partialPromptRegression = 'passed';
  find('#preview-notice').textContent = `生成中提示词回归：PASS · ${popup ? '轻量面板' : '工作台'}`;
} catch (error) {
  document.documentElement.dataset.partialPromptRegression = 'failed';
  find('#preview-notice').textContent = `生成中提示词回归：FAIL · ${error.message}`;
  console.error(error);
}
