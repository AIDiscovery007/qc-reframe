# 更新日志

[← 项目首页](../../../README.zh-CN.md) · [使用说明](../../README.md) · [GitHub Releases](https://github.com/AIDiscovery007/qc-reframe/releases)

功能变化、修复、升级说明和版本截图集中记录在这里。首页 README 保留产品介绍与安装使用方法。

后续待发布改动见 [unreleased](unreleased.md)。

最新版本：[v0.13.0 · 全部项目铺满主区、勾选即批量、macOS 插件内升级不再回滚](v0.13.0.md)。

| 版本 | 更新内容 | 详情 |
| --- | --- | --- |
| 0.13.0 | 全部项目页铺满主区、列表改为表格、底部悬浮翻页、复选框常驻且勾选即在分页旁出现批量操作并可跨页多选、macOS 插件内升级与设置内安装 Agent CLI 不再被隔离标记拦截 | [版本说明](v0.13.0.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.13.0) |
| 0.12.0 | 编辑区改为无限画布、等待与揭晓动效更平滑、节点重叠时层级正确、可删除画布上的结果并撤销、设置界面改用 coss 并可在设置内安装与登录 Agent、apikey.fan 上的 Seedream 改走网关异步任务且断线不丢图 | [版本说明](v0.12.0.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.12.0) |
| 0.11.1 | 刷新工作台时一次显示完整版面且停在原来的页面、已完成的结果读取图片时不再出现像素底板、异常回复给出明确错误、画廊首帧不再闪现空态 | [版本说明](v0.11.1.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.11.1) |
| 0.11.0 | 灵感板一张参考配多个主体、批量任务先全部逆向再统一生图、按钮旁直接切换逆向配置与生图渠道、OpenAI 兼容与 Gemini 渠道支持多个 Key、生图 API 被拒时显示原因、本机服务改为 TypeScript（需 Node.js 22.18+） | [版本说明](v0.11.0.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.11.0) |
| 0.10.0 | 新增灵感板（整组参考图各自逆向并生图）、工作台一次生成 1–8 张、工具栏图标直接打开工作台并移除轻量面板、批量完整复刻同时逆向 4 项、Agent 被限流时等待恢复而不是超时、图片上限统一为 5 MB | [版本说明](v0.10.0.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.10.0) |
| 0.9.4 | 各入口上传图片的格式与大小提示一致、暂时不能修改图片时替换参考图与互换主体立即提示、快捷面板与工作台的界面状态统一管理 | [版本说明](v0.9.4.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.9.4) |
| 0.9.3 | 多图主体有问题时扩展直接说明具体原因、与本机服务说法一致，重新生图时直接使用已保存的主体图 | [版本说明](v0.9.3.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.9.3) |
| 0.9.2 | 本机服务早于扩展时统一提示先升级、失败任务按运行它的 Agent 打开恢复入口、输入检查逐条提示且扩展与本机服务一致、Pi 安装升级并入共用 CLI 管理、刚打开的项目不再被晚到的同步切走 | [版本说明](v0.9.2.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.9.2) |
| 0.9.1 | 主体重演新增身材重建生成方式、主体重演支持动物与物品等非人物主体、版本回退后含不认识记录的项目仍能打开 | [版本说明](v0.9.1.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.9.1) |
| 0.9.0 | 设置中心检查更新与新版本提醒、完整复刻原图编辑、更易执行的复刻提示词与自动尺寸、按部位的外貌与朝向、认得出的角色地标与产品写出名字、生图渠道保存修复 | [版本说明](v0.9.0.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.9.0) |
| 0.8.1 | Claude Code 逆向与 CLI 管理、本机 Agent CLI 检测、可自定义的插件指令、逆向与生图只带任务所需的上下文 | [版本说明](v0.8.1.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.8.1) |
| 0.8.0 | 插件内检查与一键升级、失败自动恢复旧版本、签名的 Release、源码仓库开发版与发行版分开运行 | [版本说明](v0.8.0.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.8.0) |
| 0.7.0 | 一条命令安装与运行包、固定扩展 ID 自动连接、macOS Chrome 与 Codex 打开即启动、旧服务与失效启动器自动替换、中英文首页 | [版本说明](v0.7.0.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.7.0) |
| 0.6.0 | macOS Codex 按需启动本机服务、网页面板按需加载、本机服务 Agent 适配器与路由重构、扩展模块化瘦身 | [版本说明](v0.6.0.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.6.0) |
| 0.5.0 | Codex/Pi 逆向与 CLI 管理、自动连接、独立生图渠道、Magpie 工作流与尺寸适配、保存恢复 | [版本说明](v0.5.0.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.5.0) |
| 0.4.4 | 批量逆向并生图、持久队列与任务进度、操作栏响应式修复、CI 分级验证 | [版本说明](v0.4.4.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.4.4) |
| 0.4.3 | 逆向后自动生图、保留独立逆向与重复生图、预览控制不遮图、开发验证与证据复用改进 | [版本说明](v0.4.3.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.4.3) |
| 0.4.2 | 参考图默认在前、自定义图片排序、默认指令动态图号、开发工具归库与 UIUX 验证体系 | [版本说明](v0.4.2.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.4.2) |
| 0.4.1 | 共用生成操作栏、图标放大、风格自动判定与失败保护、创作和任务规则集中化、迟到响应修复 | [版本说明](v0.4.1.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.4.1) |
| 0.4.0 | 会话创作、已选置顶、标题与正文搜索、人物描述、CLI 兼容升级与恢复 | [版本说明](v0.4.0.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.4.0) |
| 0.3.3 | 提醒原地导航、工作台复用、输入原位保存、展开编辑器、十种提示音与本机服务重启 | [版本说明](v0.3.3.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.3.3) |
| 0.3.2 | 全局入口复用工作台、项目路径与版本独立记忆、草稿与导航优先级修复 | [版本说明](v0.3.2.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.3.2) |
| 0.3.1 | 固定工具栏与紧凑页头、动态推理强度、提醒复用工作台与初始化竞态修复 | [版本说明](v0.3.1.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.3.1) |
| 0.3.0 | 跨项目自由瀑布流、完成提醒、隐藏与跨窗口撤销、对齐双画布、浮层反馈与统一页头 | [版本说明](v0.3.0.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.3.0) |
| 0.2.0 | 画布与图条、拖拽提示词面板、轻量入口统一与草稿接续、人物和整体氛围提示词 | [版本说明](v0.2.0.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.2.0) |
| 0.1.26 | 路径下拉选择、提示词工具归位、统一生成主操作与显式通用风格入口 | [版本说明](v0.1.26.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.1.26) |
| 0.1.25 | 推挤式结果抽屉、可收起项目栏、统一输入区、蒙板关闭与按需帮助 | [版本说明](v0.1.25.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.1.25) |
| 0.1.24 | 统一任务指令、后台临时会话、项目列表、全局动效、留白画廊与悬窗交互对齐 | [版本说明](v0.1.24.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.1.24) |
| 0.1.23 | 全局精简冗余辅助文案，保留必要标签与状态反馈 | [版本说明与配图](v0.1.23.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.1.23) |
| 0.1.22 | 减少装饰线条与硬阴影，生成记录缩略图只切换结果 | [版本说明与配图](v0.1.22.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.1.22) |
| 0.1.21 | 多图重演、工具细查、通用预览与旋转、网页收集、分页搜索与隐藏管理 | [版本说明与配图](v0.1.21.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.1.21) |
| 0.1.20 | 宽版创作工作台与设置中心；本机 Codex CLI 检测和升级；历史原图对照；像素生图动效 | [版本说明](v0.1.20.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.1.20) |
| 0.1.19 | 任务并行；完整复刻纯文生图；双图路径使用最新上传主体；逆向提示词可编辑；图片共享存储与去重；运行数据分类收纳 | [版本说明](v0.1.19.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.1.19) |
| 0.1.18 | 更名为 QC-Reframe，全局替换 R 标志 | [版本说明](v0.1.18.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.1.18) |
| 0.1.17 | 插件独立选择并验证本机账号模型，附功能截图与 CLI 更新提醒 | [版本说明](v0.1.17.md) · [下载](https://github.com/AIDiscovery007/qc-reframe/releases/tag/v0.1.17) |
| 0.1.2–0.1.16 | 三条逆向路径、一键生图、项目记录、Raft 界面与动态避让等已有开发记录 | [早期迭代记录](early-versions.md) |

后续版本在本目录新增 `v版本号.md`，并将入口添加到表格顶部；需要发布的版本同步到 GitHub Releases。版本截图也保存在本目录。
