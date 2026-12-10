import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir, release } from 'node:os';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { prepare, terminate, stop, validationWindow } from './build.mjs';
import { root, extension, requireExtension, sourceState, fingerprint, fixtureState } from './inventory.mjs';
import { scenarios, rules, uncovered } from './catalog.mjs';
import { probeLayout } from './probe.mjs';
import { prepareExample, checkExample } from './examples.mjs';
import { checkImageOrderKeyboard } from './image-order.mjs';
import { checkEndToEndKeyboard, checkGenerationReadiness } from './end-to-end.mjs';
import { checkAgentSettings } from './agent-settings.mjs';

const { chromium } = requireExtension('playwright');
const buildDirectory = resolve(extension, '.output/chrome-mv3');
export const faults = {
  'settings-overflow': { scenario: 'agent-settings-layout-narrow', css: '.agent-settings .model-select { min-width:900px!important; }' },
  'settings-focus': { scenario: 'agent-settings-layout-wide', css: '.agent-settings button:focus-visible { box-shadow:none!important; outline:none!important; }' },
  'toolbar-offset': { scenario: 'workspace-wide', css: '.editor-toolbar { translate:8px 0!important; }' },
  'image-offset': { scenario: 'workspace-wide', css: '.image-preview-trigger { transform:translateX(-8px)!important; }' },
};

async function startPreview(directory, children) {
  const sharp = requireExtension('sharp');
  const asset = join(directory, 'synthetic.png');
  await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="600" height="800" fill="#efe9de"/><circle cx="300" cy="320" r="150" fill="#569399"/><path d="M100 650H500V700H100Z" fill="#bd6c50"/></svg>')).png().toFile(asset);
  const child = spawn(process.execPath, [resolve(root, 'agent-tool/preview.mjs')], {
    cwd: root, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PREVIEW_PORT: '0', PREVIEW_INPUT_IMAGE: asset, PREVIEW_RESULT_IMAGE: asset },
  });
  children.add(child);
  const url = await new Promise((resolvePromise, reject) => {
    let output = '';
    const timeout = setTimeout(() => { terminate(child); reject(new Error('预览启动超时')); }, 20000);
    child.stdout.on('data', data => {
      output += data;
      const match = output.match(/UI preview: (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timeout); resolvePromise(match[1]); }
    });
    child.stderr.on('data', data => { output = (output + data).slice(-4000); });
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`预览退出 (${code}): ${output}`)); });
  });
  return { child, url };
}

// user: Given the list view, Then projects form a table whose fields sit in their own columns spread across the width, one line per row; on a phone only 项目 and 状态 stay.
async function checkProjectTable(page) {
  const checks = [];
  const record = (target, actual) => checks.push({ ruleId: 'UI-BEHAVIOR', target, expected: true, actual, status: actual ? 'passed' : 'failed' });
  // Runs after checkProjectPagination, which already opened 全部项目 in list view.
  const table = page.getByRole('table', { name: '项目' });
  await table.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const narrow = page.viewportSize().width <= 650;
  const measure = () => page.evaluate(() => {
    const table = document.querySelector('table[aria-label="项目"]'), box = table.getBoundingClientRect();
    const content = document.querySelector('.workspace-library-content'), style = getComputedStyle(content);
    const inner = content.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const visible = element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
    const headers = [...table.querySelectorAll('thead th')].filter(visible).map(th => th.textContent.trim()).filter(Boolean);
    const rows = [...table.querySelectorAll('tbody tr')];
    const lines = element => { const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), ys = []; while (walker.nextNode()) if (walker.currentNode.textContent.trim()) { const range = document.createRange(); range.selectNodeContents(walker.currentNode); ys.push(...[...range.getClientRects()].map(r => Math.round(r.y))); } return new Set(ys).size; };
    const source = [...table.querySelectorAll('thead th')].find(th => th.textContent.trim() === '来源');
    return {
      headers,
      rows: rows.length,
      oneLine: rows.every(row => row.getBoundingClientRect().height <= 72 && [...row.cells].filter(visible).every(cell => lines(cell) <= 1)),
      checkboxes: rows.every(row => row.cells[0].querySelector('input[type=checkbox]')),
      fills: Math.abs(box.width - inner) < 1,
      spread: !source || !visible(source) || source.getBoundingClientRect().left - box.left >= box.width * .4,
      actionsAtEnd: rows.every(row => Math.abs(row.cells[row.cells.length - 1].getBoundingClientRect().right - box.right) < 1),
      noOverflow: document.documentElement.scrollWidth <= innerWidth && table.parentElement.scrollWidth <= table.parentElement.clientWidth + 1,
    };
  });
  const plain = await measure();
  record('列表视图是带表头的项目表格', plain.rows > 0 && JSON.stringify(plain.headers) === JSON.stringify(narrow ? ['项目', '状态'] : ['项目', '来源', '状态', '更新时间']));
  record('表格占满内容区宽度且操作列贴右', plain.fills && plain.actionsAtEnd);
  record('字段分列铺开：来源列起点在表宽 40% 之后', plain.spread);
  record('每行单行显示且不横向溢出', plain.oneLine && plain.noOverflow);
  record('首列是常驻勾选框，表头可全选本页', plain.checkboxes && await table.getByRole('checkbox', { name: '选择本页', exact: true }).isVisible());
  return checks;
}

// user: Given a library longer than one page, When the list scrolls, Then the pager floats centred at the library's bottom, never covers the last row, and its page numbers navigate.
async function checkProjectPagination(page, directory, item) {
  const checks = [];
  const record = (target, actual) => checks.push({ ruleId: 'UI-BEHAVIOR', target, expected: true, actual, status: actual ? 'passed' : 'failed' });
  await page.getByRole('button', { name: '全部项目', exact: true }).click();
  await page.getByRole('button', { name: '列表视图', exact: true }).click();
  const nav = page.getByRole('navigation', { name: '项目分页' });
  await nav.waitFor();
  await page.evaluate(() => document.fonts.ready);
  const measure = () => page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="项目分页"]').closest('.project-pager-shell').getBoundingClientRect();
    const library = document.querySelector('.workspace-project-library').getBoundingClientRect();
    const content = document.querySelector('.workspace-library-content');
    const box = content.getBoundingClientRect(), last = [...content.querySelectorAll('.workspace-project-card, .workspace-project-row')].at(-1).getBoundingClientRect();
    const controls = [...document.querySelectorAll('nav[aria-label="项目分页"] :is(a,button)')];
    return {
      nav: [nav.left, nav.top, nav.width, nav.height],
      hugs: Math.abs(nav.width - document.querySelector('nav[aria-label="项目分页"] > ul').getBoundingClientRect().width - 8) < 1,
      bottomGap: library.bottom - nav.bottom,
      centred: Math.abs((nav.left + nav.right) / 2 - (box.left + box.right) / 2) < 1,
      inside: nav.left >= box.left && nav.right <= box.right,
      clearOfLast: last.bottom <= nav.top - 8,
      singleLine: controls.every(element => element.scrollWidth <= element.clientWidth + 1 && element.getBoundingClientRect().height <= 40),
      noOverflow: document.documentElement.scrollWidth <= innerWidth,
    };
  });
  const top = await measure();
  record('分页浮在项目库底部 12–32px 处', top.bottomGap >= 12 && top.bottomGap <= 32);
  record('分页在内容区内水平居中', top.centred && top.inside);
  record('分页浮岛宽度贴合按钮', top.hugs);
  record('分页按钮单行且页面不横向溢出', top.singleLine && top.noOverflow);
  await page.evaluate(async () => { const content = document.querySelector('.workspace-library-content'); content.scrollTop = content.scrollHeight; await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
  const bottom = await measure();
  record('滚动后分页位置不变', bottom.nav.every((value, index) => Math.abs(value - top.nav[index]) < 1));
  record('滚到底时最后一项不被分页遮挡', bottom.clearOfLast);
  const path = join(directory, `${item.id}-bottom.png`);
  await page.screenshot({ path });
  item.evidence.pagination = path;
  const current = () => nav.locator('[aria-current="page"]').textContent();
  record('第 1 页时上一页不可用', await nav.getByRole('button', { name: '上一页' }).isDisabled() && await current() === '1');
  await nav.getByRole('button', { name: '第 2 页' }).click();
  await nav.locator('[aria-current="page"]', { hasText: '2' }).waitFor();
  record('点击页码跳到该页', await current() === '2');
  await nav.getByRole('button', { name: '下一页' }).click();
  await nav.locator('[aria-current="page"]', { hasText: '3' }).waitFor();
  record('最后一页时下一页不可用', await nav.getByRole('button', { name: '下一页' }).isDisabled());
  // user: Given a paged library, When projects are checked, Then the batch actions sit beside the pager on its right and the
  // pager shrinks to its arrows and current page; paging keeps earlier checks and counts across pages; unchecking restores the pager.
  const boxes = page.getByRole('checkbox', { name: /^选择项目：/ });
  const bar = page.getByRole('toolbar', { name: '批量操作' });
  const settled = () => page.locator('.project-page-status', { hasText: '正在读取' }).waitFor({ state: 'detached' });
  const pageButtons = () => nav.getByRole('button', { name: /^第 \d+ 页$/ }).count();
  await nav.getByRole('button', { name: '第 1 页' }).click();
  await nav.locator('[aria-current="page"]', { hasText: '1' }).waitFor();
  await settled();
  const fullButtons = await pageButtons();
  const first = await boxes.first().getAttribute('aria-label');
  // user: Given the pager animating between full and compact, When the batch actions come or go, Then every frame is a smooth
  // squeeze: the batch island grows from (or shrinks to) nothing, the pager narrows (or widens) in step, its buttons never spill
  // out of it, it never stretches empty, and nothing jumps.
  const frames = () => page.evaluate(async () => {
    const shell = document.querySelector('.project-pager-shell'), list = shell.querySelector('ul'), out = [];
    const sample = () => {
      const pager = shell.getBoundingClientRect(), buttons = list.getBoundingClientRect(), bar = document.querySelector('.project-batch-bar')?.getBoundingClientRect();
      // Every visible pager control and its icon, so an arrow pushed out of its own button is caught too.
      const controls = [...list.querySelectorAll('button')].filter(button => !button.closest('[data-collapsed]'))
        .flatMap(button => [button, ...button.querySelectorAll('svg')]).map(node => node.getBoundingClientRect());
      const spill = Math.max(0, ...controls.map(rect => Math.max(pager.left + 4 - rect.left, rect.right - (pager.right - 4))));
      const arrows = [...list.querySelectorAll('[aria-label="上一页"], [aria-label="下一页"]')]
        .map(button => [button.getBoundingClientRect(), button.querySelector('svg').getBoundingClientRect()]);
      const iconOut = Math.max(0, ...arrows.map(([button, icon]) => Math.max(button.left - icon.left, icon.right - button.right)));
      out.push({ left: pager.left, right: pager.right, width: pager.width, listLeft: buttons.left, listRight: buttons.right, listWidth: buttons.width, bar: bar ? bar.width : 0, spill, iconOut });
    };
    document.querySelector('[aria-label^="选择项目："]').click();
    const end = performance.now() + 800;
    while (performance.now() < end) { await new Promise(requestAnimationFrame); sample(); }
    return { out, motion: !matchMedia('(prefers-reduced-motion: reduce)').matches };
  });
  const squeeze = await frames();
  await bar.waitFor();
  await page.waitForTimeout(200);
  const restore = await frames();
  await bar.waitFor({ state: 'detached' });
  await page.waitForTimeout(200);
  const all = [...squeeze.out, ...restore.out];
  const monotone = (values, direction) => values.every((value, index) => !index || (value - values[index - 1]) * direction >= -0.5);
  record('收缩与复原的每一帧分页浮岛都贴合按钮，无空白拉长', all.every(frame => frame.width - frame.listWidth <= 10));
  record('收缩与复原的每一帧分页按钮都不溢出浮岛', all.every(frame => frame.listLeft >= frame.left - 0.5 && frame.listRight <= frame.right + 0.5));
  // user: Given the pager squeezing, Then on every frame each arrow icon stays inside its own button and every control inside the island.
  record('收缩与复原的每一帧翻页箭头都留在自己的按钮内', all.every(frame => frame.iconOut <= 0.5));
  record('收缩与复原的每一帧翻页按钮和图标都不越出浮岛', all.every(frame => frame.spill <= 0.5));
  if (squeeze.motion) {
    const finalBar = squeeze.out.at(-1).bar;
    record('动效开启时批量操作从无到有地展开，而非整块弹出', squeeze.out[0].bar <= finalBar * 0.4 && monotone(squeeze.out.map(frame => frame.bar), 1));
    record('动效开启时分页随之逐帧收窄，取消后逐帧复原', monotone(squeeze.out.map(frame => frame.listWidth), -1) && monotone(restore.out.map(frame => frame.listWidth), 1)
      && new Set(squeeze.out.map(frame => Math.round(frame.listWidth))).size > 3 && new Set(restore.out.map(frame => Math.round(frame.listWidth))).size > 3);
    record('动效开启时取消勾选后批量操作逐帧收回再消失', restore.out[0].bar >= finalBar * 0.6 && monotone(restore.out.map(frame => frame.bar), -1));
    record('动效开启时分页位置逐帧连续，无跳帧', all.every((frame, index) => !index || index === squeeze.out.length || Math.abs(frame.left - all[index - 1].left) <= 40));
  }
  await boxes.first().check();
  await bar.waitFor();
  await page.waitForTimeout(700);
  record('勾选后分页收缩为箭头和当前页码', await pageButtons() === 1 && await nav.locator('[aria-current="page"]').textContent() === '1'
    && await nav.getByRole('button', { name: '下一页' }).isEnabled());
  record('批量操作与分页同一行并排在右侧（窄屏放不下时叠在分页上方）', await page.evaluate(() => {
    const bar = document.querySelector('[role="toolbar"][aria-label="批量操作"]').getBoundingClientRect(), pager = document.querySelector('nav[aria-label="项目分页"]').closest('.project-pager-shell').getBoundingClientRect();
    const library = document.querySelector('.workspace-project-library').getBoundingClientRect();
    // Narrow screens without room for both put the batch actions on their own row just above the pager.
    const beside = Math.abs(bar.top + bar.height / 2 - (pager.top + pager.height / 2)) <= 2 && bar.left >= pager.right && bar.left - pager.right <= 12;
    const above = library.width <= 400 && bar.bottom <= pager.top && pager.top - bar.bottom <= 12;
    return (beside || above) && (library.width <= 400 || beside) && pager.left >= library.left && bar.right <= library.right && bar.width > pager.width;
  }));
  await page.screenshot({ path: join(directory, `${item.id}-selecting.png`) });
  await nav.getByRole('button', { name: '下一页' }).click();
  await nav.locator('[aria-current="page"]', { hasText: '2' }).waitFor();
  await settled();
  await boxes.first().check();
  record('跨页选择累计计数', (await bar.locator('.history-selection-count').textContent()).trim() === '2');
  await nav.getByRole('button', { name: '上一页' }).click();
  await nav.locator('[aria-current="page"]', { hasText: '1' }).waitFor();
  await settled();
  record('回到原页时之前的勾选仍在', await page.getByRole('checkbox', { name: first, exact: true }).isChecked());
  await page.getByRole('checkbox', { name: first, exact: true }).uncheck();
  await nav.getByRole('button', { name: '下一页' }).click();
  await nav.locator('[aria-current="page"]', { hasText: '2' }).waitFor();
  await settled();
  await boxes.first().uncheck();
  await bar.waitFor({ state: 'detached' });
  await page.waitForTimeout(700);
  record('全部取消后分页复原', await pageButtons() === fullButtons);
  await boxes.first().check();
  await page.getByRole('button', { name: '待逆向', exact: true }).click();
  await bar.waitFor({ state: 'detached' });
  record('切换筛选会清空选择', await page.locator('[aria-label^="选择项目："]:checked').count() === 0);
  await page.getByRole('button', { name: '全部', exact: true }).click();
  return checks;
}

// user: Given the project library, Then every project shows its checkbox with no 批量管理 entry; When projects are checked,
// Then the batch actions float over the library's bottom without moving the toolbar, content or rows, and they leave when nothing is checked.
async function checkBatchToolbar(page, directory, item) {
  const checks = [], samples = [];
  const record = (target, actual) => checks.push({ ruleId: 'UI-BEHAVIOR', target, expected: true, actual, status: actual ? 'passed' : 'failed' });
  await page.getByRole('button', { name: '全部项目', exact: true }).click();
  await page.evaluate(() => document.fonts.ready);
  record('没有“批量管理”入口', await page.getByRole('button', { name: /批量管理|完成管理/ }).count() === 0);
  const all = page.getByRole('checkbox', { name: '选择本页', exact: true });
  const boxes = page.getByRole('checkbox', { name: /^选择项目：/ });
  const bar = page.getByRole('toolbar', { name: '批量操作' });
  for (const hidden of [false, true]) {
    if (hidden) {
      await page.evaluate(async () => {
        const projects = (await chrome.runtime.sendMessage({ type: 'alchemy:projects', limit: 24 })).value.items;
        await chrome.runtime.sendMessage({ type: 'alchemy:set-project-hidden', ids: [projects[0].id], hidden: true });
      });
      await page.getByRole('button', { name: '包含隐藏项目', exact: true }).filter({ visible: true }).click();
      await page.locator('.workspace-library-content').getByText(/已隐藏/).first().waitFor();
    }
    for (const view of ['卡片视图', '列表视图']) {
      await page.getByRole('button', { name: view, exact: true }).click();
      // user: Given the project library is open, When it switches to either view, Then the library fills the main column instead of shrinking to its content.
      record(`${hidden ? '含隐藏' : '可见'} / ${view} 项目库占满主区宽度`, await page.evaluate(() => {
        const library = document.querySelector('.workspace-project-library').getBoundingClientRect(), body = document.querySelector('.workspace-body').getBoundingClientRect();
        return Math.abs(library.width - body.width) < 1;
      }));
      let baseline;
      for (const count of [0, 1, 10, 24, 0]) {
        if (count === 24) await all.check();
        else if (!count) { if (await page.locator('[aria-label^="选择项目："]:checked').count()) await all.click(); } // In card view the bar, and its 选择本页, leave once nothing is checked.
        else for (let index = 0; index < count; index++) await boxes.nth(index).check();
        await page.evaluate(async () => { document.querySelector('.workspace-library-content').scrollTop = 0; await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
        const sample = await page.evaluate(() => {
          const rect = element => { const r = element.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
          const node = document.querySelector('[role="toolbar"][aria-label="批量操作"]');
          const boxes = [...document.querySelectorAll('[aria-label^="选择项目："]')];
          const controls = node ? [...node.querySelectorAll('label,button')] : [];
          const lines = element => { const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), ys = []; while (walker.nextNode()) if (walker.currentNode.textContent.trim()) { const range = document.createRange(); range.selectNodeContents(walker.currentNode); ys.push(...[...range.getClientRects()].map(r => Math.round(r.y))); } return new Set(ys).size; };
          const library = document.querySelector('.workspace-project-library').getBoundingClientRect(), box = node?.getBoundingClientRect();
          return {
            bar: !!node,
            boxesShown: boxes.length > 0 && boxes.every(element => element.checkVisibility({ opacityProperty: true, visibilityProperty: true })),
            geometry: [...rect(document.querySelector('.workspace-library-controls')), ...rect(document.querySelector('.workspace-library-content')), ...boxes.slice(0, 3).flatMap(rect)],
            singleLine: !node || controls.every(element => lines(element) <= 1) && box.height <= 48,
            floating: !node || getComputedStyle(node.closest('.project-dock') || node).position === 'absolute' && box.left >= library.left && box.right <= library.right && library.bottom - box.bottom >= 12 && library.bottom - box.bottom <= 32,
            contained: controls.every(element => { const r = element.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1 && element.scrollWidth <= element.clientWidth + 1; }),
            transparent: node ? [...node.querySelectorAll('button:not(.primary-action)')].every(element => getComputedStyle(element).backgroundColor === 'rgba(0, 0, 0, 0)') : true,
            noOverflow: document.documentElement.scrollWidth <= innerWidth,
            checked: document.querySelectorAll('[aria-label^="选择项目："]:checked').length,
          };
        });
        baseline ||= sample.geometry;
        const label = `${hidden ? '含隐藏' : '可见'} / ${view} / ${count}项`;
        record(label + ' 复选框默认可见且选择准确', sample.boxesShown && sample.checked === count);
        record(label + (count ? ' 批量操作浮现于底部' : ' 未选择时无批量操作'), sample.bar === !!count && sample.floating);
        record(label + ' 批量操作单行且不溢出', sample.singleLine && sample.contained && sample.noOverflow);
        record(label + ' 文字动作无填充底色', sample.transparent);
        record(label + ' 选择不移动工具栏、内容区和项目', sample.geometry.every((value, index) => Math.abs(value - baseline[index]) < 1));
        samples.push({ label, ...sample });
        if ([0, 24].includes(count)) {
          const key = `${hidden ? 'hidden' : 'visible'}-${view === '卡片视图' ? 'grid' : 'list'}-${count}`;
          const path = join(directory, `${item.id}-${key}.png`);
          await page.screenshot({ path });
          (item.evidence.toolbar ||= {})[key] = path;
        }
      }
    }
  }
  record('全部取消后批量操作消失', await bar.count() === 0);
  await boxes.first().focus(); await page.keyboard.press('Space');
  const hide = page.getByRole('button', { name: '隐藏所选', exact: true });
  // A second visible project enables the hide action without changing any real data.
  await boxes.nth(1).check();
  await page.keyboard.press('Tab'); await hide.focus();
  // coss buttons draw focus as a ring (box-shadow) instead of an outline; either is a visible indicator.
  record('文字动作保留键盘焦点提示', await hide.evaluate(node => node.matches(':focus-visible') && (getComputedStyle(node).outlineStyle !== 'none' || getComputedStyle(node).boxShadow !== 'none')));
  item.toolbarSamples = samples;
  return checks;
}

async function checkBatchKeyboard(page, screenshot, allAccepted) {
  const activate = async locator => { await locator.focus(); await page.keyboard.press('Enter'); };
  await activate(page.getByRole('button', { name: '全部项目', exact: true }));
  await page.getByRole('checkbox', { name: /^选择项目：/ }).first().focus();
  await page.keyboard.press('Space');
  await page.getByRole('checkbox', { name: '选择本页', exact: true }).focus();
  await page.keyboard.press('Space');
  const trigger = page.getByRole('button', { name: '批量完整复刻', exact: true });
  await activate(trigger);
  const dialog = page.locator('dialog:visible');
  await dialog.waitFor();
  const startLabel = `启动 ${allAccepted ? 4 : 3} 个项目`;
  await page.getByRole('button', { name: startLabel, exact: true }).waitFor();
  const checks = [];
  const record = (target, actual) => checks.push({ ruleId: 'UI-BEHAVIOR', target, expected: true, actual, status: actual ? 'passed' : 'failed' });
  record('keyboard open places focus in modal', await dialog.evaluate(node => node.contains(document.activeElement)));
  let backgroundControlFocused = false, browserBoundaryStops = 0;
  for (let index = 0; index < 12; index++) {
    await page.keyboard.press('Tab');
    const focus = await dialog.evaluate(node => ({ inside: node.contains(document.activeElement), browserBoundary: document.activeElement === document.body && node.matches(':modal') }));
    if (focus.browserBoundary) browserBoundaryStops++;
    else if (!focus.inside) backgroundControlFocused = true;
  }
  checks.push({ ruleId: 'UI-BEHAVIOR', target: 'Tab cannot focus background controls', expected: { backgroundControlFocused: false }, actual: { backgroundControlFocused, browserBoundaryStops }, status: backgroundControlFocused ? 'failed' : 'passed' });
  record('batch dialog remains inside viewport', await dialog.evaluate(node => { const rect = node.getBoundingClientRect(); return rect.left >= 0 && rect.right <= innerWidth && node.scrollWidth <= node.clientWidth; }));
  await page.screenshot({ path: screenshot, fullPage: true });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  record('Escape returns focus to batch trigger', await trigger.evaluate(node => node === document.activeElement));
  await page.keyboard.press('Enter');
  await dialog.waitFor();
  const start = page.getByRole('button', { name: startLabel, exact: true });
  await activate(start);
  await page.getByRole('button', { name: '查看任务', exact: true }).waitFor();
  record('Enter clears only accepted selections', await page.getByRole('checkbox', { name: /^选择项目：/ }).evaluateAll((nodes, count) => nodes.filter(node => node.checked).length === count, allAccepted ? 0 : 2));
  if (allAccepted) {
    record('all accepted returns focus to usable task action or library heading', await page.evaluate(() => {
      const element = document.activeElement;
      return element?.matches('button:not(:disabled)') && element.textContent?.trim() === '查看任务' || element?.matches('h1,h2,h3') && element.textContent?.includes('全部项目');
    }));
    await page.keyboard.press('Tab');
    record('Tab continues from successful batch submission', await page.evaluate(() => document.activeElement !== document.body && document.activeElement?.checkVisibility() && !document.activeElement?.matches(':disabled')));
  }
  record('workspace has no horizontal overflow', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  return checks;
}

async function ready(page, scenario) {
  await page.waitForSelector('.canvas-workspace');
  await page.evaluate(() => document.fonts.ready);
  if (scenario.regression) return;
  // Settings live in the toolbar's popover: open it through the chip, choose, close with Escape.
  await page.locator('.editor-chip').click();
  await page.getByRole('combobox', { name: '逆向模式', exact: true }).selectOption('recreate');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => [...document.querySelectorAll('.image-preview img')].some(img => img.complete && img.naturalWidth > 0));
  // Start from a declared result state: the fixture's generations sit on the board.
  await page.waitForSelector('.generated-pane [data-board-node^="output:"]');
  if (scenario.prepare === 'prompt') {
    await page.locator('.canvas-composer textarea').fill('长任务指令用于检查换行和空间分配。'.repeat(100));
    await page.locator('[data-board-node="prompt"]').getByRole('button', { name: '编辑提示词', exact: true }).click();
    await page.waitForSelector('[data-board-node="prompt"][data-editing="true"]');
  }
  if (scenario.prepare === 'image-failed') {
    const image = '[data-board-node="input"] .image-preview img';
    await page.locator(image).first().evaluate(element => { element.src = 'data:image/png;base64,broken'; });
    await page.waitForFunction(selector => { const element = document.querySelector(selector); return element?.complete && !element.naturalWidth; }, image);
  }
  await page.waitForFunction(() => [...document.querySelectorAll('.image-preview img')].every(img => img.complete));
  // Require geometry to settle; no fixed screenshot delay or image polling side effects.
  await page.evaluate(async () => {
    const selectors = '[data-board-node],.editor-toolbar';
    let previous = '', stable = 0;
    for (let frame = 0; frame < 120 && stable < 3; frame++) {
      await new Promise(requestAnimationFrame);
      const current = JSON.stringify([...document.querySelectorAll(selectors)].map(el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
      stable = current === previous ? stable + 1 : 0;
      previous = current;
    }
    if (stable < 3) throw new Error('布局在120帧内未稳定');
  });
}

export function verify(options = {}) { return validationWindow('verify', () => runVerify(options)); }

async function runVerify({ scenario: id, scenarioIds, build = true, fault, inspect = false, reason = 'development', progress = () => {} } = {}) {
  if (id && !scenarios.some(scenario => scenario.id === id)) throw new Error(`未知场景 ${id}`);
  if (fault && !faults[fault]) throw new Error(`未知故障 ${fault}`);
  if (fault && id && id !== faults[fault].scenario) throw new Error(`故障 ${fault} 只能用于 ${faults[fault].scenario}`);
  if (scenarioIds && (!scenarioIds.length || id || fault || new Set(scenarioIds).size !== scenarioIds.length || scenarioIds.some(key => !scenarios.some(scene => scene.id === key)))) throw new Error('场景列表为空、重复、未知或与单场景/故障冲突');
  const selected = scenarios.filter(scenario => scenarioIds ? scenarioIds.includes(scenario.id) : !id && !fault || scenario.id === (id || faults[fault]?.scenario));
  const directory = await mkdtemp(join(tmpdir(), 'reframe-ui-'));
  const report = { schemaVersion: 1, reason, timing: { waitMs: 0, phases: {} }, scope: selected.length === scenarios.length ? 'complete' : 'development-only', selectedScenarios: selected.map(scene => scene.id), startedAt: new Date().toISOString(), environment: { platform: process.platform, arch: process.arch, osRelease: release(), headless: true, node: process.version, locale: 'zh-CN', timezone: 'Asia/Taipei', dpr: 1, motion: 'reduce', previewShell: 'existing-notice-and-size-overrides' }, source: null, fault: fault || null, uncovered, scenarios: [], status: 'failed' };
  let browser, preview, interrupted = false;
  const children = new Set();
  const interrupt = () => {
    interrupted = true;
    for (const child of children) terminate(child);
    void browser?.close().catch(() => {});
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    report.rulesAndRunnerHash = await fingerprint(resolve(root, 'agent-tool/ui'));
    report.fixture = await fixtureState();
    report.environment.clock = 'fixed browser Date for geometry; live behavior and server fixture clocks';
    progress(build ? '构建当前源码并记录指纹' : '核对源码与构建指纹');
    let phaseStart = performance.now();
    report.source = (await prepare({ build })).source;
    report.timing.phases.buildMs = Math.round(performance.now() - phaseStart);
    phaseStart = performance.now();
    if (interrupted) throw new Error('验证已取消');
    preview = await startPreview(directory, children);
    browser = await chromium.launch({ headless: true });
    report.environment.browser = browser.version();
    report.timing.phases.startupMs = Math.round(performance.now() - phaseStart);
    for (const scenario of selected) {
      if (interrupted) throw new Error('验证已取消');
      const scenarioStart = performance.now();
      progress(`检查 ${scenario.id}`);
      // Scenes run with motion reduced so screenshots are stable; a scene that checks motion itself asks for it (motion: 'full').
      const motion = scenario.motion === 'full' ? 'full' : 'reduce';
      const context = await browser.newContext({ viewport: scenario.viewport, locale: 'zh-CN', timezoneId: 'Asia/Taipei', deviceScaleFactor: 1, reducedMotion: motion === 'full' ? 'no-preference' : 'reduce' });
      await context.route('**/*', route => new URL(route.request().url()).origin === preview.url ? route.continue() : route.abort());
      await context.addInitScript(preference => localStorage.setItem('preview-motion-preference', preference), motion);
      await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      // Behavior fixtures use Date.now for IDs/timeouts; preserve their real clock.
      if (!scenario.regression) await page.clock.setFixedTime(new Date('2026-10-07T00:00:00Z'));
      const item = { id: scenario.id, surface: scenario.surface, viewport: scenario.viewport, path: scenario.path, checks: [], diagnostics: [], errors: [], evidence: {}, reproduction: `node agent-tool/ui.mjs ${inspect ? 'inspect' : 'verify'} --scenario ${scenario.id}${fault ? ' --fault ' + fault : ''}` };
      page.on('pageerror', error => item.errors.push(error.message.slice(0, 500)));
      try {
        await page.goto(preview.url + scenario.path);
        if (scenario.settingsUi) {
          if (fault) await page.addStyleTag({ content: faults[fault].css });
          item.checks.push(...await checkAgentSettings(page, scenario, async label => {
            const path = join(directory, `${scenario.id}-${label}.png`);
            await page.screenshot({ path });
            (item.evidence.settings ||= {})[label] = path;
          }));
        } else if (scenario.projectPagination) {
          item.checks.push(...await checkProjectPagination(page, directory, item));
          item.checks.push(...await checkProjectTable(page));
        } else if (scenario.batchToolbar) {
          item.checks.push(...await checkBatchToolbar(page, directory, item));
        } else if (scenario.batchKeyboard) {
          item.evidence.batchDialog = join(directory, scenario.id + '-dialog.png');
          item.checks.push(...await checkBatchKeyboard(page, item.evidence.batchDialog, scenario.batchAllAccepted));
        } else if (scenario.generationReadiness) {
          item.checks.push(...await checkGenerationReadiness(page, scenario));
        } else if (scenario.flowKeyboardCase) {
          item.checks.push(...await checkEndToEndKeyboard(page, scenario));
        } else if (scenario.keyboardCase) {
          item.checks.push(...await checkImageOrderKeyboard(page, scenario));
        } else if (scenario.regression) {
          await page.waitForFunction(key => ['passed', 'failed'].includes(document.documentElement.dataset[key]), scenario.regression, { timeout: 60000 });
          const actual = await page.evaluate(key => document.documentElement.dataset[key], scenario.regression);
          item.checks.push({ ruleId: 'UI-BEHAVIOR', status: actual === 'passed' ? 'passed' : 'failed', target: scenario.regression, expected: 'passed', actual });
        } else if (scenario.example) {
          await prepareExample(page, scenario);
          const geometryRules = scenario.rules.filter(id => rules.some(rule => rule.id === id && rule.kind === 'geometry'));
          if (geometryRules.length) Object.assign(item, await page.evaluate(probeLayout, { surface: scenario.surface, rules: geometryRules, inspect }));
          item.checks.push(...await checkExample(page, scenario, async label => {
            const path = join(directory, `${scenario.id}-${label}.png`);
            await page.screenshot({ path });
            (item.evidence.imageViewer ||= {})[label] = path;
          }));
        } else {
          await ready(page, scenario);
          if (fault) await page.addStyleTag({ content: faults[fault].css });
          Object.assign(item, await page.evaluate(probeLayout, { surface: scenario.surface, rules: scenario.rules, inspect }));
        }
      } catch (error) {
        item.checks.push({ ruleId: 'UI-SCENARIO', status: 'failed', target: scenario.id, expected: '场景就绪并完成检查', actual: error.message });
      }
      if (item.errors.length) item.checks.push({ ruleId: 'UI-PAGE-ERROR', status: 'failed', target: scenario.id, expected: '无未捕获页面异常', actual: item.errors });
      item.status = item.checks.some(check => check.status === 'failed') ? 'failed' : item.checks.some(check => check.status === 'passed') ? 'passed' : 'uncovered';
      const fonts = await page.evaluate(async () => {
        await document.fonts.ready;
        const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
        const stacks = [...new Set(['body', '.app', 'button', 'select', 'textarea'].flatMap(selector => [...document.querySelectorAll(selector)].map(node => getComputedStyle(node).font)))].sort();
        return { stacks: stacks.map(font => { context.font = font; return [font, context.measureText('Reframe 0123456789 中文字体测量').width]; }), loaded: [...document.fonts].map(font => [font.family, font.style, font.weight, font.status]).sort() };
      });
      item.fontsHash = createHash('sha256').update(JSON.stringify(fonts)).digest('hex');
      const screenshot = join(directory, scenario.id + '.png');
      await page.screenshot({ path: screenshot, fullPage: true });
      item.evidence.screenshot = screenshot;
      if (scenario.imageOpenViewport) item.evidence.returnViewport = page.viewportSize();
      if (item.status !== 'passed' || inspect) {
        const trace = join(directory, scenario.id + '.trace.zip');
        await context.tracing.stop({ path: trace });
        item.evidence.trace = trace;
      } else await context.tracing.stop();
      await context.close();
      item.durationMs = Math.round(performance.now() - scenarioStart);
      report.scenarios.push(item);
    }
    if ((await sourceState()).hash !== report.source.hash || await fingerprint(buildDirectory) !== report.source.buildHash || await fingerprint(resolve(root, 'agent-tool/ui')) !== report.rulesAndRunnerHash) throw new Error('验证过程中源码、构建或检查器变化，结果作废，请重跑。');
    if ((await fixtureState()).hash !== report.fixture.hash) throw new Error('验证过程中预览入口或 fixture 变化，结果作废，请重跑；无需仅因此重建产品。');
    if (interrupted) throw new Error('验证已取消');
    report.status = report.scenarios.every(scenario => scenario.status === 'passed') ? 'passed' : 'failed';
  } catch (error) {
    report.error = interrupted ? '验证已取消' : error.message;
  } finally {
    const cleanupStart = performance.now();
    const cleanup = await Promise.allSettled([browser?.close(), ...[...children].map(stop)]);
    const errors = cleanup.filter(item => item.status === 'rejected').map(item => String(item.reason));
    if (errors.length) { report.status = 'failed'; report.cleanupErrors = errors; }
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    report.finishedAt = new Date().toISOString();
    report.timing.phases.cleanupMs = Math.round(performance.now() - cleanupStart);
    report.timing.durationMs = Date.parse(report.finishedAt) - Date.parse(report.startedAt);
    await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2));
    const summary = [`# Reframe UI 检查：${report.status}`, '', `源码：${report.source?.revision || '未建立'}；工作区有修改：${report.source?.dirty ?? '未知'}`, '', ...report.scenarios.map(item => `- ${item.id}: ${item.status} — [截图](${item.id}.png)${Object.keys(item.evidence.imageViewer || {}).map(label => ` / [${label}](${item.id}-${label}.png)`).join('')}${item.evidence.trace ? ` / [trace](${item.id}.trace.zip)` : ''}`), '', ...report.scenarios.flatMap(item => item.checks.filter(check => check.status === 'failed').map(check => `- ${item.id} / ${check.ruleId} / ${check.target}: ${JSON.stringify(check.actual)}`)), ...(report.error ? ['', report.error] : []), '', '## 未覆盖', '', ...uncovered.map(text => '- ' + text), '', '完整测量与祖先样式见 report.json；源码路径是候选来源，不是精确根因。', ''];
    await writeFile(join(directory, 'report.md'), summary.join('\n'));
  }
  return { ...report, reportPath: join(directory, 'report.json'), summaryPath: join(directory, 'report.md') };
}
