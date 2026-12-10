# 用 Codex 安装 QC-Reframe 0.13.0

这是供用户及其 Codex 执行的本地安装流程。版本为 `0.13.0`，发行标签为 `v0.13.0`。请完成能够执行的步骤，再集中列出需要用户操作的剩余步骤。

本版让全部项目页铺满主区、列表改为表格、勾选即批量并可跨页多选，macOS 上插件内升级与设置内安装 Agent CLI 不再被隔离标记拦截；v0.12.0 起编辑区是无限画布，可在设置内一键安装与登录 Agent；v0.11.0 起灵感板可以用一张参考图配多个主体，批量任务先全部逆向再统一生图，OpenAI 兼容与 Gemini 渠道支持多个 Key，本机服务直接运行 TypeScript，需要 Node.js 22.18+。自 v0.8.0 起，一键安装可在插件「设置中心 › 本机连接」直接升级，失败时自动恢复旧版本；源码仓库可以另外运行开发版，与发行版互不干扰。macOS/Linux 一条命令安装；扩展 ID 固定，从任意目录加载都能自动连接本机服务；macOS 的 Chrome 与 Codex 打开 Reframe 即按需启动服务。变化与验证范围见 [v0.13.0 版本说明](releases/v0.13.0.md)。项目首页提供适用于任意 Agent 的[英文](../../README.md)与[中文](../../README.zh-CN.md)安装提示词。

[← 首页](../../README.zh-CN.md) · [使用手册](../README.md)

## 让 Codex 帮你安装

在 **Codex 桌面 App 的本地聊天**里复制发送：

```text
请帮我安装并启动 QC-Reframe 0.13.0：
https://github.com/AIDiscovery007/qc-reframe

先阅读仓库 v0.13.0 标签下的 browser-extension/docs/INSTALL_WITH_CODEX.md。macOS/Linux 优先用其中的一键安装；已有安装则升级原来那份。
确认插件实际使用的本机 Codex CLI 路径、安装来源和版本，检查更新并按原安装方式处理，再完成环境检查、初始化、构建、本机服务启动和连接验证，
优先在我的 Codex 内置浏览器里使用。能自动完成的步骤请直接完成。
需要我登录或在浏览器界面确认加载扩展时，再给我准确的文件路径和最短操作步骤。
不要覆盖已有安装、项目记录或 Codex 全局配置。
完成后打开 Pinterest，让我能点击图片上的 Reframe 图标，再选择“立即逆向”开始使用。
请分别说明服务、扩展加载、连接是否已实际验证，尚未完成的步骤不要标为完成。
```

首次加载扩展、登录与权限确认可能需要手动完成。也可自行安装：macOS/Linux 优先用下面的一键安装，其他情况按第 1–3 步从源码安装。Chrome ZIP 不包含本机服务与技能，不能单独完成安装。

## 一键安装（macOS / Linux）

需要 Node.js 22.18+（含 npm）。在终端运行：

```bash
curl -fsSL https://github.com/AIDiscovery007/qc-reframe/releases/latest/download/install.sh | bash
```

安装器下载 Release 运行包（已构建的扩展、本机服务和 Alchemy skill），验证 `SHA256SUMS.sig` 发布签名（Release 带签名时）并按 `SHA256SUMS` 校验后安装到 `~/QC-Reframe`，再执行 `npm run setup` 与 `npm start`。完成后只剩[第 4 步](#4-加载到浏览器)：加载它打印的 `.output/chrome-mv3`。Codex CLI 缺失或未登录不阻止安装，连接后在「插件模型」处理。

- `QC_REFRAME_DIR=<目录>` 指定安装目录；`QC_REFRAME_VERSION=<版本号>` 安装指定版本。所选 Release 没有 `install.sh` 与 `qc-reframe-runtime.tar.gz` 附件时，按第 1–3 步安装。
- 重新运行同一命令即升级：先停止本安装的服务，把旧文件移到 `.qc-reframe-previous/`，只替换运行包包含的文件，保留 `.local/`（项目、配对与配置）和目录里的其他文件。新版本初始化或启动失败时自动移回旧文件并重新启动旧服务。目录非空且不是运行包安装时拒绝写入；下载或校验失败不改动任何文件。
- v0.8.0 起也可在插件「设置中心 › 本机连接」升级，效果与重新运行安装命令相同，并且必须验证发布签名；完成后扩展自动重新加载。见[插件内升级](../README.md#插件内升级)。
- Windows 暂不支持一键安装。

## 1. 获取完整发行版

仓库：https://github.com/AIDiscovery007/qc-reframe

优先复用用户已有的同一安装目录；没有时，在用户可写且准备长期保留的位置执行：

```bash
git clone --branch v0.13.0 --single-branch https://github.com/AIDiscovery007/qc-reframe.git
cd qc-reframe/browser-extension
```

也可下载 GitHub Release 的 Source code ZIP 并解压，然后进入其中的 `browser-extension`。不要仅下载浏览器 Chrome ZIP，它没有本机服务和 skill。不要删除或覆盖同名目录；已有安装先检查本地改动和数据。

## 2. 检查前置条件

需要 Node.js 22.18+ 和 Codex CLI。先检查 `node --version`、`npm --version`，确认插件实际使用的 CLI 绝对路径，再对该路径检查版本和登录状态。已有安装优先核对 `.local/config/runtime.json` 的 `CODEX_BIN` 及当前环境变量，不能只检查 PATH 上另一份 `codex`。缺少时从官方来源安装：

- Node.js：[官方下载](https://nodejs.org/en/download)。
- Codex CLI：[官方安装与登录说明](https://developers.openai.com/codex/cli)。常用安装方式为 `npm install -g @openai/codex`。已有 CLI 时按原安装方式升级到最新版本，避免重复安装多份。
- 登录需要用户本人完成时，给出实际 CLI 路径的登录命令；不索取密码或复制账户凭据。

**必须单独检查插件实际使用的 Codex CLI。** 桌面 App 更新不代表这份 CLI 已更新。已有 CLI 按原渠道升级：独立安装版使用其稳定入口的自更新能力，npm/Homebrew 使用对应管理器；App 内置或自定义安装按原来源处理，不另装一份来掩盖路径问题。可先在设置中心查看实际路径与安装来源，再按 [官方更新说明](https://learn.chatgpt.com/docs/codex/cli)处理。

例如，macOS/Linux 将下面的示例路径替换为已检测的绝对路径并正确引用后执行；不要把示例原样当作真实路径。Windows PowerShell 使用 `& '实际路径' --version` 等形式。路径含引号时使用工具生成的安全引用命令。

```bash
'/absolute/path/to/codex' --version
'/absolute/path/to/codex' login status
# 需要登录时：
'/absolute/path/to/codex' login
```

升级后仍对同一个实际路径复查版本；路径变化时更新 `CODEX_BIN` 并重启本机服务。再刷新插件模型列表、由用户点击「验证并使用」并重试原任务。版本是否最新与功能是否兼容分别判断；检查更新失败不能标为最新，也不能据此认定不兼容。模型文本验证不证明生图工具、账号权限或额度可用。

脚本会在 PATH 及 macOS 常见的 Codex/ChatGPT App 资源目录查找 CLI。无法找到时，通过 `CODEX_BIN` 指定真实可执行文件的绝对路径；不修改用户全局 PATH 或 Codex 配置。Windows 上请让 Codex 定位可直接启动的 `codex.exe`，不要将 npm 的 `.cmd` 包装文件设为 `CODEX_BIN`。首发自动化在 macOS 验证，其他系统需单独确认。

如需 Pi 逆向，可在连接后通过「插件模型」顶部卡片选择 Pi 并安装；一键安装要求 Node.js 22.19+ 和 npm，仍需完成对应提供方登录及模型验证。自定义路径使用 `PI_BIN`。如需 Claude Code 逆向，先按官方说明安装并运行 `claude auth login`，再选择 Claude Code 卡片并验证模型；自定义路径使用 `CLAUDE_BIN`，macOS 上已注册的启动器须重新运行 `npm run setup`。会话读取仍使用 Codex，生图渠道独立配置；不要通过切换逆向 Agent 推断生图已就绪。

## 3. 初始化并启动

```bash
npm run setup
npm start
npm run status
```

`setup` 会检查 CLI 登录、完整的 Alchemy skill，运行 `npm ci` 和生产构建（一键安装的运行包已构建，只安装运行依赖），并将 CLI/skill 路径保存在 `.local/config/runtime.json`。仓库已包含 Alchemy 的运行指令及必需参考文档，不需要从作者电脑复制文件，也不必安装到全局 skills 目录。

**初始化恢复：** CLI 缺失、未登录或缺少 app-server 时，`setup` 会提示后续处理并继续构建，使新用户可以先启动服务、加载扩展并自动连接，再在「插件模型」检查。Node.js 与 Alchemy skill 的必需检查仍会阻止无效初始化；`npm run doctor` 仍严格检查 CLI。完成构建和连接不代表 CLI 或模型已可用，仍需按提示完成安装、登录与验证。

`start` 在后台运行 bridge，关闭启动终端后仍可使用；它会先验证带配对令牌的 `/health`。重复启动同一版本会复用服务；本安装后台运行的是旧版本时（如升级后），`start` 与按需启动器会在启动前检查通过后自动停止旧服务并启动新版，任务、模型验证或 Agent CLI 操作执行中则保留旧服务并说明原因。若端口被其他服务、另一份安装或由原终端启动的旧版本占用，会停止启动流程并说明原因，不强行结束别人的进程。不要通过修改端口来绕过冲突，浏览器端默认连接 `43187`。

### macOS：打开时按需启动

`npm run setup` 会为本机已有配置目录的 Chrome 和 Codex 各注册一次启动器，输出逐项说明是否注册成功。之后也可单独注册：

```bash
npm run launcher:install -- chrome
npm run launcher:install -- codex
```

随后重新加载扩展。打开工作台或主动连接时，若 HTTP 连接不可达，后台通过 `com.qc.reframe` 请求启动本安装的 bridge，再执行原有握手。已有服务在线时直接复用；后台提醒不会启动服务，业务写入失败不会自动重放。关闭界面不会停止服务；没有开机自启，也不自动安装、登录或调用 CLI/模型。

注册写入用户级 `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.qc.reframe.json` 与 `~/Library/Application Support/OpenAI/Codex/NativeMessagingHosts/com.qc.reframe.json`，两者共用本安装数据目录的 `runtime/native-launcher`。2026-11-26 已在 macOS 真机验证：服务停止后，Chrome 与 Codex 内置浏览器打开 Reframe 时各自都能通过启动器唤醒服务。注册固定当前 Node 可执行文件、安装/数据目录、端口和运行配置，不受浏览器环境中的同名变量影响。移动安装、升级或替换 Node（如 Homebrew 升级）、修改 CLI/skill 路径后，重新运行 `npm run setup` 或一键安装命令。同名注册属于另一份安装时，`setup` 只报告跳过，不覆盖；若该注册指向的启动器文件已不存在（原安装目录已删除或移动），视为失效并替换为本安装。撤销命令只删除本安装自己的注册。

非 macOS 平台不注册启动器；服务离线时，工作台显示可复制的 `cd '<安装目录>' && npm start`。`ALCHEMY_APP_SUPPORT_DIR` 仅供隔离测试替换注册根目录。需要撤销某个浏览器的注册时运行：

```bash
npm run launcher:uninstall -- chrome
```

撤销仅删除本安装在该浏览器的注册；最后一个注册撤销后才删除共用入口，不停止服务、不删除项目、配置或令牌；遇到外来同名文件会拒绝覆盖或删除。启动器失败、端口占用、旧版本或启动锁未释放时按错误提示检查，仍可手动运行 `npm start`。宿主最多等待约 9 秒，界面连接操作总期限为 28 秒；超时不会替换或终止其他服务。

`status` 应显示 `service: "qc-alchemy"`、`version: "0.13.0"`、`ready: true`。这只证明 bridge 与 Alchemy skill 就绪；`doctor` 另检查 CLI 登录。它们不会实际调用模型，因此不代表模型或生图已就绪。设置中心会另外展示 CLI 功能接口检查：只读获取本机 CLI 的接口描述，不调用模型；检查结果未知时不拦截任务，明确不支持时只限制相关功能，不关闭整个工作台。

Codex 内置生图直接调用内置 `image_gen`，不读取 imagegen skill，也不需要 `IMAGEGEN_SKILL_PATH`；旧配置中的该项会被忽略。账户是否支持内置 `image_gen` 以设置中心的能力检测和实际生图为准；独立 API/Magpie 渠道不依赖 Codex。

特殊路径可在首次初始化时指定，脚本会保存这些路径供后续启动使用：

```bash
CODEX_BIN=/absolute/path/to/codex \
ALCHEMY_SKILL_PATH=/absolute/path/to/alchemy/SKILL.md \
npm run setup
```

若曾指定 `CODEX_BIN`，确认它指向更新后的 CLI，必要时用新路径重新运行 `npm run setup`。使用默认位置时不需要这些参数。保留 skill 的伴随 `references/` 文件。环境变量优先于保存的路径。

## 4. 加载到浏览器

### Codex 内置浏览器

请在当前客户端实际检查浏览器的扩展管理入口。支持加载已解压扩展时，选择初始化输出的 **绝对路径 `.output/chrome-mv3`**；支持导入 ZIP 时，使用 Release 的 Chrome ZIP。不同版本可能有不同入口或组织限制，不假定所有客户端都有相同按钮。

若工具无法操作扩展管理界面，把准确目录路径或 ZIP 路径交给用户，由用户完成这一次加载。不要改写浏览器 profile 数据库、绕过安装确认或声称扩展已安装。没有第三方扩展入口时，说明当前客户端限制并提供 Chrome 路径。

本项目已在开发者的 Codex 内置浏览器验证过扩展流程；[官方 Browser 说明](https://learn.chatgpt.com/docs/browser)并未给出通用的第三方扩展自动安装接口，因此不能承诺一条脚本在所有客户端内静默安装。

### Chrome

1. 打开 `chrome://extensions`。
2. 开启开发者模式，选择“加载已解压的扩展程序”。
3. 选择 `.output/chrome-mv3`，确认列表显示 QC-Reframe **0.13.0**。`.output` 是隐藏目录：macOS 在选择窗口按 ⌘⇧G 粘贴完整路径。

请用户自行确认浏览器展示的权限。安装到 Chrome 与安装到 Codex 内置浏览器是两份独立安装。

## 5. 自动连接并打开

从本次安装的 `.output/chrome-mv3` 目录加载扩展后，打开工作台即自动连接本机服务，无需查看或填写配对码。Codex、Pi、Claude Code 及后续接入本机服务的 Agent 共用这条连接；当前 Agent、模型和 CLI 状态在「插件模型」查看。macOS 的 Chrome、Codex 注册本机启动器后，打开界面可按需启动服务；未注册或不支持时，界面显示可复制的启动命令，由安装者在终端运行。启动器不会代替用户完成 CLI 登录或安装。

扩展 manifest 带固定公钥，从任何目录或 ZIP 加载的 QC-Reframe 扩展 ID 都是 `lmnmccbogohpiagjbmpaiagaoddhkpgf`，服务只向该 ID 及安装者明确批准的 ID 提供既有凭据。公钥是公开的，开发者模式下其他扩展也可声明同一 ID，请只加载可信来源的 QC-Reframe。普通网页、未知扩展及无 Origin 的请求均不能获取凭据；服务其他接口仍要求认证。升级不会更换已有 token，不将 token 放入扩展构建产物、页面 DOM 或日志。`npm run pair` 仅保留为兼容旧扩展的维护命令，当前界面不提供手工配对入口。

**另行签名或分发的扩展：** 扩展管理页显示的 QC-Reframe ID 不是上述固定 ID 时（如自行更换 key 的构建），安装者核对实际 ID 后以 `ALCHEMY_EXTENSION_ID` 明确批准，并重新启动服务。ZIP 和移动目录不再需要此步骤。不要根据不可信网页提示批准 ID。macOS/Linux 示例（将占位符替换为实际 32 位 ID）：

```bash
npm stop
ALCHEMY_EXTENSION_ID='<实际的32位扩展ID>' npm run setup
npm start
```

Windows PowerShell 先设置 `$env:ALCHEMY_EXTENSION_ID = '<实际的32位扩展ID>'`，再运行相同的 `npm run setup` 和 `npm start`。`setup` 将该 ID 保存到本机私有 `.local/config/runtime.json`，后续启动和插件内重启沿用；环境变量优先。固定 ID 仍有效，额外只批准这一个精确 ID，不能使用通配符或通过网页注册。首次加载和 ID 核验属于安装步骤，用户无需复制任何配对凭据。

在 Codex 内置浏览器打开 https://www.pinterest.com/ 。有浏览器工具或 `open_in_codex` 时直接打开；只有 CLI 时让用户在桌面 App 中打开。已打开的网页需要刷新才能注入扩展。

验收分开报告：

- 服务状态：认证的健康检查成功、版本与 skill 就绪。
- 扩展状态：实际加载 0.13.0，悬停图片后出现 R 标志，点击可展开“在工作台打开 / 加入 Reframe”；点击工具栏图标打开工作台。
- 连接状态：打开工作台自动连接成功，「插件模型」能读取当前 Agent，选图后能显示参考图。

连接后在「插件模型」选择候选项，点击「验证并使用」才保存。该操作发送一次简短请求，会消耗少量模型额度；用户仅要求安装时，保留为手动步骤并说明尚未验证。

选择图片会打开或创建本机项目；首次安装验收到此即可。没有用户额外要求，不自动进行提示词逆向或生图，不消耗模型额度。未实际验证的项明确保留为待完成。

## 日常启动、升级和排错

**从无固定 key 的版本（v0.6.0 及更早）升级：** 扩展 ID 改为固定值，旧扩展不再获得连接凭据。升级服务后在扩展管理页移除旧 QC-Reframe，再加载新的 `.output/chrome-mv3`，并为新扩展确认权限。扩展内保存的本地偏好与未提交草稿重置一次；项目、历史结果、生图渠道与服务配置保存在 `.local/`，不受影响。一键安装的用户重新运行安装命令即完成服务升级。

源码安装升级到 v0.13.0，必须更新完整仓库并重启本机服务，再重新加载扩展、刷新工作台与网页。本机服务、启动器和扩展需要同时更新才能生效；只替换 Chrome ZIP 不够。服务重启会把未完成流程标记为中断，不自动重跑。已有项目、历史结果、配对与配置保留，无需手工迁移或重新配对，不修改 Codex 全局配置，也不自动归并已有重复项目。

1. 保存重要编辑；已有「重试保存」结果先完成保存，完全未落盘的图片仅保留在服务内存。等待任务完成或主动取消后，在原 `browser-extension` 目录执行 `npm stop`。由 `npm run bridge` 前台启动的服务请在原终端停止。
2. 保留本地改动与 `.local/` 数据，将完整仓库更新到 `v0.13.0`，确认 `node --version` 为 22.18 或更高，在 `browser-extension` 执行 `npm run setup`（从 v0.10.0 或更早升级必须重新运行：旧启动器指向已删除的 `scripts/manage.mjs`），再执行 `npm start`；核对 `npm run status` 为 `0.13.0`、`ready: true`。macOS 上 `setup` 会为已安装的 Chrome 与 Codex 注册启动器。
3. 重新加载原扩展，再刷新工作台和已打开网页，确认扩展管理页显示 `0.13.0`。从 v0.6.0 或更早版本升级时按上文先移除旧扩展、加载新的 `.output/chrome-mv3`；之后的升级重新加载原扩展即可。使用 ZIP 时，将本版 ZIP 解压到原扩展加载目录。不要清空浏览器数据。轻量端未提交草稿属于浏览器会话数据，不承诺跨浏览器重启保留。

按上述步骤停止旧服务并启动新版；已支持插件内重启的托管服务，也可在更新和构建完成后通过设置中心的本机服务重启按钮操作。从 v0.10.0 或更早版本升级到 v0.11.0 或更新版本时不能用重启按钮：旧服务要找的 `scripts/manage.mjs` 已删除，重启会失败且原服务继续运行，须在终端先停止再启动。任务、模型验证或 Agent CLI 操作执行中不可重启。按钮不下载更新、不重载扩展；服务离线时，已注册的 macOS Codex 启动器可在重新打开界面时启动，否则需终端运行 `npm start`。详见 [v0.13.0 升级说明](releases/v0.13.0.md#升级方式与数据)。

v0.7.0 至 v0.13.0 不新增权限；v0.10.0 删除网页逆向面板并移除 `scripting` 权限，升级无需确认新权限。v0.6.0 起新增 `nativeMessaging`（macOS 按需启动本机服务）与 `scripting`（打开网页逆向面板时注入面板脚本，v0.10.0 移除）权限，从 v0.5.0 或更早版本升级时按浏览器提示确认；从 v0.2.0 或更早版本升级时，需按浏览器要求确认自 v0.3.0 起新增的 `notifications`、`offscreen`、`alarms` 权限，分别用于任务与新版本提醒、可选提示音和后台检查。默认桌面通知静默，声音需在设置中心主动开启。系统通知关闭时仍可查看界面未读标记。

首次安装需一键安装的运行包或完整仓库，不能仅靠 Chrome ZIP 完成。会话正文索引在「选择对话会话 → 标题和正文」中按需建立；索引是本地可重建数据，清除后可重新建立，不删除 Codex 源会话或已提交任务的创作快照。

- 自动连接后在「插件模型」选择 Agent 和模型并点击「验证并使用」。这会发送一次简短请求，消耗少量模型额度；用户仅要求安装时，保留为手动步骤，不自动验证。不要通过修改 Codex 全局模型来修复插件兼容性。
- `model is not supported when using Codex with a ChatGPT account`：刷新插件模型列表，选择其他模型并验证。CLI 登录成功或目录中出现模型名称，都不等于实际调用成功。切换账号、登录状态或提供方后重新验证。
- CLI 接口不兼容：在「插件模型」所选 Agent 的管理区检查受影响功能、实际 CLI 路径和更新来源。有新版本时按原渠道升级，复查完成后重新验证模型，并由用户重试失败操作。不要反复提交同一个已知不兼容的任务，也不要把网络、额度或生图权限失败一概归因于版本旧。
- macOS 的 Chrome、Codex 已注册启动器时，电脑重启后打开 Reframe 即按需启动；否则复制界面显示的启动命令，或在安装目录（源码安装为 `browser-extension`）运行 `npm start`。不会配置开机自启。
- `npm stop` 停止脚本启动的后台服务，保留配对码和全部项目；任务运行中会拒绝停止。先在插件完成或取消任务。
- `npm run bridge` 前台启动，适合排错，用 Ctrl+C 停止。由原终端启动的服务也从原终端停止。
- 后台日志：`.local/logs/bridge.log`。配置：`.local/config/runtime.json`。这些文件及所有图片/Prompt 都已被 Git 忽略。
- `doctor` 失败：按输出处理 CLI、登录或 skill；可在明确替换路径后重新运行 `npm run setup`，不会清空项目。
- 端口冲突：确认服务所属目录；旧版本先停止再启动。不要杀死不明进程或删除 token 来尝试修复。
- 第一次启动被打断且留下 `.local/runtime/start.lock`：先确认没有启动命令还在执行，再移除该空目录，保留其他 `.local` 文件。
- 升级：完成任务 → 停止服务 → 获取目标版本 → `npm run setup` → `npm start` → 重新加载浏览器扩展 → 刷新工作台和原网页。一键安装的 v0.8.0 及以后版本在「设置中心 › 本机连接」升级；更早的版本完成任务后重新运行安装命令，再重新加载扩展、刷新网页。
- 插件内升级失败：卡片会说明失败阶段，以及是否已恢复旧版本；详细输出在安装目录的 `.local/logs/upgrade.log`。显示「未能自动恢复」或服务长时间离线时，重新运行一键安装命令即可完成或修复安装。替换中途浏览器启动器不会唤醒服务。
- 开发版（源码仓库）：`npm run dev:setup`、`npm run dev:start` 在端口 43197 运行开发版服务，使用仓库的 `.local/`；加载 `.output/chrome-mv3-dev` 中的 QC-Reframe Dev。它与一键安装的发行版互不连接。同一数据目录同时只能运行一个服务，仓库里的 `npm start` 需先 `npm stop`。源码更新后在 QC-Reframe Dev 的「设置中心 › 本机连接」点「重新构建并重启」，会构建开发版扩展、重启服务并自动重新加载扩展；依赖有变化时先运行 `npm run dev:setup`。
- 三层更新分别核对：Codex CLI 按实际路径及原渠道处理；Reframe 服务通过更新完整源码、构建并重启生效；浏览器扩展需重新加载，已打开网页还需刷新。本机服务重启按钮不会下载 CLI 或 Reframe 更新，也不会替代扩展重载。
- 网页仍显示旧 logo 或提示扩展失效：重新加载扩展后还需刷新网页。
- 提示词能生成但图片不能生成：先检查所选生图渠道。Codex 内置检查账户生图能力与额度；API/Magpie 检查地址、模型权限、额度及实际错误。Magpie 的 Gemini 404 尚未确认解决，目录可读取不代表模型可调用；不自动切换渠道或重复付费请求。

普通运行数据统一归入 `.local/config/`、`records/`、`images/`、`generation-outputs/`、`logs/` 和 `runtime/`。旧发布版的配置和记录可能直接位于 `.local/` 根部；更新后的服务会在启动时自动归位，配对信息及共享图片路径保留。备份时先停止服务，再复制整个数据目录；无需逐个整理文件。旧版根部 `start.lock` 若仍存在，也需先确认原启动命令已结束。
