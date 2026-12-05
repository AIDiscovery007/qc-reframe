# 灵感板：一张参考 · 多个主体

## 授权与范围

用户 2026-12-04 确认（三轮评审，除「第一版就支持从项目选主体」外全部按推荐）：

灵感板运行新增方向「一张参考 · 多个主体」：一张参考图配 n 个主体，每个「主体 + 参考图」各自逆向成提示词，再各自生图，得到 n 张风格、姿态相同而人物不同的图。只用于主体重演（两种生成方式）与带主体的提取风格。现有方向改称「一个主体 · 多张参考」，行为不变。

一个 PR，分支 `agent/board-many-subjects`。

## 已定设计

| 决策 | 结论 |
| --- | --- |
| 位置 | 运行时选方向；同一灵感板，加一份主体列表，参考图从成员中选一张 |
| 结果去向 | 全部进参考图项目的历史，每个主体一个提示词版本；不成为当前版本，不改项目输入 |
| 逆向 | 每对独立逆向（n 次），沿用批次两阶段：本次运行逆向全部结束后再生图；与其他批次按受理先后逐个执行，最多 4 个同时逆向 |
| 路径 | 主体重演（含「身材重建」）、提取风格（主体必填）；完整复刻、多图重演不可选 |
| 主体来源 | 上传、拖入（可多选）；从项目选：项目的参考图与各路径保存的主体（含多图重演编排里的，同图只列一次），可跨项目多选，按选中的顺序加入 |
| 主体保存 | 加入时记下图片资产本身，之后项目变化不影响；受图片回收保护 |
| 主体列表 | 两条路径共用一份；最多 100 个；可删除、前移/后移；同一张图（按内容）重复加入时拒绝，提示「这张主体已在列表中」；上传压缩到 5 MB 内 |
| 参考图 | 必须是灵感板成员（上传即建项目并加入）；所选存入运行设置；项目被移出灵感板或删除时选择清空 |
| 张数与尺寸 | 每个主体 1–8 张；尺寸跟随参考图比例或统一指定 |
| 运行记录 | 顶部显示一次参考图；每行一个主体：主体缩略图、阶段与结果；点开并排看主体、参考与结果，均按受理时的快照读取 |
| 重试失败项 | 按主体算失败项；逆向成功的只补生失败的张数（受理时的提示词），逆向失败的按受理时的主体与参考图快照重新逆向；Agent 与渠道按当前设置 |
| 任务中心与提醒 | 一次运行一行，结束提醒一次（沿用） |
| 命名 | 方向切换：「一个主体 · 多张参考」/「一张参考 · 多个主体」 |

## 现状与要改的点

- 运行条目以 `projectId` 识别：`batch-admission.ts` 的 `item(batch, projectId)`、重试的 `requestHash`、`batch-scheduler.ts:148` 启动时找条目、`GET /batches/:id/references/:projectId/thumbnail`、`BoardsView.tsx` 的运行结果键与 `runReference` 缓存键。反向运行的所有条目同属一个项目，**必须改为以条目的 `jobId` 识别**（受理时每个条目都有唯一 `jobId`；未受理的条目另给 `id`）。旧记录仍按 `projectId` 读取：同一运行内 `projectId` 不重复时两者等价。
- 运行的主体冻结在批次（`batch.subject`），`job-admission.ts` 的 `fromBatchItem` 读取它。反向运行改为条目各自冻结 `item.subject = { asset }`，`fromBatchItem` 取 `item.subject ?? batch.subject`；自动生图沿用任务快照里的主体，不需另改。
- `batches.assets` 只保护 `batch.subject` 与条目参考图，需加入条目主体。`boards.assets` 只取 `subjects` 的值，需加入主体列表。
- 灵感板设置（`lib/boards.ts` 的 `defaultBoardSettings` / `admitBoardSettings`）新增 `direction: "references" | "subjects"`（缺省即现有方向）与 `referenceProjectId?`；灵感板新增 `subjectList: string[]`（资产哈希，有序）。旧记录缺字段即现有方向、空列表，不迁移。
- `removeBoardProjects` 移出项目时，若它是 `referenceProjectId` 则一并清空。

## 实施步骤

### 后端

1. `lib/boards.ts`：方向与参考图的设置校验；`boardRunProblem` 增加反向规则（需选参考图、至少 1 个主体、路径只限 reenact/style、需任务指令）；`boardRunCounts` 反向时逆向 = 主体数，生图 = 主体数 × 张数；`MAX_BOARD_SUBJECTS = 100`。
2. `bridge/boards.ts`：`subjectList` 读写与回收保护；`removeBoardProjects` 清空失效的 `referenceProjectId`。
3. `bridge/routes/boards.ts`：
   - `POST /boards/:id` 接受 `subjects: { add: [{ image } | { asset, projectId }] } | { remove: asset } | { move: asset, delta }`，带 `expectedRevision`；按内容去重并拒绝重复、上限 100；从项目选的资产须确实属于该项目的参考图或已保存主体（服务端核对，不信任客户端）。
   - 新增 `GET /projects/:id/subjects`：该项目参考图与各路径已保存主体的去重资产列表（含来源路径），供「从项目选」。
   - 新增 `GET /boards/:id/subjects/:asset/thumbnail` 与运行条目主体缩略图 `GET /batches/:id/items/:jobId/subject/thumbnail`；参考图缩略图路由改按条目识别并兼容旧路径。
4. `bridge/batch-admission.ts`：`runSettings` 按方向生成条目——反向时每个主体一项（同一参考项目，各自 `subject`），参考图快照只取一次；`previewRun` / `admitRun` 计数与「不能参加」原因按主体列出；`retry` 以 `jobId` 识别条目，重试条目沿用原条目的主体与参考快照。
5. `bridge/batch-scheduler.ts`：启动与回写按 `jobId` 找条目；运行视图带条目主体；资产保护加入条目主体。
6. `bridge/job-admission.ts`：`fromBatchItem` 取条目主体。

### 前端

7. `lib/board-session.ts`：方向、参考图选择、主体列表的增删排序进入同一串行写入队列（按最新 revision、冲突重读、迟到响应丢弃）；`boardRunBlocked` 与说明文字按方向。
8. `BoardsView.tsx` / `boards.css`：
   - 运行面板顶部方向切换（`SelectField` 或分段控件，复用现有组件）；反向时路径选项只剩主体重演与提取风格。
   - 成员网格在反向时每项多「设为参考图」，选中项有明确标识；「设为主体」按钮在反向时隐藏。
   - 主体列表区：上传、拖入、「从项目选」、前移/后移、移除，`n / 100` 计数，重复与超限的错误提示。
   - 运行结果：反向运行顶部一张参考图，宫格按主体排列，左上角叠主体缩略图；单张对照为「主体 | 参考 | 结果」。
9. 「从项目选」对话框：复用现有分页项目对话框，点开项目列出其参考图与已保存主体，跨项目多选，保存失败保留对话框并显示原因。

### 文档

10. `browser-extension/AGENTS.md` 灵感板一节、`docs/architecture.md`、`docs/FEATURES.md`、`GLOSSARY.md`（方向、主体列表）、`docs/uiux/`（新增状态与场景）、`docs/releases/unreleased.md`。

## 测试

BDD 标题以 `user` 开头，bridge 经真实 HTTP、临时磁盘、假 Agent 与假生图：

- `boards.test.ts`
  - 用户在反向灵感板放 1 张参考、3 个主体运行主体重演：产生 3 个逆向（每个带各自主体）、逆向全部结束前不生图、之后各生成 `count` 张；3 个版本都进参考项目历史，当前版本与项目输入不变。
  - 「身材重建」与提取风格（有主体）同样成立；反向时选完整复刻、无参考图、无主体、无指令都被拒绝并给出原因。
  - 主体列表：上传与从项目选（参考图、主体重演主体、多图重演主体）都可加入；同图重复被拒绝；第 101 个被拒绝；从项目选一个不属于该项目的资产被拒绝；排序与删除持久；revision 冲突被拒绝。
  - 加入后修改或删除来源项目的主体，列表中的主体不变；运行受理后删除列表里的主体，运行照常完成且主体图未被回收。
  - 参考项目被移出灵感板或删除后，参考图选择清空；运行中的参考项目不能删除（沿用）。
  - 重试失败项：一个逆向失败、一个生图部分失败 → 重试运行只重新逆向前者（用原主体与参考快照），后者只补生失败的张数。
  - 同一请求编号重发返回同一运行；现有方向的全部原有用例不变。
- `batches.test.ts`：同一项目多条目的运行按 `jobId` 启动与回写，不串条目；重启把进行中的条目标为中断。
- `board-session.test.ts`：主体列表与方向的写入串行、冲突重读、迟到响应丢弃、连点运行只运行一次。
- 浏览器场景 `boards.browser.js`：新增 `boards-subjects-wide`、`boards-subjects-narrow`（主体列表、参考图标识、反向运行宫格与三图对照），键盘完成方向切换、选参考图、排序与「从项目选」。

## 结束条件

全部满足才算完成：

1. **行为**：上表「已定设计」每一行在实现中成立，且都有对应的自动化用例；现有方向的行为、接口与旧运行记录读取不变。
2. **兼容**：旧 `boards.json`、`batches.json`（无 `direction`、`subjectList`、条目主体、条目以 `projectId` 识别）原样可读、可重试、可显示，不触发迁移写入；旧的参考图缩略图路径仍可用。
3. **数据安全**：主体列表、在途运行的条目主体都在图片回收保护集合中，有测试证明回收不删它们；API 密钥不写入运行记录（沿用）。
4. **测试**：`npm test`（含新增用例）全部通过；`npm run typecheck`、lint 与构建通过；浏览器场景新增两种宽度通过，视觉基线经人工审阅后更新。
5. **文档**：第 10 步所列文档已更新，与实现一致；本计划末尾补「实施记录」写明与计划不同之处。
6. **PR**：开 PR，CI 通过，Codex review 无未处理的意见；PR 描述写明行为合同、兼容影响与未覆盖风险。
7. **真机**：在维护者 Mac 上以开发版运行一次：1 张参考 × 至少 4 个主体，主体重演，每个 1 张——确认 4 个逆向并发、逆向全部结束后才生图、结果进参考项目历史；截图附在 PR。若此步需要维护者参与，PR 打 `needs-local-verify` 并说明待验内容。

合并与发版不在本计划内，按用户届时的指示执行。

## 暂不包含

- 从项目的生成结果中选主体。
- 一次运行内多张参考图 × 多个主体的组合。
- 多图重演（多个主体合成一张）的批量版本。

## 实施记录

2026-12-05 完成于分支 `agent/board-many-subjects`。仓库在计划写成后改为 TypeScript（#63），上文文件名已同步为 `.ts`。与计划不同之处：

- **参考图字段**：设置里叫 `reference`（不是 `referenceProjectId`），由 `admitBoardSettings` 校验为项目 ID；灵感板修改时它须是成员，否则 409「参考图须是这个灵感板里的图片，请刷新后重试」。`withoutProjects` 在移出成员或删除项目时清空它。
- **主体列表接口**：加入走 `POST /boards/:id/subjects/add`（`{ subjects: [{ image } | { projectId, asset }] }`，与「加入参考图」一样不带 revision）；排序与移除走灵感板修改的 `subjectList`（带 `expectedRevision`，只能是现有列表的重排或子集，否则 409「主体列表已更新，请刷新后重试」）。没有采用计划中的 `subjects: { add | remove | move }` 子命令：重排与移除整表提交，与参考图排序同一写法，前端写入队列不变。
- **条目识别**：调度以 `projectId` 加 `jobId` 认条目（`sameItem`），旧运行同一项目不重复，两者等价；重试的请求哈希对带主体的条目用 `${projectId}:${asset}`。运行参考图缩略图沿用 `GET /batches/:id/references/:projectId/thumbnail`（同一运行只有一张参考图，不需要按条目），条目主体走 `GET /batches/:id/subjects/:asset/thumbnail`（不是按 `jobId`：未受理的条目也能显示）。
- **「从项目选」**：`GET /projects/:id/subjects` 返回 `{ asset, label, image }`（标签：参考图、主体重演的主体、提取风格的主体、多图重演的主体 N），服务端核对所选资产属于该项目。
- **测试位置**：同一项目多条目的启动、回写与重启中断写在 `boards.test.mjs`（经灵感板运行），没有另写 `batches.test.mjs` 用例；`board-session.test.mjs` 新增运行方式、参考图、主体列表的串行写入与冲突重读、加入与上传、能否运行。浏览器 `boards-subjects-wide`、`boards-subjects-narrow` 用 DOM 点击驱动（与现有灵感板场景一致），并断言新控件都是原生 `select`/`button`，键盘可达。
- **共用常量**：`MAX_BATCH_REVERSES` 移到 `lib/boards.ts`，`bridge/batch-scheduler.ts` 引用并转出，预检说明的「最多同时逆向 4 个」与调度同源（原说明误写为 8）。预览 fixture 的同时逆向数也改为 4。
- **界面细节**：多个主体时隐藏单主体区与成员上的「设为主体」，成员上为「设为参考图 / 已选参考」并以黄色描边标识；只在「一张参考 · 多个主体」下显示该标识。从「一个主体 · 多张参考」切到多个主体时，完整复刻自动改为主体重演。
- **视觉基线**：像素基线只登记 `workspace-wide`、`workspace-narrow` 两个核心场景（`agent-tool/ui/visual.mjs` 的 `visualScenarios`），工具拒绝为其他场景建基线，且须由人类审阅后 `accept`；仓库目前没有已接受的基线。2026-12-05 在本分支与 `main` 上分别运行 `ui.mjs verify --scenarios workspace-wide workspace-narrow`，按 `visualPolicy`（通道容差 8）逐像素比较两边截图：宽屏 1440×1002 与窄屏 600×902 都是 0 个像素不同，所以没有基线需要更新。`boards-subjects-wide`、`boards-subjects-narrow` 的截图已逐张检查（宽屏 1440 与 360px），据此修正了切回「一个主体 · 多张参考」后参考图描边仍显示、「已选为参考图」换行两处问题。
- **真机验证**：2026-12-05 在开发版服务上运行 1 张参考 × 4 个主体（主体重演、每个 1 张）：4 个逆向同时进行，先完成的等待其余逆向，全部逆向结束后 4 张同时请求生图，4 个版本都进参考图项目历史、当前版本不变。所选 Gemini 渠道对每张图返回 HTTP 404（运行前用户自己的 Gemini 任务同样失败），没有替用户切换渠道。用户改用 openai 渠道后，「重试失败项」让 4 项都只生图、沿用各自冻结的主体、不再逆向，主体 2、4 各得 1 张图，进参考图项目历史。主体 1、3 三次重试都在约 62–66 秒时被远端断开（「生图 API 连接失败」）。这与图片大小无关：大小相近的主体 2、4 都成功了。维护者换到 Gemini 渠道后，第 4 次重试在 24 秒内为这两项各生成 1 张，至此 4 个主体各有 1 张图在参考图项目历史中，项目的 `inputRevision` 始终不变。界面截图用 Playwright 在临时 profile 中加载开发版扩展（`.output/chrome-mv3-dev`）拍摄，扩展按固定 ID 自动连上开发版服务，拍到了主体列表、「已选参考」、运行记录（顶部参考图、每个主体一行）和「主体 | 参考 | 结果」对比。截图含真实项目图片，维护者决定只留在本机，不附到公开 PR。
