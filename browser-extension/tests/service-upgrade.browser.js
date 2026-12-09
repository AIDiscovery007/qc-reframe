// Run after build: npm run preview, then /workspace.html?state=library&upgradeRegression=<flow>.
// Exercises the real React bundle with the preview's synthetic upgrade replies; nothing contacts GitHub,
// runs an installer or reloads the extension.
const flow = new URLSearchParams(location.search).get("upgradeRegression");
const waitFor = async (predicate, message = "等待界面状态超时") => {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
const assert = (value, message) => { if (!value) throw new Error(message); };
const active = () => document.querySelector('.settings-center-nav [role=tab][aria-selected="true"]')?.textContent;
const card = () => document.querySelector('section[aria-label="升级 QC-Reframe"]');
// The version line, then the one detail line under it.
const status = () => [".upgrade-status", ".upgrade-detail"].map(selector => card()?.querySelector(selector)?.textContent || "").join(" ");
const button = label => [...(card()?.querySelectorAll("button") || [])].find(item => item.textContent === label || item.getAttribute("aria-label") === label);
const version = () => card()?.querySelector(".upgrade-status")?.textContent;
const badge = () => card()?.querySelector('[aria-label^="新版本 "]');
const toggle = () => card()?.querySelector('[role="switch"][aria-label="自动检查更新"]');
const switchOn = () => toggle()?.getAttribute("aria-checked") === "true";
const switchDisabled = () => toggle()?.hasAttribute("data-disabled") || toggle()?.getAttribute("aria-disabled") === "true" || !!toggle()?.disabled;
const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')];
async function openMenu(label) {
  button("版本操作").click();
  await waitFor(() => menuItems().some(item => item.textContent === label), `版本操作菜单应有「${label}」`);
  return menuItems().find(item => item.textContent === label);
}
const closeMenu = async () => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await waitFor(() => !menuItems().length, "菜单应关闭"); };
const confirmDialog = () => document.querySelector('dialog[aria-labelledby="upgrade-title"]');
const reloads = () => Number(document.documentElement.dataset.previewExtensionReloads || 0);
const sidebarHint = () => [...document.querySelectorAll(".connection-state button")].find(item => ["新版本", "需重新加载"].includes(item.textContent));
const outdatedNotice = () => [...document.querySelectorAll(".model-notice")].find(item => item.textContent.includes("早于扩展"));
const openConnection = () => chrome.runtime.sendMessage({ type: "alchemy:open-workspace", view: "settings", section: "connection", context: { mode: "style" } });

// Scenario: user upgrades from the settings page
//   Given a newer release, an idle service and the connection settings
//   When the user confirms the upgrade
//   Then the card follows the upgrade and asks the extension to reload; cancelling the dialog changes nothing
async function upgrade({ outcome }) {
  await waitFor(() => button("升级到 0.9.19") && !button("升级到 0.9.19").disabled, "缺少可用的升级按钮");
  assert(version() === "0.9.18" && badge()?.textContent === "0.9.19", "应显示当前与最新版本");
  assert(badge().getAttribute("aria-label") === "新版本 0.9.19：主动检查更新；新版本提醒", "应给出这一版的更新内容");
  const notes = await openMenu("查看更新说明");
  assert(notes.href === "https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.9.19" && notes.target === "_blank" && notes.rel.includes("noreferrer"), "更新说明应在新标签打开 Release 页面");
  await closeMenu();
  button("升级到 0.9.19").click();
  await waitFor(() => confirmDialog()?.open, "升级前应确认");
  assert(confirmDialog().textContent.includes("未保存的编辑会丢失") && confirmDialog().textContent.includes("自动恢复 0.9.18"), "确认框应说明影响与回滚");
  assert(document.activeElement?.textContent === "取消", "确认框应先聚焦取消");
  document.activeElement.click();
  await waitFor(() => !confirmDialog().open, "取消后应关闭确认框");
  assert(document.querySelector(".settings-center") && reloads() === 0 && !status().includes("正在升级"), "取消不应开始升级");
  button("升级到 0.9.19").click();
  await waitFor(() => confirmDialog()?.open);
  [...confirmDialog().querySelectorAll("button")].find(item => item.textContent === "开始升级").click();
  await waitFor(() => status().includes("正在升级到 0.9.19"), "应显示升级进度");
  assert(button("升级到 0.9.19")?.disabled && switchDisabled() && button("版本操作").disabled, "升级期间不应重复提交或改设置");
  if (outcome === "upgraded") {
    await waitFor(() => reloads() === 1 && status().includes("已升级到 0.9.19，正在重新加载扩展"), "成功后应重新加载扩展");
  } else {
    await waitFor(() => card().querySelector('[role="alert"]')?.textContent.includes("初始化"), "回滚后应说明失败阶段");
    assert(card().querySelector('[role="alert"]').textContent.includes("已恢复 0.9.18"), "回滚后应说明已恢复的版本");
    assert(reloads() === 0, "回滚后不应重新加载扩展");
    await waitFor(() => button("升级到 0.9.19") && !button("升级到 0.9.19").disabled, "回滚后应允许重试");
  }
}

try {
  await waitFor(() => document.querySelector(".connection-state")?.textContent.includes("已连接"));
  if (["available", "reload", "skip"].includes(flow)) {
    await waitFor(() => sidebarHint(), "侧栏应提示新版本或重新加载");
    assert(sidebarHint().textContent === (flow === "reload" ? "需重新加载" : "新版本"), "侧栏提示文案不符");
    sidebarHint().click();
  } else if (flow === "outdated") {
    // Scenario: user runs the extension against an older local service
    //   Given the service reports 0.9.17 while the extension is 0.9.18
    //   When the workspace opens
    //   Then one notice names both versions and its action opens the connection settings, where the upgrade is offered
    await waitFor(outdatedNotice, "服务早于扩展时应提示升级本机服务");
    assert(outdatedNotice().querySelector("span").textContent === "本机服务 0.9.17 早于扩展 0.9.18，请先升级本机服务", "提示应写明两个版本");
    outdatedNotice().querySelector("button").click();
  } else if (flow === "manual") {
    // Scenario: user runs the extension against a service from before in-extension upgrades
    //   Given the service reports 0.7.2, which has no upgrade route
    //   When the workspace opens and the user follows the notice
    //   Then the notice and the connection settings say to update it by hand and link the upgrade guide, never "Not found"
    await waitFor(outdatedNotice, "服务早于扩展时应提示更新本机服务");
    assert(outdatedNotice().querySelector("span").textContent === "本机服务 0.7.2 早于扩展 0.9.18，且不支持插件内升级，请手动更新本机服务", "提示应说明需手动更新");
    assert(outdatedNotice().querySelector("button").textContent === "查看更新方法", "提示按钮应指向更新方法");
    outdatedNotice().querySelector("button").click();
  } else {
    assert(!outdatedNotice(), "服务不早于扩展时不提示升级本机服务");
    await openConnection();
  }
  await waitFor(() => active() === "服务" && card(), "应打开本机连接设置");
  if (flow === "available" || flow === "narrow") await upgrade({ outcome: "upgraded" });
  else if (flow === "failed") await upgrade({ outcome: "rolled_back" });
  else if (flow === "outdated") {
    await waitFor(() => button("升级到 0.9.19") && !button("升级到 0.9.19").disabled, "本机连接应提供升级");
    assert(version() === "0.9.17" && badge()?.textContent === "0.9.19", "应显示服务的当前版本与最新版本");
  }
  else if (flow === "manual") {
    await waitFor(() => status().includes("本机服务 0.7.2 不支持插件内升级（0.8.0 起支持）"), "本机连接应说明需手动更新");
    const guide = [...card().querySelectorAll("a")].find(item => item.textContent === "查看升级说明");
    assert(guide?.href === "https://github.com/AIDiscovery007/qc-reframe/blob/main/browser-extension/docs/INSTALL_WITH_CODEX.md#%E6%97%A5%E5%B8%B8%E5%90%AF%E5%8A%A8%E5%8D%87%E7%BA%A7%E5%92%8C%E6%8E%92%E9%94%99"
      && guide.target === "_blank" && guide.rel.includes("noreferrer"), "升级说明应在新标签打开");
    assert(!button("升级到 0.9.19") && !button("版本操作") && !toggle() && !card().textContent.includes("Not found"), "无法插件内升级时不应提供升级操作或显示 Not found");
  }
  else if (flow === "reload") {
    await waitFor(() => status().includes("本机服务已是 0.9.19，扩展仍在运行 0.9.18"), "应说明扩展版本落后");
    assert(!button("升级到 0.9.19"), "需要重新加载时不应再提供升级");
    button("重新加载扩展").click();
    await waitFor(() => reloads() === 1, "应请求重新加载扩展");
  } else if (flow === "blocked") {
    await waitFor(() => button("升级到 0.9.19"));
    assert(button("升级到 0.9.19").disabled, "服务拒绝时升级按钮应禁用");
    assert(status().includes("请等待当前任务"), "应显示服务给出的原因");
  } else if (flow === "check-failed") {
    await waitFor(() => card().querySelector('[role="alert"]')?.textContent.includes("无法检查更新"), "应显示检查失败");
    (await openMenu("检查更新")).click();
    await waitFor(() => card().textContent.includes("正在检查…"), "检查中应显示进度");
    await waitFor(() => !card().textContent.includes("正在检查…"), "检查应结束");
    assert(card().querySelector('[role="alert"]')?.textContent.includes("无法检查更新"), "仍失败时应保留提示");
  } else if (flow === "found") {
    // Scenario: user checks for updates from settings and sees what is new
    //   Given the card shows the current version with no upgrade
    //   When the user picks 检查更新 in the version menu and GitHub has 0.9.19
    //   Then the card shows 0.9.18 and 0.9.19, the highlights and an enabled upgrade
    await waitFor(() => version() === "0.9.18" && button("版本操作"), "应先显示当前版本");
    assert(!badge() && !button("升级到 0.9.19"), "检查前不应提供升级");
    (await openMenu("检查更新")).click();
    await waitFor(() => button("升级到 0.9.19") && !button("升级到 0.9.19").disabled, "检查后应提供升级");
    assert(card().querySelector(".upgrade-notice")?.textContent === "发现新版本 0.9.19", "应说明发现的新版本");
    assert(version() === "0.9.18" && badge()?.textContent === "0.9.19", "应显示当前与最新版本");
    assert(badge().getAttribute("aria-label") === "新版本 0.9.19：主动检查更新；新版本提醒", "应给出更新内容");
    await openMenu("跳过此版本");
    await closeMenu();
  } else if (flow === "skip") {
    // Scenario: user skips a release from settings and can still upgrade to it
    //   Given 0.9.19 is offered and pointed out in the sidebar
    //   When the user clicks 跳过此版本
    //   Then the sidebar stops pointing it out and the upgrade stays available
    await waitFor(() => button("版本操作"), "应提供版本操作");
    (await openMenu("跳过此版本")).click();
    await waitFor(() => card().textContent.includes("不再提醒 0.9.19"), "应确认已跳过");
    await waitFor(() => !sidebarHint(), "跳过后侧栏不应再提示新版本");
    assert(status().includes("已跳过此版本的提醒"), "跳过后应说明仍可升级");
    await openMenu("检查更新");
    assert(!menuItems().some(item => item.textContent === "跳过此版本"), "已跳过的版本不再提供跳过");
    await closeMenu();
    assert(button("升级到 0.9.19") && !button("升级到 0.9.19").disabled, "跳过后仍可升级");
  } else if (flow === "current") {
    await waitFor(() => version() === "0.9.18" && button("版本操作"), "应显示当前版本");
    assert(!badge() && !button("升级到 0.9.19") && !sidebarHint(), "已是最新时不应提供升级");
    (await openMenu("检查更新")).click();
    await waitFor(() => card().querySelector(".upgrade-notice")?.textContent === "已是最新正式版本（0.9.18）", "手动检查应给出结果");
    assert(switchOn(), "默认开启自动检查");
    toggle().click();
    await waitFor(() => !switchOn() && !switchDisabled(), "应能关闭自动检查");
    await new Promise(resolve => setTimeout(resolve, 5500));
    assert(!switchOn(), "关闭后重新读取仍应保持关闭");
  } else throw new Error(`未知场景 ${flow}`);
  document.querySelector("#preview-notice").textContent = `插件内升级回归：PASS · ${flow}`;
  document.documentElement.dataset.upgradeRegression = "passed";
} catch (error) {
  document.querySelector("#preview-notice").textContent = `插件内升级回归：FAIL · ${flow} · ${error.message}`;
  document.documentElement.dataset.upgradeRegression = "failed";
  console.error(error);
}
