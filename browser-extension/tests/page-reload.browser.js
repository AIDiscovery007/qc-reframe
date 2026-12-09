// Build + preview, then /workspace.html?state=alignment&pageReloadRegression=1
// Runs the real React bundle with fake extension messages; no CLI/model calls. The page reloads itself once.
// Scenario: user refreshes the workspace on 全部项目 after opening another project
//   Given a tab that opened a project other than the last selected one, then 全部项目
//   When the page is refreshed
//   Then it shows 全部项目 from its first painted header, never the editor of the last selected project
//   And leaving 全部项目 shows the project the tab had opened
const find = selector => document.querySelector(selector);
const assert = (value, message) => { if (!value) throw new Error(message); };
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const deadline = Date.now() + 8000;
const until = async (check, message) => {
  while (!check()) {
    if (Date.now() > deadline) throw new Error(message);
    await frame();
  }
};
const step = sessionStorage.getItem('pageReload');
try {
  if (!step) {
    await until(() => find('.project-nav .project-button:not(.active):not([disabled])'), '侧栏应有另一个可打开的项目');
    const other = find('.project-nav .project-button:not(.active):not([disabled])');
    const title = other.title;
    other.click();
    await until(() => find('.workspace-head h1')?.textContent === title, '应打开所选项目');
    find('[aria-label="全部项目"]').click();
    await until(() => new URLSearchParams(location.search).get('page') === 'history', '地址应记下全部项目');
    sessionStorage.setItem('pageReload', title);
    location.reload();
  } else {
    sessionStorage.removeItem('pageReload');
    const headers = new Set();
    await until(() => {
      const text = find('.workspace-head h1')?.textContent;
      if (text) headers.add(text);
      return text === '全部项目' && !find('.workspace-body[aria-busy]');
    }, '刷新后应停在全部项目');
    assert([...headers].every(text => text === '全部项目'), `刷新后不应先显示其他页面：${[...headers].join('、')}`);
    // A user can only press it once the background restore has released it.
    await until(() => !find('[aria-label="全部项目"]').disabled, '全部项目应可点击');
    find('[aria-label="全部项目"]').click();
    await until(() => find('.workspace-head h1')?.textContent === step, `离开全部项目后应回到刷新前打开的项目「${step}」`);
    document.documentElement.dataset.pageReloadRegression = 'passed';
    console.log('page reload regression passed');
  }
} catch (error) {
  sessionStorage.removeItem('pageReload');
  document.documentElement.dataset.pageReloadRegression = 'failed';
  console.error(error);
}
