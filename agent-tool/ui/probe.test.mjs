import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { probeLayout } from './probe.mjs';

const { chromium } = createRequire(new URL('../../browser-extension/package.json', import.meta.url))('playwright');
let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });
const failed = result => result.checks.filter(check => check.status === 'failed');
async function pageFor(t, markup, width = 1440) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  t.after(() => page.close());
  await page.setContent(markup);
  return page;
}
const board = `<style>
  * { box-sizing:border-box } body { margin:0 } [hidden] { display:none!important }
  .workspace-body { display:flex;width:900px;height:500px }
  .editor-board { position:relative;flex:1;min-width:0;overflow:clip }
  .editor-surface { position:absolute;inset:0 } .editor-world { position:absolute;left:0;top:0 }
  .editor-flow { display:flex;align-items:center;gap:60px;padding:40px }
  .editor-node { width:160px;height:200px }
  .editor-zoom { position:absolute;left:16px;bottom:16px;width:120px;height:36px }
  .editor-toolbar { position:absolute;left:0;right:0;bottom:16px;width:400px;height:40px;margin:0 auto }
</style><div class="app workspace-app"><div class="workspace-body"><section class="editor-board">
  <div class="editor-surface"><div class="editor-world"><svg class="editor-edges"><path d="M 0 0"/><path d="M 0 0"/></svg>
    <div class="editor-flow"><div class="editor-node" data-board-node="input"></div><div class="editor-node" data-board-node="prompt"></div><div class="editor-node" data-board-node="output:a"></div></div>
  </div></div>
  <div class="editor-zoom"></div><div class="editor-toolbar" role="toolbar"></div>
</section></div></div>`;
const picture = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="gold"/></svg>');
const preview = `<style>
  * { box-sizing:border-box } body { margin:0 } [hidden] { display:none!important }
  .editor-tile { height:180px }
  .image-preview { display:block;position:relative;width:200px;height:180px }
  .image-preview img { display:block;width:200px;height:180px;object-fit:contain }
  .image-preview-trigger { position:absolute;width:34px;height:34px;right:4px;bottom:44px;padding:0;border:0 }
</style><div class="app workspace-app"><section class="canvas-workspace"><div class="editor-tile"><span class="image-preview">
  <img src="${picture}"><span class="image-preview-anchor"><button class="image-preview-trigger"></button></span>
</span></div></section></div>`;
const evaluate = (page, surface, rules) => page.evaluate(probeLayout, { surface, rules });

const rule = ['UI-LAYOUT-CANVAS'];

test('user: Given a fitted board, Then it fills the body, the toolbar is centred 16px off its bottom and every node sits above it', async t => {
  const page = await pageFor(t, board);
  const result = await evaluate(page, 'workspace', rule);
  assert.equal(failed(result).length, 0);
  // When the toolbar drifts 8px, Then only the toolbar check fails, with bounded diagnostics.
  await page.addStyleTag({ content: '.editor-toolbar { translate:8px 0 }' });
  const drift = await evaluate(page, 'workspace', rule);
  assert.deepEqual(failed(drift).map(check => check.target), ['.editor-toolbar']);
  assert.ok(drift.diagnostics.every(item => item.ancestors.length <= 5 && item.sourceCandidates.length));
  assert.ok(drift.diagnostics.some(item => item.ancestors[0].computedStyle.transform !== undefined));
});

test('user: Given nodes pushed under the toolbar or out of the board, Then each such node fails', async t => {
  const page = await pageFor(t, board);
  await page.addStyleTag({ content: '.editor-flow { padding-top:300px }' });
  assert.deepEqual(failed(await evaluate(page, 'workspace', rule)).map(check => check.target).sort(), ['[data-board-node="input"]', '[data-board-node="output:a"]', '[data-board-node="prompt"]']);
  await page.addStyleTag({ content: '.editor-flow { padding-top:40px;padding-left:800px }' });
  assert.ok(failed(await evaluate(page, 'workspace', rule)).some(check => check.target === '[data-board-node="output:a"]'));
});

test('user: Given a missing toolbar, a missing flow line or the wrong page, Then they are failures, not skipped successes', async t => {
  const page = await pageFor(t, board);
  await page.locator('.editor-edges path').first().evaluate(node => node.remove());
  assert.deepEqual(failed(await evaluate(page, 'workspace', rule)).map(check => check.target), ['.editor-edges']);
  await page.locator('.editor-toolbar').evaluate(node => node.remove());
  assert.ok(failed(await evaluate(page, 'workspace', rule)).some(check => check.target === '.editor-toolbar'));
  await page.setContent('<div>wrong page</div>');
  assert.ok(failed(await evaluate(page, 'workspace')).length >= 2);
});

test('user: Given a clipped or collapsed ancestor, Then the hidden board fails', async t => {
  const page = await pageFor(t, board);
  for (const style of ['height:0;overflow:hidden', 'height:0;overflow:clip', 'width:0;overflow:clip']) {
    await page.locator('.app').evaluate((node, value) => { node.style.cssText = value; }, style);
    assert.ok(failed(await evaluate(page, 'workspace', rule)).some(check => check.target === '.editor-board'), style);
  }
});

test('user: Given a narrow board, When the toolbar overflows it or meets the zoom island, Then it fails', async t => {
  const page = await pageFor(t, board, 600);
  await page.addStyleTag({ content: '.workspace-body { width:520px } .editor-flow { gap:10px;padding:20px } .editor-node { width:140px } .editor-zoom { top:12px;bottom:auto }' });
  assert.equal(failed(await evaluate(page, 'workspace', rule)).length, 0);
  await page.addStyleTag({ content: '.editor-zoom { top:auto;bottom:16px } .editor-toolbar { width:480px }' });
  assert.deepEqual(failed(await evaluate(page, 'workspace', rule)).map(check => check.target), ['.editor-zoom']);
  await page.addStyleTag({ content: '.editor-toolbar { width:560px }' });
  assert.ok(failed(await evaluate(page, 'workspace', rule)).some(check => check.target === '.editor-toolbar'));
});

test('user: Given inspect, Then passing checks keep their diagnostics; library and empty states are explicitly skipped', async t => {
  const page = await pageFor(t, board);
  const inspected = await page.evaluate(probeLayout, { surface: 'workspace', rules: rule, inspect: true });
  assert.equal(failed(inspected).length, 0);
  assert.ok(inspected.diagnostics.some(item => item.target === '.editor-toolbar'));
  await page.setContent('<div class="app workspace-app"><div class="workspace-body" data-history="true"></div></div>');
  assert.ok((await evaluate(page, 'workspace')).checks.every(check => check.status === 'skipped'));
  await page.setContent('<div class="app workspace-app"><main><section class="empty"></section></main></div>');
  assert.equal(failed(await evaluate(page, 'workspace')).length, 0);
});

test('letterboxed image button passes at 400 and 320px; a button off the drawn image fails', async t => {
  const page = await pageFor(t, preview, 400);
  for (const width of [400, 320]) {
    await page.setViewportSize({ width, height: 700 });
    assert.equal(failed(await evaluate(page, 'workspace', ['UI-IMAGE-PREVIEW'])).length, 0);
  }
  await page.addStyleTag({ content: '.image-preview-trigger { bottom:4px }' });
  const result = await evaluate(page, 'workspace', ['UI-IMAGE-PREVIEW']);
  assert.ok(failed(result).some(check => check.ruleId === 'UI-IMAGE-PREVIEW'));
  assert.ok(!JSON.stringify(result).includes('data:image'));
});

test('loaded image requires a button; unavailable image requires a hidden button', async t => {
  const page = await pageFor(t, preview);
  await page.locator('.image-preview-trigger').evaluate(node => { node.hidden = true; });
  assert.equal(failed(await evaluate(page, 'workspace', ['UI-IMAGE-PREVIEW'])).length, 1);
  await page.locator('.image-preview img').evaluate(img => { img.src = 'data:image/png;base64,broken'; });
  await page.waitForFunction(() => document.querySelector('img').complete);
  assert.equal(failed(await evaluate(page, 'workspace', ['UI-IMAGE-PREVIEW'])).length, 0);
  await page.locator('.image-preview-trigger').evaluate(node => { node.hidden = false; });
  assert.equal(failed(await evaluate(page, 'workspace', ['UI-IMAGE-PREVIEW'])).length, 1);
});

test('landscape, portrait and square contain images anchor to actual image edges', async t => {
  const page = await pageFor(t, preview);
  for (const [width, height, right, bottom] of [[120, 60, 4, 44], [60, 120, 59, 4], [100, 100, 14, 4]]) {
    await page.locator('img').evaluate((img, [width, height]) => {
      img.src = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`);
    }, [width, height]);
    await page.waitForFunction(() => document.querySelector('img').complete && document.querySelector('img').naturalWidth > 0);
    await page.locator('.image-preview-trigger').evaluate((button, [right, bottom]) => {
      button.style.right = right + 'px'; button.style.bottom = bottom + 'px';
    }, [right, bottom]);
    assert.equal(failed(await evaluate(page, 'workspace', ['UI-IMAGE-PREVIEW'])).length, 0);
  }
});

test("user: Given a zoomed board, Then the preview button still sits 4px inside the drawn image corner in the image's own pixels", async t => {
  const page = await pageFor(t, preview);
  await page.waitForFunction(() => document.querySelector('img').complete && document.querySelector('img').naturalWidth > 0);
  await page.addStyleTag({ content: '.canvas-workspace { transform:scale(.5);transform-origin:0 0 }' });
  assert.equal(failed(await evaluate(page, 'workspace', ['UI-IMAGE-PREVIEW'])).length, 0);
  await page.addStyleTag({ content: '.image-preview-trigger { translate:-8px 0 }' });
  assert.equal(failed(await evaluate(page, 'workspace', ['UI-IMAGE-PREVIEW'])).length, 1);
});

test('a missing preview fails; an explicit upload empty state is valid', async t => {
  const page = await pageFor(t, preview);
  await page.locator('.editor-tile').evaluate(node => { node.innerHTML = '<button class="editor-add">Upload</button>'; });
  assert.equal(failed(await evaluate(page, 'workspace', ['UI-IMAGE-PREVIEW'])).length, 0);
  await page.locator('.editor-tile').evaluate(node => node.remove());
  assert.ok(failed(await evaluate(page, 'workspace', ['UI-IMAGE-PREVIEW'])).some(check => check.ruleId === 'UI-IMAGE-PREVIEW'));
});
