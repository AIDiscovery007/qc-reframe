// Build + preview, then /workspace.html?state=alignment&mode=recreate&generationMotionRegression=<flow>&generationDelay=2500
// Runs the real React bundle with fake extension messages; no CLI/model calls.
// Scenario: user starts an image (or a reverse) and watches the board while it works
//   Given motion is on and the board shows a version with a finished result
//   When the user starts one image
//   Then the board glides to its new fit instead of jumping, and the new result fades in
//   And the result waits under a soft placeholder animated on the compositor only (transform, opacity), with no canvas
//     and no border, outline or shadow that could read as a hard dark frame
//   And the finished image resolves out of a blur in place, with no empty frame between placeholder and image
// Flows: full (above); failed: a failed image stops the placeholder and shows its note, never a reveal;
//   reduce: with reduced motion the placeholder stays still, the board moves at once and the image shows without a reveal;
//   reverse: a running reverse shows the same compositor-only placeholder in the prompt node.
const flow = new URLSearchParams(location.search).get('generationMotionRegression');
const find = selector => document.querySelector(selector);
const assert = (value, message) => { if (!value) throw new Error(message); };
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const until = async (check, message, timeout = 10000) => {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(typeof message === 'function' ? message() : message);
    await frame();
  }
};
const setValue = (element, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
  element.dispatchEvent(new Event('change', { bubbles: true }));
};
const world = () => find('.editor-world');
const pane = () => find('.generated-pane');
const nodeIds = () => new Set([...document.querySelectorAll('[data-board-node]')].map(node => node.dataset.boardNode));
const glidingNow = () => world().getAnimations().some(animation => animation.transitionProperty === 'transform');
// Every keyframed property of a running placeholder animation is one the compositor animates alone.
const COMPOSITED = new Set(['transform', 'opacity', 'translate', 'scale', 'rotate']);
const offMainThread = element => element.getAnimations({ subtree: true }).flatMap(animation => animation.effect.getKeyframes()
  .flatMap(keyframe => Object.keys(keyframe).filter(key => !['offset', 'computedOffset', 'easing', 'composite'].includes(key))))
  .every(property => COMPOSITED.has(property));
const running = element => element.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running');
// No border, outline or shadow anywhere in the placeholder: nothing can draw a frame around it.
const frameless = element => [element, ...element.querySelectorAll('*')].every(node => {
  const style = getComputedStyle(node), before = getComputedStyle(node, '::before'), after = getComputedStyle(node, '::after');
  return [style, before, after].every(part => ['Top', 'Right', 'Bottom', 'Left'].every(side => parseFloat(part[`border${side}Width`]) === 0)
    && (part.outlineStyle === 'none' || parseFloat(part.outlineWidth) === 0) && part.boxShadow === 'none');
});
const luminance = color => {
  const [r, g, b, a = 1] = color.match(/[\d.]+/g).map(Number);
  return a === 0 ? 1 : (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
};
try {
  await until(() => find('[aria-label="逆向模式"]') && world()?.dataset.shown === 'true', '工作台应就绪');
  setValue(find('[aria-label="逆向模式"]'), 'recreate');
  const generate = () => find('.editor-primary .generate-button');
  await until(() => generate() && !generate().disabled, '生成图片应可用');
  // The scene runs with motion on (catalog: motion 'full'), except the reduce flow, which keeps the runner's reduced motion.
  const motion = flow === 'reduce' ? 'reduce' : 'full';
  assert(find('.workspace-app')?.dataset.motion === motion && matchMedia('(prefers-reduced-motion: reduce)').matches === (motion === 'reduce'), `动效设置应为 ${motion}`);
  // Settled before acting: the board has finished its first fit.
  for (let i = 0; i < 40; i++) await frame();
  const known = nodeIds(), before = world().style.transform;
  let glided = false, entered = false;

  if (flow === 'reverse') {
    find('[data-action="reverse"]').click();
    const placeholder = () => find('.editor-prompt .editor-prompt-empty .editor-shimmer');
    await until(() => placeholder() && running(placeholder()).length > 0, '逆向中提示词节点应显示正在播放的等待效果');
    assert(offMainThread(placeholder()), '逆向等待效果只能动画 transform 与 opacity，不能逐帧重绘');
    assert(!find('.editor-prompt canvas'), '逆向等待效果不应使用 canvas');
    assert(frameless(placeholder()), '逆向等待效果不应有边框、描边或阴影');
    document.documentElement.dataset.generationMotionRegression = 'passed';
    console.info('generation motion regression passed');
  } else {
    generate().click();
    const freshNode = () => [...document.querySelectorAll('[data-board-node^="output:"]')].find(node => !known.has(node.dataset.boardNode) && node.querySelector('.generation-cell'));
    const cell = () => freshNode()?.querySelector('.generation-cell');
    const effect = () => cell()?.parentElement.querySelector('.loading-effect');
    // Watch the board until the new result is running under its placeholder and the view has had time to move.
    const started = performance.now();
    while (performance.now() - started < 900 || !effect()) {
      if (performance.now() - started > 8000) throw new Error('新结果应出现并显示等待效果');
      if (glidingNow()) glided = true;
      for (const node of document.querySelectorAll('[data-board-node^="output:"]'))
        if (!known.has(node.dataset.boardNode) && node.getAnimations().some(animation => ['opacity', 'scale', 'transform', 'translate'].includes(animation.transitionProperty) || animation.animationName)) entered = true;
      await frame();
    }
    const moved = world().style.transform !== before;
    assert(moved, `新结果应让画布重新适配，视图未变：${before}`);
    assert(cell().dataset.status === 'running', '新结果应在生成中');
    assert(!pane().querySelector('canvas'), '结果等待效果不应使用 canvas');
    assert(frameless(effect()), '结果等待效果不应有边框、描边或阴影');
    assert(luminance(getComputedStyle(effect()).backgroundColor) > 0.85, `结果等待底色应为浅色，实际 ${getComputedStyle(effect()).backgroundColor}`);
    assert(offMainThread(effect()), '结果等待效果只能动画 transform 与 opacity，不能逐帧重绘');
    if (flow === 'reduce') {
      assert(!glided, '减少动态效果时画布视图应即时到位，不应过渡');
      assert(running(effect()).length === 0, '减少动态效果时等待效果应静止');
    } else {
      assert(glided, '画布自动适配时应平滑过渡，不能瞬间跳变');
      assert(entered, '新结果节点应淡入出现，不能突然出现');
      assert(running(effect()).length > 0, '结果等待效果应在播放');
    }
    const settled = flow === 'failed' ? 'failed' : 'completed';
    await until(() => cell()?.dataset.status === settled, `结果应变为 ${settled}`);
    let revealed = false, empty = 0;
    const finished = performance.now();
    while (effect() || !cell().querySelector('img')?.complete) {
      if (performance.now() - finished > 3000) throw new Error(flow === 'failed' ? '失败后等待效果应停止' : '图片应在揭示后完整显示');
      const image = effect()?.querySelector('.generation-reveal');
      if (image && running(image).length) revealed = true;
      if (!effect() && !cell().querySelector('img') && flow !== 'failed') empty++;
      if (flow === 'failed' && !effect()) break;
      await frame();
    }
    if (flow === 'failed') {
      assert(!revealed, '失败的结果不应播放揭示');
      assert(!effect() && cell().querySelector('.generation-cell-note'), '失败后应停止等待效果并显示失败说明');
    } else {
      assert(empty === 0, `等待效果与图片之间不应有空白帧，出现 ${empty} 帧`);
      assert(flow === 'reduce' ? !revealed : revealed, flow === 'reduce' ? '减少动态效果时图片应直接显示' : '完成的图片应从模糊中淡入揭示');
      assert(cell().querySelector('img'), '完成后应显示图片');
    }
    document.documentElement.dataset.generationMotionRegression = 'passed';
    console.info('generation motion regression passed');
  }
} catch (error) {
  document.documentElement.dataset.generationMotionRegression = 'failed';
  console.error(error);
}
