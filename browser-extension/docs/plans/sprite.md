# 互动精灵（sprite）路径：融合方案

> 状态：已实现；播放方式判定与背面朝向见 [sprite-facing.md](sprite-facing.md)。各帧怎么画已改为「骨架姿态 + 整表生成」，见 [sprite-pose-sheet.md](sprite-pose-sheet.md)：新计划带骨架，每个朝向的全部帧照着姿态模板一次画成一张整表；本文 §3.2 的「定稿帧 + 并行单帧」只用于骨架出现之前的旧计划。规划依据 2026-12-10 的代码阅读。
> 已定：出帧方式为「定稿帧 + 并行单帧」；不做代码抠图。
> 已实测（2026-12-10，真实调用）：Codex 内置生图、GPT Image 2 / 2.6、Nano Banana 3、Seedream 5.5 在文生图和带参考图编辑两种方式下都原生返回透明 PNG；GPT Image 2.5 因网关无可用账号未测到。详见 §4。

## 1. 一句话定位

第 6 条创作路径「互动精灵」：上传一张照片 → Agent 用 `sprite` 技能读图并产出**分帧计划** → 生图通道以原生透明先出**定稿帧**、再并行出各帧 → 本机服务**校验透明、裁边对齐、拼表** → 画布里直接**试玩**，导出透明 PNG 精灵表 + JSON atlas。

它和现有路径共用同一条骨架（项目、任务快照、Agent 逆向、生图通道、生成队列、画布），只新增三样东西：技能、拼表器、试玩节点。

## 2. 现有骨架与对应关系

| 现有链路 | 现有实现 | 精灵路径如何接入 |
|---|---|---|
| 路径规则 | `lib/creation-modes.ts`（`Mode`、`SUBJECTS`、`reverseIntent`、`admitInput`） | 新增 `sprite`：`SUBJECTS.sprite = "none"`，照片即项目参考图；`reverseIntent` 返回 `"sprite"` |
| 技能 | `.agents/skills/alchemy/`，`bridge/server.ts` 只认一个 `skillPath` | 新增 `.agents/skills/sprite/`；`skillPath` 改为按路径取技能的小表（`alchemy` 仍为缺省） |
| Agent 执行 | `bridge/agent.ts` `agentInput` / `outputSchema` / `parseResult`；`reframe-tools.ts` 提供看图与读参考两个工具 | 新增 `spriteOutputSchema` 与 `parseSpritePlan`；看图工具原样复用，读参考工具按快照读 sprite 技能的 references（工具名 `alchemy_read_reference` 不改） |
| 生图 | `bridge/image-api.ts`（OpenAI / Gemini / Magpie）、`bridge/generation.ts`（Codex 内置 image_gen） | 帧生成复用同一 `GenerationRequest`，新增 `transparent: true` 与「附图：定稿帧 + 照片」；各通道按 §4 的实测方式要透明 |
| 并发 | `bridge/generation-queue.ts`（全局 8） | 精灵帧占用同一队列，单任务并发上限另设 4 |
| 产物 | `Job.result`、`Job.generations[]`、`generation-groups` | 计划写入 `result.sprite`；每帧是一条 `Generation`，带 `spriteFrame`；整组用现有 `group` |
| 画布 | `EditorBoard` + `CanvasWorkspace`（输入节点、提示词节点、outputs 列） | 精灵模式换一组节点：照片、精灵设置、定稿帧、帧条、试玩 |

## 3. 三段式任务

### 3.1 规划（Agent + `sprite` 技能，消耗一次逆向额度）

输入快照：照片、视角（横版 / 等距 / 俯视）、动作（预设或自由文本）、帧数（4–8）、画风倾向（可缺省，由 Agent 按照片与视角给出）。

Agent 必须用 `alchemy_inspect_image` 实际裁看面部、发型、服饰、配色与轮廓，再输出 JSON：

```jsonc
{
  "title": "撑伞的邮差",
  "character": { "anchorsZh": [...], "anchorsEn": [...], "palette": ["#1f3a5f", ...], "proportion": "约 3 头身 Q 版" },
  "style": { "zh": "...", "en": "..." },
  "anchorPrompt": { "zh": "...", "en": "..." },
  "playback": "once",
  "frames": [
    { "name": "anticipation", "poseZh": "...", "poseEn": "...", "durationMs": 80, "contact": "ground" },
    { "name": "apex", "poseZh": "...", "poseEn": "...", "durationMs": 120, "contact": "air" }
  ],
  "negativePrompt": "...",
  "uncertainties": []
}
```

`playback` 说明试玩时帧怎么播，由技能按动作选：`once`（单次：空格播一次，跳跃、挥手、攻击）、`move`（移动循环：按住方向键时循环，跑步、走路）、`loop`（持续循环：一直原地循环，待机呼吸）。计划必须给出；播放方式出现前的旧记录没有这个字段，按 `once` 读，含义不变。

关键约定写进技能：**原地动画**（帧内不含位移，跳跃高度由试玩物理给出）、**统一机位与朝向**、**全身入画不被裁切**、**单角色、无地面、无投影、背景完全透明**。

`sprite` 技能结构对齐 alchemy：`SKILL.md` + `references/`：
- `views.md`：三种视角的机位与朝向约定；
- `actions.md`：把动作拆成关键帧的节奏法则；
- `consistency.md`：身份锚点的写法；
- `transparency.md`：透明输出的提示词规则（孤立主体、无投影与地面、半透明部件如头发和纱的写法）。

### 3.2 生成（生图通道，消耗 1 + N 次生图）

1. **定稿帧**：照片作参考，按 `anchorPrompt` 以透明背景出一张中立姿态的全身角色。用户确认后冻结，再进入下一步；不满意就重生成，这样不会把 N 帧的额度浪费在不理想的定稿上。
2. **分帧并行**：每帧附图顺序为「定稿帧、照片」（参考图在前，见既有经验），提示词 = 角色锚点 + 画风 + 该帧姿态 + 透明要求。单帧失败只重试该帧。

一致性靠「定稿帧作为每帧的第一参考」实现，不靠并发调用之间共享状态。

### 3.3 拼表（本机确定性处理，零额度）

新模块 `bridge/sprite-sheet.ts`（sharp），纯输入输出，可用合成 PNG 完整测试：

1. **透明校验**：图片必须带 alpha 通道，并且确有透明区域。不满足就判该帧失败，提示「通道未返回透明图」，不做任何抠图补救。「不透明」不能按 alpha = 255 判：实测 GPT 系列（含 Codex）主体像素的 alpha 是 250–254，只有约 0.1% 为 255。内容校验和连通块按 alpha ≥ 128 计，裁边按 alpha > 0 计，原值照存不改写。
2. **内容校验**：不透明像素不能触及画布边（否则判为「角色被裁切」）；除最大连通块外，任何连通块都不能达到最大块面积的四分之一（否则判为「出现多余物体」；甩出的水滴之类小碎块允许保留）。不合格的帧明确失败，可单帧重生成。
3. **裁边与缩放**：按 alpha > 0 的外接框裁边。所有帧用同一个缩放：先按各自画布高度归一（不同通道或尺寸的画布可比），再把定稿帧的角色高度缩到目标高度。不按单帧高度或面积各自缩放，否则蹲姿会被拉高、撑开的伞会把角色缩小。
4. **对齐**：所有单元格共用一个锚点（单元格水平中心、脚底基线）。水平按不透明像素的重心对齐；`contact: ground` 的帧最低不透明行落在基线上；`air` 的帧把重心放在定稿帧站立时的重心高度，跳起的高度由试玩物理给出。
5. **拼表**：等大单元格网格，输出 `sheet.png` 与 `atlas.json`。atlas 采用 TexturePacker JSON-Hash 结构：每帧 `frame`、`sourceSize`、`pivot`（归一化）与 `duration`；顶层 `animations` 给出帧序（PixiJS 读取这个位置）；`meta.image` 为 `sheet.png`。

精灵表是派生物：由已接受的帧和冻结的拼表参数随时重算，不另存第二份真相。

## 4. 透明输出

2026-12-10 用真实通道实测（同一提示词；编辑用第一张图作参考图，要求同一角色跳跃）：

| 通道 | 怎么要透明 | 文生图 | 参考图编辑 | 主体 alpha |
|---|---|---|---|---|
| Codex 内置 image_gen | 工具参数 `transparent_background: true`，由 Codex 模型自己填，所以只能在生成指令里要求它设置 | ✓ | ✓（`referenced_image_paths`） | 250–254 |
| GPT Image 2 / 2.6-flare / 2.6-sunburst（鱼鱼连线，OpenAI 兼容） | `background: "transparent"` + `output_format: "png"`，JSON 和 multipart 编辑都收 | ✓ | ✓ | 250–254 |
| GPT Image 2.5 | 同上 | 未测：网关 503「No available compatible accounts」 | 未测 | — |
| Seedream 5.5（apikey.fan，OpenAI 兼容） | 同上；文档规定透明必须配 png，配 jpeg 返回 400 | ✓ | ✓ | 255 |
| Nano Banana 3（Gemini generateContent，两个网关） | **没有请求字段**：只在提示词里要求透明背景就返回 RGBA；`imageConfig.mimeType` 被上游 400 拒收（yylx 网关静默丢弃，apikey.fan 原样转发） | ✓ | ✓ | 255 |

背景全部是真透明：合成到洋红底上检查，没有烘焙进 RGB 的棋盘格。编辑出的跳跃帧和参考角色保持了一致。

据此：
- 精灵任务五个通道都接受，Codex 不再排除。生成参数按通道写在 `image-api.ts` / `generation.ts`，用单元测试固定：OpenAI 兼容通道加 `background` 和 `output_format`；Gemini 不加任何字段（加了会被部分网关拒收），只靠提示词；Codex 在生成指令里要求设置 `transparent_background: true`。
- 透明在 Gemini 和 Codex 上都不是由请求保证的，所以生成后一律经过 §3.3 第 1 步的 alpha 校验，不合格的帧明确失败并单帧重试。
- Codex 出图尺寸不受控（实测 1199×1312），由 §3.3 的裁边和缩放统一处理。
- Seedream 在 apikey.fan 上走异步任务接口（`/images/generations/async`、`/images/edits/async`），透明字段同样随表单提交；本次实测用的是同步接口，异步接口待本机确认。

## 5. 画布

精灵模式下 `CanvasWorkspace` 换一组节点，沿用 `EditorBoard` 的拖拽、缩放、对象栏和 slots：

```
[照片] ──► [精灵设置] ──► [定稿帧] ──► [帧条 ×N] ──► [试玩]
            视角 · 动作 · 帧数    确认/重生成    单帧重试      键盘操作 · 导出
```

- **精灵设置**：视角用分段控件；动作用芯片加自由输入；当前生图通道不支持精灵任务时，在这里提示。
- **动作示例**收在设置节点的「示例」抽屉里，不放主导航。示例取动作本身，避开陈词，例如「收伞甩水」「滑板急停」「打喷嚏后揉鼻子」「被风吹掉帽子回头抓」。
- **定稿帧**：棋盘格底展示，对象栏提供「确认并出帧」和「重生成」。
- **帧条**：棋盘格底，逐帧显示状态，提供单帧重试；支持洋葱皮叠看相邻帧。
- **试玩**：纯净画布，不画场景。方向键移动；帧怎么播按计划的播放方式：**单次**按空格播一次，`air` 帧按跳跃抛物线离地；**移动循环**按住方向键时从第一帧起按各帧时长循环，松开停在第一帧，空格无效；**持续循环**不按键也一直循环，移动和停下都不重新开始，空格无效。后两种的 `air` 帧不离地，也不为跳跃预留高度。「播放方式」按钮组默认取计划的值，可在单次、移动循环、持续循环之间切换试看，切换后停在第一帧、不保存。可调帧率、逐帧步进（循环中调帧率或暂停后继续都保持当前帧），可开关锚点与包围盒，背景可在棋盘格、浅色、深色之间切换。像素风关闭平滑插值。播放逻辑放在纯模块 `lib/sprite-playground.ts`（状态机：idle / move / action；按时间取帧；跳跃抛物线），组件只负责绘制。
- **导出**放在试玩节点的对象栏：`sheet.png` + `atlas.json`（文件名含项目标题）。

批量画布（`lib/boards.ts` `BoardMode`）第一版不接精灵路径。

## 6. 存储与兼容

- `Job` 新增可选字段 `sprite`（设置快照，含所用通道与拼表参数），`Generation` 新增可选字段 `spriteFrame`（`"anchor"` 或帧序号）。旧记录没有这些字段，含义不变。
- 回滚到旧版本时，`isCreationMode` 不认识 `sprite`，按既有规则跳过并原样保留这类记录。
- 服务重启时，进行中的帧沿用现有网关任务恢复机制。拼表可重算，不需要恢复。

## 7. 分 PR 落地（每个都先写失败测试）

按依赖分三批，同一批内并行开发：

- **第一批**
  - **A 规则**：`creation-modes` 注册 `sprite`（互动精灵，不收主体图，精灵设置的受理与上下限）；`lib/sprite.ts` 解析 Agent 的精灵计划、读取 `spriteFrame`；`Job.sprite` 与 `Generation.spriteFrame` 类型。画布节点就绪前，路径选择器不列出精灵。
  - **B 拼表器**：`bridge/sprite-sheet.ts`（帧的透明与内容校验、裁边、统一缩放、对齐、拼表、atlas）与 `lib/sprite-atlas.ts`（atlas 类型与读取）。测试只用合成 PNG。
  - **C 试玩状态机**：纯模块 `lib/sprite-playground.ts`。
- **第二批**（A、B 合入后）
  - **D 技能与 Agent 规划**：`.agents/skills/sprite/`、按路径选技能、`spriteOutputSchema`、逆向任务受理与结果解析；失败路径覆盖帧数与设置不符、缺少姿态、出现 `[SUBJECT]`。
  - **E 生成编排**：各通道的透明请求字段（Gemini 不加字段、Codex 写进指令）；定稿帧确认后才并行出帧；单帧重试；每任务并发上限用假通道测试；生成后经拼表器校验。
- **第三批**：**F 画布与试玩**：节点、帧条、试玩、导出、示例抽屉；用合成数据做 preview 和浏览器测试；文档与 `unreleased.md`。

### 待本机验证（PR 内标 `needs-local-verify`）

- [ ] Codex、Pi、Claude Code 三个 Agent 真实执行 `sprite` 技能，输出能通过 schema
- [x] Codex、GPT Image 2 / 2.6、Nano Banana 3、Seedream 5.5 真实返回带 alpha 的 PNG（2026-12-10，单次文生图 + 单次参考图编辑）
- [ ] GPT Image 2.5 透明输出（本次网关无可用账号）
- [ ] Seedream 异步任务接口带透明字段
- [ ] Magpie 本机网关是否把 `background` 转给上游（本次未测）
- [ ] 头发、纱等半透明部件的边缘质量；多次生成下透明的稳定性（尤其 Gemini 与 Codex，这两个不由请求参数保证）
- [ ] 6 帧并行时的角色一致性与通道限流情况
- [ ] 已安装扩展中的画布试玩与导出

## 8. 待决定

- 是否需要可选的**一致性复核**步骤：再调用一次 Agent 对照定稿帧逐帧打分，标出需重生成的帧。代价是多一次逆向额度，第一版可以先不做。
