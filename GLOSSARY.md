# Reframe 领域词汇

| 名称 | 含义与归属 |
| --- | --- |
| 项目 Project | 以稳定 `projectId` 聚合当前参考图、五条创作路径及历史。图片资产哈希不是项目身份。 |
| 创作路径 Creation Mode | 一次逆向与生图的方式，共五条：提取风格 `style`、完整复刻 `recreate`、主体重演 `reenact`、多图重演 `multi-reenact`、会话创作 `session`。路径决定接受哪些输入（主体、会话、生成方式）、各项上限、图序与图注，以及旧记录缺字段时的解释；界面、扩展后台、本机服务与合成预览共用同一份规则。代码与存储中称 `mode`，取值不变。实现位于 `browser-extension/lib/creation-modes.mjs`。 |
| 当前输入 Project Input | 项目当前参考图及各路径保存的主体、指令、会话选择。`inputRevision` 用于拒绝并发旧写入，空主体也是有效保存值。 |
| 提示词版本 Job | 一次逆向及其结果，保存当次输入快照；一个版本可以生成多张图片。历史输入不随当前输入变化。 |
| 创作上下文 Creation Context | 项目、路径、提示词版本共同确定的工作状态，负责草稿、当前输入与历史快照的选择顺序。实现位于 `lib/creation-context.ts`。 |
| 输入写入 Input Writer | 单个工作台输入请求的防重入与响应接收规则。上下文离开再返回也视为新上下文；丢弃旧响应不撤销已经发生的持久写入。 |
| 生图会话 Generation Session | 一个挂载中的提示词版本对应的生图交互，管理资格、提交、取消及图片读取；不等于 Codex 会话。实现位于 `lib/generation-session.ts`。 |
| 生成方式 Reenact Variant | 主体重演的可选方式：「主体进入模板画面」为默认，「身材重建」仍让主体进入模板画面，但画风与外观（人物即服饰）取主体图。只存 `variant: "figure"`，缺省即默认方式，旧记录同此；随当前输入保存、随提示词版本冻结。 |
| 生图记录 Generation | 绑定一个提示词版本的一次生图，保存语言、尺寸要求、提示词及有序图片引用快照。 |
| 生图组 Generation Group | 一次提交的多张并行生图（1–8 张）：共用同一份受理记录，每张是一条独立执行、取消与落盘的生图记录，记录带 `group: { id, size, index }`；只生成 1 张与旧记录没有该字段，视为大小为 1 的组。结果区以宫格显示，任务中心一组一行，全部结束后提醒一次。实现位于 `browser-extension/lib/generation-groups.mjs`。 |
| 生图队列 Generation Queue | 服务同时最多 8 个生图调用；每张图执行时先等一个槽位，调用结束即释放。手动生图与手动逆向后的自动生图先于批次条目，同级先进先出，不中断进行中的调用。等待中的图片仍是生成中，阶段为「排队中」。实现位于 `browser-extension/bridge/generation-queue.mjs`。 |
| 生图要求 Generation Request | 一次生图（单次、自动生图或批量）请求的提示词语言与尺寸要求：宽高比例或像素尺寸二选一，也可都不填。界面、扩展后台与本机服务按同一份规则检查、给出同样的提示；当前渠道收比例还是像素尺寸、像素尺寸如何归一化，由本机服务按生图设置决定。实现位于 `browser-extension/lib/generation-request.mjs`。 |
| 任务受理 Job Admission | 手动或批次条目发起逆向时，在写入任何记录之前完成检查，并把这次执行所需的一切冻结成一份受理记录：路径规则、项目与参考图、Agent 与模型、插件指令、自动生图设置、任务编号，以及新版本是否成为项目当前版本。执行只读这份记录，之后的设置或项目变化不影响已受理的任务；批次条目按批次受理时保存的内容受理，启动时只复查服务、项目、生图渠道与技能是否仍可用。实现位于 `bridge/job-admission.mjs`。 |
| 生图受理 Generation Admission | 手动生图或逆向后的自动生图，在保存或占用之前完成检查，并把这次生图所需的一切冻结成一份受理记录：提示词与排除项、原图编辑、比例、渠道配置与尺寸、图序、参考图与主体。任务已保存的主体按原图片引用附加，不重新编码；本次发送的主体只解码一次。执行只读这份记录；自动生图沿用逆向受理时冻结的渠道、尺寸与提示词。实现位于 `bridge/generation-admission.mjs`。 |
| 任务运行 Task Runtime | 逆向与生图的执行占用、独立取消信号和终态收尾。取消请求发出后仍占用，直到执行与最终保存完成。 |
| 任务记录 Task Records | 任务 JSON 的提交与重启恢复。保存调用时冻结快照，原子替换成功后发布给任务列表。 |
| 会话素材 Session Context | 用户显式选择的 Codex 会话文字，在逆向提交时冻结。内容是素材，不是执行授权。 |
| 插件指令 Plugin Instructions | Reframe 自己的 AGENTS.md / CLAUDE.md：附加在每次逆向的 Reframe 规则之后的长期观察与用词偏好。未自定义时使用内置指令并随插件更新；用户覆盖保存在私有配置。任务与批次受理时冻结，优先级低于本次任务指令，不用于生图。实现位于 `bridge/plugin-instructions.mjs`。 |
| 消息策略 Operation Policy | UI 请求的允许来源、通信方式与超时规则；不替代消息参数、发送方或本机 HTTP 鉴权。 |

工程中以 module 表示拥有完整规则的模块、interface 表示调用者使用的入口、seam 表示可替换依赖处、adapter 表示外部实现的适配。depth 衡量入口背后封装的复杂度，locality 衡量修改能否集中完成，leverage 衡量一次修改覆盖的实际调用场景。架构说明见 [browser-extension/docs/architecture.md](browser-extension/docs/architecture.md)。
