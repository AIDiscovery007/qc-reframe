// Build + preview, then /workspace.html?state=alignment&mode=sprite&spriteSheetRegression=wide&spritePosed=1&reverseDelay=300&generationDelay=600&spriteFailures=sheet
// Synthetic preview of the built React UI; public messages only, never a model call.
// A 互动精灵 whose plan carries a skeleton (docs/plans/sprite-pose-sheet.md §6–§8): each facing's frames are ONE generation,
// a sheet; the strip shows each frame as its own cell of that sheet, and the one thing to redraw is the sheet.
// Cases: wide (等距, 6 frames, no back, 1440px; spriteFailures=sheet: the first sheet fails),
//        narrow (俯视, 5 frames, with a back facing, 360px; spriteFailures=back:sheet: the first back sheet fails).
// The preview follows the service's rules: "all" and "sheet" are the one sheet of a facing, and a single frame is refused.
const find = selector => document.querySelector(selector);
const assert = (value, message) => { if (!value) throw new Error(message); };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async (predicate, message) => {
  const deadline = Date.now() + 10000;
  while (!await predicate()) {
    if (Date.now() > deadline) throw new Error(message);
    await delay(20);
  }
};
const setValue = (element, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
  element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};
const scenario = new URLSearchParams(location.search).get('spriteSheetRegression');
const withBack = scenario === 'narrow', total = withBack ? 5 : 6;
const sent = [];
const send = chrome.runtime.sendMessage;
chrome.runtime.sendMessage = async message => {
  sent.push(structuredClone(message));
  return send(message);
};
const of = type => sent.filter(message => message.type === type);
const jobs = async () => (await send({ type: 'alchemy:query', path: '/jobs' })).value;
const node = id => find(`[data-board-node="${id}"]`);
const named = (root, name) => root && [...root.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === name || button.textContent.trim() === name);
const pressed = button => button?.getAttribute('aria-pressed') === 'true';
const mode = () => find('[aria-label="逆向模式"]');
const chain = () => [...document.querySelectorAll('.canvas-generate')].find(button => button.textContent.includes('逆向并生图'));
const settings = () => node('sprite-settings');
const views = () => settings()?.querySelector('[role="group"][aria-label="视角"]');
const view = label => views() && [...views().querySelectorAll('button')].find(button => button.textContent.trim() === label);
const field = label => settings()?.querySelector(`[aria-label="${label}"]`);
const anchors = () => node('sprite-anchor');
const bar = facing => anchors()?.querySelector(`[role="toolbar"][aria-label="${facing === 'back' ? '背面定稿帧操作' : '定稿帧操作'}"]`);
const frames = () => node('sprite-frames');
// Without a back facing the frames node is the one strip; with it each facing has its own, marked with the facing it shows.
const strip = facing => withBack ? frames()?.querySelector(`[data-sprite-facing="${facing}"]`) : frames();
const tiles = facing => [...strip(facing)?.querySelectorAll('[data-sprite-frame]') || []];
const shown = element => element?.querySelector('img:not(.sprite-onion)');
const redraw = facing => named(frames(), facing === 'back' ? '重画背面整表' : '重画整表');
const play = () => node('sprite-play');
const canvas = () => play()?.querySelector('canvas[aria-label="试玩画布"]');
const exporter = () => named(play()?.querySelector('[role="toolbar"][aria-label="试玩操作"]'), '导出精灵');
const spriteJob = async () => (await jobs()).find(job => job.mode === 'sprite' && job.result?.sprite);
const isBack = item => item.spriteFacing === 'back';
const generates = () => of('alchemy:generate');
const asked = message => [message.spriteFrame, ...('spriteFacing' in message ? [message.spriteFacing] : [])].join(':');
const sheets = async facing => (await spriteJob()).generations.filter(item => item.spriteFrame === 'sheet' && isBack(item) === (facing === 'back'));
// The part of the sheet a tile's image shows, as the browser applies it: top, right, bottom, left in percent.
// The browser writes inset() in its shortest form, so equal sides are read back from the side they repeat.
const viewBox = image => {
  const [top, right = top, bottom = top, left = right] = (getComputedStyle(image).objectViewBox.match(/-?[\d.]+(?=%)/g) || []).map(Number);
  return [top, right, bottom, left];
};
const cellOf = (index, columns, rows) => [Math.floor(index / columns) / rows, (columns - index % columns - 1) / columns, (rows - Math.floor(index / columns) - 1) / rows, index % columns / columns].map(value => value * 100);
const sameBox = (actual, expected) => actual.every((value, index) => Math.abs(value - expected[index]) < 0.01);

try {
  assert(scenario === 'wide' || scenario === 'narrow', '未知的互动精灵整表场景');
  assert(CSS.supports('object-view-box', 'inset(0%)'), '浏览器应支持按格子显示图片的一部分');
  await waitFor(() => mode() && !mode().disabled, '工作台应就绪');
  if (mode().value !== 'sprite') setValue(mode(), 'sprite');
  await waitFor(() => mode().value === 'sprite' && settings() && field('动作') && field('帧数'), '应显示精灵设置');
  view(withBack ? '俯视' : '等距').click();
  await waitFor(() => pressed(view(withBack ? '俯视' : '等距')), '点击视角应选中');
  if (withBack) {
    named(settings(), '背面').click();
    await waitFor(() => pressed(named(settings(), '背面')), '应可选中背面');
  }
  setValue(field('动作'), '收伞甩水');
  setValue(field('帧数'), String(total));
  await waitFor(() => of('alchemy:update-project-input').some(message => message.sprite?.frameCount === total && message.sprite.action === '收伞甩水' && (message.sprite.back === true) === withBack), '精灵设置应保存为项目草稿');

  // Given a plan with a skeleton, When the 定稿帧 is confirmed, Then one request asks for every frame and ONE sheet is drawn.
  await waitFor(() => chain() && !chain().disabled, '逆向并生图应可用');
  chain().click();
  await waitFor(async () => (await spriteJob())?.status === 'completed', '精灵规划应完成');
  const job = await spriteJob();
  assert(typeof job.result.sprite.character.heads === 'number' && job.result.sprite.frames.length === total && job.result.sprite.frames.every(item => item.pose), '计划应带头身比与每帧的骨架');
  await waitFor(() => shown(anchors()) && named(bar('front'), '确认并出帧') && !named(bar('front'), '确认并出帧').disabled, '定稿帧完成后应可确认');
  assert(!frames().querySelector('[data-sprite-frame]') && !redraw('front'), '确认定稿帧之前不出帧，也没有整表可重画');
  named(bar('front'), '确认并出帧').click();
  await waitFor(() => generates().some(message => asked(message) === 'all'), '确认后应请求全部帧');
  await waitFor(async () => (await sheets('front')).length === 1, '全部帧应是一次整表生成');
  await waitFor(() => tiles('front').length === total, `帧条应有 ${total} 帧`);
  assert(tiles('front').every(item => item.dataset.status === 'running' && !shown(item)), '整表生成中时每一帧都在生成');
  assert(!redraw('front'), '整表生成中不能再重画');

  if (!withBack) {
    // Given the first sheet fails, Then the strip says why once, no frame offers its own retry, and 重画整表 asks for the sheet.
    await waitFor(() => frames().querySelector('[role="alert"]'), '整表失败应提示');
    assert(frames().querySelectorAll('[role="alert"]').length === 1 && /第 3 帧没有画出来/.test(frames().querySelector('[role="alert"]').textContent), '失败原因来自整表的检查，只说一次');
    assert(tiles('front').every(item => item.dataset.status === 'failed' && !item.querySelector('button') && !shown(item)), '失败的整表没有单帧重试，也没有图');
    assert(!exporter() || exporter().disabled, '整表失败时不能导出');
    assert(of('alchemy:sprite-sheet').length === 0, '整表失败时不读取精灵表');
    const before = generates().length, again = redraw('front');
    assert(again && !again.disabled, '失败的整表应可重画');
    again.click(); again.click();
    await waitFor(() => generates().length > before, '重画应提交整表');
    await delay(300);
    assert(generates().length === before + 1 && asked(generates().at(-1)) === 'sheet' && generates().at(-1).id === job.id, '连点重画只请求一次整表，不带朝向');
  }

  // Given the sheet is finished, Then each tile shows its own cell of that one image, cut by the cells its record keeps.
  await waitFor(() => tiles('front').length === total && tiles('front').every(item => item.dataset.status === 'completed' && shown(item)), '整表完成后每一帧都应显示');
  assert(!frames().querySelector('[role="alert"]'), '成功的整表不应保留失败提示');
  const sheet = (await sheets('front')).findLast(item => item.status === 'completed');
  const { columns, rows } = sheet.spriteCells;
  assert(columns === 3 && rows === 2, `${total} 帧的整表应为 3 列 2 行`);
  const images = tiles('front').map(shown);
  assert(new Set(images.map(image => image.src)).size === 1, '每一帧都取自同一张整表');
  assert(of('alchemy:generation-image').filter(message => message.generationId === sheet.id).length === 1, '整表只读取一次');
  for (const [index, image] of images.entries()) {
    assert(sameBox(viewBox(image), cellOf(index, columns, rows)), `第 ${index + 1} 帧应显示整表的第 ${index + 1} 格`);
    const box = image.getBoundingClientRect();
    assert(Math.abs(box.width / box.height - (image.naturalWidth / columns) / (image.naturalHeight / rows)) < 0.03, `第 ${index + 1} 帧应按一格的比例显示，而不是整张表`);
    assert(/第 \d+ 帧/.test(image.alt), '每一帧的图片应有名字');
  }
  assert(tiles('front').every(item => !item.querySelector('button')), '整表的帧没有单帧操作');
  assert(new RegExp(`${withBack ? 0 + total : total}/${withBack ? total * 2 : total}`).test(frames().textContent) || !withBack, '徽标按帧计数');

  // 洋葱皮 lays the previous frame's cell under each frame.
  named(frames(), '洋葱皮').click();
  await waitFor(() => tiles('front')[1].querySelector('img.sprite-onion'), '洋葱皮应叠上一帧');
  assert(!tiles('front')[0].querySelector('img.sprite-onion'), '第一帧没有上一帧');
  assert(sameBox(viewBox(tiles('front')[3].querySelector('img.sprite-onion')), cellOf(2, columns, rows)), '洋葱皮应显示上一帧所在的格子');
  named(frames(), '洋葱皮').click();
  await waitFor(() => !frames().querySelector('img.sprite-onion'), '洋葱皮应可关闭');

  if (!withBack) {
    // When the user redraws a finished sheet, Then the finished one stays in view while the new one draws.
    const before = generates().length;
    assert(redraw('front') && !redraw('front').disabled, '完成的整表也可重画');
    redraw('front').click();
    await waitFor(() => generates().length === before + 1 && asked(generates().at(-1)) === 'sheet', '重画应再请求一次整表');
    await waitFor(() => tiles('front').every(item => item.dataset.status === 'running'), '重画时每一帧都在生成');
    assert(tiles('front').every(shown) && !redraw('front'), '重画期间保留上一张整表，且不能再重画');
    await waitFor(async () => (await sheets('front')).filter(item => item.status === 'completed').length === 2 && tiles('front').every(item => item.dataset.status === 'completed'), '重画应完成');
    const latest = (await sheets('front')).at(-1);
    await waitFor(() => of('alchemy:generation-image').some(message => message.generationId === latest.id), '重画后应显示新的整表');
  } else {
    // The back facing has its own sheet, its own failure and its own 重画.
    await waitFor(() => shown(anchors().querySelector('[data-sprite-facing="back"]')) && named(bar('back'), '确认并出帧') && !named(bar('back'), '确认并出帧').disabled, '背面定稿帧完成后应可确认');
    named(bar('back'), '确认并出帧').click();
    await waitFor(() => generates().some(message => asked(message) === 'all:back'), '确认背面定稿帧后应请求背面全部帧');
    await waitFor(() => strip('back').querySelector('[role="alert"]'), '背面整表失败应在背面提示');
    assert(!strip('front').querySelector('[role="alert"]') && tiles('front').every(shown), '背面的失败不影响正面');
    assert(redraw('back') && redraw('front'), '两个朝向各有自己的重画');
    const before = generates().length;
    redraw('back').click();
    await waitFor(() => generates().length === before + 1, '重画背面应提交整表');
    assert(asked(generates().at(-1)) === 'sheet:back', '重画背面整表只请求背面的整表');
    await waitFor(() => tiles('back').length === total && tiles('back').every(item => item.dataset.status === 'completed' && shown(item)), '背面整表完成后每一帧都应显示');
    const backSheet = (await sheets('back')).findLast(item => item.status === 'completed');
    assert(tiles('back').every((item, index) => sameBox(viewBox(shown(item)), cellOf(index, backSheet.spriteCells.columns, backSheet.spriteCells.rows))), '背面每一帧显示背面整表的对应格子');
    assert(shown(tiles('back')[0]).src !== shown(tiles('front')[0]).src, '两个朝向各用自己的整表');
    assert(new RegExp(`${total * 2}/${total * 2}`).test(frames().textContent), '徽标应数两个朝向的帧');
  }

  // Given every frame is there, Then the sheet is packed, played and exported with one atlas entry per frame.
  await waitFor(() => of('alchemy:sprite-sheet').length >= 1 && canvas(), '整表完成后应读取精灵表并显示试玩');
  const downloads = [];
  const click = HTMLAnchorElement.prototype.click, revoke = URL.revokeObjectURL;
  HTMLAnchorElement.prototype.click = function () { downloads.push({ name: this.download, href: this.href }); };
  URL.revokeObjectURL = () => {};
  try {
    await waitFor(() => exporter() && !exporter().disabled, '帧齐后应可导出');
    exporter().click();
    await waitFor(() => downloads.length === 2, '导出应下载两个文件');
  } finally { HTMLAnchorElement.prototype.click = click; URL.revokeObjectURL = revoke; }
  const atlas = await (await fetch(downloads.find(item => item.name.endsWith('-atlas.json')).href)).json();
  assert(atlas.animations.action.length === total && Object.keys(atlas.frames).length === total * (withBack ? 2 : 1), 'atlas 每帧一项');

  // No request ever named a single frame, and the narrow canvas never scrolls sideways.
  assert(generates().every(message => typeof message.spriteFrame !== 'number'), '带骨架的精灵从不请求单帧');
  // The front 定稿帧 came with the chained start, so the canvas never asked for it.
  const wanted = withBack ? 'all,anchor:back,all:back,sheet:back' : 'all,sheet,sheet';
  assert(generates().map(asked).join() === wanted, `一共请求：${wanted}，实际 ${generates().map(asked).join()}`);
  if (withBack) assert(document.documentElement.scrollWidth <= innerWidth, '窄屏不能横向溢出');
  document.documentElement.dataset.spriteSheetRegression = 'passed';
  find('#preview-notice').textContent = `互动精灵整表回归（${scenario}）：PASS · 一次整表 / 按格显示 / 洋葱皮 / 失败提示 / 重画整表 / 试玩导出`;
} catch (error) {
  document.documentElement.dataset.spriteSheetRegression = 'failed';
  find('#preview-notice').textContent = `互动精灵整表回归（${scenario}）：FAIL · ${error.message}`;
  console.error(error);
}
