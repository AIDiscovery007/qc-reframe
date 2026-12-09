// Real settings components with synthetic preview messages; no CLI, login or model calls.
const waitFor = async (predicate, what = 'Agent 设置') => {
  const deadline = Date.now() + 6000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待${what}超时`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
const assert = (value, message) => { if (!value) throw new Error(message); };
const $ = selector => document.querySelector(selector);
const open = () => chrome.runtime.sendMessage({ type: 'alchemy:open-workspace', view: 'settings', section: 'models', context: { mode: 'recreate' } });
const recover = (section, agent) => chrome.runtime.sendMessage({ type: 'alchemy:open-workspace', view: 'settings', section, agent, context: { mode: 'recreate' } });
const agentChip = label => $(`[aria-label="逆向 Agent"] button[aria-label="${label}"]`);
const pressed = button => button?.getAttribute('aria-pressed') === 'true';
const ready = () => agentChip('Pi') && agentChip('Pi').getAttribute('aria-disabled') !== 'true';
const dot = () => $('.model-settings [role="img"]')?.getAttribute('aria-label');
const verified = () => dot() === '已验证';
const trigger = () => $('.model-settings [aria-label="模型"]');
const modelText = () => trigger()?.textContent.trim();
const effortChip = label => $(`.model-settings [aria-label="推理强度"] button[aria-label="${label}"]`);
const button = (text, root = document) => [...root.querySelectorAll('button')].find(item => item.textContent.trim() === text);
const cliTitle = () => $('.agent-cli-settings h3')?.textContent;
const card = () => $('.agent-setup-card');
async function chooseModel(label) {
  trigger().click();
  await waitFor(() => [...document.querySelectorAll('[role="option"]')].some(option => option.textContent.includes(label)), `${label} 选项`);
  [...document.querySelectorAll('[role="option"]')].find(option => option.textContent.includes(label)).click();
  await waitFor(() => trigger().getAttribute('aria-expanded') === 'false', '模型菜单关闭');
}
async function menuItem(trigger, label) {
  trigger.click();
  await waitFor(() => [...document.querySelectorAll('[role="menuitem"]')].some(item => item.textContent.includes(label)), `${label} 菜单项`);
  [...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.includes(label)).click();
}
try {
  await waitFor(() => $('.connection-state')?.textContent.includes('已连接'), '连接');
  await open();
  await waitFor(ready);
  await waitFor(verified, '已验证');
  assert(pressed(agentChip('Codex')), '旧设置默认 Codex');
  assert(!button('验证并使用'), '选择即验证，不再有验证按钮');
  // user: Given a verified model, When the user picks another effort, Then it is verified and used without another click.
  effortChip('高').click();
  await waitFor(() => dot() === '验证中', '验证中');
  assert(!verified(), '验证中不显示旧成功');
  await waitFor(verified);
  assert(pressed(effortChip('高')), '验证成功绑定当前强度');
  // Failure path: an unusable model is reported, never shown as verified.
  await chooseModel('Unavailable Model');
  await waitFor(() => $('.model-settings [role="alert"]'), '验证失败提示');
  assert(dot() === '验证失败' && !verified(), '失败模型不能保留已验证');
  await chooseModel('Vision Model');
  await waitFor(verified);
  assert(pressed(effortChip('中')), '换模型使用其推荐强度');
  assert(!$('.agent-selection-status:not(.sr-only), .model-status'), '空闲时无重复说明');
  // Switching Agent: a failed save keeps the old Agent and the focus.
  agentChip('Pi').focus();
  agentChip('Pi').click();
  await waitFor(() => $('.agent-settings > [role="alert"]'), 'Agent 保存失败');
  assert(pressed(agentChip('Codex')) && !pressed(agentChip('Pi')), '保存失败必须保留原 Agent');
  assert(document.activeElement === agentChip('Pi'), '保存失败保留焦点');
  await waitFor(ready);
  agentChip('Pi').click();
  await waitFor(() => pressed(agentChip('Pi')) && card(), 'Pi 安装卡片');
  // user: Given Pi is not installed, When the user installs it from settings, Then a failure is shown and a retry installs it.
  assert(card().getAttribute('aria-label') === '安装 Pi' && !$('.model-settings'), '未安装时只显示安装');
  button('安装 0.60.0', card()).click();
  await waitFor(() => $('.agent-setup [role="alert"]'), '安装失败');
  assert(pressed(agentChip('Pi')), '安装失败保留逆向 Agent');
  await waitFor(() => button('安装 0.60.0') && !button('安装 0.60.0').disabled, '重新安装');
  button('安装 0.60.0').click();
  await waitFor(() => $('.cli-version')?.textContent === '0.60.0', 'Pi 安装完成');
  await waitFor(() => modelText() === 'Pi Model', 'Pi 模型');
  assert(cliTitle() === 'Pi CLI' && document.querySelectorAll('.agent-cli-settings').length === 1, '仅一个跟随 Agent 的 CLI 区');
  // user: Given Pi is current, When the service's own check finds a newer Pi, Then settings offer 更新 without a manual re-check button.
  assert(!button('重新检测', $('.agent-cli-settings')), '正常版本不显示重新检测');
  await chrome.runtime.sendMessage({ type: 'alchemy:cli-check', agent: 'pi' });
  await waitFor(() => button('更新'), '发现更新');
  button('更新').click();
  await waitFor(() => $('.cli-version')?.textContent === '0.61.0', '升级完成');
  await waitFor(() => ready() && verified());
  // Pi verifications in the preview: 1 ok, 2 failed, 3 ok, 4 request error, 5 ok.
  await chooseModel('Pi Draft Model'); await waitFor(verified);
  await chooseModel('Pi Model');
  await waitFor(() => $('.model-settings [role="alert"]'), 'Pi 验证失败');
  assert(!verified(), '相同配置验证失败，不显示旧成功');
  button('重试', $('.model-settings')).click();
  await waitFor(verified, '重试后已验证');
  await chooseModel('Pi Draft Model');
  await waitFor(() => $('.model-settings [role="alert"]'), '请求失败');
  assert(!verified(), '请求失败不得沿用上一次成功');
  await chooseModel('Pi Model'); await waitFor(verified);
  // user: Given each Agent's model list was read once, When the user opens settings and switches Agent, Then the saved list is shown without refreshing it.
  assert(!globalThis.previewModelRefreshes, '打开设置和切换 Agent 不重新刷新模型列表');
  $('[aria-label="刷新列表"]').click();
  await waitFor(() => globalThis.previewModelRefreshes === 1, '刷新');
  await waitFor(() => dot() === '未验证' && button('使用', $('.model-settings')) && !button('使用', $('.model-settings')).disabled, '上下文失信后待使用');
  button('使用', $('.model-settings')).click();
  await waitFor(verified);
  // A recovery link for another Agent's CLI focuses the current Agent and never silently switches.
  await recover('cli', 'codex');
  await waitFor(() => document.activeElement === $('.agent-management-target'), '管理区焦点');
  assert(cliTitle() === 'Pi CLI' && pressed(agentChip('Pi')), 'Codex 恢复不暗改当前 Pi');
  assert($('.agent-management-target').textContent.includes('请先在上方选择 Codex'), '不同恢复对象明确引导选择 Codex');
  await recover('cli', 'pi');
  await waitFor(() => !$('.agent-management-target .settings-info'), '提示消失');
  await recover('cli', 'codex');
  await waitFor(() => $('.agent-management-target .settings-info'), '提示');
  await recover('cli');
  await waitFor(() => !$('.agent-management-target .settings-info'), '无 Agent 恢复');
  assert(document.activeElement === $('.agent-management-target'), '无 Agent 恢复管理当前 Agent');
  // Reopen starts a delayed Pi status read; quickly selecting Codex must isolate that reply.
  $('[aria-label="关闭设置"]').click();
  await waitFor(() => !$('.settings-center'), '关闭');
  await open(); await waitFor(ready);
  agentChip('Codex').click();
  await waitFor(() => pressed(agentChip('Codex')) && cliTitle() === 'Codex CLI', 'Codex 管理');
  await new Promise(resolve => setTimeout(resolve, 700));
  assert(cliTitle() === 'Codex CLI' && pressed(agentChip('Codex')) && modelText() === 'Vision Model', '迟到 Pi 状态不覆盖 Codex');
  // user: Given Codex is signed in, When the user signs out and back in with a device code, Then the code is shown, switching waits, and models return.
  await waitFor(() => button('退出登录') && !button('退出登录').disabled, '退出登录');
  button('退出登录').click();
  await waitFor(() => card()?.getAttribute('aria-label') === '登录 Codex', '登录卡片');
  assert(!$('.model-settings'), '未登录不显示模型');
  await menuItem($('[aria-label="其他登录方式"]'), '设备码登录');
  await waitFor(() => $('.login-code')?.textContent === 'PREV-1234', '验证码');
  assert([...card().querySelectorAll('a')].some(link => link.textContent.trim() === '打开验证页' && link.href === 'https://auth.example.invalid/device') && agentChip('Pi').getAttribute('aria-disabled') === 'true', '登录中可打开验证页，且不能切换 Agent');
  button('取消', card()).click();
  await waitFor(() => button('用 ChatGPT 登录'), '取消回到登录');
  await menuItem($('[aria-label="其他登录方式"]'), '设备码登录');
  await waitFor(() => $('.login-code'), '验证码');
  await waitFor(() => verified() && $('.agent-cli-settings').textContent.includes('preview@example.com'), '登录后读取模型');
  // Failure path: a rejected API key keeps the user on the login card with the reason.
  button('退出登录').click();
  await waitFor(() => card()?.getAttribute('aria-label') === '登录 Codex', '登录卡片');
  await menuItem($('[aria-label="其他登录方式"]'), '使用 API Key');
  const key = $('input[aria-label="API Key"]');
  const type = value => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(key, value); key.dispatchEvent(new Event('input', { bubbles: true })); };
  type('bad'); button('保存').click();
  await waitFor(() => $('.agent-setup > [role="alert"]')?.textContent.includes('API Key 无效'), 'Key 失败');
  assert(card() && !$('.model-settings'), '失败不进入模型');
  type('sk-preview'); button('保存').click();
  await waitFor(() => verified() && $('.agent-cli-settings').textContent.includes('API Key'), 'API Key 登录');
  await waitFor(ready); agentChip('Pi').click();
  await waitFor(() => pressed(agentChip('Pi')) && ready(), '切回 Pi');
  assert(!document.querySelector('.settings-center-nav [role=tab][aria-label]') && [...document.querySelectorAll('.settings-center-nav [role=tab]')].map(item => item.textContent).join() === '模型,生图,指令,通用,服务', '五个设置页');
  assert($('.settings-center-content').scrollWidth <= $('.settings-center-content').clientWidth + 1, '窄屏不横向溢出');
  $('[aria-label="关闭设置"]').click();
  await waitFor(() => !$('.settings-center'), '关闭');
  await open();
  await waitFor(() => ready() && pressed(agentChip('Pi')) && modelText() === 'Pi Model', '重开');
  document.documentElement.dataset.agentSettingsRegression = 'passed';
  $('#preview-notice').textContent = 'Agent 设置回归：PASS';
} catch (error) {
  document.documentElement.dataset.agentSettingsRegression = 'failed';
  $('#preview-notice').textContent = `Agent 设置回归：FAIL · ${error.message}`;
  console.error(error);
}
