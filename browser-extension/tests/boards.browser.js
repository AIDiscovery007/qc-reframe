// Build + preview, then /workspace.html?state=works&boards=run&boardsRegression=wide|narrow|conflict&boardRunDelay=300
// or /workspace.html?state=works&boards=many&boardsRegression=subjects-wide|subjects-narrow&boardRunDelay=300&boardSubjectRace=1 (one reference over many subjects)
// Runs the real React bundle with fake extension messages (agent-tool/board-preview.mjs); no CLI/model calls.
const flow = new URLSearchParams(location.search).get('boardsRegression');
const find = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const assert = (value, message) => { if (!value) throw new Error(message); };
const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const waitFor = async (predicate, message, timeout = 10000) => {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message);
    await tick();
  }
};
const setValue = (element, value) => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
  element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};
const button = (name, root = document) => [...root.querySelectorAll('button')].find(item => (item.getAttribute('aria-label') || item.textContent.trim()) === name);
const phases = () => all('.board-result-meta small:first-of-type').map(item => item.textContent);
const runOptions = () => all('select[aria-label="选择运行"] option');
const noOverflow = () => document.documentElement.scrollWidth <= innerWidth && (find('.boards-content')?.scrollWidth ?? 0) <= (find('.boards-content')?.clientWidth ?? 0) + 1;
const openBoard = async name => {
  button('灵感板').click();
  await waitFor(() => all('.board-card').length === 2, '灵感板列表应显示两个灵感板');
  all('.board-card').find(card => card.textContent.includes(name)).click();
  await waitFor(() => find('.board-settings') && find('.board-members'), '应打开灵感板详情');
};
try {
  await waitFor(() => button('灵感板'), '侧栏应有灵感板入口');
  if (flow?.startsWith('subjects-')) {
    const subjects = () => all('.board-subject-list .board-member');
    const count = () => find('.board-subject-list h2 small')?.textContent;
    const pngFile = async (name, color) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 40, height: 30 });
      const context = canvas.getContext('2d'); context.fillStyle = color; context.fillRect(0, 0, 40, 30);
      return new File([await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))], name, { type: 'image/png' });
    };
    const uploadSubject = async file => {
      const transfer = new DataTransfer(); transfer.items.add(file);
      const input = find('input[aria-label="上传主体到灵感板"]');
      input.files = transfer.files; input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    await openBoard('夏日海报');
    // Given a board that runs one reference over five subjects with a run in progress,
    // Then the run shows its reference once and one row per subject, each in its phase with its subject.
    await waitFor(() => find('.board-subject-list') && subjects().length === 5, '应显示五个主体');
    assert(find('select[aria-label="运行方式"]').value === 'subjects', '运行方式应为一张参考 · 多个主体');
    assert(all('select[aria-label="创作路径"] option').map(option => option.value).join() === 'reenact,style', '多个主体只应提供主体重演和提取风格');
    assert(all('.board-member[data-chosen]').length === 1 && button('已选参考'), '应有一张参考图被选中');
    await waitFor(() => phases().length === 5, '运行记录应逐个主体显示');
    assert(['已完成', '逆向中', '排队中', '生图中', '失败'].every((phase, index) => phases()[index] === phase), `各主体阶段不对：${phases()}`);
    assert(find('.board-run-reference')?.textContent.includes('5 个主体'), '运行应在顶部显示一次参考图');
    assert(all('.board-result-meta strong').map(item => item.textContent).join() === '主体 1,主体 2,主体 3,主体 4,主体 5', '每行应是一个主体');
    assert(all('.board-result img.board-result-reference, .board-result .board-result-reference').length === 5, '每行应带上它的主体');
    if (flow === 'subjects-narrow') assert(noOverflow(), '窄屏多主体灵感板不应横向溢出');
    // Every new control is a native select or button, so the keyboard reaches and operates it.
    assert(find('select[aria-label="运行方式"]').tagName === 'SELECT' && button('从项目选')?.tabIndex === 0 && button('已选参考')?.tabIndex === 0 && button('后移：主体 1')?.tabIndex === 0, '运行方式、从项目选、参考图与主体排序都应可用键盘操作');
    // When a subject moves later and another is removed, Then the order and count follow.
    find('.board-subject-list').scrollIntoView();
    await waitFor(() => subjects().slice(0, 2).every(item => item.querySelector('img')?.src), '主体图应加载');
    const firstSrc = subjects()[0].querySelector('img').src;
    button('后移：主体 1').click();
    await waitFor(() => subjects()[1].querySelector('img')?.src === firstSrc, '后移后原主体 1 应排在第二');
    button('移除：主体 5').click();
    await waitFor(() => count() === '4 / 100', '移除后应剩 4 个主体');
    // When an image is uploaded, Then it joins the list; When the same image is uploaded again, Then it is refused as a duplicate.
    const file = await pngFile('subject.png', '#c33');
    await uploadSubject(file);
    await waitFor(() => count() === '5 / 100', '上传后应加入主体');
    await uploadSubject(file);
    await waitFor(() => all('[role="alert"]').some(item => item.textContent.includes('这张主体已在列表中')), '重复的主体应被拒绝并说明原因');
    assert(count() === '5 / 100', '重复的主体不应加入');
    button('知道了')?.click();
    // When subjects are picked from two projects, Then they join in the order picked.
    const picker = () => find('dialog.board-project-picker[open]');
    const cards = () => all('dialog.board-project-picker .board-picker-card');
    button('从项目选').click();
    await waitFor(() => picker() && cards().length >= 2, '应打开项目选择并列出项目');
    cards()[0].click();
    await waitFor(() => button('返回项目列表', picker()) && cards().some(card => card.textContent.includes('参考图')), '打开项目后应列出可用作主体的图片');
    cards().find(card => !card.disabled).click();
    await waitFor(() => button('加入 1 个主体', picker()), '选中后应能加入 1 个主体');
    button('返回项目列表', picker()).click();
    await waitFor(() => cards().some(card => card.textContent.includes('已选 1 张')), '项目列表应标出已选张数');
    cards()[1].click();
    await waitFor(() => button('返回项目列表', picker()) && cards().some(card => !card.disabled && card.getAttribute('aria-pressed') === 'false'), '应打开第二个项目');
    cards().find(card => !card.disabled && card.getAttribute('aria-pressed') === 'false').click();
    await waitFor(() => button('加入 2 个主体', picker()), '跨项目应能多选');
    // When another window adds the first pick meanwhile, Then it drops out of the selection and only the new pick is added.
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => count() === '6 / 100' && button('加入 1 个主体', picker()), '别处已加入的图片应移出选择');
    button('加入 1 个主体', picker()).click();
    await waitFor(() => !picker() && count() === '7 / 100', '加入后窗口关闭，只加入仍未在列表中的主体');
    // When the chosen reference is cleared, Then the board says to choose one; When another is chosen, Then it can run.
    button('已选参考').click();
    await waitFor(() => find('.board-run-bar .hint')?.textContent === '先选一张参考图' && find('.board-run').disabled, '没有参考图时应说明原因且不能运行');
    all('.board-member-actions button').filter(item => item.textContent === '设为参考图')[1].click();
    await waitFor(() => all('.board-member[data-chosen]').length === 1 && find('.board-run-bar .hint')?.textContent.startsWith('1 张参考图 × 7 个主体'), '选中参考图后应能运行');
    setValue(find('select[aria-label="每个主体生成数量"]'), '1');
    await waitFor(() => find('.board-run-bar .hint')?.textContent.includes('各生成 1 张'), '数量应保存为每个主体 1 张');
    // When the board runs and the confirmation is clicked twice, Then one run of seven subjects starts.
    button('运行灵感板').click();
    await waitFor(() => find('dialog.board-preview[open]')?.textContent.includes('将用 1 张参考图逆向 7 个主体，生成 7 张图片'), '预检应说明主体与生图数量');
    assert(find('dialog.board-preview').textContent.includes('最多同时逆向 4 个'), '预检应说明同时逆向的上限');
    const start = button('开始运行 7 个主体', find('dialog.board-preview'));
    start.click(); start.click();
    await waitFor(() => !find('dialog.board-preview[open]') && runOptions().length === 2, '确认后应只新增一次运行');
    await waitFor(() => find('.board-run-summary strong')?.textContent === '已完成', '新运行应逐个完成', 30000);
    assert(all('.board-result-image').length === 7, `每个主体应显示一张结果，实际 ${all('.board-result-image').length}`);
    // When a result is opened, Then subject, reference and result show together, and Escape returns.
    find('.board-result-image').click();
    await waitFor(() => find('dialog.board-compare[open] .board-compare-pair[data-count="3"]'), '应打开主体、参考与结果对比');
    assert(all('dialog.board-compare figcaption').map(item => item.textContent).join() === '主体,参考,结果', '对比应依次是主体、参考、结果');
    await waitFor(() => all('dialog.board-compare figure img').length === 3, '对比应显示三张图');
    if (flow === 'subjects-narrow') {
      assert(find('dialog.board-compare').getBoundingClientRect().width <= innerWidth, '对比窗口应在窄屏内');
      const [one, two] = all('dialog.board-compare figure').map(item => item.getBoundingClientRect());
      assert(two.top >= one.bottom - 1, '窄屏对比应上下排列');
    }
    find('dialog.board-compare').dispatchEvent(new Event('cancel', { cancelable: true }));
    await waitFor(() => !find('dialog.board-compare'), 'Escape 应关闭对比');
    // When the earlier run's rest is cancelled and its failures retried, Then a new run holds only the failed subject.
    setValue(find('select[aria-label="选择运行"]'), runOptions().at(-1).value);
    await waitFor(() => button('取消剩余'), '应切回进行中的运行');
    button('取消剩余').click();
    await waitFor(() => button('重试失败项'), '取消后应能重试失败项');
    button('重试失败项').click();
    await waitFor(() => runOptions().length === 3 && phases().length === 1 && find('.board-result-meta strong')?.textContent === '主体 5', '重试应只运行失败的主体');
    assert(find('.board-run-reference'), '重试的运行也应显示参考图');
    // When the run direction switches back, Then the subject list hides and 完整复刻 is offered again.
    setValue(find('select[aria-label="运行方式"]'), 'references');
    await waitFor(() => !find('.board-subject-list') && all('select[aria-label="创作路径"] option').some(option => option.value === 'recreate'), '切回后应隐藏主体列表并提供完整复刻');
    if (flow === 'subjects-narrow') assert(noOverflow(), '窄屏切换后不应横向溢出');
  } else if (flow === 'conflict') {
    // Given a board another window renames, When the user renames it here, Then the edit is refused and the saved name shows.
    await openBoard('夏日海报');
    button('重命名').click();
    await waitFor(() => find('.board-rename'), '应出现名称输入');
    setValue(find('.board-rename'), '冬日海报');
    find('.board-rename').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitFor(() => find('.board-detail > .error')?.textContent.includes('其他窗口'), '被拒绝的修改应说明已在其他窗口更新');
    await waitFor(() => find('.board-title h1')?.textContent === '夏日海报 · 别处已改', '应显示已保存的名称，而不是覆盖');
    // When the user renames again on the reloaded board, Then it saves.
    button('重命名').click();
    await waitFor(() => find('.board-rename'), '应再次出现名称输入');
    setValue(find('.board-rename'), '冬日海报');
    find('.board-rename').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitFor(() => find('.board-title h1')?.textContent === '冬日海报', '重新打开后的修改应保存');
  } else {
    await openBoard('夏日海报');
    // Given a run in progress, Then each reference shows its phase and the run offers 取消剩余.
    await waitFor(() => phases().length === 6, '运行记录应逐张显示参考图');
    assert(['已完成', '逆向中', '排队中', '生图中', '失败', '排队中'].every((phase, index) => phases()[index] === phase), `各参考图阶段不对：${phases()}`);
    assert(find('.board-result[data-status="failed"] .task-error'), '失败项应显示原因');
    assert(button('取消剩余'), '进行中的运行应能取消剩余');
    if (flow === 'narrow') {
      assert(noOverflow(), '窄屏灵感板详情不应横向溢出');
      assert(find('.board-run').getBoundingClientRect().right <= innerWidth, '运行按钮应在窗口内');
    }
    // When the user asks for 1 image per reference, Then it saves and the summary says so.
    setValue(find('select[aria-label="每张参考图生成数量"]'), '1');
    await waitFor(() => find('.board-run-bar .hint')?.textContent.includes('各生成 1 张'), '数量应保存为每张 1 张');
    if (flow === 'wide') {
      // When an edited instruction is left unsaved and the generation method changes, Then the edit stays and is saved.
      setValue(find('textarea[aria-label="任务指令"]'), '只换主体，保留模板的一切');
      setValue(find('select[aria-label="生成方式"]'), 'figure');
      const saving = () => all('.board-settings [role="status"]').some(item => item.textContent.includes('正在保存'));
      await waitFor(() => find('select[aria-label="生成方式"]').value === 'figure' && !saving() && !button('撤销修改'), '生成方式与编辑过的指令应一起保存');
      assert(find('textarea[aria-label="任务指令"]').value === '只换主体，保留模板的一切', `改生成方式不应丢掉编辑过的指令，实际：${find('textarea[aria-label="任务指令"]').value}`);
    }
    // When the user runs the board and confirms twice quickly, Then one run starts.
    button('运行灵感板').click();
    await waitFor(() => find('dialog.board-preview[open]')?.textContent.includes('将逆向 6 张参考图，生成 6 张图片'), '预检应说明逆向与生图数量');
    const start = button('开始运行 6 张', find('dialog.board-preview'));
    start.click(); start.click();
    await waitFor(() => !find('dialog.board-preview[open]') && runOptions().length === 2, '确认后应只新增一次运行');
    await waitFor(() => find('.board-run-summary strong')?.textContent === '已完成', '新运行应逐张完成', 20000);
    assert(all('.board-result-image').length === 6, `每张参考图应显示一张结果，实际 ${all('.board-result-image').length}`);
    // When a result is opened, Then reference and result show side by side, and Escape returns.
    find('.board-result-image').click();
    await waitFor(() => find('dialog.board-compare[open]') && find('.board-compare figcaption')?.textContent === '参考', '应打开参考与结果对比');
    await waitFor(() => all('dialog.board-compare figure img').length === 2, '对比应显示这次运行的参考图与结果');
    if (flow === 'narrow') assert(find('dialog.board-compare').getBoundingClientRect().width <= innerWidth, '对比窗口应在窄屏内');
    assert(button('在工作台打开', find('dialog.board-compare')), '对比窗口应能在工作台打开');
    find('dialog.board-compare').dispatchEvent(new Event('cancel', { cancelable: true }));
    await waitFor(() => !find('dialog.board-compare'), 'Escape 应关闭对比');
    // When the earlier run's rest is cancelled and its failed reference retried, Then a new run holds only that reference.
    setValue(find('select[aria-label="选择运行"]'), runOptions().at(-1).value);
    await waitFor(() => button('取消剩余'), '应切回进行中的运行');
    button('取消剩余').click();
    await waitFor(() => button('重试失败项'), '取消后应能重试失败项');
    assert(find('.board-run-summary strong').textContent === '部分失败', '有完成也有失败的运行应标为部分失败');
    button('重试失败项').click();
    await waitFor(() => runOptions().length === 3 && phases().length === 1, '重试应只运行失败的参考图');
    // When a reference moves later and another leaves, Then the order and count follow.
    const first = find('.board-member-title').textContent;
    button(`后移：${first.replace(/^\d+/, '')}`).click();
    await waitFor(() => all('.board-member-title')[1]?.textContent.endsWith(first.replace(/^\d+/, '')), '后移后应排在第二');
    button(`移出灵感板：${first.replace(/^\d+/, '')}`).click();
    await waitFor(() => find('.board-references h2 small')?.textContent === '5 / 100', '移出后应剩 5 张');
    // When an image is uploaded, Then it joins the board as a reference.
    const canvas = Object.assign(document.createElement('canvas'), { width: 40, height: 30 });
    canvas.getContext('2d').fillRect(0, 0, 40, 30);
    const file = new File([await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))], 'upload.png', { type: 'image/png' });
    const transfer = new DataTransfer(); transfer.items.add(file);
    const input = find('input[aria-label="上传参考图到灵感板"]');
    input.files = transfer.files; input.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFor(() => find('.board-references h2 small')?.textContent === '6 / 100', '上传后应加入灵感板');
    // When a subject between the old 2 MB limit and 5 MB is uploaded, Then it is saved as it is, under the one 5 MB image limit.
    const noise = new OffscreenCanvas(1100, 1100), pixels = noise.getContext('2d').createImageData(1100, 1100);
    for (let i = 0; i < pixels.data.length; i++) pixels.data[i] = i % 4 === 3 ? 255 : Math.random() * 256;
    noise.getContext('2d').putImageData(pixels, 0, 0);
    const large = await noise.convertToBlob({ type: 'image/png' });
    assert(large.size > 2 * 1024 * 1024 && large.size <= 5 * 1024 * 1024, `测试主体图应在 2–5 MB 之间：${large.size}`);
    const subjectFiles = new DataTransfer(); subjectFiles.items.add(new File([large], 'subject.png', { type: 'image/png' }));
    const subjectUpload = find('input[aria-label="上传主体图"]');
    subjectUpload.files = subjectFiles.files; subjectUpload.dispatchEvent(new Event('change', { bubbles: true }));
    const subjectAlert = () => find('.boards-content [role="alert"], .boards-content .error');
    await waitFor(() => find('.board-subject-image img')?.src.startsWith('data:image/png') || subjectAlert(), '上传的主体图应保存或提示原因');
    assert(!subjectAlert(), `5 MB 以内的主体图应原样保存：${subjectAlert()?.textContent}`);
    // When projects are picked in the board's own project picker, Then they join the board; a project already on it cannot be picked again.
    const picker = () => find('dialog.board-project-picker[open]');
    const cards = () => all('dialog.board-project-picker .board-picker-card');
    button('从项目添加').focus(); button('从项目添加').click();
    await waitFor(() => picker() && cards().length, '应打开项目选择窗口并列出项目');
    assert(cards().some(card => card.disabled && card.textContent.includes('已加入')), '已在灵感板的项目应标为已加入且不能再选');
    // When the picker is closed without adding, Then nothing changes and focus returns to its button.
    button('关闭窗口', picker()).click();
    await waitFor(() => !picker() && document.activeElement === button('从项目添加'), '关闭后焦点应回到「从项目添加」');
    button('从项目添加').click();
    await waitFor(() => picker() && cards().length, '应能再次打开项目选择窗口');
    // When the search names one project, Then only matching projects are listed.
    const wanted = cards().find(card => !card.disabled).querySelector('.board-picker-title').textContent;
    setValue(find('dialog.board-project-picker input[aria-label="搜索项目"]'), wanted);
    await waitFor(() => cards().length && cards().every(card => card.textContent.includes(wanted)), '搜索后只列出匹配的项目');
    setValue(find('dialog.board-project-picker input[aria-label="搜索项目"]'), '');
    await waitFor(() => cards().filter(card => !card.disabled).length >= 2, '清空搜索后应列出全部项目');
    cards().filter(card => !card.disabled).slice(0, 2).forEach(card => card.click());
    await waitFor(() => button('加入 2 个项目', picker()) && !button('加入 2 个项目', picker()).disabled, '选中两个项目后应能加入');
    button('加入 2 个项目', picker()).click();
    await waitFor(() => !picker() && find('.board-references h2 small')?.textContent === '8 / 100', '加入后窗口关闭，灵感板多两张参考图');
    // When the task center opens, Then each run is one row.
    button('任务中心').click();
    await waitFor(() => all('.board-run-task').length === 3, '任务中心应每次运行一行');
    button('关闭窗口', find('dialog.task-center')).click();
    await waitFor(() => !find('dialog.task-center'), '任务中心应关闭');
    if (flow === 'wide') {
      // When projects are added from the project library, Then they join the chosen board.
      button('全部项目').click();
      await waitFor(() => find('[aria-label^="选择项目："]'), '项目库应常驻显示勾选框');
      find('[aria-label^="选择项目："]').click(); await waitFor(() => find('[aria-label="选择本页"]'), '勾选后应出现选择本页'); if (!find('[aria-label="选择本页"]').checked) find('[aria-label="选择本页"]').click();
      await waitFor(() => button('加入灵感板') && !button('加入灵感板').disabled, '选中后应能加入灵感板');
      button('加入灵感板').click();
      await waitFor(() => find('dialog.add-to-board[open] select[aria-label="选择灵感板"]'), '应选择灵感板');
      setValue(find('select[aria-label="选择灵感板"]'), all('select[aria-label="选择灵感板"] option').find(option => option.textContent.startsWith('人物习作')).value);
      await waitFor(() => find('dialog.add-to-board .hint')?.textContent.startsWith('将加入'), '应说明要加入几张');
      find('dialog.add-to-board button[type="submit"]').click();
      await waitFor(() => find('.history-notice')?.textContent.includes('人物习作'), '加入后应提示');
      button('打开灵感板').click();
      await waitFor(() => find('.board-title h1')?.textContent.startsWith('人物习作') && find('.board-references h2 small')?.textContent !== '3 / 100', '应打开加入后的灵感板');
      // Then a style board without a subject only reverses.
      assert(find('.board-run-bar .hint')?.textContent.includes('不生图'), '没有主体图的风格灵感板应只逆向');
    }
    if (flow === 'narrow') {
      // When the board is deleted, Then the task center lists none of its runs.
      button('删除灵感板').click();
      await waitFor(() => find('dialog[aria-labelledby="board-delete-title"][open]'), '应确认删除灵感板');
      const name = /「(.+)」/.exec(find('#board-delete-title').textContent)[1];
      button('删除', find('dialog[aria-labelledby="board-delete-title"]')).click();
      await waitFor(() => !find('dialog[aria-labelledby="board-delete-title"]') && !find('.board-title h1'), '删除后应离开灵感板');
      button('任务中心').click();
      await waitFor(() => find('dialog.task-center') && !find('dialog.task-center .task-scope[role="status"]'), '任务中心应读完任务');
      assert(!all('.board-run-task').some(row => row.textContent.includes(`灵感板「${name}」`) || row.textContent.includes('已删除的灵感板')), '已删除灵感板的运行不应列在任务中心');
      button('关闭窗口', find('dialog.task-center')).click();
      await waitFor(() => !find('dialog.task-center'), '任务中心应关闭');
    }
  }
  document.documentElement.dataset.boardsRegression = 'passed';
  console.info('boards regression passed');
} catch (error) {
  document.documentElement.dataset.boardsRegression = 'failed';
  console.error(error);
}
