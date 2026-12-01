// Build + preview, then /<workspace|popup>.html?state=alignment&mode=recreate&promptLanguage=en&promptTranslateRegression=<translated|failed>&generationDelay=60000
// Runs the real React bundle with fake extension messages; no CLI/model calls.
//
// user fills in the Chinese prompt of an English-only version:
//   Given a 完整复刻 version reversed in English only, while the user generates in Chinese
//   Then generation stays disabled and says the version has no Chinese prompt yet, without falling back to English
//   And the prompt panel offers 补译 instead of an empty prompt, with copy disabled
//   When the user asks for the translation
//   Then the button shows it is running, and the version then shows its Chinese prompt and can generate
// user retries a failed translation:
//   Given the first translation fails
//   Then the failure is shown and 补译 can be clicked again
// user fills in the prompt from the quick panel:
//   Given the same version in the popup
//   Then the generation hint offers 补译, and generation is enabled once it completes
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
  element.dispatchEvent(new Event('change', { bubbles: true }));
};
const recreate = async () => {
  const mode = () => find('[aria-label="逆向模式"]');
  await waitFor(() => find('.online-dot:not(.offline), .connection .dot.online') && mode() && !mode().disabled, '界面应就绪');
  setValue(mode(), 'recreate');
  await waitFor(() => mode().value === 'recreate', '应切到完整复刻');
};
const flow = new URLSearchParams(location.search).get('promptTranslateRegression');
const popup = location.pathname.endsWith('/popup.html');

async function workspace() {
  const generate = () => find('.canvas-generation-actions .generate-button');
  const sheet = () => find('#workspace-prompt-sheet');
  const missing = () => sheet()?.querySelector('.prompt-missing');
  const translate = () => missing()?.querySelector('button');
  await waitFor(() => generate() && find('.canvas-generation-actions').textContent.includes('此版本还没有中文提示词'), '生图区应说明缺少中文提示词');
  assert(generate().disabled, '缺少中文提示词时不能生图，也不回退到英文');
  if (sheet().inert) find('[aria-label="展开提示词"]').click();
  await waitFor(() => !sheet().inert && translate(), '提示词面板应提供补译');
  assert(translate().textContent === '补译中文提示词', '补译按钮应说明目标语种');
  assert(sheet().querySelector('[aria-label="复制提示词"]').disabled, '没有中文提示词时不能复制');
  translate().click();
  await waitFor(() => translate()?.textContent === '正在补译…' && translate().disabled, '补译中应锁定按钮');
  if (flow === 'failed') {
    await waitFor(() => document.body.textContent.includes('补译超时，请重试') && translate() && !translate().disabled, '补译失败应说明原因并可重试');
    assert(generate().disabled, '补译失败后仍不能生图');
    translate().click();
  }
  await waitFor(() => !missing() && sheet().querySelector('.prompt-text')?.textContent.startsWith('（补译）'), '补译后应显示中文提示词');
  await waitFor(() => !generate().disabled, '补译后可以用中文生图');
  assert(!sheet().querySelector('[aria-label="复制提示词"]').disabled, '补译后可以复制');
  [...sheet().querySelectorAll('.language-tabs button')].find(button => button.textContent === 'English').click();
  await waitFor(() => sheet().querySelector('.prompt-text') && !sheet().querySelector('.prompt-text').textContent.startsWith('（补译）'), '英文提示词应保持原文');
}

async function quick() {
  const hint = () => find('.quick-generation-hint');
  const translate = () => [...(hint()?.querySelectorAll('button') || [])].find(button => ['补译', '正在补译…'].includes(button.textContent));
  const generate = () => find('.quick-result > button.primary');
  await waitFor(() => hint()?.textContent.includes('此版本还没有中文提示词') && translate(), '轻量面板应提示缺少中文提示词并提供补译');
  assert(generate().disabled, '缺少中文提示词时不能生图');
  translate().click();
  await waitFor(() => !hint()?.textContent.includes('此版本还没有中文提示词'), '补译完成后提示应消失');
  await waitFor(() => !generate().disabled, '补译后可以生图');
}

try {
  await recreate();
  await (popup ? quick() : workspace());
  document.documentElement.dataset.promptTranslateRegression = 'passed';
  find('#preview-notice').textContent = `补译回归：PASS · ${popup ? '轻量面板' : flow === 'failed' ? '失败重试' : '工作台'}`;
} catch (error) {
  document.documentElement.dataset.promptTranslateRegression = 'failed';
  find('#preview-notice').textContent = `补译回归：FAIL · ${error.message}`;
  console.error(error);
}
