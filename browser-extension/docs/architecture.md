# Reframe 架构与维护边界

Reframe 保持扩展 UI、扩展后台、本机 bridge 三个执行环境。共享业务规则集中在明确的 module 中，界面保留导航、布局与效果，HTTP 入口保留鉴权、参数解析与执行装配。领域词汇见 [GLOSSARY.md](../../GLOSSARY.md)，产品约束见 [AGENTS.md](../AGENTS.md)。

```mermaid
flowchart TD
  App[工作台 App] --> Context[Creation Context]
  App --> Entry[Creation Entry Reader]
  App --> Reverse[Reverse Action]
  App --> Writer[Input Writer]
  Workspace[GenerationPanel] --> Hook[useGeneration]
  Hook --> Generation[Generation Session]
  Writer --> Client[扩展 client]
  Entry --> Client
  Generation --> Client
  Client --> Background[扩展 background]
  Policy[Operation Policy] -.-> Client
  Policy -.-> Background
  Background --> Bridge[本机 HTTP server]
  Bridge --> Projects[Project Store]
  Bridge --> Admission[Batch Admission]
  Admission --> Batches[Batch Store]
  Bridge --> Runtime[Task Runtime]
  Runtime --> Records[Task Records]
  Records --> Feed[已提交任务列表]
  Runtime --> Agent[逆向 Agent 注册表]
  Agent --> Codex[Codex adapter：每任务独立进程]
  Agent --> Pi[Pi adapter：每任务独立进程]
  Agent --> Claude[Claude Code adapter：每任务独立 claude -p 进程]
  Runtime --> Generation[Codex 或 API 生图]
```

## 创作上下文

`lib/creation-context.ts` 的 interface 包括 reducer、上下文解析和输入 writer。它集中保存此前散落在 App 闭包中的优先级与失效规则，减少跨函数追踪状态的成本。

- `CreationState` 只含未提交的任务指令、各路径显示的版本与输入 revision。未提交指令只在工作台内存中，以 `projectId:mode:version` 隔离，优先于对应当前输入与历史快照。当前输入仅用于当前版本或尚未逆向的输入；历史版本使用当次参考图，缺图不回退到别的版本。
- 主体重演的生成方式 `variant` 与任务指令同源：当前版本取当前输入，历史版本取任务快照 `reenact.variant`，缺省为默认方式；与已完成版本不同时 `variantStale` 使提示词失效。writer 只为主体重演发送 `variant: "figure"`，bridge 的项目输入与逆向受理经 `lib/creation-modes.ts` 的 `admitInput` 校验并冻结，`agent.ts` 按方式切换任务说明，图片与生图不变。
- 没有 `referenceIndex` 的旧输入按主体在前解释，主体数取 `subjectShape`：只数本路径接受的主体，完整复刻、会话创作里残留的主体图不占图号。图条编号与改序用同一 module 的 `orderedImageIds`/`moveImage`，参考图称呼用 `referenceLabel`（主体重演与多图重演称参考模板），上传压缩、主体数量、用途与字数上限取 `LIMITS`。
- 外部较新 `inputRevision` 使该项目的未提交指令失效；本地保存只清理对应当前版本的指令，保留历史版本的指令。提示词正文编辑继续由独立草稿管理。
- `createInputWriter` 同步防重入，发送输入 revision，并在响应到达时核对上下文对象身份和导航 revision。检查通过与 commit 回调在同一段同步执行中完成，不能在两者间再插入 `await`。
- writer 丢弃旧响应只影响界面接收。服务端可能已经成功保存；后续重新读取项目按服务端 revision 恢复，不伪造撤销。

不把所有 UI 状态塞入领域 reducer，但每个工作台界面的状态只有一个所有者。`lib/surface-store.ts` 的 `createSurfaceStore` 持有 `SurfaceState`：创作 reducer 状态、选择与项目、历史引用快照、提示词草稿、服务与渠道状态、视图开关等；`deriveSurface` 只从该状态推导模式、当前上下文、能否开始（`blocked` / `generationBlocked`）、模式选择是否可用（`modeDisabled`）与逆向动作，界面和 module 读同一答案。`lib/creation-surface.ts` 的 `createCreationSurface(io)` 把 store 与下表 module 装配成一个 interface：用户可做的每个动作（打开、选版本、改指令、逆向与取消、删除项目、保存提示词等）和各效果的主体（返回 cleanup）。`entrypoints/popup/App.tsx` 用 `useSyncExternalStore` 订阅、在 effect 中调用 surface 方法并布局；布局、焦点、媒体查询与 portal 目标留在 React。

| module | interface | 职责 |
| --- | --- | --- |
| `lib/surface-store.ts` | `createSurfaceStore(initial)` → `getState / subscribe / update / derived / dispatch / drawer / setMode / recordJob / reloadLibrary / scope` 与 revision ref | `update` 立即生效并通知订阅者，所有键都未变时不通知；`derived()` 按状态对象记忆。`scope()` 捕获当前显示版本的上下文身份与 selectionRevision：离开该版本（即使随后返回）或开始新的导航后，旧操作不再提示或提交。项目模式按项目保存，无项目时用偏好中的模式。 |
| `lib/creation-surface.ts` | `createCreationSurface(io)` → `store / inputs / start / pollHealth / ensureProject / hydrateInput / restoreReference / saveProjectView / open* / saveMode / selectVersion / changeInstruction / reverse / cancel / applyGeneration / deleteProjects / savePrompt …` | 界面初始化完成前打开提醒明确报错；删除项目期间暂停轮询采用，成功后清除被删项目的模式、未提交指令与引用并重载列表，失败 reject 给确认框；提示词保存由 store 的 `savingPrompt` 锁防重入，失败保留编辑；项目选择只在恢复完成后保存，失败时提示。 |
| `lib/surface-sync.ts` | `createSurfaceSync(store, io)` → `start / dispose / openNotice / openTask / openProject / openWork / navigateReminder / navigateHandoff / onHashChange` | 启动顺序为项目视图、初始 query 入口（提醒或交接）、轮询建立、最后消费 hash；初始化完成前 toast 明确报错，任务中心则静默等待。改变打开项目的导航都在这里：`openProject`（项目列表/侧栏，丢弃已载入输入并重新水合，是陈旧窗口的显式恢复路径）；`openWork`（画廊，失败 reject 给画廊）与提醒共用同一段版本 commit。没有入口参数打开的工作台首次轮询采用全局选择（最近从网页打开的图片）；导航递增 selectionRevision，commit 后进入 ownContext，不再采用全局选择，所以晚到的旧轮询不能覆盖刚打开的项目。页面视图为 `SurfaceView` 单值（`editor / history / gallery`）。 |
| `lib/service-health.ts` | `pollServiceHealth(store, io, projectId)` → cleanup | 健康轮询（忙碌 2s、空闲 10s）、连接/Agent/模型状态与服务版本，早于扩展的服务只读版本、不读其他字段；项目 revision 变化才带已保存 revision 重取项目；`projectRevision` 防止旧轮询覆盖新的本地变更，生图设置 token 过期的读取整体丢弃。 |
| `lib/generation-settings.ts` | `createGenerationSettings({ request, query, publish })` → `save / apply / token / current` | 渠道设置写入与健康轮询串行：写入替换 token，之前或期间开始的轮询被丢弃。 |
| `lib/project-inputs.ts` | `hydrateProjectInput`、`restoreJobReference`、`inputConflict`；`projectInputActions(store, io)` → `save / uploadReference / rotateReference / chooseSessions / changeSubjects / swapImages` | 按 inputRevision 水合一次，显式重开（`reload` 递增）时即使 revision 相同也重新水合；其他窗口提交了更新时报冲突而不静默替换。对持久输入的每次改动都经 `save` 交给 `createInputWriter`：未给出的字段沿用该路径当前输入；主体数按 `subjectShape` 取实际发送的图片数（与 bridge 一致），据此收回 referenceIndex 并改写未编辑的默认任务指令。失败只在用户仍看着发起时的输入（`store.scope()`）才提示，被取代的保存、替换与互换不在另一张图上报错；输入忙或被阻止时，替换与互换明确提示「当前无法修改图片，请稍后重试」，不静默忽略。 |
| `lib/project-visibility.ts` | `projectVisibilityActions(store, io)` | 隐藏/恢复与隐藏范围切换；只采用服务端确认的 ID，响应不替换请求期间新打开的项目。 |
| `lib/prompt-export.ts` | `promptMarkdown(job)` | 附图顺序取任务冻结的 referenceIndex，旧记录保持主体在前、参考最后。 |

module 不持有渲染快照：执行时从 store 读取最新状态，经 `update` 写入；导航与响应归属用 store 的 revision ref（`selectionRevision`、`projectRevision`、`visibilityRevision`）与 `scope()`。

`lib/creation-entry.ts` 的 `createEntryReader({ request, query, revision })` 只读取 handoff 或提醒任务。`read(entry, accept)` 捕获界面的 selectionRevision，在每次异步返回、继续读取和同步交付前检查归属；surface sync 每次导航（含 unread 与无效 ID）递增 revision，`dispose()` 时一并释放 reader，使在途及后续读取失效。handoff 只含项目引用与模式，不带图片数据或草稿：先交付 `handoff-source`，再读取该项目的当前引用交付 `handoff`；引用失败保留来源和 selection.error，未保存与空来源保持不同状态。提醒按任务 ID 读取任务及项目引用，一起交付。reader 不修改调用方对象、不写输入；surface sync 负责 settings/tasks 路由、版本及结果抽屉。

`lib/reverse-action.ts` 的 `deriveReverseAction` 消费 resolveCreation 的结果，统一五模式的提示词失效、错误提示优先级、逆向/连续动作资格和 reenact payload，不重复输入回退规则。`deriveSurface` 用尺寸继承（`chainTargetSize`）提供 sizeValid，保留 Magpie 像素尺寸和普通比例校验；`submitReverse(store, io, generate)` 只在对应动作可用时（`reverseSubmission`）提交当前显示的输入：任务指令、sessionIds、图序、inputRevision，以及连续生图的语言与尺寸（Magpie 用像素尺寸，其他渠道用比例）；点击到响应期间持有提交锁。任务总是记入所属项目，只有用户仍看着发起时的输入才打开新版本或显示失败。`createReverseCancellation` 按任务同步加锁，点击时捕获的任务只取消一次，其他任务仍可取消。持久输入 writer 与 generation-session 的所有权不变。

`lib/use-input-operation.ts` 为 CanvasWorkspace 统一输入操作的同步防重入、忙碌与错误、上下文 revision 和 React cleanup。读取完成后先检查操作归属，再调用已有保存入口。`run(save)` 把 `current` 与 `adopted` 交给 `save`：调用方把 `adopted` 作为输入变更的 `onSaved` 传给 `project-inputs`，后者在提交的同一段同步代码里、画面切到保存产生的版本之前调用它，因此用户自己的保存把历史版本切到新输入时仍算这次操作的成功，选择与焦点回调照常执行。离开再返回同一上下文也会使旧操作失效，旧结果不能释放新操作的占用或提交保护。失败释放编辑锁但保留提交阻止，成功重试或明确移除恢复可用性。

组件保留图片校验与尺寸、多图元数据、选择、焦点和旋转错误传播。输入操作的 availability 经 `onAvailability` 交给 surface store（`setSubjectAvailable`，按组件渲染时的上下文键）。hook 不保存输入、不取消已经发出的写入；`creation-context` writer 仍是唯一持久输入写入入口与 CAS 协调者。

## 共享生图行为

`lib/generation-session.ts` 提供 `generationReadiness` 和 `createGenerationSession`；`lib/use-generation.ts` 是 React adapter。工作台结果区经它取得资格判断、提交参数、取消、同步防重入、失败状态、图片及参考快照读取。

每个挂载中的提示词版本有自己的生图会话。图片读取用序号丢弃迟到结果；版本离开后不再更新其展示，但已经提交的请求仍通过原版本 onUpdate 更新数据、onRequestState 收尾原抽屉。清理当前历史图片定位属于独立 onViewUpdate，仅允许原挂载生命周期、创作上下文及导航轮次仍有效时执行，离开再返回也不能接收旧请求的视图动作。关闭界面不取消本机任务。实际布局、抽屉、语言、尺寸控件与图片操作留在各自组件中。

这个 seam 目前只有工作台一个 UI adapter；不引入通用表单框架或全局事件总线。

完整复刻原图编辑的共同规则在 `lib/recreate-edit.ts`，bridge 与界面共用：

- `sanitizeEditProfile` 清洗 Agent 输出，由 `agent.ts` 的 `parseResult` 仅对 recreate 调用。
- `normalizeEditRequest` 在受理时校验修改项并冻结快照；`editPrompt` 拼装编辑提示词；`referenceAspectRatio` 把参考图尺寸化为紧凑比例，`bridge/reference-ratio.ts` 读取 EXIF 校正后的尺寸。
- 界面只用它预览提示词、判断能否提交；`generation-session` 的 `editable` 资格与 `act(…, edit)` 负责发送，`RecreateEditDialog.tsx` 只管填写，`background.ts` 用 `validEditRequest` 做形状检查。

自动衔接与批次的生图参数白名单不包含 `edit`，因此保持文生图。

## 逆向 Agent

`bridge/agents.ts` 是逆向 Agent 的 seam。`createAgentRegistry({ dataDir, adapters })` 校验并登记 adapter，持久化当前选择（`agent-settings.json`，原子替换），向界面提供 `view()` 目录（ID、名称、当前模型、是否可安装及最近一次检测到的 CLI 安装情况），`detect()` 供 `GET /agents?detect=1` 在本机检查所有 adapter 的 CLI（只看安装与版本，不查询更新），未检测或检测失败为 `null`（未知），不等同于未安装；并以 `frozen(snapshot)` 按任务冻结的 `modelSettings.agent` 解析执行者：缺少字段按 `LEGACY_AGENT`（Codex）解释，未登记 ID 明确失败，不回退到当前选择。Agent 只在 `bridge/agent-catalog.ts` 定义一次：ID、名称、指定可执行文件的环境变量（`bin`，setup 保存，各种启动方式都传给服务）、CLI 登录与设置目录的环境变量（`config`，浏览器按需启动器转交，setup 不保存）和按需加载的 adapter module。`builtinAgents()` 按目录顺序加载各 module 的 `createAgent(context, override)`，`service-control.ts` 的 `runtimeKeys`/`launcherKeys` 也由目录派生，因此新增本机 Agent 是一条目录项加一个 adapter module：

```js
// agent-catalog.ts
{ id: "my-agent", label: "My Agent", bin: "MY_AGENT_BIN", config: ["MY_AGENT_HOME"], load: () => import("./my-agent.ts") }
// my-agent.ts
export async function createAgent({ cwd, dataDir, configDir, compatibility, resetSessions }, { models, cli } = {}) {
  return { models, cli?, run, compatibility? };
}
// run({ input, schema, instructions, cwd, dataDir, signal, onProgress, modelSettings, probe }) → { text }
// models：createModelStore 实例（目录、验证、选择、busy、close）；cli 可选，提供 install 时界面显示安装入口
```

`override` 是 `createBridge({ agentOverrides: { [id]: { models?, cli? } } })` 传入的替身，测试以此替换模型存储或 CLI 管理，生产为空。CLI 缺失、无法启动或输出无法识别等需要处理 CLI 的失败由 `agent-process.ts` 的 `cliFailure` 标记 `recovery: "cli"`，任务记录与界面据此打开该 Agent 的 CLI 管理，不依赖文案。`tests/agent-contract.test.mjs` 对目录中每个 Agent 检查这份合同（目录唯一、设置键被保存与转交、按目录装配、CLI 缺失时指向 CLI 管理），新增 Agent 自动纳入。

`bridge/agent.ts` 只构造 Alchemy 输入、图片顺序和输出合同，再调用冻结 adapter 的 `run`，不认识具体 Agent。图片取证工具按本次输入的图片提供，都复用 `inspection.ts`：Codex 为 dynamic tool；CLI Agent 共用 `reframe-tools.ts`，它按私有任务清单（`skill-resources.ts` 的 `taskResources`，含图片、技能资料与该 Agent 的图片上限 `limits`）定义两个工具，支持 MCP 的 Agent 以 `node reframe-tools.ts <清单>` 作为 stdio MCP 服务启动（Claude Code），有自己工具接口的 Agent 注册同一组 `tools` 并转发到 `call`（Pi 扩展）。新增支持 MCP 的 Agent 直接复用该服务，不另写工具。`reverseInstructions()` 把受理时冻结的插件指令接在 Reframe 逆向规则之后、放进 `<plugin-instructions>` 边界并声明其优先级低于本次任务指令；三个 adapter 都以这段 `instructions` 构造系统提示，因此插件指令覆盖全部 Agent 与路径，不进入用户输入项。`plugin-instructions.ts` 读取随插件分发的 `plugin-instructions.md` 与私有覆盖 `config/plugin-instructions.md`，`GET/POST /plugin-instructions` 仅供扩展使用，保存在服务 mutation lock 内按 revision 拒绝旧版本并原子替换。`codex-agent.ts` 是 Codex adapter（app-server JSON-RPC，也供模型验证与 Codex 内置生图复用）；Codex 启动时查询账号工作区线路超时、输入尚未发给模型时，由 `codex-rpc.ts` 的 `retryCodexStartup` 换新进程重试一次，逆向、模型验证、内置生图与受理时读取生图设置共用，`turn/start` 发出后的失败不重试；Codex 单次运行上限 15 分钟（模型验证 90 秒），长于 Codex 0.173 静默等待 429 的约 10 分钟；`models.ts` 为每个 adapter 独立保存模型选择，切换不改动全局 CLI 设置或凭据。扩展端 `lib/agents.ts` 只校验 ID 格式并构造 `?agent=` 查询，支持哪些 Agent 由 bridge 注册表决定；界面名称来自目录，不再硬编码 Codex/Pi。设置未完成（未选模型或 Codex 缺失）时，`lib/use-agent-detection.ts` 请求检测；`missingAgentCli`/`setupNotice` 只在所选 Agent 的 CLI 被检测为缺失时列出已安装的其他 Agent，由用户在卡片上切换，不自动改变选择。

Codex 逆向、内置生图与模型验证在每次新建、结束即删除的私有空目录中运行（`agent-process.ts` 的 `withPrivateFolder`，Pi 与 Claude Code 的任务和模型目录同样如此）。`thread/start` 以 `baseInstructions` 替换 Codex 自带的基础提示词，内容只有 Reframe 任务说明和所选路径的技能快照；参考资料经 `alchemy_read_reference` 按快照内的名称读取，不再发送 skill 输入项。`config` 只为本次线程叠加 `ISOLATION`：不读项目 AGENTS.md，不附权限、环境、协作模式与 Apps 说明，关闭技能目录、网页搜索、子 Agent、插件、Apps、浏览器、hooks、shell 及其启动时的 shell 环境快照、文件看图与向用户提问，生图只在内置生图线程开启，并把当前生效配置里的每个 MCP server 设为 `enabled: false`（按表写入，名称可含点）；不写 `~/.codex`。CLI 没有开关的部分仍会进入上下文：用户全局 `~/.codex/AGENTS.md`，以及模型目录固定的 code-mode 工具（`exec`/`wait`、apply_patch、时钟、MCP 资源列表等；sandbox 只读，且没有可用的 MCP server）。模型目录也在私有目录读取，使账号上下文与逆向一致，不受 bridge 目录的项目设置影响。内置生图的 `baseInstructions` 只有 Reframe 生图规则，输入只有已确认提示词、排除项和按受理顺序的图片，不发送 skill 输入项，也不提供 Reframe 工具；生图的账号与模型上下文同样在私有目录读取。兼容性检查要求 `thread/start` 支持 `baseInstructions`，缺失时禁用逆向与内置生图，模型列表不受影响。

`bridge/agent-process.ts` 是 Pi 与 Claude Code 共用的 CLI 子进程 module：一次 `runAgentProcess` 从启动到进程退出才结束，取消、超时、128 MB 输出上限、无法解析的输出行或 adapter 回调抛错都先 SIGTERM、1.5 秒后 SIGKILL，并只报告第一个失败；stdout 按行解析为 JSON 事件（含末尾无换行的一行），没有事件回调时原样返回；stderr 只保留最后 16 KB；进程提前退出导致的 stdin EPIPE 不算失败。取消、超时、超限、格式无法识别与无法启动的提示按 adapter 名称套用同一模板，后两者与可执行文件缺失都标记 `recovery: "cli"`；退出码交给 adapter 判断，可执行文件定位与环境变量也留在 adapter。

`bridge/agent-gate.ts` 是每个 Agent 的模型会话闸门，注册表（`agents.ts`）为每个 Agent 建一个，`agents.gate(id)` 取得。逆向在 `runAgent` 调用 adapter 前、Codex 内置生图在 `launchGeneration` 申请生图槽位前经 `withAgentSession` 等待一个位置：同一 Agent 同时最多 `MAX_AGENT_SESSIONS`（4）个会话，另有会话在跑时新会话与上一次启动至少间隔 `AGENT_START_SPACING_MS`（2 秒）；`interactive`（手动逆向、手动生图与手动逆向后的自动生图）先于 `batch`（批次与灵感板），同级先进先出，等待中取消即出队，不中断进行中的会话。server 按任务快照的 Agent 与 `batchId` 传入闸门和优先级；模型验证不经闸门。adapter 在输入发出时和收到 Agent 的每个事件时调用 `session.heard()`（Codex 为本线程的每条通知，Claude Code 与 Pi 为每行事件）；`AGENT_SILENCE_MS`（2 分钟）内没有事件即为停滞：阶段改为「<Agent> 长时间没有响应，可能被限流，正在等它自动重试…」，该 Agent 暂停启动新会话，再有事件时恢复原阶段并放行，会话结束也解除。依据：Codex 0.173 收到 429 后不发任何通知、静默等待约 10 分钟才重试；正常会话两次事件最长间隔约 54 秒。等待的逆向阶段为「排队中：等待 <Agent> 空位…」或「排队中：<Agent> 可能被限流，等它恢复后再开始…」，生图为 `QUEUED_STAGE`，拿到位置后改回连接阶段。

`bridge/pi-agent.ts` 管理 Pi 的参数、RPC 交互、工具就绪信号、模型目录与错误；`pi-extension.ts` 只把 `reframe-tools.ts` 的本次图片取证及技能资料读取注册为 Pi 工具。图片操作复用 `inspection.ts`，没有第二套裁切规则。Pi 不提供 Codex 的 OS sandbox，因此通过禁用默认工具、个人扩展和上下文文件限制模型可调用能力；该限制不声称隔离 CLI 自身或模型服务。

`bridge/claude-agent.ts` 每个任务启动一个 `claude -p` 进程（stream-json 输入输出），只使用 Claude Code 文档列出的参数：`--setting-sources ""` 不加载用户、项目和本地设置（因此不运行 hooks、不读 CLAUDE.md，也不使用设置文件中的 `apiKeyHelper`/`env`），`--tools ""` 关闭内置工具，`--strict-mcp-config` 只加载本次 `--mcp-config`，`--allowedTools` 只放行 Reframe 两个工具，`--no-session-persistence` 不保存会话，`--json-schema` 约束结果。本次任务的 stdio MCP 服务是 `reframe-tools.ts`，只从私有任务清单读取本次图片和技能资料；adapter 在清单中写入 Claude 的图片上限（单边 2000px、单图约 3.75MB），取证输出据此缩小；图片按图序内联在用户消息中。启动后核对 `system/init` 的工具与 MCP 状态，出现预期外工具或 Reframe 工具未连接时明确失败；响应模型与所选模型不符时停止。账号上下文取自 `claude auth status --json`、`-p` 模式下优先生效的环境凭据（API Key、令牌、Bedrock/Vertex/Foundry 变量，只进入单向哈希）、所选云服务共享凭据文件的元数据与实际可执行文件，变化后要求重新验证。子进程不继承启动 bridge 的 Claude Code 会话：`CLAUDE*`、`AI_AGENT`、`MCP_*` 命名空间内只保留登录、提供方与证书设置（`SETTINGS_ENV`），宿主会话的身份、邮箱、消息通道、推理强度和工具开关都不传入；另设 `DISABLE_AUTOUPDATER` 与 `CLAUDE_CODE_DISABLE_AUTO_MEMORY`。CLI 仍固定附带 Agent SDK 身份行，以及环境（cwd 为任务临时目录）、模型与日期提醒。CLI 没有文档化的模型列表命令，模型目录因此读取 stream-json 的 initialize 握手（官方 Agent SDK `supportedModels()` 的同一来源），读取目录不调用模型。

界面的失败恢复由 `lib/recovery.ts` 决定：`recoveryTarget(message, { agent, recovery })` 返回 `{ section, agent? }`，`section` 只有 `cli`、`models`、`generation`、`connection`。失败任务记录保存的 `recovery` 优先于文字；文字规则只点名 Codex（内置生图、会话与 app-server），其余 Agent 由任务冻结的 Agent（旧记录为 Codex）给出，没有任务时打开当前所选 Agent。设置链接与 handoff 用 `recoveryTargetFrom` 校验，只接受这四个 section 与合法 Agent ID；旧链接的 `pi-cli`、`claude-cli` 转为对应 Agent 的 `cli`。新增 Agent 不需要修改恢复规则或设置入口。

任务和排队批次冻结逆向 Agent/provider/model/推理参数与插件指令（批次视图不公开指令正文）；自动生图另冻结所选生图渠道、模型及 API 配置。两阶段仍由既有 Task Runtime 和 Batch Store 调度，取消、保存失败及重启恢复使用原规则。会话正文读取独立使用 Codex，只把既有显式快照交给所选逆向 Agent。

CLI 管理由 `cli.ts` 的 `createCliManager` 统一执行：检查更新、一键安装或升级、并发保护、复检、失败后清除模型信任与清理提示。`cli.ts`（Codex）、`pi-cli.ts` 与 `claude-cli.ts` 只提供各自的 product：识别安装来源、查询版本、固定参数的升级方式，能安装缺失 CLI 的再提供 `canInstall`（目前只有 Pi）；新 Agent 接入 CLI 管理只写这一份 product，不另写状态机。`/cli/*?agent=<id>` 与 `/models?agent=<id>` 显式指定已登记的管理目标；省略时兼容 Codex。哪些操作不能同时进行只由 `bridge/service-gate.ts` 判断：`gate.assert(operation)` 在操作开始时读取当时的占用（Agent CLI 安装更新、模型验证、进行中的工作），不能开始时以 409 给出该操作唯一的原因；路由与受理 module 不再各自比较占用谓词或手写报错。安装更新与任务、模型验证全局互斥，完成后只清除对应 Agent 的模型信任；Codex 更新还复查兼容性并重建会话读取器。

Pi 新安装使用固定官方 npm 包、私有暂存目录和禁用生命周期脚本的安装参数；验证成功后原子替换当前安装指针。外部 npm 安装先核对包身份、真实入口和运行时；具备原生自更新能力时调用原 CLI 的固定 `update --self --no-approve`，由 Pi 从自身安装位置确定原 prefix，不把资源包更新当作 CLI 升级。不支持原生自更新时仍仅允许已验证 npm manager 的原 prefix 更新。更新后复检路径、版本与 Reframe 接口；失败或取消时，已发生部分替换也须清除旧模型信任。App 或无法确认来源的安装不自动覆盖。Claude Code 只对官方安装器的 `~/.local/bin/claude` 入口（指向 `versions/<版本>`）运行固定的 `claude update`；npm、Homebrew、桌面 App 与自定义安装只显示原渠道的更新方式，并以 npm `stable` 标签作版本参考。管理操作不接受任意命令或路径，也不读取或复制登录凭据。设置中的管理目标独立于已保存的逆向 Agent；CLI 恢复入口（`section=cli`，可带 `agent=<id>`）只定位管理区域，不切换已保存的 Agent。

## Bridge 装配

`bridge/server.ts` 只负责启动恢复、鉴权与 Host/Origin 校验、mutation lock、逆向启动（`launchJob`）、生图启动（`launchGeneration`）及各模块装配。路由按职责拆分到 `bridge/routes/`：`service.ts`（健康、会话、Agent/模型/CLI 管理、生图设置、重启）、`projects.ts`（项目、图库、批次、任务 feed）、`boards.ts`（灵感板与运行）、`jobs.ts`（任务读取、提示词、生图与文件操作）。每个路由模块签名为 `(request, app) → handled`，`app` 是 server 显式传入的依赖集合，没有全局状态。`bridge/http.ts` 拥有请求体读取、图片文件头检查（`checkImage`）、主体解码及错误映射；五条创作路径接受哪些输入、各项上限、图序与旧记录解释由纯 module `lib/creation-modes.ts` 拥有，它是输入判断的唯一来源：逆向受理、批次预检、项目输入保存与生图在写入或运行 Agent 前调用 `admitInput`（只有新进入的参考图检查 5 MB，已保存的不再复查；`stored` 计入代替发送的已保存主体），主体列表（`admitSubjects`，草稿可为空或待上传）、图片 data URL 的格式与编码（`admitImageDataUrl`）、生成方式（`admitVariant`）、路径是否接受主体（`takesSubject`）、通用风格能否生图（`isGenericStyle`/`admitGeneration`）都在这里判断；读取旧任务与输入用 `readSnapshot`，`agent.ts` 按 `reverseIntent` 选择任务说明，`agent.ts`、`generation.ts`、`image-api.ts` 用 `orderImages` 编号附图，生图渠道发送前的附图复查用 `attachmentProblem`，提示与受理时相同；`bridge/batch-scheduler.ts` 拥有批次公开视图与空闲时启动下一项的泵，停止条件由 server 注入。

`bridge/job-admission.ts` 拥有任务受理：手动 POST `/jobs`（`fromRequest`）与批次条目（`fromBatchItem`）返回同一种受理记录，冻结路径输入、项目与参考图、Agent 与模型、插件指令、自动生图设置、任务编号，以及新版本是否成为项目当前版本（`becomesCurrent`/`pinCurrent`）。受理不写任何东西；`launchJob` 只读这份记录保存图片与任务、记录当前版本，再运行 Agent 与自动生图。两个入口从受理到启动都持有 mutation lock，受理时读到的项目状态在启动时仍然成立。手动启动的检查、提示与顺序不变；批次条目使用受理时保存的参考图资产、任务指令、Agent、插件指令、生图设置与任务编号，只在输入版本与参考图都未变化时成为当前版本，启动时只复查 CLI 与模型验证状态、项目是否存在、生图渠道与技能文件。

`bridge/generation-admission.ts` 拥有生图受理，与任务受理同形：手动 POST `/jobs/:id/generations` 与逆向后的自动生图都经 `admit(job, body, options)` 返回一份记录，冻结语言、提示词与排除项、原图编辑、比例、渠道配置与尺寸、图序、参考图路径以及主体。受理只读不写；任务已保存的主体与多图主体按资产引用附加，只读一次确认仍存在，不重新编码或复查；本次发送的主体解码一次，由 `launchGeneration` 保存。`launchGeneration` 只读这份记录保存主体、写入 generation、保留运行占用并执行。手动生图可带 `count`（1–8，`admitGenerationCount`）：主体只保存一次，n 条记录一起写入并保存一次（全部受理或全部不受理），之后各自占用、执行与落盘；张数大于 1 时每条记录带 `group: { id, size, index }`。受理不看同时在跑多少张：每张执行时先在 `bridge/generation-queue.ts` 的全局生图队列等一个槽位（服务同时最多 8 个生图调用，`MAX_GENERATION_CALLS`），调用结束即释放。队列两级优先：`interactive`（手动生图与手动逆向后的自动生图）先于 `batch`（批次条目的自动生图），同级先进先出，不中断进行中的调用；等待中取消即出队。Codex 内置生图先在 Codex 的 Agent 闸门等到会话位置、再申请槽位，优先级相同：等会话的图片不占槽位，手动图片在两处都排在批次图片之前。等槽位的记录仍是 `running`，阶段为 `lib/generation-groups.ts` 的 `QUEUED_STAGE`（「排队中」），保存时按当时空位写入，拿到槽位后改为连接阶段；取消、重启标为失败、任务 feed、提醒与图片回收不区分排队与调用中。组的读取、进度与状态由 `lib/generation-groups.ts` 统一推导，界面、任务中心、任务 feed 与提醒共用。自动生图沿用逆向受理时冻结的渠道、尺寸与提示词快照。

bridge 只接受本机 Host；带 Origin 的请求必须是已批准的扩展 Origin，不带 Origin 的本机客户端（例如后续 CLI）凭 `.local/config/token`（`0600`）中的 Bearer token 调用同一 HTTP interface，不需要另一套服务。

## 生图渠道

`bridge/generation-preparation.ts` 统一独立生图、连续流程及批次的渠道选择、Codex context 读取、渠道尺寸校验、尺寸快照与依赖检查。`prepare` 为新请求选择配置并计算快照；已受理配置及尺寸直接复用，`restoreBatch` 保留旧批次尺寸的既有解释并检查凭据快照，不重新归一化。Magpie 舍入算法仍归 `lib/image-size.ts`。`check` 按原配置复查目录或 Codex 生图能力；原 Magpie 模型下架时自动生图失败，保留已提交提示词，不读取当前渠道替代，也不创建 generation。

选项校验与准备、依赖检查分开，保留各入口的校验顺序：批次预检没有语言字段，同键受理恢复先于当前依赖检查；手动生图先检查任务和提示词资格，在准备之前按路径规则受理主体（含 data URL 格式与编码），在准备之后解码并检查图片文件头，再检查依赖；保存主体与保留运行占用在受理之后由 `launchGeneration` 完成。Codex context 异步读取后重新检查取消、CLI 和模型验证状态。HTTP 与任务编排继续拥有素材、图序、提示词、取消检查及提交点，准备模块不写入输入或调度任务。

Magpie 是新增 API 网关入口，`magpie.ts` 只负责本机地址规范化、应用身份与只读目录，不实现厂商路由。`/image-models` 仅供扩展页面连接：验证 `/api/hello`，读取 `/v1/models`，筛选 kind=image 且 output 包含 image，返回有限安全字段。禁止远程地址、地址内凭据与重定向；目录大小和耗时有界。健康状态与受理共用配置完整性规则，Magpie 无需供应商 Key；受理时确认完整模型仍在生图目录，失败不自动选其他模型。

Magpie 文生图使用 Images JSON generations，附图使用 multipart edits，沿提示词版本的图序重复发送 `image[]`，固定 `n=1`。目录 input 元数据不作为 edits 的硬门禁，也不代表真实附图能力已验证。手动、连续和批量均固定受理时的渠道、模型、素材与尺寸。`imageSize` 独立于旧 `aspectRatio`，保存正有限的用户请求意图；共享 `lib/image-size.ts` 按明确模型族计算 `submittedImageSize`（null 表示默认）及 `sizeRule`。GPT Image 2/2.5 Flare/Sunburst 在合法格点中综合对数比例与面积距离取最小值；Gemini 限于网关十比例并以像素载体传递，未知模型和无效数值使用默认。前端按模型提供预设，后端独立计算归一化字段，不信任客户端提交值；连续流程和批次在受理时冻结并跨阶段复用，历史及旧在途任务不重算。实际网络请求只使用冻结的提交值，默认省略 size；拒绝跨渠道混用字段。历史保留请求模型、可选网关返回模型、sizeMode（gateway-default/explicit）、请求 imageSize、submittedImageSize/sizeRule 与解码得到的实际 outputSize，不转换、裁剪或拉伸输出。请求复用受限 URL 下载和严格图片解码。连接成功不等于真实生图验证；具体模型的附图、尺寸和权限需要实测。既有直连配置不迁移、不删除，已受理任务按原快照继续。取消只保证 Reframe 终态与停止后续操作，不保证上游撤单或免计费。

`generation-output.ts` 在图片与任务记录均成功提交前保留模型返回的字节；写图片前先原子保存 `generation-outputs/<generationId>.json`，独立关联任务、图片 hash 与输出元数据。即使终态和失败补写连续失败，启动也先按关联恢复 resultSavePending，再回收图片；所有回收入口保护关联引用。恢复索引损坏或所指任务文件损坏时停止启动并保留原件；已取消、已删除或已完成任务不复活。图片写入或终态保存失败，任务为 failed；`POST /jobs/:jobId/generations/:generationId/save` 只重试保存原输出，不调用模型、不新增 generation。失败不清除恢复项，保存成功、取消或删除后释放；尚无磁盘图片时仅服务内存可恢复。任务记录存在未提交写入时也禁止图片回收。

`bridge/image-settings.ts` 原子保存渠道与各 API 渠道的 Key 列表（`version: 2`，`0600`）：每个 Key 有 id、名称、地址、密钥、模型（`catalog` / `manual`）与目录读取时间，渠道另存所选 `{keyId, model}`。旧单 Key 文件读取时迁移为 id `legacy` 的「默认 Key」，下次保存才改写。`/image-settings` 只返回 Key 的末四位提示，`POST /image-settings/keys` 处理 add / refresh / rename / add-model / remove-model / remove；add 与 refresh 在写队列之外经 `bridge/image-catalog.ts` 读取模型目录（OpenAI 兼容 `GET /models` 带 Bearer，Gemini `GET /models` 分页并只留 `generateContent`；拒绝重定向，响应与条目数有界，错误只含 HTTP 状态），失败不改动设置；刷新期间 Key 被删除则放弃写入。`POST /image-settings` 以 `{provider, keyId, model}` 选择，模型须在该 Key 的列表中。受理时冻结 keyId、Key 名称、地址、模型与密钥；任务记录只存 keyId 与名称，健康状态带 `generationKeyLabel`。`image-api.ts` 处理 OpenAI Images 和 Gemini generateContent 协议、有序附图、比例适配、受限下载及取消；请求被拒时错误附上服务 JSON 报错中的说明（`error.message` / `error` / `message`，掩去密钥、去控制字符、截至 200 字，正文非 JSON 或超过 16 KB 则只报 HTTP 状态）；Codex 路径继续使用原 generator。完整复刻文生图只发送提示词；原图编辑只附任务参考图作为图 1，走 `/images/edits` 或 Gemini `inlineData`。其余模式沿用任务的图片顺序与分工。失败不回退其他渠道、不自动重试。

手动、连续及批次任务在受理时冻结生图配置。凭据只保存在私有设置文件和在途内存快照，不进入任务、批次或历史响应；删除 Key 不影响已受理的快照；批次终结及服务关闭清理快照。历史保留渠道、地址和模型；重启沿既有规则终结中断批次，不读取当前密钥继续旧请求。

Codex 内置生图不依赖插件中的文字模型选择或验证。`generation.ts` 通过只读 RPC 读取 CLI 执行上下文，`model-context.ts` 优先采用有效配置中的显式模型；缺省时只接受完整目录中唯一标记的默认模型，不任取首项，也不要求显式自定义模型出现在目录。受理时冻结模型、提供方、推理强度和账号上下文，不启动文字探针；执行前继续检查账号/提供方/CLI 是否改变以及内置生图能力。明确的模型与推理强度沿用原快照；原快照未指定推理强度时，若 CLI 后来新增强度配置，则拒绝继续，避免隐式采用新值。解析中的请求断开会取消 RPC，迟到结果不能启动任务。生图失败不撤销逆向文字模型的验证状态；逆向仍保留原验证流程。

`/health.generationReady` 只表示渠道配置允许提交，不表示模型已验证或真实生图可用。Codex 返回 `true`、`generationModel: null`，轮询不为生图解析启动 RPC；API 仍检查模型与密钥完整性。内置生图执行模型只用于内部快照与任务记录，不在渠道设置展示。配置/账号/能力错误明确标记“Codex 内置生图”并返回 `recovery: cli`，由设置恢复入口引导检查 Codex；不引导验证当前逆向 Agent 的文字模型。

## 运行与持久化

`bridge/batch-admission.ts` 提供批次 `preview` 与 `admit`，拥有请求校验、项目资格检查、请求指纹、部分受理和受理快照；项目保存的任务指令按逆向规则（`admitInput`）检查，条目启动时由 `job-admission.ts` 再次受理。两者共用渠道/技能检查与项目检查；预检不保存批次、不调用模型。提交先校验请求并查找同键记录，同体恢复原身份，异体返回冲突，再检查当前依赖与项目资格；恢复不依赖后来改变的设置或项目输入。生图选项、尺寸及渠道检查复用 `generation-preparation.ts`，与独立及连续任务保持同一规则。

HTTP server 保留鉴权、JSON 解析、响应映射及既有 mutation lock；锁覆盖预检或受理的完整调用。Admission 预分配任务 ID，固定项目输入、语言、尺寸及两阶段设置，通过 `bridge/batches.ts` 的原子写入提交后才返回。Store 继续拥有持久快照、启动中断恢复、活动引用和删除 journal 的批次清理；磁盘格式保持不变。响应仍由 server 过滤内部快照，任务记录尚未创建时不公开 jobId。

批次受理将含密钥的生图设置放入既有内存 Map，写盘前剔除 API Key，提交失败立即移除该内存项。`bridge/batch-scheduler.ts` 按批次受理先后逐批执行：只有最早一个仍有活动条目的批次会启动条目，后面批次的排队条目在视图中显示 `BATCH_WAITING_STAGE`，直到前面批次的逆向与图片全部结束；批次内同时最多 `MAX_BATCH_REVERSES`（4）个条目在逆向，每个一个 Agent CLI 进程；条目的逆向结束即释放位置。批次分两阶段：本批仍有条目等待逆向或正在逆向时，逆向已完成条目的自动生图保持 `pending`，由 `server.ts` 的 `heldGenerations` 在内存中保留逆向受理时冻结的生图设置与提示词快照（批次视图阶段为 `HELD_STAGE`）；本批没有剩余逆向后，调度泵调用 `releaseHeldGeneration` 逐项启动这些图片，并启动只补生的条目，生图以 `batch` 优先级进入全局生图队列，条目仍为运行中直到生图结束。等待中取消即把自动生图记为已取消；服务重启时 `task-records.ts` 把未开始的自动生图记为失败，批次条目记为中断。手动逆向不计入也不等待；项目库批次保留同一项目一次一个任务。批次条目的任务记录带 `batchId`。执行与取消规则不变，终态保存后或服务关闭时释放密钥快照。请求收尾释放 mutation lock 后才触发调度；持久提交后的客户端断开不取消批次，也不阻止自动衔接。请求信号只用于受理前准备，不传给已受理任务。

灵感板存于 `records/boards.json`（`bridge/boards.ts`）：每次修改带 `expectedRevision`，过期即拒绝「灵感板已在其他窗口更新」，原子替换后 revision 加一；名称、引用、运行设置与能否运行的判断在共用的 `lib/boards.ts`。灵感板只按顺序保存项目 ID，主体按资产保存在 `subjects`（`style`、`reenact`），已保存与在途运行的主体纳入 `image-collection.ts` 的保护集合。项目删除 journal 在删除文件前调用 `removeBoardProjects`，把项目移出所有灵感板。一次运行由 `bridge/routes/boards.ts` 经 `batch-admission.ts` 受理为带 `boardId` 的批次，批次另存 `mode`、`subject`、`instruction`、`variant`、`count`、`generates`，跟随参考图比例时存 `sizeMode: "reference"`，统一尺寸沿用批次的 `aspectRatio` / `imageSize`；旧批次缺这些字段时仍是完整复刻、无主体、各项目自己的指令。运行条目由 `job-admission.ts` 的 `fromBatchItem` 按冻结的路径输入受理，`becomesCurrent` 恒为 false；项目该路径还没有记录当前版本时，原来最新的版本被记为当前版本，没有则记为 `"new"`（`pinCurrent`），以免运行的版本被当作最新版本接管当前版本与项目输入；任务记录带 `batchId`；自动生图带 `count` 与 `followReference`（跟随参考图比例），以 `batch` 优先级进入生图队列。一张参考图要的图有任何一张失败，该项即记为失败（运行显示「部分失败」）。「重试失败项」新建运行：逆向已成功的项带原 `jobId` 只生图（`generateOnly`），只补生失败的张数（条目 `count`），受理时把当时的提示词冻结在条目快照（`snapshot.promptResult`），之后改提示词不影响已受理的重试（旧条目没有该字段时按启动时的提示词），其余按原运行冻结的参考图快照重新逆向（校验该图仍在），Agent 与渠道按当前设置重新受理。灵感板详情的成员与列表的 `cover` 带各项目当前参考图的 `imageAsset`，页面按它缓存缩略图，项目换图后重新读取。运行结果旁的参考图按该运行冻结的参考图读取（`GET /batches/:id/references/:projectId/thumbnail`），项目之后替换或旋转参考图不影响它，已回收时明确报告不存在。任务 feed 对运行只发布一次「整次运行结束」，带灵感板名称与完成、失败数；全部取消不发布。删除灵感板先取消其进行中的运行，运行记录保留但不再列出（任务 feed 不显示，也不能重试；`GET /batches` 带 `boardDeleted` 标记返回，任务中心经 `lib/task-coverage.ts` 不列出它，只用来认领其任务），只为继续覆盖其逆向与生图任务，使它们在任务中心与服务重启后都不会被当作单独的新任务；非进行中的批次不保护图片。

「一张参考 · 多个主体」：灵感板 `settings.direction` 为 `"subjects"` 时（旧记录缺字段，`readBoards` 在内存补 `"references"`，不回写），运行用 `settings.reference`（须是成员，`withoutProjects` 在项目离开或删除时清空）配 `subjectList` 里的每个主体。主体列表是图片资产：`POST /boards/:id/subjects/add` 接受上传（`{ image }`）或项目借出的图（`{ projectId, asset }`，须在 `GET /projects/:id/subjects` 列出的参考图与各路径已保存主体之中），不带 revision、重复与超过 100 个时拒绝；排序与移除走灵感板修改的 `subjectList`（只能是现有列表的重排或子集），共用规则 `admitBoardSubjectList`，`bridge/boards.ts` 的 `assets` 把列表纳入回收保护。`batch-admission.ts` 的 `boardEntries` 为每个主体生成一项（`projectId` 都是参考图项目，标题「主体 N」，条目 `subject.asset` 冻结该主体），批次带 `direction: "subjects"`、总是生图；参考图只读取一次。同一运行的条目共享项目 ID，所以 `batch-scheduler.ts` 以 `projectId` 加 `jobId` 认条目，`job-admission.ts` 的 `fromBatchItem` 优先用条目自己的主体（`item.subject ?? batch.subject`），`bridge/batches.ts` 的 `assets` 保护在途条目的主体。重试按条目：请求哈希用 `${projectId}:${asset}`，逆向成功的只补生，失败的用冻结的主体与参考图重新逆向。运行结果旁与对比中的主体按 `GET /batches/:id/subjects/:asset/thumbnail` 读取，灵感板主体列表的缩略图走 `GET /boards/:id/subjects/:asset/thumbnail`。批次同时逆向上限 `MAX_BATCH_REVERSES` 定义在 `lib/boards.ts`，`batch-scheduler.ts` 引用并转出，页面的预检说明与调度共用一个值。

`bridge/task-runtime.ts` 统一逆向和生图的执行占用及完成路径。`reserve` 为每个任务保留独立 AbortController；`cancel` 标记取消、发出信号并保存，直到 `run` 的最终保存结束才释放占用；`cancelAll` 一次取消同组仍在执行的记录并只保存一次，取消任一组员即取消该组剩余图片。同时运行多少生图调用由全局生图队列决定，不由运行占用计算。跨项目并行不共享取消信号。读取占用和运行占用都参与维护操作的忙碌判断。

`bridge/task-records.ts` 拥有任务 JSON 的加载、提交与恢复：

1. 调用 save 时冻结 JSON 快照，串行写临时文件，再原子 rename。
2. rename 成功后执行 onCommit，任务 feed 使用已提交快照；项目索引可用实时进度做摘要失效。
3. 最近保存时间（含完成保存）写在任务的 `updatedAt`，项目摘要兼容旧记录的 `createdAt`。任务完成不再依赖第二次项目元数据 touch，避免任务已落盘而 feed 未发布的部分成功状态。
4. 重启时将中断的逆向及生图先保存为失败，再对外发布；恢复保存失败会中止启动。损坏记录不会掩盖其他可恢复任务，图片回收仍保守阻断。
5. 未提交保存存在时 `canCollect` 为 false，防止回收尚待写入引用的资源。保存恢复成功后才允许回收；执行终态保存失败会报告保存失败并重试记录。

这是单机进程中的有序提交，不声称提供跨文件数据库事务或断电级 fsync 保证。项目编辑继续使用既有原子 JSON 与删除 journal；输入 CAS 在 Project Store 编辑队列内部再次校验，避免排队前两次校验都通过。项目、图片与任务记录各自已有的恢复方式保持兼容。mode 不属于本版本五条创作路径（`lib/creation-modes.ts` 的 `isCreationMode`）的任务与项目输入，例如开发版回滚或降级后留下的记录，原样留在磁盘；项目参考恢复与作品集跳过它们，不因此让整个项目打不开。

`bridge/image-collection.ts` 拥有回收 pending 状态、runtime 占用及 records 未提交门禁，合并已受理批次快照与持久待保存产物引用。`images.ts` 继续扫描项目当前参考图、各路径主体/多图编排、历史任务和生成快照，并在损坏引用或迁移未完成时保护原件；协调模块先回收原图，再清理缩略图。门禁未满足或回收失败时保留 pending，后续输入提交或空闲时重试。

启动先完成删除恢复、图片迁移、任务恢复、批次恢复和产物关联恢复，随后严格调用 `collect`，失败中止启动。HTTP 变更已持有 mutation lock，回收不重复获取；只有空闲清理自行获取锁并在锁内核对门禁。`afterInputCommit` 捕获回收失败，保留已成功保存的输入；删除链使用严格 `collect`，失败仍由 server 标记并阻止后续写入。这些错误策略分别保留，runtime、records、generation-output 与图片存储的提交和恢复职责不变。

## 通信与预览

网页端只有一个内容脚本：`entrypoints/content.ts` 只含选图、悬浮菜单、液态表面与收集/打开反馈，注入每个 http(s) 页面，在 closed Shadow DOM 中渲染；ShadowRoot 只以 `?inline` 注入 `tokens.css` 与 `shell.css`。网页内没有 React 面板，扩展不申请 `scripting` 权限。「在工作台打开」发送 `alchemy:select`，后台捕获图片、建立或打开项目后打开工作台；失败时浮层显示「打开失败」。工具栏图标没有 popup，点击时后台经 `lib/workspace-navigation.ts` 聚焦已有工作台，没有时新建。

扩展后台按职责拆分：`lib/service-connection.ts` 拥有配对、401 单次续期、原生启动器与共享健康打开；`lib/handoff-store.ts` 拥有工作台交接的串行 session 存储（仅 session、一次性读取、24 小时过期；每次新交接顺带清除过期的 `workspace:*` 与旧版遗留的 `quick:*` 记录）；`lib/message-validation.ts` 是消息参数的纯格式校验（原图编辑等）；路径规则不在此重复：后台在逆向和保存项目输入前按将发给 bridge 的请求调用 `admitInput`，提示与 bridge 逐字相同，未受理的请求不访问 bridge。生图要求（`lib/generation-request.ts` 的 `admitGenerationRequest`、自动生图的 `admitAutoGeneration`）、主体列表、图片 data URL 与字节上限（`creation-modes.ts` 的 `admitSubjects`、`admitImageDataUrl`、`admitReference`、`admitSubject`）以及项目、任务、批量请求编号（`lib/ids.ts`）同样由后台与 bridge 共用，提示逐字相同；渠道尺寸规则与图片文件头仍只在 bridge（`generation-preparation.ts`、`http.ts`）检查。不接受主体的路径（`takesSubject` 为否：完整复刻与会话创作）的逆向仍先丢弃主体输入再受理。`entrypoints/background.ts` 只保留选图、任务编排和一张操作表：`operation-policy.ts` 目录里的每个操作恰好对应一个 handler（按 `OperationType` 类型检查，漏写或多写都无法编译），port 与单次消息、右键菜单和后台自身打开工作台都经同一个 `dispatch`。多数操作是「校验参数，再调用一次 bridge」（`forward`）；改动所选图片或项目的操作（选图、上传或替换参考图、保存项目输入、打开、确保或删除项目、逆向）一次只运行一个，并发时统一提示「正在处理图片，请稍后重试」；本机服务版本早于扩展时，界面只给出一条先升级本机服务的提示（`lib/service-upgrade.ts` 的 `serviceUpdateNotice`），各操作不再分别解释旧服务的 `Not found`。

`lib/operation-policy.ts` 是 UI 请求来源和 transport 的共同目录，供 client、background、bridge 超时与 preview 使用。网页内容脚本只能发送 `alchemy:select`、`alchemy:collect` 与 `alchemy:get-motion-preference`，其余操作只接受 Reframe 自己的扩展页面。慢输入请求和会话请求使用 port，后台仍验证扩展 ID、URL、frame 及具体消息参数。为了旧页面兼容，保留允许操作的单次消息处理及 callback 响应。

[`agent-tool/preview.mjs`](../../agent-tool/preview.mjs) 是示例 adapter，运行实际构建的 UI，模拟外部环境。它复用请求目录，并把 `lib/creation-modes.ts` 整份嵌入页面脚本，项目输入保存按同一 `admitInput` 受理并只保存规范化字段（因此该 module 不得导入其他文件）；正文索引损坏时标题搜索回退与生产模块有契约测试。它仍模拟任务、图片和项目写入，不是第二个生产存储实现，也不能证明真实扩展权限、跨域取图或模型调用可用。

## 测试与修改路径

先在插件目录执行 `npm run build`、`npm run compile`、`npm test`。扩展消息测试依赖当前构建，不能跳过 build 使用旧 bundle。

| 改动 | 主要验证 interface |
| --- | --- |
| 输入优先级、历史与未提交指令 | `project-selection.test.mjs`、`reference-upload.test.mjs` 的实际 creation module；`creation-context.browser.js` 验证 App 接线 |
| 交接/提醒读取与五模式逆向资格 | `creation-entry.test.mjs` 验证阶段、失败、revision 与 dispose；`workspace-prompt-action.test.mjs`、`reverse-cancel.test.mjs` 验证逆向资格、提交与取消锁；浏览器 `creation-context`、`end-to-end-context` 验证实际装配 |
| 界面状态、推导与用户动作 | `creation-surface.test.mjs` 直接调用 `createCreationSurface`：删除项目、提示词保存锁、`scope()` 归属、能否开始的各项条件、初始化前的提醒、旧选择补建项目、项目选择保存、恢复链接与生图主体回写 |
| 输入改动与逆向提交 | `input-actions.test.mjs` 直接调用 `projectInputActions` 与 `submitReverse`，经真实 input writer 验证请求、提交与迟到的失败 |
| 服务健康、渠道设置、项目输入与可见性 | `service-health.test.mjs`、`image-settings-sync.test.mjs`、`project-selection.test.mjs`、`project-visibility-ui.test.mjs`；提示词导出图序见 `prompt-export.test.mjs` |
| 生图行为 | `generation-session.test.mjs`，工作台 `generation-actions.browser.js` |
| 完整复刻原图编辑与参考比例 | `recreate-edit.test.mjs`（共享规则、Agent 解析、消息形状、会话资格）；`bridge.test.mjs`、`image-api-bridge.test.mjs`、`image-api.test.mjs` 验证受理、附图与比例；`recreate-edit.browser.js` 验证弹窗与模式切换 |
| 执行、取消、保存失败与重启 | `task-runtime.test.mjs`、`task-records.test.mjs`，现有 server/storage 集成测试 |
| 多张并行生图（生图组） | `generation-groups.test.mjs` 经真实 HTTP 与临时磁盘验证整组受理、逐张完成、取消剩余、超出 8 个调用时排队与等待中取消、保存失败；`generation-queue.test.mjs` 验证上限、两级优先、同级顺序与等待中取消；`generation-grid.test.mjs` 验证宫格行列、预期比例与组进度；`task-feed.test.mjs`、`task-reminders.test.mjs` 验证一组一行与一次提醒；浏览器 `generation-groups` 场景验证逐张出图、单张视图往返与取消 |
| 任务受理（手动与批次条目） | `job-admission.test.mjs` 直接调用 `fromRequest`/`fromBatchItem`，使用真实项目、图片与设置 store；`bridge.test.mjs`、`batches.test.mjs` 验证 HTTP 接线与启动 |
| 生图受理（手动与自动生图） | `generation-admission.test.mjs` 直接调用 `admit`，使用真实图片与设置 store，断言已保存主体按引用附加、受理不写盘、各项拒绝的提示与顺序；`bridge.test.mjs`、`image-api-bridge.test.mjs` 验证 HTTP 接线与执行 |
| Agent 闸门 | `agent-gate.test.mjs` 验证每个 Agent 同时最多 4 个、启动间隔、手动先于批次、等待中取消、静默停滞时暂停新会话及恢复或结束后放行；`codex-retry.test.mjs` 以静默的假 Codex 验证停滞阶段、等待原因与恢复后完成；`claude-agent.test.mjs`、`pi-agent.test.mjs` 验证每个事件都报告给闸门；`batches.test.mjs` 验证 server 按 Agent 与优先级传入闸门、Codex 同时最多画 4 张且手动图片先于等待中的批次图片 |
| 批次预检、受理、同键恢复与响应丢失 | `batch-admission.test.mjs`、`batches.test.mjs` 的真实 HTTP 与临时磁盘集成测试 |
| 灵感板与运行 | `boards.test.mjs` 经真实 HTTP 与临时磁盘验证建板、revision 冲突、三条路径的主体与指令规则、预检计数、运行不改当前版本、取消剩余、只生图的重试、删项目移出与删灵感板保留项目、任务 feed 一次；`board-session.test.mjs` 直接驱动 `createBoardSession`（串行写入、冲突重读、迟到响应、连点只运行一次、运行方式与参考图、主体列表的排序移除与加入）；「一张参考 · 多个主体」的运行、能否运行、主体列表规则、按主体重试、回收保护与旧灵感板也在 `boards.test.mjs`；浏览器 `boards.browser.js`（`boards-wide`、`boards-narrow`、`boards-conflict`、`boards-subjects-wide`、`boards-subjects-narrow`） |
| 创作路径的输入、上限、图序与旧记录解释 | `creation-modes.test.mjs` 按表逐条断言提示与边界；`project-inputs.test.mjs`、`bridge.test.mjs` 每类规则在各路由保留一个 HTTP 接线用例 |
| 生图要求、图片大小与编号 | `generation-request.test.mjs`、`ids.test.mjs`、`creation-modes.test.mjs` 断言规则、提示与边界；`project-hidden-messages.test.mjs` 验证后台在访问 bridge 前给出同样的提示，`bridge.test.mjs` 保留 HTTP 接线 |
| CAS、空输入、旧记录 | `project-inputs.test.mjs` 与项目恢复测试 |
| 发送方及慢请求、操作表（改图并发、无效任务编号、缺失路由原样报错） | `operation-policy.test.mjs` 与构建后的 `extension.test.mjs` |
| 插件指令内置/覆盖/清空、冻结与注入边界 | `plugin-instructions.test.mjs`（store 与 `runAgent`）；`bridge.test.mjs`、`batches.test.mjs` 验证任务与批次冻结；`plugin-instructions.browser.js` 验证设置界面 |
| 逆向 Agent 登记、选择与旧快照 | `agents.test.mjs` 的注册表 interface；`extension.test.mjs` 验证扩展只校验 ID 格式 |
| 网页浮层与工作台入口 | `content-collection.test.mjs`（两个菜单入口、打开失败提示、收集反馈）；`extension.test.mjs`（网页只加载浮层及其样式、无 popup、交接只存项目与模式且一次性消费） |
| 示例与生产一致性 | `preview-contract.test.mjs`：运行实际 preview 脚本并与生产检索契约对照 |
| 通道身份、数据目录占用与 `dev:*` 拒绝 | `dev-channel.test.mjs`（临时目录与 `ALCHEMY_APP_SUPPORT_DIR`） |
| 服务占用 gate（哪些操作不能同时进行及原因） | `service-gate.test.mjs`（直接驱动占用状态：读取、开始任务、改 CLI 或模型、切换 Agent、重启、停止、升级）；`job-admission.test.mjs` 验证开始逆向时的报错 |
| 服务启动、复用、替换与停止 | `service-control.test.mjs`（注入 `fetch`：端口归属、数据目录占用、复用或替换、停止等待与忙时拒绝）；`install.test.mjs` 以真实进程验证启动、停止与重启 |
| 升级检查、受理与安装器回滚 | `upgrade.test.mjs`（模拟 GitHub 与固定安装器参数）、`runtime-package.test.mjs`（本机假 Release 的升级、签名与回滚） |
| 扩展跟随升级与重新加载 | `service-upgrade.test.mjs` 直接导入 `lib/service-upgrade.ts`；`extension.test.mjs` 验证消息与 reload 后重新打开；`service-upgrade.browser.js` 验证卡片、主动检查与跳过 |
| 新版本提醒与图标 | `upgrade-reminder.test.mjs`（VM 与假 `browser`：闹钟、每版本一次通知、通知按钮、跳过失败、离线、权限拒绝）；`reminder-background.test.mjs` 验证图标优先级 |

测试优先通过真实 interface 注入 request、execute 或文件系统故障，验证可观察行为。App 的同步与编排规则已移入上述 module，测试直接导入；只读取 App 源码检查组件回调接线（`callbackProps`），不再提取闭包执行。新增规则放进对应 module，不为测试重新暴露 App 私有闭包。预览也不泛化成适配器框架；出现第二个真实实现和实际分歧后再深化 seam。

输入保存浏览器回归：启动 preview 后访问 `/workspace.html?state=alignment&mode=recreate&inputSaveDelay=1800&creationContextRegression=mode`；末项可改 `version`、`project` 或 `failure`（失败场景另加 `&swap=failed`）。使用真实画布上传及外部提醒导航，顶部应显示 PASS。保存期间普通导航控件禁用，测试不绕过 disabled。主操作回归入口为 `/workspace.html?state=alignment&mode=recreate&generationActionsRegression=1&generationDelay=60000&generationStartDelay=200`。

保留单机 JSON、不可变图片资产、任务独立 Codex 进程、会话 Worker 与只读 RPC 政策。本轮不更换数据库、不拆网络服务、不改变五模式产品语义。

## 自动连接

`wxt.config.ts` 按构建 mode 从 `lib/channel.ts` 取得发行版或开发版身份，把对应公开 key 写入 manifest，使 ZIP、移动目录或任意目录加载的扩展 ID 一致；`bridge/connection.ts` 只信任本服务通道的固定 ID，并合并安装配置中显式批准的 `ALCHEMY_EXTENSION_ID`。旧版无 key 构建的路径 ID 不再获得凭据，重新加载当前构建后恢复。服务的 `POST /connection` 校验精确 Origin、Host、JSON 空请求及无查询参数后返回既有 token，并禁止缓存；其他业务接口保持 Bearer 认证。原 token、配置和项目数据不重置，普通网页和未知扩展不能自动注册。

扩展后台按业务需要连接，并把凭据仅保存在 trusted local storage。并发请求共用一次握手，偏好写入串行合并，避免连接覆盖模式选择；收到明确 401 时最多恢复一次，网络失败和业务错误不重放请求。界面可见时轮询健康状态，首次未配对也会连接，关闭或切换设置不改变进行中的任务。Codex 与 Pi 共用此连接，安装/登录/模型验证仍由各自渠道管理；连接不依赖 Codex 技能或模型就绪。

`/health` 返回安装目录 `installDir`；服务使用的数据目录不是该安装自己的 `.local`（如经 `ALCHEMY_DATA_DIR` 指定）时，另返回 `dataDir`。后台把两者从健康数据中剥离，单独存入 trusted local storage，仅经 `alchemy:start-command`（扩展页面、message transport）生成 `cd '<目录>' && npm start`；有 `dataDir` 时命令带 `ALCHEMY_DATA_DIR='<数据目录>'`，在新终端粘贴也会打开同一份数据，数据目录无法安全显示时不给命令。网页内容脚本不能读取。服务离线且启动器不可用时，工作台和「本机连接」显示这条可复制命令；旧服务未返回目录时退回通用说明。

`npm run setup` 对已存在配置目录的浏览器（macOS 的 Chrome 与 Codex）注册 `com.qc.reframe` 按需启动器，共用数据目录下的 `runtime/native-launcher`；其他安装已占用的注册只报告跳过，不覆盖；注册指向的启动器文件已不存在时视为失效安装，注册（不含撤销）可替换。`start` 与启动器共用 `manage.ts` 的启动流程；判断端口上是谁、数据目录是否已被另一个服务使用、复用还是替换以及停止服务，都在 `scripts/service-control.ts`（`createServiceControl`，测试注入 `fetch`）：`/health` 接受本安装令牌即视为本安装服务，同版本复用，托管的其他版本（包括回滚后仍在运行的较新版本）在预检和启动锁之后经 `/shutdown` 停止再启动；服务忙（任务、批次、模型验证、会话读取或 Agent CLI 操作）时 `/shutdown`、`/restart`、升级与切换 Agent 都由服务占用 gate 拒绝，旧服务保持运行。停止与重启以同一顺序结束：先答复等待中的任务 feed，再停止监听，此后的响应带 `Connection: close`，进程随即退出。插件内重启（`/restart`）由 `bridge/restart.ts` 启动独立的 `manage.ts restart-after` 管理进程，它通过预检并取得启动锁后才答复就绪，服务随后关闭、管理进程在同一端口启动新服务；开发版（`channel.rebuildOnRestart`）的管理进程先在原服务仍运行时构建开发版扩展（与 `npm run dev:build` 同一 `buildExtension`，用当前 Node 运行仓库内的图标脚本与 WXT，不依赖 npm），构建失败即答复 `build-failed`，原服务不受影响；重启凭据带 `extensionRebuilt`，扩展端 `lib/service-restart.ts` 的 `restartService` 确认新服务实例就绪后才重新加载扩展。setup 保存、启动器与服务共用的安装设置键（`runtimeKeys`）与浏览器启动器转交给服务的环境变量（`launcherKeys`）也只在 `service-control.ts` 登记，其中 Agent 相关的键由 `bridge/agent-catalog.ts` 派生。`scripts/package-runtime.ts` 把已构建扩展、bridge、服务脚本与 Alchemy skill 打成带 `runtime-package.json` 标记的 Release 运行包；`setup` 识别该标记后只执行 `npm ci --omit=dev --ignore-scripts`，不重新构建。`scripts/install.sh` 下载运行包并按 `SHA256SUMS` 校验，只写入空目录、已有运行包安装或带 `.qc-reframe-install-pending` 标记的未完成替换（标记在复制完成前一直保留，中断后可重跑），升级时先停止本安装服务、只替换运行包所含条目，保留 `.local/` 与其他文件。

## 开发版与发行版

`lib/channel.ts` 是两套身份的唯一来源：发行版 `release`（端口 43187、`com.qc.reframe`、`.output/chrome-mv3`）与开发版 `dev`（端口 43197、`com.qc.reframe.dev`、`.output/chrome-mv3-dev`），各有固定扩展 ID 与公开 key。扩展由构建 mode 决定通道（`lib/extension-channel.ts`，`development` 为开发版）；服务只由显式的 `--dev`（`npm run dev:*`）或 `ALCHEMY_CHANNEL` 决定，未设置即发行版，其他值拒绝。`/health` 报告 `channel`。服务启动时在数据目录登记端口与通道（`bridge/service-record.ts`），同一数据目录已有存活服务时 `manage.ts` 拒绝启动并说明先停哪一个。运行包安装没有开发版构建，`dev:*` 拒绝执行。

## 插件内升级

`bridge/upgrade.ts` 是升级的唯一服务端 module，`routes/service.ts` 只做装配；什么算发行版本号、哪个版本更新由 `lib/release-version.ts` 判断，服务与扩展（`lib/service-upgrade.ts`）共用：

- `GET /upgrade[?check=auto|manual]`：返回当前、最新、能否升级与原因、是否升级中和安装器的上次结果。`auto` 在开关打开且距上次检查满一小时时请求 GitHub，`manual` 每分钟最多一次，不带参数从不联网。最新版本带 `notes`：Release 正文中围栏外的二级标题去掉 Markdown 后的纯文本，排除「升级方式与数据」「验证与已知限制」，最多 6 条、每条 60 字符。状态另含 `skippedVersion` 与 `remind`（有新版本、开关打开且未跳过）。检查结果、开关与跳过的版本持久化在 `config/upgrade.json`。GitHub 请求只访问固定地址，拒绝重定向、超过 1 MB 的响应、预发布、草稿和与标签不一致的页面链接。
- `POST /upgrade/settings` 每次只接受 `{autoCheck}` 或 `{skippedVersion}`（版本号或 `null`，只能跳过当前最新版本）；`POST /upgrade {version}` 返回 202 与 `{version, startedAt}`。受理前重新确认 GitHub 最新版本等于请求版本且高于当前版本，并检查运行包、平台、托管方式、通道与忙碌状态。随后以固定参数分离启动本安装的 `scripts/install.sh`（`QC_REFRAME_VERSION` 固定目标、`QC_REFRAME_REQUIRE_SIGNATURE=1`），输出写入 `logs/upgrade.log`。安装器运行期间，`server.ts` 拒绝除 `/shutdown` 外的所有 POST。
- `scripts/install.sh` 验证签名与 SHA-256 后停止服务，把旧条目移到 `.qc-reframe-previous/`，`setup` 或 `start` 失败时移回并重启旧服务；结果写入 `runtime/upgrade-result.json`。替换期间存在 `.qc-reframe-install-pending` 或 `.qc-reframe-previous` 时，`manage.ts` 的自动启动（启动器）拒绝唤醒。
- 扩展端：`lib/service-upgrade.ts` 是纯规则（提示、跟随、结果文案、reload 后重新打开，以及服务早于扩展时的唯一升级提示 `serviceUpdateNotice`；0.8.0 之前的服务由 `manualUpgradeText` 说明手动更新，卡片不再向它读取升级状态；扩展不再逐项兼容旧服务），`ServiceUpgrade.tsx` 只负责卡片与确认框，`lib/use-upgrade-hint.ts` 提供侧栏提示。`lib/upgrade-reminder.ts` 用 `chrome.alarms` 每 30 分钟以已保存令牌请求 `GET /upgrade?check=auto`（闹钟已存在时不重建；无令牌或服务不可达时跳过，不唤醒服务），按 `remind` 在 `storage.local` 记下要提示的版本并对每个版本只发一次系统通知（「查看并升级」「跳过此版本」）；扩展页面读到的状态也经它更新，已在界面看到的版本不再通知。图标只由 `lib/reminder-background.ts` 绘制：未读任务结果数量优先，其次 `NEW`。`alchemy:upgrade-*` 与 `alchemy:extension-reload` 只接受扩展页面的 message transport。成功后后台在 `storage.local` 记下 `upgradeReopenAt` 再 `runtime.reload()`；新后台启动时消费该记录，两分钟内才重新打开「设置中心 › 本机连接」。
- `scripts/sign-release.ts` 在 Release 工作流的单独步骤中用 `RELEASE_SIGNING_KEY` 签名 `SHA256SUMS`，并先用 `install.sh` 内置公钥验证，避免发布已安装副本会拒绝的签名。
