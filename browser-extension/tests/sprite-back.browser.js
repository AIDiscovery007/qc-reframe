// Build + preview, then /workspace.html?state=alignment&mode=sprite&spriteBackRegression=wide&reverseDelay=300&generationDelay=600&spritePlayback=move&spriteFailures=back:anchor,back:1
// Synthetic preview of the built React UI; public messages only, never a model call.
// A 互动精灵 with a back facing (docs/plans/sprite-facing.md §3): one reverse, a 定稿帧 and N frames per facing, one sheet.
// Cases: wide (等距, 逆向并生图, 1440px), narrow (俯视, 仅逆向 then 生成定稿帧, 360px).
// spriteFailures=back:anchor,back:1: the first 背面定稿帧 and the first try of back frame index 1 fail; `back:` names the back facing.
// The preview follows the service's rules for the back: the 背面定稿帧 waits for the confirmed front one, back frames for the
// confirmed 背面定稿帧, and the sheet for both facings; its atlas has `action` and `action-back`, back frames keyed `back/<name>`.
// The preview's back figure carries a red pack (#c0392b) that its front figure never shows, so the canvas tells which is drawn.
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
const scenario = new URLSearchParams(location.search).get('spriteBackRegression');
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
const reverse = () => [...document.querySelectorAll('.canvas-generate')].find(button => !/逆向并生图|取消流程/.test(button.textContent));
const settings = () => node('sprite-settings');
const views = () => settings()?.querySelector('[role="group"][aria-label="视角"]');
const view = label => views() && [...views().querySelectorAll('button')].find(button => button.textContent.trim() === label);
const backToggle = () => named(settings(), '背面');
const field = label => settings()?.querySelector(`[aria-label="${label}"]`);
const summary = () => find('[data-board-slot="summary"]')?.textContent || '';
const anchors = () => node('sprite-anchor');
// Each facing has its own 定稿帧 cell and its own strip, marked with the facing it shows.
const cell = facing => anchors()?.querySelector(`[data-sprite-facing="${facing}"]`);
const bar = facing => anchors()?.querySelector(`[role="toolbar"][aria-label="${facing === 'back' ? '背面定稿帧操作' : '定稿帧操作'}"]`);
const frames = () => node('sprite-frames');
const strip = facing => frames()?.querySelector(`[data-sprite-facing="${facing}"]`);
const tile = (facing, index) => strip(facing)?.querySelector(`[data-sprite-frame="${index}"]`);
const tiles = facing => [...strip(facing)?.querySelectorAll('[data-sprite-frame]') || []];
const shown = element => element?.querySelector('img:not(.sprite-onion)');
const play = () => node('sprite-play');
const canvas = () => play()?.querySelector('canvas[aria-label="试玩画布"]');
const exporter = () => named(play()?.querySelector('[role="toolbar"][aria-label="试玩操作"]'), '导出精灵');
const key = (type, key, code = key) => canvas().dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true }));
const spriteJob = async () => (await jobs()).find(job => job.mode === 'sprite' && job.result?.sprite);
const isBack = item => item.spriteFacing === 'back';
const generates = () => of('alchemy:generate');
// What a generation message asks for: its frame, and "back" when it names that facing.
const asked = message => [message.spriteFrame, ...('spriteFacing' in message ? [message.spriteFacing] : [])].join(':');
const PACK = [192, 57, 43];
/** Whether the playground canvas shows the back figure's red pack. */
const showsPack = () => {
  const { data } = canvas().getContext('2d').getImageData(0, 0, canvas().width, canvas().height);
  for (let index = 0; index < data.length; index += 4)
    if (data[index + 3] > 200 && PACK.every((value, channel) => Math.abs(data[index + channel] - value) < 24)) return true;
  return false;
};
const total = 4;
const indexes = [...Array(total).keys()];
try {
  assert(['wide', 'narrow'].includes(scenario), '必须指定有效回归场景');
  await waitFor(() => mode() && !mode().disabled, '工作台应就绪');
  if (mode().value !== 'sprite') setValue(mode(), 'sprite');
  await waitFor(() => mode().value === 'sprite' && settings(), '应显示精灵设置节点');

  // Given 精灵设置, When the view is 等距 or 俯视, Then a 背面 switch is offered beside the views; 横版 offers none.
  const chosen = scenario === 'wide' ? { view: 'isometric', label: '等距' } : { view: 'top-down', label: '俯视' };
  view('横版').click();
  await waitFor(() => pressed(view('横版')) && !backToggle(), '横版不提供背面开关');
  view(chosen.label).click();
  await waitFor(() => pressed(view(chosen.label)) && backToggle(), `${chosen.label}应提供背面开关`);
  assert(views().contains(backToggle()) || views().parentElement.contains(backToggle()), '背面开关应在视角一行');
  assert(backToggle().getAttribute('aria-pressed') === 'false', '背面默认不选');
  // What it costs is said on hover only; nothing is written on the page.
  const hint = backToggle().title;
  assert(hint && /张|倍/.test(hint), '背面开关悬停时应说明张数约翻倍');
  assert(!settings().textContent.includes(hint), '背面的说明不能常驻在页面上');
  assert(!/背面/.test(summary()), '没选背面时摘要不提背面');

  // When the user turns it on, Then the draft is saved with it and the summary says so.
  backToggle().click();
  await waitFor(() => pressed(backToggle()), '点击应选中背面');
  await waitFor(() => of('alchemy:update-project-input').some(message => message.mode === 'sprite' && message.sprite?.view === chosen.view && message.sprite.back === true), '背面应保存到项目草稿');
  await waitFor(() => /含背面/.test(summary()), '摘要应注明含背面');

  // When they switch to 横版, Then the back is cleared, not kept for later: coming back, it is off again.
  view('横版').click();
  await waitFor(() => pressed(view('横版')) && !backToggle(), '切到横版应收起背面开关');
  await waitFor(() => { const last = of('alchemy:update-project-input').at(-1); return last?.sprite?.view === 'platformer' && !('back' in last.sprite); }, '切到横版应清掉草稿里的背面');
  await waitFor(() => !/背面/.test(summary()), '横版的摘要不提背面');
  view(chosen.label).click();
  await waitFor(() => pressed(view(chosen.label)) && backToggle(), '切回应再次提供背面开关');
  assert(!pressed(backToggle()), '切回后背面不应自动选中');
  backToggle().click();
  await waitFor(() => pressed(backToggle()), '应可再次选中背面');
  named(settings(), '跑步').click();
  await waitFor(() => field('动作').value === '跑步', '应填入动作');
  setValue(field('帧数'), String(total));
  // The draft is the form as typed: the four fields the form always has (an empty 风格 stays empty) and the back facing, nothing else.
  const expected = { view: chosen.view, action: '跑步', frameCount: total, back: true };
  const exact = sprite => sprite && Object.entries(expected).every(([key, value]) => sprite[key] === value) && (sprite.style || '') === ''
    && Object.keys(sprite).every(key => key === 'style' || key in expected);
  await waitFor(() => exact(of('alchemy:update-project-input').at(-1)?.sprite), '精灵设置应连同背面保存为项目草稿');
  await waitFor(() => new RegExp(`${total} 帧.*含背面`).test(summary()), '摘要应为帧数加含背面');

  // When the user starts, Then the start carries the back with the settings, and only the front 定稿帧 is asked for.
  const before = (await jobs()).map(job => job.id);
  if (scenario === 'wide') {
    await waitFor(() => chain() && !chain().disabled, '逆向并生图应可用');
    chain().click();
  } else {
    await waitFor(() => reverse() && !reverse().disabled && reverse().textContent.includes('仅逆向'), '仅逆向应可用');
    reverse().click();
  }
  await waitFor(() => of('alchemy:start').length === 1, '应提交一次精灵逆向');
  assert(of('alchemy:start')[0].mode === 'sprite' && exact(of('alchemy:start')[0].sprite), '逆向请求应携带含背面的精灵设置');
  await waitFor(async () => (await spriteJob())?.status === 'completed' && !before.includes((await spriteJob()).id), '精灵规划应完成');
  const job = await spriteJob();
  assert(job.sprite.back === true, '背面应随设置冻结到任务');

  // Then the 定稿帧 node shows two cells; the back one waits for the front to be confirmed and offers nothing yet.
  await waitFor(() => cell('front') && cell('back'), '含背面时定稿帧应并排两格');
  assert(cell('back').querySelector('[role="status"]') && !shown(cell('back')), '正面确认前背面定稿帧应显示等待');
  assert(!bar('back') || [...bar('back').querySelectorAll('button')].every(button => button.disabled), '正面确认前不能操作背面定稿帧');
  assert(!named(cell('back'), '生成定稿帧'), '正面确认前不能生成背面定稿帧');
  if (scenario === 'narrow') {
    await waitFor(() => named(cell('front'), '生成定稿帧') && !named(cell('front'), '生成定稿帧').disabled, '仅逆向后应能生成定稿帧');
    named(cell('front'), '生成定稿帧').click();
  }
  await waitFor(() => shown(cell('front')) && named(bar('front'), '确认并出帧') && !named(bar('front'), '确认并出帧').disabled, '正面定稿帧完成后应可确认');
  assert((scenario === 'wide' ? generates().length === 0 : generates().map(asked).join() === 'anchor'), '确认前只出正面定稿帧');
  const early = (await spriteJob()).generations;
  assert(early.length === 1 && early[0].spriteFrame === 'anchor' && !('spriteFacing' in early[0]), '逆向后的自动生图只出正面定稿帧，记录不带朝向');
  assert(cell('back').querySelector('[role="status"]') && !shown(cell('back')), '正面完成但未确认时背面仍等待');
  assert(!frames().querySelector('[data-sprite-frame]'), '确认定稿帧之前不出帧');
  const frontAnchor = early[0].id;

  // When the user confirms the front twice in a row, Then one confirmation goes out, and after it the front frames and the 背面定稿帧.
  const generatesBeforeConfirm = generates().length;
  const confirmFront = named(bar('front'), '确认并出帧');
  confirmFront.click(); confirmFront.click();
  await waitFor(() => generates().length >= generatesBeforeConfirm + 2, '确认正面后应请求正面各帧与背面定稿帧');
  await delay(300);
  assert(of('alchemy:sprite-anchor').length === 1 && of('alchemy:sprite-anchor')[0].id === job.id && of('alchemy:sprite-anchor')[0].generationId === frontAnchor, '连点确认只提交一次，确认的是正面定稿帧');
  assert(generates().slice(generatesBeforeConfirm).map(asked).join() === 'all,anchor:back', '确认正面后只请求正面全部帧与背面定稿帧');
  assert(generates().slice(generatesBeforeConfirm).every(message => message.id === job.id), '请求应指向当前任务');

  // Given the first 背面定稿帧 fails, Then its own cell says so and cannot be confirmed; the front's frames go on regardless.
  await waitFor(() => tiles('front').length === total && tiles('front').every(item => item.dataset.status === 'completed'), `正面帧条应有 ${total} 帧并全部完成`);
  assert(indexes.every(index => shown(tile('front', index))), '完成的正面帧应显示图片');
  await waitFor(() => cell('back').querySelector('[role="alert"]'), '背面定稿帧失败应在背面格提示');
  assert(!cell('front').querySelector('[role="alert"]'), '背面的失败不应显示在正面格');
  assert(named(bar('back'), '确认并出帧')?.disabled, '失败的背面定稿帧不能确认');
  assert(strip('back') && tiles('back').length === 0 && strip('back').querySelector('[role="status"]'), '背面定稿帧确认前背面帧条应显示等待');
  await waitFor(() => new RegExp(`${total}/${total * 2}`).test(frames().textContent), '帧的徽标应是两个朝向之和');
  // The front alone is complete, but the sprite is not: no sheet is read and nothing can be exported.
  await delay(300);
  assert(of('alchemy:sprite-sheet').length === 0 && !canvas(), '背面未齐时不读取精灵表');
  assert(!exporter() || exporter().disabled, '背面未齐时不能导出');
  const generatesBeforeRedo = generates().length;
  named(bar('back'), '重生成').click();
  await waitFor(() => generates().length === generatesBeforeRedo + 1, '重生成应提交新的背面定稿帧');
  assert(asked(generates().at(-1)) === 'anchor:back' && generates().at(-1).id === job.id, '重生成只请求背面定稿帧');
  await waitFor(() => shown(cell('back')) && !cell('back').querySelector('[role="alert"]') && named(bar('back'), '确认并出帧') && !named(bar('back'), '确认并出帧').disabled, '新的背面定稿帧完成后应可确认');
  assert(shown(cell('front')) && shown(cell('front')).src !== shown(cell('back')).src, '两格各显示自己朝向的定稿帧');
  assert(tiles('back').length === 0, '确认背面定稿帧之前不出背面帧');

  // When the user confirms the back twice in a row, Then one confirmation of that image goes out, and every back frame is asked for once.
  const backAnchor = (await spriteJob()).generations.filter(item => item.spriteFrame === 'anchor' && isBack(item) && item.status === 'completed').at(-1)?.id;
  assert(backAnchor && backAnchor !== frontAnchor, '应有完成的背面定稿帧');
  const generatesBeforeBack = generates().length;
  const confirmBack = named(bar('back'), '确认并出帧');
  confirmBack.click(); confirmBack.click();
  await waitFor(() => generates().length > generatesBeforeBack, '确认背面后应请求背面全部帧');
  await delay(300);
  assert(of('alchemy:sprite-anchor').length === 2 && of('alchemy:sprite-anchor')[1].id === job.id && of('alchemy:sprite-anchor')[1].generationId === backAnchor, '连点确认只提交一次，确认的是背面定稿帧');
  assert(generates().slice(generatesBeforeBack).map(asked).join() === 'all:back', '确认背面后只请求背面全部帧');
  const stored = await spriteJob();
  assert(stored.spriteAnchor === frontAnchor && stored.spriteBackAnchor === backAnchor, '两张定稿帧各自确认');
  await waitFor(() => [bar('front'), bar('back')].every(item => !item || [...item.querySelectorAll('button')].every(button => button.disabled)), '确认后两张定稿帧都不能再改');

  // Given back frame index 1 fails, Then only that back tile offers a retry, the retry names the back, and the sheet waits.
  await waitFor(() => tiles('back').length === total && tile('back', 1).dataset.status === 'failed'
    && indexes.filter(index => index !== 1).every(index => tile('back', index).dataset.status === 'completed'), '背面其余帧完成、第 2 帧失败');
  assert(new RegExp(`${total * 2 - 1}/${total * 2}`).test(frames().textContent), '徽标应计入背面已完成的帧');
  assert(named(tile('back', 1), '重试背面第 2 帧') && !named(tile('front', 1), '重试第 2 帧') && !named(tile('back', 0), '重试背面第 1 帧'), '只有失败的那一帧提供重试');
  assert(of('alchemy:sprite-sheet').length === 0, '缺帧时不读取精灵表');
  const generatesBeforeRetry = generates().length;
  named(tile('back', 1), '重试背面第 2 帧').click();
  await waitFor(() => generates().length === generatesBeforeRetry + 1, '应重试背面第 2 帧');
  assert(asked(generates().at(-1)) === '1:back' && generates().at(-1).id === job.id, '单帧重试只请求背面的该帧');
  await waitFor(() => tile('back', 1).dataset.status === 'completed' && shown(tile('back', 1)), '背面第 2 帧重试应完成');
  await waitFor(() => new RegExp(`${total * 2}/${total * 2}`).test(frames().textContent), '全部完成后徽标应为两个朝向之和');

  // 洋葱皮 is one switch; each strip lays its own previous frame under a frame, never the other facing's.
  const onions = [...frames().querySelectorAll('button')].filter(button => button.textContent.trim() === '洋葱皮');
  assert(onions.length === 1 && !pressed(onions[0]), '帧节点应只有一个洋葱皮开关');
  onions[0].click();
  await waitFor(() => ['front', 'back'].every(facing => tile(facing, 1).querySelector('img.sprite-onion') && shown(tile(facing, 0))), '洋葱皮应在两条帧条各自生效');
  for (const facing of ['front', 'back'])
    assert(tile(facing, 1).querySelector('img.sprite-onion').src === shown(tile(facing, 0)).src, `${facing} 的洋葱皮应是同一朝向的上一帧`);
  assert(shown(tile('front', 0)).src !== shown(tile('back', 0)).src, '两条帧条各显示自己朝向的帧');
  named(frames(), '洋葱皮').click();
  await waitFor(() => !frames().querySelector('img.sprite-onion'), '洋葱皮应可关闭');

  // Given both facings are complete, Then the sheet is read once and the playground starts on the front, as the Agent planned.
  await waitFor(() => of('alchemy:sprite-sheet').length === 1 && canvas(), '两个朝向齐全后应读取一次精灵表并显示试玩画布');
  const playbacks = () => play().querySelector('[role="group"][aria-label="播放方式"]');
  assert(pressed(named(playbacks(), '移动循环')), '播放方式应按计划默认为移动循环');
  assert(!named(play(), '背面') && !named(play(), '正面'), '试玩不新增朝向控件');
  canvas().focus();
  await waitFor(() => canvas().dataset.state === 'idle' && canvas().dataset.side === 'front', '试玩应从正面待机开始');
  assert(!showsPack(), '正面不应画出背面的帧');

  // When the user holds ↑, Then the character turns its back and the back frames cycle; releasing keeps it turned away.
  const cycled = new Set();
  key('keydown', 'ArrowUp');
  await waitFor(() => { if (canvas().dataset.state === 'move' && canvas().dataset.side === 'back') cycled.add(canvas().dataset.frame); return cycled.size === total; }, '按住向上应转为背面并循环播放每一帧');
  assert(showsPack(), '背面朝向应画背面的帧');
  key('keyup', 'ArrowUp');
  await waitFor(() => canvas().dataset.state === 'idle' && canvas().dataset.frame === '0', '松开方向键应停在第一帧');
  assert(canvas().dataset.side === 'back' && showsPack(), '松开后保持背面');
  // Sideways movement mirrors but does not turn; ↓ turns back to the front.
  key('keydown', 'ArrowRight');
  await waitFor(() => canvas().dataset.state === 'move', '左右方向键应移动');
  assert(canvas().dataset.side === 'back', '左右移动不换朝向');
  key('keyup', 'ArrowRight');
  await waitFor(() => canvas().dataset.state === 'idle', '松开应回到待机');
  key('keydown', 'ArrowDown');
  await waitFor(() => canvas().dataset.state === 'move' && canvas().dataset.side === 'front' && !showsPack(), '按住向下应转回正面并画正面的帧');
  key('keyup', 'ArrowDown');
  await waitFor(() => canvas().dataset.state === 'idle', '松开应回到待机');

  // When the user exports, Then the atlas carries both animations over one sheet.
  const downloads = [];
  const click = HTMLAnchorElement.prototype.click, revoke = URL.revokeObjectURL;
  HTMLAnchorElement.prototype.click = function () { downloads.push({ name: this.download, href: this.href }); };
  URL.revokeObjectURL = () => {};
  try {
    assert(exporter() && !exporter().disabled, '两个朝向齐全后应可导出');
    exporter().click();
    await waitFor(() => downloads.length === 2, '导出应下载两个文件');
  } finally { HTMLAnchorElement.prototype.click = click; URL.revokeObjectURL = revoke; }
  const sheet = downloads.find(item => item.name.endsWith('-sheet.png')), atlasFile = downloads.find(item => item.name.endsWith('-atlas.json'));
  assert(sheet && atlasFile, '应导出精灵表与 atlas');
  const atlas = await (await fetch(atlasFile.href)).json();
  assert(Object.keys(atlas.animations).sort().join() === 'action,action-back', 'atlas 应有正面与背面两个动画');
  assert(atlas.animations.action.length === total && atlas.animations['action-back'].length === total && Object.keys(atlas.frames).length === total * 2, `atlas 应有 ${total * 2} 帧`);
  assert(atlas.animations['action-back'].every(name => name.startsWith('back/')) && atlas.animations.action.every(name => !name.startsWith('back/')), '背面帧的键应以 back/ 开头');
  assert(atlas.meta.image === sheet.name, 'atlas 应指向导出的精灵表文件名');

  // Every image request named its frame; the front is the absent facing; the narrow canvas never scrolls sideways.
  assert(generates().every(message => !('spriteFacing' in message) || message.spriteFacing === 'back'), '正面请求不带朝向，背面请求带 back');
  assert(generates().filter(isBack).map(asked).join() === 'anchor:back,anchor:back,all:back,1:back', '背面一共请求：定稿帧两次、全部帧一次、重试一帧');
  if (scenario === 'narrow') assert(document.documentElement.scrollWidth <= innerWidth, '窄屏不能横向溢出');
  document.documentElement.dataset.spriteBackRegression = 'passed';
  find('#preview-notice').textContent = `互动精灵背面回归（${scenario}）：PASS · 背面开关 / 两格定稿帧 / 两条帧 / 背面失败重试 / 四向试玩 / 两个动画导出`;
} catch (error) {
  document.documentElement.dataset.spriteBackRegression = 'failed';
  find('#preview-notice').textContent = `互动精灵背面回归（${scenario}）：FAIL · ${error.message}`;
  console.error(error);
}
