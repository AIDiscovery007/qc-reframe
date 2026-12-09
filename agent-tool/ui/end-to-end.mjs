import { chooseMode } from './examples.mjs';

// On the board the main toolbar button chains reverse and generation; reverse alone (仅逆向 / 更新提示词) waits behind its caret.
const reverseOnly = page => page.locator('.canvas-generate').filter({ hasNotText: /逆向并生图|取消流程/ });
const chained = page => page.locator('.canvas-generate').filter({ hasText: /^逆向并生图$/ });
const reverseReady = () => [...document.querySelectorAll('.canvas-generate')].some(button => !/逆向并生图|取消流程/.test(button.textContent) && !button.disabled && button.getAttribute('aria-disabled') !== 'true');
const chainReady = () => [...document.querySelectorAll('.canvas-generate')].some(button => button.textContent === '逆向并生图' && !button.disabled && button.getAttribute('aria-disabled') !== 'true');

// user: Given a verified reverse model, When image-provider readiness changes,
// Then composite flows require both capabilities; reverse-only keeps its own guards.
export async function checkGenerationReadiness(page, scenario) {
  const checks = [];
  const reverse = reverseOnly(page), chain = chained(page);
  await page.waitForFunction(reverseReady);
  await chooseMode(page, 'recreate');
  await page.waitForFunction(chainReady);
  await page.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.generationReadiness = { patch: {}, received: 0 };
    chrome.runtime.sendMessage = async message => {
      const response = await send(message);
      if (message.type === 'alchemy:query' && message.path === '/health' && response.ok) {
        Object.assign(response.value, window.generationReadiness.patch);
        window.generationReadiness.received++;
      }
      return response;
    };
  });
  const cases = [
    ['provider missing', { generationReady: false, generationModel: null }, false, true],
    ['provider ready', { generationModel: 'preview-image' }, false, false],
    ['model verification busy', { generationModel: 'preview-image', modelBusy: true }, true, true],
    ['CLI update busy', { generationModel: 'preview-image', cliBusy: true }, true, true],
    ['service disconnected', { generationModel: 'preview-image', serviceReady: false }, true, true],
    ['reverse model missing', { generationModel: 'preview-image', model: null }, true, true],
  ];
  const update = async patch => {
    const received = await page.evaluate(patch => {
      window.generationReadiness.patch = patch;
      const before = window.generationReadiness.received;
      document.dispatchEvent(new Event('visibilitychange'));
      return before;
    }, patch);
    await page.waitForFunction(before => window.generationReadiness.received > before, received);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const record = async (target, locator, expected) => {
    const actual = await locator.evaluate(node => node.disabled || node.getAttribute('aria-disabled') === 'true');
    checks.push({ ruleId: 'UI-BEHAVIOR', target, expected, actual, status: actual === expected ? 'passed' : 'failed' });
  };
  for (const [label, patch, reverseDisabled, generationDisabled] of cases) {
    await update(patch);
    await record(`${label}: reverse-only disabled`, reverse, reverseDisabled);
    await record(`${label}: chained generation disabled`, chain, generationDisabled);
  }
  await update({ generationModel: 'preview-image' });
  await page.getByRole('button', { name: '全部项目', exact: true }).click();
  await page.getByRole('button', { name: '批量管理', exact: true }).click();
  await page.getByRole('checkbox', { name: '选择本页', exact: true }).check();
  const batch = page.getByRole('button', { name: '批量完整复刻', exact: true });
  for (const [label, patch, , disabled] of cases) {
    await update(patch);
    await record(`${label}: batch recreation disabled`, batch, disabled);
  }
  return checks;
}

// Real Enter/Tab input; synthetic preview messages observe requests without replacing UI actions.
export async function checkEndToEndKeyboard(page, scenario) {
  const checks = [], which = scenario.flowKeyboardCase;
  const failure = which.includes('failure'), moving = which.startsWith('tab'), switching = which.startsWith('project');
  const record = (target, expected, actual) => checks.push({ ruleId: 'UI-BEHAVIOR', target,
    status: JSON.stringify(actual) === JSON.stringify(expected) ? 'passed' : 'failed', expected, actual });
  const controls = '.editor-toolbar';
  await page.waitForFunction(reverseReady);
  await chooseMode(page, 'recreate');
  const chain = chained(page), reverse = reverseOnly(page), caret = page.getByRole('button', { name: '更多生成方式', exact: true });
  await page.waitForFunction(chainReady);
  // An action may sit on the main button or behind the caret (a version with a prompt keeps 逆向并生图 there): Tab forward;
  // on the caret, Enter opens its menu and Tab enters it, as native popovers do. A few keys at most; an action just before
  // the focused one in the same menu is reached with Shift+Tab instead.
  const reach = async target => {
    const start = await page.evaluateHandle(() => document.activeElement);
    for (const key of ['Tab', 'Shift+Tab']) {
      await start.evaluate(node => node.focus());
      for (let step = 0; step < 6; step++) {
        if (await target.evaluate(node => node === document.activeElement)) return true;
        if (await caret.evaluate(node => node === document.activeElement) && !await target.isVisible()) await page.keyboard.press('Enter');
        await page.keyboard.press(key);
      }
      if (await target.evaluate(node => node === document.activeElement)) return true;
    }
    return false;
  };
  const step = (label, promise) => promise.catch(error => { throw new Error(`${label}: ${error.message.split('\n')[0]}`); });
  // What the toolbar offers and where focus is, as evidence when a keyboard step lands somewhere else.
  const toolbar = () => page.evaluate(() => ({ focused: document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent.trim().slice(0, 16) || document.activeElement?.tagName,
    main: [...document.querySelectorAll('.editor-primary button')].map(button => button.textContent.trim()), more: [...document.querySelectorAll('#editor-more button')].map(button => button.textContent.trim()) }));
  const reachReverse = async () => (await reach(reverse)) || await toolbar();
  await page.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.endToEndKeyboard = { started: 0, settled: 0, jobId: null };
    chrome.runtime.sendMessage = async message => {
      if (message.type !== 'alchemy:start') return send(message);
      window.endToEndKeyboard.started++;
      try {
        const response = await send(message);
        window.endToEndKeyboard.jobId = response.value?.job?.id;
        return response;
      } finally { window.endToEndKeyboard.settled++; }
    };
  });
  await page.locator('.editor-chip').focus();
  const reached = await reach(chain);
  record('native Tab reaches the continuous action from the settings chip', true, reached);
  // If Tab order regresses, still exercise Enter on the intended action and retain the failed check.
  if (!reached) { if (!await chain.isVisible()) await caret.click(); await chain.focus(); }
  await page.keyboard.press('Enter');
  await step('Enter starts the flow', page.waitForFunction(() => window.endToEndKeyboard.started === 1));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  record('Enter submission retains focus on a reachable action', true, await page.evaluate(selector => {
    const node = document.activeElement;
    return !!node?.closest(selector) && node.tagName === 'BUTTON' && node.checkVisibility() && !node.disabled;
  }, controls));
  // A second real Enter while aria-disabled must not issue a duplicate request.
  await page.keyboard.press('Enter');
  record('pending Enter cannot submit twice', 1, await page.evaluate(() => window.endToEndKeyboard.started));
  const settings = page.getByRole('button', { name: '设置中心', exact: true });
  if (moving) {
    let tabs = 0;
    // The stable settings control survives task and result rendering. Use actual Tab traversal,
    // including a possible browser-boundary step, rather than programmatic focus for this case.
    do { await page.keyboard.press('Tab'); tabs++; }
    while (tabs < 40 && !await settings.evaluate(node => node === document.activeElement));
    record('native Tab can leave submission for a stable control', true, await settings.evaluate(node => node === document.activeElement));
    record('user Tab precedes the delayed response', 0, await page.evaluate(() => window.endToEndKeyboard.settled));
  } else if (switching) {
    await page.evaluate(() => { location.hash = 'workspace=' + new URLSearchParams({ task: '44444444-4444-4444-8444-444444444444', request: crypto.randomUUID() }); });
    await page.getByRole('heading', { name: '另一个空白项目', exact: true }).waitFor();
    await settings.focus();
    record('external project navigation precedes the delayed response', 0, await page.evaluate(() => window.endToEndKeyboard.settled));
  }
  await step('the start request settles', page.waitForFunction(() => window.endToEndKeyboard.settled === 1));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (moving || switching) {
    record('late response does not steal the focus chosen by the user', true, await settings.evaluate(node => node === document.activeElement));
    if (switching) {
      record('late response preserves the newly opened project', true, await page.getByRole('heading', { name: '另一个空白项目', exact: true }).isVisible());
      record('late failure is not shown in the new project', false, await page.getByText('示例：逆向提交失败，请重试', { exact: false }).isVisible());
    }
  } else if (failure) {
    await page.getByText('示例：逆向提交失败，请重试', { exact: false }).first().waitFor();
    record('submission failure leaves focus on the retry action', true, await chain.evaluate(node => node === document.activeElement && !node.disabled && node.getAttribute('aria-disabled') !== 'true'));
    record('native Tab and Enter reach independent reverse behind the caret after failure', true, await reachReverse());
  } else {
    const cancel = page.getByRole('button', { name: '取消流程', exact: true });
    await step('取消流程 appears', cancel.waitFor());
    record('the running cancel action retains keyboard focus', true, await cancel.evaluate(node => node === document.activeElement));
    await page.keyboard.press('Enter');
    // waitForFunction treats a returned Promise as truthy, so the job is polled from here.
    const flowStatus = () => page.evaluate(async () => (await chrome.runtime.sendMessage({ type: 'alchemy:query', path: '/jobs/' + window.endToEndKeyboard.jobId })).value?.autoGeneration?.status);
    await step('the flow is cancelled', (async () => {
      for (const started = Date.now(); Date.now() - started < 15000; await page.waitForTimeout(100)) if (await flowStatus() === 'cancelled') return;
      throw new Error(`flow status stayed ${await flowStatus()}`);
    })());
    await step('取消流程 leaves the toolbar', page.waitForFunction(() => ![...document.querySelectorAll('.canvas-generate')].some(button => button.textContent === '取消流程')).catch(async error => {
      const job = await page.evaluate(async () => (await chrome.runtime.sendMessage({ type: 'alchemy:query', path: '/jobs/' + window.endToEndKeyboard.jobId })).value);
      throw new Error(`${error.message.split('\n')[0]} job=${JSON.stringify({ status: job?.status, auto: job?.autoGeneration?.status })} toolbar=${JSON.stringify(await toolbar())}`);
    }));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    record('keyboard cancellation returns to the original action without BODY focus', true,
      await chain.evaluate(node => node === document.activeElement && !node.disabled).catch(() => false) || await toolbar());
    record('native Tab and Enter still reach independent reverse behind the caret after cancellation', true, await reachReverse());
  }
  // Stop successful background fixtures after observing focus; this is cleanup, not UI coverage.
  if (!failure) await page.evaluate(async () => {
    const id = window.endToEndKeyboard.jobId;
    if (id) await chrome.runtime.sendMessage({ type: 'alchemy:cancel', id });
  });
  return checks;
}
