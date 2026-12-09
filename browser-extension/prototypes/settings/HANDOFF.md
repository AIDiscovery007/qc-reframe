# 设置面板重构 + Agent 一键安装与登录：交接计划

分支：`feat/settings-coss-agent-setup`（从 main 34c6f9b 切出）。本目录被 `.gitignore` 的 `/prototypes/` 忽略，这里是强制加入的参考资料；最终 PR 合并前删除 `browser-extension/prototypes/settings/`。

## 已完成

1. **模型列表缓存修复**（已提交，独立一个 commit）
   - 问题：`ModelSettings` 每次挂载都发 `alchemy:models-refresh`，切换 Agent 会重新挂载，于是每次都重读 CLI。
   - 修复：挂载时只读服务内存缓存 `GET /models?agent=`；只有「刷新列表」按钮才强制刷新。
   - 测试：`tests/agent-settings.browser.js` 断言打开设置、切换 Agent 都不刷新；`agent-tool/preview.mjs` 统计 `previewModelRefreshes`。UI 回归在合成预览里通过。
   - 尚未在已安装的插件里验证：服务重启后第一次打开仍会读一次 CLI；账号变化要靠手动刷新或任务失败时 `invalidate` 才能发现。
2. **定稿原型**：`main.tsx`，由 coss UI 组件拼成，组件放在 `ui/`，原样复制自 `https://coss.com/ui/r/<name>.json`，只改了 import 路径。用户已确认原型。
   - 运行：`node browser-extension/prototypes/settings/serve.mjs`，打开 http://127.0.0.1:43221/ 。底部「原型状态」可切换 正常 / 未安装 / 未登录 / 服务断开。
   - `vanilla.html` 是第一版纯 HTML 原型，已被取代，只作历史参考。

## 原型定稿要点（需落到 `entrypoints/popup/`）

- **布局**：880×620 对话框。左侧 196px 导航，五页：模型 / 生图 / 指令 / 通用 / 服务。导航用 coss Tabs 竖排，窄屏改为顶部横排。
  - 现有 `SettingsCenter.tsx` 有七个分区（reminders, appearance, models, instructions, generation, connection, storage），需要按新结构合并：提醒和外观并入「通用」；连接和存储并入「服务」。
- **行式布局**：每行左边是标签，右边是控件，行间用细线分隔，不写说明文字。分组只有一个小标题。
- **模型页**
  - Agent 用胶囊 ToggleGroup（Codex / Claude / Pi），不带「用于反推的 Agent」标签。
  - 需要处理的 Agent 在胶囊旁显示圆点：未安装为灰色，未登录为琥珀色。
  - 模型用 Select；状态是一个圆点，绿色表示已连接，琥珀色脉冲表示验证中（不用对勾）。行副标题为「N 分钟前读取」。旁边的刷新图标按钮带 Tooltip。
  - 推理强度用胶囊。
  - **选择模型或强度后自动验证**，去掉「验证并使用」按钮。这是产品行为变化，用户已随原型确认。
  - 「{Agent} CLI」分组：
    - 账号行副标题显示**账号邮箱**，右侧是「退出登录」。
    - 版本行显示当前版本；有新版本时加一个 lime Badge 和「更新」按钮。**不显示安装路径。**
- **生图页**
  - 渠道胶囊：Codex / Magpie / OpenAI / Gemini。选 Magpie 时显示地址输入框。下面是模型 Select。
  - **自动保存**，标题旁短暂显示「已保存」。这是产品行为变化，已随原型确认。
  - API Key 列表：名称；副标题为 `••••尾号 · N 个模型`。hover「N 个模型」时用 Tooltip 列出模型，没有下划线。⋯ Menu 里有 重命名 / 重新读取模型 / 删除。「+ 添加」展开内联表单。
- **指令页**：Textarea 加计数 `n / 4000`。未修改时可「恢复内置」，修改后显示「放弃 / 保存」。
- **通用页**
  - 完成提示音：Switch 加试听按钮；开启时显示音量胶囊。
  - 桌面提醒、未读标记：各一个 Switch。
  - 减少动效：胶囊。
- **服务页**
  - 本机服务状态用 Badge，加「重启」按钮。
  - 版本行：有升级时显示 lime Badge 和「升级」按钮。
  - 自动检查更新：Switch。
  - 本地数据：列出 `.local/` 下的路径。
- **服务断开**：内容顶部显示 coss Alert（error）和「重新连接」。导航里「服务」项显示警告图标。
- **组件**：从 coss 原样引入到 `entrypoints/popup/ui/`，不手写控件。已有的 badge、button、empty、menu、slider、spinner、toggle 保持不动。新增 select、switch、toggle-group（依赖 separator）、tabs（依赖 segmented-control）、input、textarea、alert、progress、tooltip。还要把用到的类加进 `coss.css` 的 `@source`，并映射 `--color-warning`（见本目录 `settings.css`）。
- `docs/uiux/catalog.md` 要同步更新。

## Agent 一键安装

| Agent | 现状 | 计划 |
|---|---|---|
| Pi | `bridge/pi-cli.ts` 已有 `install`；`POST /cli/install` 可用 | 前端接入即可 |
| Codex | CLI 管理器没有 `install`，`/cli/install` 会拒绝 | 仿照 Pi：用本机 Node/npm 把 `@openai/codex` 装进 Reframe 私有目录。可复用 `bridge/cli.ts` 里 npm `install --global --prefix` 的升级路径 |
| Claude | 没有 `install`（`bridge/claude-cli.ts` 只管更新） | 用官方原生安装器或 npm `@anthropic-ai/claude-code` 装进私有目录。选哪种需要核对官方文档 |

- UI 流程：未安装卡片显示「安装 x.y.z」，安装中显示进度条和阶段（下载 / 校验 / 完成），可取消；装好后自动进入登录卡片。
- 失败要明确报错，不回退到其他来源。装好的 CLI 要能被 `detect` 识别。服务重启后状态不能丢。

## Agent 内置登录（不切终端）

- **Codex**：通过已有的 app-server JSON-RPC（`bridge/codex-rpc.ts`、`bridge/model-context.ts` 已在用 `account/read`）。
  - `account/login/start`：
    - `{type:"chatgpt"}` 返回 `{authUrl, loginId}`，由插件在新标签页打开 authUrl。
    - `{type:"chatgptDeviceCode"}` 返回 `{userCode, verificationUrl, loginId}`。
    - `{type:"apiKey", apiKey}` 直接登录。
  - 登录完成时会收到 `account/login/completed {success, error, loginId}` 通知。取消用 `account/login/cancel {loginId}`，退出用 `account/logout`。
  - 账号邮箱从 `account/read` 获取。以上来自本机 codex-cli 0.175.0 用 `codex app-server generate-json-schema` 生成的 schema。
- **Claude**：后台运行 `claude auth login`，可加 `--claudeai`（订阅，默认）、`--console` 或 `--sso`。用 `claude auth status` 读取状态和邮箱，退出用 `claude auth logout`。
  - **风险**：没有 TTY 时它是否会打印或打开授权链接、是否需要回贴授权码，都还未知，需要在本机验证。如果拿不到链接，就明确报错，并显示终端命令作为说明，不静默失败。
- **Pi**：后台运行 `pi auth login <provider>`；加 `--no-browser` 走设备码，加 `--api-key` 保存 Key。用 `pi auth check --provider <p> --json` 检查是否就绪，退出用 `pi auth logout <provider>`。UI 里先选 provider（Select），再登录。
- **bridge 接口建议**（放在 Agent 的 CLI 管理器或 Agent 模块里，路由只做适配）：
  - `POST /cli/login {agent, method}` 返回 `{loginId, authUrl? | userCode+verificationUrl?}`。
  - `GET /cli/login/:id` 返回状态，或者用事件推送。
  - `POST /cli/login/:id/cancel`。
  - `POST /cli/logout`。
- 登录成功后，让该 Agent 的模型缓存和选择失效（`invalidate`），再重新读取模型并自动验证。
- **UI**：
  - 主按钮是浏览器登录，旁边的 ⋯ Menu 提供 设备码 / API Key（Claude 为 Console / SSO）。
  - 登录中显示 Spinner、「已在新标签页打开登录页 · 完成后自动继续」、「重新打开」「取消」。
  - 设备码方式显示等宽字体的验证码，带复制按钮和「打开验证页」。

## 规则提醒（AGENTS.md）

- 先写失败的测试，格式为 `user: Given … When … Then …`，并包含失败路径（安装失败、登录取消或超时、CLI 不支持）。
- 测试和预览只用合成数据，绝不真实安装 CLI、真实登录或调用模型。
- 业务规则放在 bridge 里负责它的模块，UI 和路由只做适配。旧记录和服务重启都要处理好。
- PR 正文加 `## 待本机验证`，并打上 `needs-local-verify` 标签。至少包括：
  - [ ] 在已安装的插件里确认：切换 Agent 不再刷新模型列表
  - [ ] 真实一键安装 Codex 和 Claude（在干净环境或私有目录里）
  - [ ] Codex 浏览器登录和设备码登录跑通
  - [ ] `claude auth login` 在无 TTY 时能拿到链接并完成登录
  - [ ] Pi 各 provider 登录跑通
  - [ ] 人工视觉验收新设置面板

## 建议拆分

1. PR A：模型列表缓存修复（本分支第一个 commit），可以先单独合并。
2. PR B：设置面板 UI 重构，基于 coss 组件，接入现有接口。
3. PR C：bridge 安装与登录接口，以及对应的 UI。
