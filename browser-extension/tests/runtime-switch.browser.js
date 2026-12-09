// Production App and the vendored coss menus over the preview's synthetic Agents, models and image settings; never
// calls a real CLI or model. Flows (runtimeSwitchRegression=…):
// reverse: user switches the reverse Agent, model and effort from the nested menu in the 生成参数 panel
//   Given Codex · preview-vision · medium current and Pi with a verified model
//   When the user picks Pi's checked model, Then only the Agent changes (no verification) and the label follows;
//   When the user then picks Codex · Vision Model · high, Then it is verified first (trigger busy), Codex is selected and the label shows high.
// reverse-failure: user picks a model that fails verification
//   Then the failure is shown beside the switcher, no Agent is selected and the label keeps the original configuration.
// channel: user switches the image channel from the menu in the 生成参数 panel
//   Given Codex built-in current and only Magpie configured, Then unconfigured channels are disabled;
//   When the user picks Magpie, Then only the provider is saved and the label and Magpie model field follow; 「生图渠道设置…」 opens that page.
// channel-failure: the save fails, Then the error is shown and the channel label is unchanged.
// channel-keys: user picks an API channel's key and model from the three-level menu
//   Given OpenAI with 主力 Key (selected, gpt-image-2) and 备用 Key, while Codex is current
//   When the user opens OpenAI 兼容 → 备用 Key → gpt-image-2.6, Then provider, key and model are saved together and the label names all three;
//   And Gemini without keys offers 添加 API Key…, and every nested popup stays inside the viewport.
// narrow: at 360px the triggers and nested menus stay inside the viewport without horizontal overflow.
// Every flow: opening a menu and its nested menus over the panel never changes the panel's size or makes it scroll,
//   and every menu is edged with the hairline token (--line), never the text colour.
const flow = new URLSearchParams(location.search).get('runtimeSwitchRegression');
const requests = [], send = chrome.runtime.sendMessage;
chrome.runtime.sendMessage = message => { requests.push(structuredClone(message)); return send(message); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async (predicate, message, timeout = 8000) => {
  const deadline = Date.now() + timeout;
  while (!predicate()) { if (Date.now() > deadline) throw new Error(message); await sleep(20); }
};
const assert = (value, message) => { if (!value) throw new Error(message); };
// Both switches sit in the 模型 row of the board's settings popover; each shows its error right after itself.
const settings = () => document.getElementById('editor-settings');
const reverse = () => settings()?.querySelector('.runtime-switch:is([aria-label^="逆向配置"], [aria-label^="正在验证"])');
const channel = () => settings()?.querySelector('.runtime-switch:is([aria-label^="生图渠道"], [aria-label="正在切换生图渠道"])');
const errorAfter = trigger => {
  for (let node = trigger?.nextElementSibling; node && !node.matches('.runtime-switch'); node = node.nextElementSibling) if (node.matches('.runtime-switch-error')) return node;
};
const text = node => node?.querySelector('span')?.textContent;
const item = (name, role = '[role^=menuitem]') => [...document.querySelectorAll(role)].find(node => node.textContent.trim().startsWith(name));
const openItem = async name => { await waitFor(() => item(name), `菜单项「${name}」未出现`); item(name).click(); await sleep(150); };
const sent = type => requests.filter(message => message.type === type);
const panelBox = () => { const panel = settings(), box = panel.getBoundingClientRect(); return JSON.stringify([box.x, box.y, box.width, box.height, panel.scrollWidth, panel.scrollHeight]); };
const panelSteady = (before, message) => assert(panelBox() === before, `${message}：面板 ${before} → ${panelBox()}`);
const lineColour = () => { const probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--line)'; const colour = getComputedStyle(probe).color; probe.remove(); return colour; };
const hairlined = () => [...document.querySelectorAll('[data-slot=menu-popup],[data-slot=menu-sub-content]')].every(node => getComputedStyle(node).borderTopColor === lineColour());
const inViewport = () => [...document.querySelectorAll('[data-slot=menu-popup],[data-slot=menu-sub-content]')].every(node => {
  const box = node.getBoundingClientRect();
  return box.left >= 0 && box.top >= 0 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5;
});
try {
  await waitFor(() => text(reverse()) === 'Codex · preview-vision · medium' && text(channel()) === 'Codex 内置', '切换器未显示当前配置');
  settings().showPopover();
  await waitFor(() => settings().matches(':popover-open') && reverse().checkVisibility(), '生成参数面板应打开');
  if (flow === 'reverse') {
    reverse().click(); await openItem('Pi');
    await waitFor(() => item('Pi Model', '[role=menuitemradio]')?.getAttribute('aria-checked') === 'true', 'Pi 已验证的模型应已勾选');
    item('Pi Model', '[role=menuitemradio]').click();
    await waitFor(() => text(reverse()) === 'Pi · preview/pi-model', `切换 Agent 后标签应更新，实际「${text(reverse())}」`);
    assert(!sent('alchemy:model-verify').length && sent('alchemy:agent-select').at(-1)?.agent === 'pi', '已验证配置只切换 Agent，不重新验证');
    const resting = panelBox();
    reverse().click(); await openItem('Codex'); await openItem('Vision Model');
    await waitFor(() => item('high'), '强度菜单应打开');
    panelSteady(resting, '三级菜单打开时生成参数面板不能变化');
    assert(hairlined(), `菜单边框应为细线色 ${lineColour()}，实际 ${[...document.querySelectorAll('[data-slot=menu-popup]')].map(node => getComputedStyle(node).borderTopColor)}`);
    await openItem('high');
    await waitFor(() => reverse().disabled && text(reverse()).startsWith('正在验证'), '验证期间应显示忙碌并禁用');
    await waitFor(() => text(reverse()) === 'Codex · preview-vision · high', `验证后应切到 Codex · high，实际「${text(reverse())}」`);
    const verify = sent('alchemy:model-verify').at(-1);
    assert(verify?.agent === 'codex' && verify.model === 'preview-vision' && verify.reasoningEffort === 'high', '应验证所选模型与强度');
    assert(sent('alchemy:agent-select').at(-1)?.agent === 'codex', '验证成功后才选择 Agent');
  } else if (flow === 'reverse-failure') {
    reverse().click(); await openItem('Codex'); await openItem('Unavailable Model'); await openItem('high');
    await waitFor(() => errorAfter(reverse())?.textContent.includes('该模型当前无法调用'), '验证失败应就近提示');
    assert(text(reverse()) === 'Codex · preview-vision · medium', '失败后保留原配置');
    assert(!sent('alchemy:agent-select').length, '失败后不能选择 Agent');
  } else if (flow === 'channel' || flow === 'channel-failure') {
    const resting = panelBox();
    channel().click();
    await waitFor(() => item('Magpie', '[role=menuitemradio]'), '渠道菜单未加载');
    panelSteady(resting, '渠道菜单打开时生成参数面板不能变化');
    assert(item('OpenAI')?.textContent.includes('未配置') && item('Gemini')?.textContent.includes('未配置'), '未添加 Key 的渠道应标明未配置');
    assert(item('Codex 内置', '[role=menuitemradio]').getAttribute('aria-checked') === 'true', '当前渠道应勾选');
    item('Magpie', '[role=menuitemradio]').click();
    await waitFor(() => sent('alchemy:image-settings-save').length, '应保存渠道');
    assert(JSON.stringify(sent('alchemy:image-settings-save')[0].settings) === '{"provider":"magpie"}', '只切换渠道，不改写其配置');
    if (flow === 'channel') {
      await waitFor(() => text(channel()) === 'Magpie' && document.querySelector('.generation-model-field'), '切换后标签与 Magpie 模型选择应更新');
      channel().click(); await openItem('生图渠道设置');
      await waitFor(() => document.querySelector('.settings-center-nav [role=tab][aria-selected="true"]')?.textContent === '生图', '应打开生图渠道设置');
    } else {
      await waitFor(() => errorAfter(channel())?.textContent.includes('保存失败'), '保存失败应就近提示');
      assert(text(channel()) === 'Codex 内置', '失败后保留原渠道');
    }
  } else if (flow === 'channel-keys') {
    channel().click(); await openItem('OpenAI 兼容');
    await waitFor(() => item('主力 Key'), 'Key 层未出现');
    assert(item('主力 Key').textContent.includes('已选') && !item('备用 Key').textContent.includes('已选'), '已保存的 Key 应标记');
    await openItem('备用 Key');
    await waitFor(() => item('gpt-image-2.6', '[role=menuitemradio]'), '模型层未出现');
    assert(item('gpt-image-2.5', '[role=menuitemradio]').getAttribute('aria-checked') === 'false', '未选 Key 下的模型不应勾选');
    await sleep(200); assert(inViewport(), '三层菜单应完整留在视口内');
    item('gpt-image-2.6', '[role=menuitemradio]').click();
    await waitFor(() => sent('alchemy:image-settings-save').length, '应保存 Key 与模型');
    assert(JSON.stringify(sent('alchemy:image-settings-save')[0].settings) === '{"provider":"openai","keyId":"key-2","model":"gpt-image-2.6"}', '渠道、Key 与模型一起保存');
    await waitFor(() => text(channel()) === 'OpenAI 兼容 · 备用 Key · gpt-image-2.6', `标签应写明渠道、Key 与模型，实际「${text(channel())}」`);
    channel().click(); await openItem('Gemini');
    await waitFor(() => item('添加 API Key'), '没有 Key 的渠道应引导添加');
    await openItem('添加 API Key');
    await waitFor(() => document.querySelector('.settings-center-nav [role=tab][aria-selected="true"]')?.textContent === '生图', '应打开生图渠道设置');
  } else if (flow === 'narrow') {
    assert(reverse().getBoundingClientRect().right <= innerWidth && channel().getBoundingClientRect().right <= innerWidth, '窄屏切换器应在视口内');
    reverse().click(); await openItem('Codex'); await openItem('Vision Model');
    await waitFor(() => item('xhigh'), '强度菜单未打开');
    await sleep(200);
    assert(inViewport(), '嵌套菜单应完整留在视口内');
    assert(document.documentElement.scrollWidth <= innerWidth, '页面不应横向溢出');
  } else throw new Error(`未知场景 ${flow}`);
  document.documentElement.dataset.runtimeSwitchRegression = 'passed';
  document.querySelector('#preview-notice').textContent = '切换器回归：PASS';
} catch (error) {
  document.documentElement.dataset.runtimeSwitchRegression = 'failed';
  document.querySelector('#preview-notice').textContent = `切换器回归：FAIL · ${error.message}`;
  console.error(error);
}
