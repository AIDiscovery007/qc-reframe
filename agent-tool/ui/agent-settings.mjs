// Production settings with preview messages; all CLI, login and model operations are synthetic.
export async function checkAgentSettings(page, scenario, capture) {
  const checks = [], state = scenario.settingsUi;
  const record = (ok, target, expected, actual) => checks.push({ ruleId: 'UI-EXAMPLE-STATE', status: ok ? 'passed' : 'failed', target, expected, actual });
  const geometry = async target => {
    const actual = await page.locator(target).evaluate(node => {
      const content = node.closest('.settings-center-content'), bounds = content.getBoundingClientRect();
      return { overflow: content.scrollWidth - content.clientWidth, width: node.getBoundingClientRect().width,
        escaped: [...node.querySelectorAll('button, select, code, .agent-setup-card, [role="alert"]')].filter(child => {
          const box = child.getBoundingClientRect();
          return box.width && (box.left < bounds.left - 1 || box.right > bounds.right + 1);
        }).map(child => child.tagName) };
    });
    record(actual.overflow <= 1 && !actual.escaped.length && actual.width >= 250, target, 'readable >=250px content, no horizontal overflow or escaped controls', actual);
  };
  const chip = agent => page.locator(`[aria-label="逆向 Agent"] button[aria-label="${agent}"]`);
  const focusRing = locator => locator.evaluate(node => { const style = getComputedStyle(node); return style.boxShadow !== 'none' || style.outlineStyle !== 'none' && style.outlineWidth !== '0px'; });
  const dot = () => page.locator('.model-settings [role="img"]').getAttribute('aria-label');
  await page.waitForFunction(() => document.querySelector('.connection-state')?.textContent.includes('已连接'));
  await page.evaluate(() => chrome.runtime.sendMessage({ type: 'alchemy:open-workspace', view: 'settings', section: 'models', context: { mode: 'recreate' } }));
  await page.locator('.agent-settings').waitFor();
  const setup = page.locator('.agent-setup');
  if (state === 'loading') {
    await page.locator('.agent-setup [role="status"]').waitFor();
    record(await setup.getAttribute('aria-busy') !== null && (await setup.innerText()).includes('正在检测'), 'Agent loading', 'explicit checking text while CLI status is pending', await setup.innerText());
    await geometry('.agent-settings');
    await capture('model');
    return checks;
  }
  if (state === 'missing') await page.locator('.agent-setup-card').waitFor();
  else if (state === 'installing') await page.locator('.agent-setup-card [role="status"]').waitFor();
  else {
    await page.waitForFunction(() => document.querySelector('.model-settings')?.getAttribute('aria-busy') === 'false' && document.querySelector('.agent-cli-settings .cli-version'));
    record(await page.locator('.agent-cli-settings h3').count() === 1, 'single CLI heading', 'one CLI heading', await page.locator('.agent-cli-settings h3').allTextContents());
    record(!(await page.locator('.agent-cli-settings').innerText()).includes('功能接口检查通过'), 'quiet compatibility success', 'normal compatibility success text omitted', await page.locator('.agent-cli-settings').innerText());
    await geometry('.model-settings');
    await capture('model');
  }
  if (['wide', 'narrow'].includes(state)) {
    // Effort chips verify the current model; the busy state keeps focus on the chosen chip.
    const effort = page.locator('[aria-label="推理强度"] button[aria-label="高"]');
    await effort.focus(); await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('.model-settings [role="img"]')?.getAttribute('aria-label') === '验证中');
    record(await effort.evaluate(node => document.activeElement === node && node.getAttribute('aria-pressed') === 'true'), 'verification focus', 'Space selects the effort and keeps keyboard focus while verifying', await effort.getAttribute('aria-pressed'));
    await page.waitForFunction(() => document.querySelector('.model-settings [role="img"]')?.getAttribute('aria-label') === '已验证');
    record(await dot() === '已验证', 'verified configuration', 'automatic verification ends in 已验证', await dot());
    await capture('form');
    const pi = chip('Pi');
    await pi.focus(); await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('[aria-label="逆向 Agent"] button[aria-label="Pi"]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('.agent-setup-card[aria-label="安装 Pi"]'));
    record(await pi.evaluate(node => document.activeElement === node), 'Agent keyboard selection', 'Space saves Pi and preserves chip focus', await pi.getAttribute('aria-pressed'));
    record(await focusRing(pi), 'Agent focus', 'visible focus ring on the chosen chip', await pi.evaluate(node => getComputedStyle(node).boxShadow));
    await page.evaluate(() => chrome.runtime.sendMessage({ type: 'alchemy:open-workspace', view: 'settings', section: 'cli', agent: 'codex', context: { mode: 'recreate' } }));
    const management = page.locator('.agent-management-target');
    await page.waitForFunction(() => document.activeElement === document.querySelector('.agent-management-target'));
    record(await management.evaluate(node => document.activeElement === node && node.tabIndex === -1 && node.getAttribute('role') === 'group'), 'management recovery focus', 'Codex CLI recovery focuses the named management group', await management.getAttribute('aria-label'));
    record(await pi.getAttribute('aria-pressed') === 'true' && (await management.innerText()).includes('请先在上方选择 Codex'), 'management follows Agent', 'Codex recovery keeps Pi selected and points to the Codex chip', await management.innerText());
    await page.keyboard.press('Tab');
    const install = page.locator('.agent-setup-card[aria-label="安装 Pi"] button');
    record(await install.evaluate(node => document.activeElement === node), 'management tab order', 'Tab reaches the current Agent install action', await install.innerText());
    await chip('Codex').focus(); await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('.agent-cli-settings h3')?.textContent === 'Codex CLI');
    record((await management.getAttribute('aria-label')) === 'Codex 设置' && await page.locator('.agent-cli-settings h3').count() === 1, 'management heading', 'chip selection updates the CLI heading and group name', await management.getAttribute('aria-label'));
  }
  await page.locator('.agent-management-target').scrollIntoViewIfNeeded();
  await geometry('.agent-management-target');
  const panel = page.locator('.agent-cli-settings');
  if (state === 'updating') {
    record(await setup.getAttribute('aria-busy') === 'true' && await panel.getByRole('button').evaluateAll(nodes => nodes.length > 0 && nodes.every(node => node.disabled)), 'CLI running', 'explicit busy state, operations disabled', await panel.innerText());
  } else if (state === 'installing') {
    const card = page.locator('.agent-setup-card[aria-label="安装 Pi"]');
    record(await card.locator('[role="status"]').isVisible() && (await card.innerText()).includes('正在安装 Pi'), 'CLI installing', 'install progress with its stage', await card.innerText());
  } else if (state === 'missing') {
    record(await page.locator('.agent-setup-card').getByRole('link', { name: '安装说明' }).isVisible(), 'CLI missing', 'official installation link', await page.locator('.agent-setup-card').innerText());
  } else if (state === 'failed') {
    record(await panel.getByRole('alert').isVisible(), 'CLI failure', 'visible failure', await panel.getByRole('alert').innerText());
    record(await panel.getByRole('button', { name: '重新检测' }).isEnabled(), 'CLI retry', 'enabled', 'enabled');
  } else if (state === 'custom') {
    record(await panel.getByRole('button', { name: '更新' }).count() === 0 && (await panel.innerText()).includes('原安装方式'), 'unmanaged CLI', 'original-channel instructions, no automatic update', await panel.innerText());
  }
  await capture('management');
  if (state === 'narrow') {
    await panel.locator('.cli-version').scrollIntoViewIfNeeded();
    await geometry('.agent-management-target');
    await capture('long-path');
  }
  return checks;
}
