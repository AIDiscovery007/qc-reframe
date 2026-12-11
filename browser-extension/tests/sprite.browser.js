// Build + preview, then /workspace.html?state=alignment&mode=sprite&spriteRegression=wide&reverseDelay=300&generationDelay=1000&spriteFailures=anchor,2&spriteSheetFailures=1&spriteImageFailures=1
// Synthetic preview of the built React UI; public messages only, never a model call.
// Cases: wide (逆向并生图 makes the 定稿帧 at 1440px), narrow (仅逆向, then 生成定稿帧, at 360px).
// spriteFailures=anchor,2: the first 定稿帧 and the first try of frame index 2 fail. spriteSheetFailures=1: the first sheet read fails.
// spriteImageFailures=1: the first read of a sprite image (the new 定稿帧) fails.
// narrow adds spritePlayback=move: its plan plays while moving; wide's plan has no playback, like one made before playback modes.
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
const scenario = new URLSearchParams(location.search).get('spriteRegression');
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
const mode = () => find('[aria-label="逆向模式"]');
const chain = () => [...document.querySelectorAll('.canvas-generate')].find(button => button.textContent.includes('逆向并生图'));
const reverse = () => [...document.querySelectorAll('.canvas-generate')].find(button => !/逆向并生图|取消流程/.test(button.textContent));
const settings = () => node('sprite-settings');
const views = () => settings()?.querySelector('[role="group"][aria-label="视角"]');
const view = label => views() && [...views().querySelectorAll('button')].find(button => button.textContent.trim() === label);
const field = label => settings()?.querySelector(`[aria-label="${label}"]`);
const backToggle = () => named(settings(), '背面');
const summary = () => find('[data-board-slot="summary"]')?.textContent || '';
const anchor = () => node('sprite-anchor');
const anchorBar = () => anchor()?.querySelector('[role="toolbar"][aria-label="定稿帧操作"]');
const strip = () => node('sprite-frames');
const tile = index => strip()?.querySelector(`[data-sprite-frame="${index}"]`);
const play = () => node('sprite-play');
const canvas = () => play()?.querySelector('canvas[aria-label="试玩画布"]');
const exporter = () => named(play()?.querySelector('[role="toolbar"][aria-label="试玩操作"]'), '导出精灵');
const key = (type, key, code = key) => canvas().dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true }));
const spriteJob = async () => (await jobs()).find(job => job.mode === 'sprite' && job.result?.sprite);
const pressed = button => button?.getAttribute('aria-pressed') === 'true';
try {
  assert(['wide', 'narrow'].includes(scenario), '必须指定有效回归场景');
  // Given the workspace, When the user picks 互动精灵, Then the canvas swaps in the sprite nodes and the photo is named as such.
  await waitFor(() => mode() && !mode().disabled, '工作台应就绪');
  const option = [...mode().options].find(item => item.value === 'sprite');
  assert(option?.textContent === '互动精灵', '逆向模式应列出互动精灵');
  if (mode().value !== 'sprite') setValue(mode(), 'sprite');
  await waitFor(() => mode().value === 'sprite' && settings(), '应显示精灵设置节点');
  await waitFor(() => find('[data-board-node="input"] [aria-label="查看照片"]'), '精灵模式的输入图应叫照片');
  assert(!find('.generation-ratio-fields'), '精灵模式不显示比例与尺寸');
  assert(['横版', '等距', '俯视'].every(view), '视角应有横版、等距、俯视');
  assert([...views().querySelectorAll('button')].filter(pressed).length === 1, '视角只能选中一个');
  assert(field('动作') && field('帧数') && field('风格'), '设置应有动作、帧数与风格');

  // When the user opens 示例 and picks one, Then it fills the settings and the drawer closes.
  named(settings(), '示例').click();
  await waitFor(() => find('[aria-label="动作示例"]'), '示例抽屉应打开');
  const examples = [...find('[aria-label="动作示例"]').querySelectorAll('button')];
  for (const name of ['收伞甩水', '滑板急停', '打喷嚏后揉鼻子', '被风吹掉帽子回头抓'])
    assert(examples.some(button => button.textContent.includes(name)), `示例应包含「${name}」`);
  const pick = scenario === 'wide' ? '收伞甩水' : '滑板急停';
  examples.find(button => button.textContent.includes(pick)).click();
  await waitFor(() => field('动作').value === pick && !find('[aria-label="动作示例"]'), '选用示例应填入动作并收起抽屉');
  assert(Number(field('帧数').value) >= 4 && Number(field('帧数').value) <= 8, '示例应带 4–8 帧');

  // When the user edits the settings, Then the draft is saved to the project as typed.
  const chosen = scenario === 'wide'
    ? { view: 'isometric', label: '等距', action: pick, frameCount: 6, style: '像素风' }
    : { view: 'top-down', label: '俯视', action: pick, frameCount: Number(field('帧数').value), style: '' };
  // 横版 offers no back facing; 等距 and 俯视 offer it, off until chosen. These sprites never choose it (sprite-back.browser.js does).
  view('横版').click();
  await waitFor(() => pressed(view('横版')) && !backToggle(), '横版不提供背面开关');
  view(chosen.label).click();
  await waitFor(() => pressed(view(chosen.label)), '点击视角应选中');
  await waitFor(() => backToggle(), `${chosen.label}应提供背面开关`);
  assert(backToggle().getAttribute('aria-pressed') === 'false' && backToggle().title && !settings().textContent.includes(backToggle().title), '背面默认不选，说明只在悬停时出现');
  setValue(field('帧数'), String(chosen.frameCount));
  setValue(field('风格'), chosen.style);
  const expected = { view: chosen.view, action: chosen.action, frameCount: chosen.frameCount, ...(chosen.style ? { style: chosen.style } : {}) };
  const same = sprite => sprite && sprite.view === expected.view && sprite.action === expected.action && sprite.frameCount === expected.frameCount && (sprite.style || '') === chosen.style;
  await waitFor(() => of('alchemy:update-project-input').some(message => message.mode === 'sprite' && same(message.sprite)), '精灵设置应保存为项目草稿');
  const frameTotal = chosen.frameCount;
  assert(new RegExp(`${frameTotal} 帧`).test(summary()) && !/背面/.test(summary()), '没选背面时摘要只有帧数');

  // When the user starts, Then the start carries the sprite settings, and the 定稿帧 is the only image asked for.
  const before = (await jobs()).map(job => job.id);
  if (scenario === 'wide') {
    await waitFor(() => chain() && !chain().disabled, '逆向并生图应可用');
    chain().click();
  } else {
    await waitFor(() => reverse() && !reverse().disabled && reverse().textContent.includes('仅逆向'), '仅逆向应可用');
    reverse().click();
  }
  await waitFor(() => of('alchemy:start').length === 1, '应提交一次精灵逆向');
  const start = of('alchemy:start')[0];
  assert(start.mode === 'sprite' && JSON.stringify(start.sprite, Object.keys(expected).sort()) === JSON.stringify(expected, Object.keys(expected).sort())
    && Object.keys(start.sprite).length === Object.keys(expected).length, '逆向请求应携带精灵设置，空风格不提交');
  assert(scenario === 'wide' ? !!start.generation : !start.generation, '只有逆向并生图才自动出定稿帧');
  await waitFor(async () => (await spriteJob())?.status === 'completed' && !before.includes((await spriteJob()).id), '精灵规划应完成');
  const job = await spriteJob();
  assert(!('back' in job.sprite), '没选背面的任务不带背面');
  if (scenario === 'narrow') {
    await waitFor(() => named(anchor(), '生成定稿帧') && !named(anchor(), '生成定稿帧').disabled, '仅逆向后应能生成定稿帧');
    named(anchor(), '生成定稿帧').click();
    await waitFor(() => of('alchemy:generate').length === 1, '应提交定稿帧');
    assert(of('alchemy:generate')[0].id === job.id && of('alchemy:generate')[0].spriteFrame === 'anchor', '生成定稿帧只请求定稿帧');
  }

  // Given the first 定稿帧 fails, Then the anchor node says so, cannot be confirmed, and 重生成 asks for a new one.
  await waitFor(() => anchor()?.querySelector('[role="alert"]'), '定稿帧失败应提示');
  assert(named(anchorBar(), '确认并出帧')?.disabled, '失败的定稿帧不能确认');
  const generatesBefore = of('alchemy:generate').length;
  named(anchorBar(), '重生成').click();
  await waitFor(() => of('alchemy:generate').length === generatesBefore + 1, '重生成应提交新的定稿帧');
  assert(of('alchemy:generate').at(-1).spriteFrame === 'anchor' && of('alchemy:generate').at(-1).id === job.id, '重生成只请求定稿帧');

  // Given the new 定稿帧's image read fails, Then it says so, does not read again by itself, and only the user's 重新读取
  // reads that same image again; no new generation is asked for.
  await waitFor(() => anchor()?.textContent.includes('图片读取失败') && named(anchor(), '重新读取'), '定稿帧图片读取失败应提示并可重新读取');
  const readsBefore = of('alchemy:generation-image').length, generatesBeforeReread = of('alchemy:generate').length;
  await delay(500);
  assert(of('alchemy:generation-image').length === readsBefore, '图片读取失败后不能自动重读');
  named(anchor(), '重新读取').click();
  await waitFor(() => anchor().querySelector('img') && !anchor().textContent.includes('图片读取失败'), '重新读取后应显示定稿帧');
  assert(of('alchemy:generation-image').length === readsBefore + 1, '重新读取只读取一次');
  const reread = of('alchemy:generation-image').at(-1);
  assert(reread.id === job.id && reread.generationId === (await spriteJob()).generations.filter(item => item.spriteFrame === 'anchor' && item.status === 'completed').at(-1)?.id, '重新读取应读同一张定稿帧');
  assert(of('alchemy:generate').length === generatesBeforeReread, '重新读取不能重新生成');
  await waitFor(() => anchor().querySelector('img') && named(anchorBar(), '确认并出帧') && !named(anchorBar(), '确认并出帧').disabled, '新定稿帧完成后应可确认');
  assert(!anchor().querySelector('[role="alert"]'), '成功的定稿帧不应保留失败提示');
  assert(!strip()?.querySelector('[data-sprite-frame]'), '确认定稿帧之前不出帧');
  assert(!anchor().querySelector('[data-sprite-facing="back"]') && !strip()?.querySelector('[data-sprite-facing="back"]'), '没选背面时没有背面的定稿帧格与帧条');

  // When the user confirms twice in a row, Then one confirmation and one request for every frame go out.
  const anchorId = (await spriteJob()).generations.filter(item => item.spriteFrame === 'anchor' && item.status === 'completed').at(-1)?.id;
  assert(anchorId, '应有完成的定稿帧');
  const confirm = named(anchorBar(), '确认并出帧');
  confirm.click(); confirm.click();
  await waitFor(() => of('alchemy:generate').some(message => message.spriteFrame === 'all'), '确认后应请求全部帧');
  await delay(300);
  assert(of('alchemy:sprite-anchor').length === 1, '连点确认只能提交一次');
  assert(of('alchemy:sprite-anchor')[0].id === job.id && of('alchemy:sprite-anchor')[0].generationId === anchorId, '应确认最新完成的定稿帧');
  const all = of('alchemy:generate').filter(message => message.spriteFrame === 'all');
  assert(all.length === 1 && all[0].id === job.id, '全部帧只请求一次');
  assert(of('alchemy:generate').filter(message => message.spriteFrame === 'anchor').length === generatesBefore + 1, '没选背面时确认后不请求别的定稿帧');
  assert(['count', 'aspectRatio', 'imageSize', 'subjectImage', 'edit'].every(name => !(name in all[0])), '出帧不能携带普通生图的数量、比例、尺寸或主体');
  await waitFor(() => { const bar = anchorBar(); return !bar || [...bar.querySelectorAll('button')].every(button => button.disabled); }, '确认后不能再改定稿帧');

  // Given frame index 2 fails, Then the strip shows each frame's status, retries only that frame, and export waits.
  await waitFor(() => strip()?.querySelectorAll('[data-sprite-frame]').length === frameTotal, `帧条应有 ${frameTotal} 帧`);
  await waitFor(() => tile(2)?.dataset.status === 'failed'
    && [...Array(frameTotal).keys()].filter(index => index !== 2).every(index => tile(index).dataset.status === 'completed'), '其余帧完成、第 3 帧失败');
  assert([...Array(frameTotal).keys()].filter(index => index !== 2).every(index => tile(index).querySelector('img')), '完成的帧应显示图片');
  assert(!exporter() || exporter().disabled, '缺帧时不能导出');
  assert(of('alchemy:sprite-sheet').length === 0, '缺帧时不读取精灵表');
  const onion = named(strip(), '洋葱皮');
  assert(onion && !pressed(onion), '帧条应有洋葱皮开关');
  onion.click();
  await waitFor(() => pressed(named(strip(), '洋葱皮')), '洋葱皮应可打开');
  named(strip(), '洋葱皮').click();
  await waitFor(() => !pressed(named(strip(), '洋葱皮')), '洋葱皮应可关闭');
  const retry = named(tile(2), '重试第 3 帧');
  assert(retry && !named(tile(0), '重试第 1 帧'), '只有失败的帧提供重试');
  const generatesBeforeRetry = of('alchemy:generate').length;
  retry.click();
  await waitFor(() => of('alchemy:generate').length === generatesBeforeRetry + 1, '应重试第 3 帧');
  assert(of('alchemy:generate').at(-1).spriteFrame === 2 && of('alchemy:generate').at(-1).id === job.id, '单帧重试只请求该帧');
  await waitFor(() => tile(2)?.dataset.status === 'completed', '第 3 帧重试应完成');
  assert(new RegExp(`${frameTotal}/${frameTotal}`).test(strip().textContent) && !strip().querySelector('[data-sprite-facing="back"]'), '没选背面时徽标只数正面的帧');

  // Given every frame is done, When the first sheet read fails, Then it says so and only the user's 重试 reads it again.
  await waitFor(() => of('alchemy:sprite-sheet').length === 1, '帧齐后应读取一次精灵表');
  assert(of('alchemy:sprite-sheet')[0].id === job.id, '精灵表请求应指向当前任务');
  await waitFor(() => play()?.querySelector('[role="alert"]') && named(play(), '重试'), '精灵表读取失败应提示并可重试');
  await delay(500);
  assert(of('alchemy:sprite-sheet').length === 1, '失败后不能自动重读');
  named(play(), '重试').click();
  await waitFor(() => canvas() && !play().querySelector('[role="alert"]'), '重试后应显示试玩画布');
  assert(of('alchemy:sprite-sheet').length === 2, '重试只读取一次');

  // When the user plays, Then it plays as planned: a plan without a playback (made before playback modes) plays once on space,
  // a moving loop cycles its frames while an arrow is held; the user can switch between 单次, 移动循环 and 持续循环.
  assert(canvas().tabIndex === 0, '试玩画布应可聚焦');
  const playbacks = () => play().querySelector('[role="group"][aria-label="播放方式"]');
  assert(playbacks() && ['单次', '移动循环', '持续循环'].every(name => named(playbacks(), name)), '试玩应可选单次、移动循环、持续循环');
  const planned = scenario === 'narrow' ? '移动循环' : '单次';
  assert(pressed(named(playbacks(), planned)) && [...playbacks().querySelectorAll('button')].filter(pressed).length === 1, `播放方式应按计划默认为${planned}`);
  // Hovering a playback button says how to play it; only the playback the Agent planned says so (wide's plan predates playback modes, so none does).
  // Nothing is written on the page.
  const hint = name => named(playbacks(), name).title;
  const agentPick = () => ['单次', '移动循环', '持续循环'].filter(name => /Agent/.test(hint(name))).join();
  assert(/空格/.test(hint('单次')) && /方向键/.test(hint('移动循环')) && /循环/.test(hint('持续循环')), '播放方式按钮悬停时应说明怎么操作');
  assert(agentPick() === (scenario === 'narrow' ? '移动循环' : ''), '只有 Agent 计划的播放方式注明是它选的');
  assert(!/Agent/.test(play().textContent), '试玩里不能有常驻的说明文字');
  canvas().focus();
  await waitFor(() => canvas().dataset.state === 'idle', '试玩应从待机开始');
  // Checked once the first frame is drawn: the canvas is in the page before its first draw sets the smoothing.
  assert(canvas().getContext('2d').imageSmoothingEnabled === (scenario !== 'wide'), '像素风关闭平滑，其他风格保留平滑');
  if (scenario === 'narrow') {
    // A moving loop: space plays nothing; holding an arrow cycles every frame; releasing stands on the first frame.
    key('keydown', ' ', 'Space');
    key('keyup', ' ', 'Space');
    await delay(300);
    assert(canvas().dataset.state === 'idle' && canvas().dataset.frame === '0', '移动循环时空格不应播放动作');
    const cycled = new Set();
    key('keydown', 'ArrowRight');
    await waitFor(() => { if (canvas().dataset.state === 'move') cycled.add(canvas().dataset.frame); return cycled.size === frameTotal; }, '按住方向键应循环播放每一帧');
    key('keyup', 'ArrowRight');
    await waitFor(() => canvas().dataset.state === 'idle' && canvas().dataset.frame === '0', '松开方向键应停在第一帧');
    named(playbacks(), '单次').click();
    await waitFor(() => pressed(named(playbacks(), '单次')) && !pressed(named(playbacks(), '移动循环')), '应可切换到单次');
    assert(agentPick() === '移动循环', '切换试看后，注明的仍是 Agent 计划的那一个');
  } else {
    key('keydown', 'ArrowRight');
    await waitFor(() => canvas().dataset.state === 'move', '方向键应移动');
    key('keyup', 'ArrowRight');
    await waitFor(() => canvas().dataset.state === 'idle', '松开方向键应回到待机');
  }
  // Without a back facing, ↑ only moves: the character never turns away.
  assert(canvas().dataset.side === 'front', '试玩应从正面开始');
  key('keydown', 'ArrowUp');
  await waitFor(() => canvas().dataset.state === 'move', '向上应移动');
  assert(canvas().dataset.side === 'front', '没有背面时向上不换朝向');
  key('keyup', 'ArrowUp');
  await waitFor(() => canvas().dataset.state === 'idle', '松开方向键应回到待机');
  const seen = new Set();
  key('keydown', ' ', 'Space');
  await waitFor(() => { if (canvas().dataset.state === 'action') seen.add(canvas().dataset.frame); return canvas().dataset.state === 'action'; }, '空格应触发动作');
  key('keyup', ' ', 'Space');
  await waitFor(() => { if (canvas().dataset.state === 'action') seen.add(canvas().dataset.frame); return canvas().dataset.state === 'idle'; }, '动作播完应回到待机');
  assert(seen.size >= 2, '动作应逐帧播放');
  // A standing loop plays without any key, then the user goes back to 单次.
  named(playbacks(), '持续循环').click();
  await waitFor(() => pressed(named(playbacks(), '持续循环')), '应可切换到持续循环');
  const looped = new Set();
  await waitFor(() => { if (canvas().dataset.state === 'idle') looped.add(canvas().dataset.frame); return looped.size === frameTotal; }, '持续循环应不按键也播放每一帧');
  named(playbacks(), '单次').click();
  await waitFor(() => pressed(named(playbacks(), '单次')), '应可切回单次');
  assert(play().querySelector('[aria-label="帧率"]'), '应可调帧率');
  named(play(), '暂停').click();
  await waitFor(() => named(play(), '播放'), '暂停后应可继续播放');
  const frameBefore = Number(canvas().dataset.frame);
  named(play(), '下一帧').click();
  await waitFor(() => Number(canvas().dataset.frame) === (frameBefore + 1) % frameTotal, '下一帧应前进一帧');
  named(play(), '播放').click();
  await waitFor(() => named(play(), '暂停'), '应可恢复播放');
  for (const name of ['锚点', '包围盒']) {
    const before = pressed(named(play(), name));
    named(play(), name).click();
    await waitFor(() => pressed(named(play(), name)) !== before, `${name}应可开关`);
  }
  const backgrounds = play().querySelector('[role="group"][aria-label="背景"]');
  assert(['棋盘格', '浅色', '深色'].every(name => named(backgrounds, name)), '背景应可选棋盘格、浅色、深色');
  named(backgrounds, '深色').click();
  await waitFor(() => pressed(named(backgrounds, '深色')) && !pressed(named(backgrounds, '棋盘格')), '背景应切到深色');

  // When the user exports, Then a transparent sheet and its atlas download under one name, the atlas pointing at the sheet.
  const downloads = [];
  const click = HTMLAnchorElement.prototype.click, revoke = URL.revokeObjectURL;
  HTMLAnchorElement.prototype.click = function () { downloads.push({ name: this.download, href: this.href }); };
  URL.revokeObjectURL = () => {};
  try {
    assert(exporter() && !exporter().disabled, '帧齐后应可导出');
    exporter().click();
    await waitFor(() => downloads.length === 2, '导出应下载两个文件');
  } finally { HTMLAnchorElement.prototype.click = click; URL.revokeObjectURL = revoke; }
  const sheet = downloads.find(item => item.name.endsWith('-sheet.png')), atlasFile = downloads.find(item => item.name.endsWith('-atlas.json'));
  assert(sheet && atlasFile && sheet.name.slice(0, -'-sheet.png'.length) === atlasFile.name.slice(0, -'-atlas.json'.length), '精灵表与 atlas 应同名导出');
  assert((await (await fetch(sheet.href)).blob()).type === 'image/png', '精灵表应为 PNG');
  const atlas = await (await fetch(atlasFile.href)).json();
  assert(Object.keys(atlas.frames).length === frameTotal && Object.values(atlas.animations)[0]?.length === frameTotal, `atlas 应有 ${frameTotal} 帧`);
  assert(Object.keys(atlas.animations).join() === 'action', '没选背面时 atlas 只有一个动画');
  assert(atlas.meta.image === sheet.name, 'atlas 应指向导出的精灵表文件名');

  // Every image request named a frame; the narrow canvas never scrolls sideways.
  assert(of('alchemy:generate').every(message => message.spriteFrame === 'anchor' || message.spriteFrame === 'all' || Number.isInteger(message.spriteFrame)), '精灵任务的每次生图都必须指定帧');
  assert(of('alchemy:generate').every(message => !('spriteFacing' in message)), '没选背面的精灵不带朝向');
  if (scenario === 'narrow') assert(document.documentElement.scrollWidth <= innerWidth, '窄屏不能横向溢出');
  document.documentElement.dataset.spriteRegression = 'passed';
  find('#preview-notice').textContent = `互动精灵回归（${scenario}）：PASS · 设置与示例 / 定稿帧失败重生成与确认 / 单帧重试 / 精灵表重试 / 试玩 / 导出`;
} catch (error) {
  document.documentElement.dataset.spriteRegression = 'failed';
  find('#preview-notice').textContent = `互动精灵回归（${scenario}）：FAIL · ${error.message}`;
  console.error(error);
}
