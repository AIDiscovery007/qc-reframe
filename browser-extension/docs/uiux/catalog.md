# UIUX 可执行目录（生成文件）

由 `node agent-tool/ui.mjs sync` 从规则目录和实际 CSS 生成；不要手工改数值。目录不代表全部项目规范已自动验证。

## 规则与来源

| ID | 规则 / 意图 | 表面 | 源码 |
| --- | --- | --- | --- |
| UI-CSS-IMPORT | 共享样式装载边界：工作台组件样式通过 style.css 聚合；网页浮层只把 tokens.css 与 shell.css 注入 ShadowRoot；组件不直接加载 CSS。 | workspace, content | [browser-extension/entrypoints/popup/style.css](../../../browser-extension/entrypoints/popup/style.css)、[browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css)、[browser-extension/entrypoints/content.ts](../../../browser-extension/entrypoints/content.ts)、[browser-extension/entrypoints/workspace/main.tsx](../../../browser-extension/entrypoints/workspace/main.tsx) |
| UI-TOKEN-DEFINED | 变量有定义或回退：CSS 变量必须有已知定义或合法回退；静态检查不证明运行时继承作用域。 | workspace, content | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css)、[browser-extension/entrypoints/popup/style.css](../../../browser-extension/entrypoints/popup/style.css)、[browser-extension/entrypoints/workspace/results.css](../../../browser-extension/entrypoints/workspace/results.css) |
| UI-TOKEN-COLOR | 品牌色复用 token：新声明复用已有品牌色变量；存量裸值先警告，不把所有固定数值视为错误。 | workspace, content | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css)、[browser-extension/entrypoints/popup/style.css](../../../browser-extension/entrypoints/popup/style.css) |
| UI-LAYOUT-CANVAS | 工作台画板关系：画板铺满工作区；节点适配后都在画板内、工具栏之上，连线数与节点相符；底部工具栏居中不溢出，缩放岛不压工具栏。 | workspace | [browser-extension/entrypoints/workspace/EditorBoard.tsx](../../../browser-extension/entrypoints/workspace/EditorBoard.tsx)、[browser-extension/entrypoints/workspace/editor-board.css](../../../browser-extension/entrypoints/workspace/editor-board.css)、[browser-extension/lib/editor-board.ts](../../../browser-extension/lib/editor-board.ts) |
| UI-IMAGE-PREVIEW | 图片预览入口：预览按钮贴合实际 contain 图片边缘，图片失败后不提供无效入口。 | workspace | [browser-extension/entrypoints/popup/ImagePreview.tsx](../../../browser-extension/entrypoints/popup/ImagePreview.tsx)、[browser-extension/entrypoints/popup/image-preview.css](../../../browser-extension/entrypoints/popup/image-preview.css) |
| UI-IMAGE-VIEWPORT | 图片视口与独立缩放栏：控制行占独立空间，不与图片视口相交；适配完整可见，缩放平移裁剪于视口，工具栏不触发图片手势。 | workspace | [browser-extension/entrypoints/popup/ImageViewer.tsx](../../../browser-extension/entrypoints/popup/ImageViewer.tsx)、[browser-extension/entrypoints/popup/image-viewer.css](../../../browser-extension/entrypoints/popup/image-viewer.css)、[browser-extension/entrypoints/popup/ImagePreview.tsx](../../../browser-extension/entrypoints/popup/ImagePreview.tsx)、[browser-extension/entrypoints/popup/image-preview.css](../../../browser-extension/entrypoints/popup/image-preview.css) |
| UI-EXAMPLE-STATE | 生产组件代表状态：预览数据驱动真实组件的空态、读取、忙碌、失败、禁用和长文本；不通过改DOM伪造业务状态。 | workspace | [browser-extension/entrypoints/workspace/CanvasWorkspace.tsx](../../../browser-extension/entrypoints/workspace/CanvasWorkspace.tsx) |
| UI-EXAMPLE-KEYBOARD | 原生控件与浮层交互：真实键盘验证设置切换组、图片缩放、dialog焦点约束、Escape关闭和焦点返回。 | workspace | [browser-extension/entrypoints/popup/SelectField.tsx](../../../browser-extension/entrypoints/popup/SelectField.tsx)、[browser-extension/entrypoints/popup/SettingsCenter.tsx](../../../browser-extension/entrypoints/popup/SettingsCenter.tsx)、[browser-extension/entrypoints/popup/ImagePreview.tsx](../../../browser-extension/entrypoints/popup/ImagePreview.tsx)、[browser-extension/lib/motion-dialog.ts](../../../browser-extension/lib/motion-dialog.ts) |

## 组件复用入口

| 组件 | 用法 | 源码 |
| --- | --- | --- |
| GenerationModelField | Magpie 工作台目标尺寸旁的目录模型选择；保存全局设置并跟随健康快照，失败保留当前选择。 | [browser-extension/entrypoints/popup/GenerationModelField.tsx](../../../browser-extension/entrypoints/popup/GenerationModelField.tsx) |
| GenerationGrid | 画板上的一组结果节点；多张时成组排成最多4列的缩略图，按预期比例占位，生成一张显示一张，格子是原生按钮，选中后显示对象操作条。 | [browser-extension/entrypoints/popup/GenerationGrid.tsx](../../../browser-extension/entrypoints/popup/GenerationGrid.tsx) |
| GenerationSizeFields | 原尺寸位置按生图模型展示预设；保留原始像素意图和历史提交快照，比例渠道独立。 | [browser-extension/entrypoints/popup/GenerationSizeFields.tsx](../../../browser-extension/entrypoints/popup/GenerationSizeFields.tsx) |
| ImageGenerationSettings | 设置中的生图渠道、私有凭据及保存反馈。 | [browser-extension/entrypoints/popup/ImageGenerationSettings.tsx](../../../browser-extension/entrypoints/popup/ImageGenerationSettings.tsx) |
| ApiKeySettings | OpenAI 兼容与 Gemini 渠道的多 Key 管理：添加时读取模型目录、刷新、重命名、删除、手动模型，以及按 Key 选模型保存。 | [browser-extension/entrypoints/popup/ApiKeySettings.tsx](../../../browser-extension/entrypoints/popup/ApiKeySettings.tsx) |
| AgentSetup | 当前 Agent 的安装、登录与 CLI 版本；一键安装、浏览器/设备码/API Key 登录，迟到响应按目标隔离。 | [browser-extension/entrypoints/popup/settings/AgentSetup.tsx](../../../browser-extension/entrypoints/popup/settings/AgentSetup.tsx) |
| AgentSettings | 设置中的逆向 Agent 选择与模型行，选择即验证，失败保留。 | [browser-extension/entrypoints/popup/settings/AgentSettings.tsx](../../../browser-extension/entrypoints/popup/settings/AgentSettings.tsx) |
| RuntimeSwitch / ChannelSwitch | 底部工具栏设置面板里的配置行；展开 coss Menu（ui/menu.tsx，原样引入，弹层挂进面板），嵌套切换 Agent → 模型 → 强度，或生图渠道（API 渠道再分 Key → 模型）。 | [browser-extension/entrypoints/popup/RuntimeSwitch.tsx](../../../browser-extension/entrypoints/popup/RuntimeSwitch.tsx) |
| coss Button / Toggle / Empty / Badge | 所有动作按钮、分段选择（segmented.ts）、空状态与标签；ui/*.tsx 原样取自 coss UI，只改导入路径，经 coss.css 映射到 Lovart token，不另写替代。 | [browser-extension/entrypoints/popup/ui/button.tsx](../../../browser-extension/entrypoints/popup/ui/button.tsx) |
| SelectField | 所有下拉框；保留原生键盘、禁用及 Escape 行为。 | [browser-extension/entrypoints/popup/SelectField.tsx](../../../browser-extension/entrypoints/popup/SelectField.tsx) |
| ImageCompare | 对照原图：参考图与生成结果叠在结果图原位，一条竖线左右拖动（或用方向键、Home/End）分开两者；最左全是结果，最右全是参考图。 | [browser-extension/entrypoints/popup/ImageCompare.tsx](../../../browser-extension/entrypoints/popup/ImageCompare.tsx) |
| ImagePreview / ImageViewer | 可放大图片；列表缩略图不开放预览，编辑输入才传旋转能力。 | [browser-extension/entrypoints/popup/ImagePreview.tsx](../../../browser-extension/entrypoints/popup/ImagePreview.tsx) |
| CanvasWorkspace | 工作台的输入、提示词和结果节点，并把主操作、更多操作与设置送进画板工具栏的插槽。 | [browser-extension/entrypoints/workspace/CanvasWorkspace.tsx](../../../browser-extension/entrypoints/workspace/CanvasWorkspace.tsx) |
| EditorBoard | 无限画板：节点、连线、平移缩放与自动适配，底部唯一工具栏（选择/平移、设置芯片、主操作与更多菜单）和锚定在工具栏上的设置面板。新增控件放进已有插槽，不另起工具栏。 | [browser-extension/entrypoints/workspace/EditorBoard.tsx](../../../browser-extension/entrypoints/workspace/EditorBoard.tsx) |
| TaskInstruction | 共用任务指令；沿用领域层的提交保护。 | [browser-extension/entrypoints/popup/TaskInstruction.tsx](../../../browser-extension/entrypoints/popup/TaskInstruction.tsx) |
| SettingsCenter | 设置中心：原生 dialog 内的 coss Tabs 五页；每行直接放 coss Switch、ToggleGroup、Select 或 Menu，改动即存，不加说明文字。 | [browser-extension/entrypoints/popup/SettingsCenter.tsx](../../../browser-extension/entrypoints/popup/SettingsCenter.tsx) |
| motion-dialog | 原生 dialog 的蒙板关闭、忙碌保护与焦点恢复。 | [browser-extension/lib/motion-dialog.ts](../../../browser-extension/lib/motion-dialog.ts) |
| BoardsView | 灵感板列表与详情：运行设置、参考图排序与上传、运行记录与参考/结果对比；状态只在 lib/board-session.ts。 | [browser-extension/entrypoints/workspace/BoardsView.tsx](../../../browser-extension/entrypoints/workspace/BoardsView.tsx) |

## 可重现场景

| ID | 表面 / 视口 | 状态 | 检查 |
| --- | --- | --- | --- |
| input-operation-workspace-retry | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputOperationRegression=retry | inputOperationRegression |
| input-operation-workspace-remove-recovery | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputOperationRegression=remove-recovery | inputOperationRegression |
| input-operation-workspace-save-failure | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputOperationRegression=save-failure | inputOperationRegression |
| input-operation-workspace-duplicate | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputOperationRegression=duplicate | inputOperationRegression |
| input-operation-workspace-read-late | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputOperationRegression=read-late | inputOperationRegression |
| input-operation-workspace-read-failure-late | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputOperationRegression=read-failure-late | inputOperationRegression |
| input-operation-workspace-save-late | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputOperationRegression=save-late | inputOperationRegression |
| input-operation-workspace-save-failure-late | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputOperationRegression=save-failure-late | inputOperationRegression |
| input-operation-workspace-rotation-failure | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputOperationRegression=rotation-failure | inputOperationRegression |
| input-operation-workspace-remove-failure | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputOperationRegression=remove-failure | inputOperationRegression |
| input-operation-multi-upload | workspace 1440×1000 | /workspace.html?state=multi&mode=multi-reenact&inputOperationRegression=multi-upload | inputOperationRegression |
| input-operation-multi-failure | workspace 1440×1000 | /workspace.html?state=multi&mode=multi-reenact&inputOperationRegression=multi-failure | inputOperationRegression |
| image-settings-sync-codex-to-magpie-manual | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&imageSettingsSyncRegression=codex-to-magpie-manual&generationDelay=60000&reverseDelay=300 | imageSettingsSyncRegression |
| image-settings-sync-codex-to-magpie-continuous | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&imageSettingsSyncRegression=codex-to-magpie-continuous&generationDelay=60000&reverseDelay=300 | imageSettingsSyncRegression |
| image-settings-sync-codex-to-magpie-batch | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&imageSettingsSyncRegression=codex-to-magpie-batch&generationDelay=60000&reverseDelay=300 | imageSettingsSyncRegression |
| image-settings-sync-magpie-to-codex-manual | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&imageSettingsSyncRegression=magpie-to-codex-manual&generationDelay=60000&reverseDelay=300 | imageSettingsSyncRegression |
| image-settings-sync-magpie-to-codex-continuous | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&imageSettingsSyncRegression=magpie-to-codex-continuous&generationDelay=60000&reverseDelay=300 | imageSettingsSyncRegression |
| image-settings-sync-magpie-to-codex-batch | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&imageSettingsSyncRegression=magpie-to-codex-batch&generationDelay=60000&reverseDelay=300 | imageSettingsSyncRegression |
| image-settings-sync-stale-health | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&imageSettingsSyncRegression=stale-health&generationDelay=60000&reverseDelay=300 | imageSettingsSyncRegression |
| image-settings-sync-rapid-switch | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&imageSettingsSyncRegression=rapid-switch&generationDelay=60000&reverseDelay=300 | imageSettingsSyncRegression |
| image-settings-sync-reopen-draft | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&imageSettingsSyncRegression=reopen-draft&generationDelay=60000&reverseDelay=300 | imageSettingsSyncRegression |
| image-settings-sync-snapshot | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&imageSettingsSyncRegression=snapshot&generationDelay=60000&reverseDelay=300 | imageSettingsSyncRegression |
| batch-toolbar-360 | workspace 360×1034 | /workspace.html?state=library&count=24 | batchToolbar |
| batch-toolbar-650 | workspace 650×1034 | /workspace.html?state=library&count=24 | batchToolbar |
| batch-toolbar-651 | workspace 651×1034 | /workspace.html?state=library&count=24 | batchToolbar |
| batch-toolbar-877 | workspace 877×1034 | /workspace.html?state=library&count=24 | batchToolbar |
| batch-toolbar-1440 | workspace 1440×1034 | /workspace.html?state=library&count=24 | batchToolbar |
| project-pagination-360 | workspace 360×800 | /workspace.html?state=library&count=61 | projectPagination |
| project-pagination-1440 | workspace 1440×800 | /workspace.html?state=library&count=61 | projectPagination |
| project-pagination-motion-1440 | workspace 1440×800 | /workspace.html?state=library&count=61 | projectPagination |
| batch-recreate-mixed | workspace 1440×1000 | /workspace.html?state=library&count=4&batchRecreateRegression=mixed | batchRecreateRegression |
| batch-recreate-retry | workspace 1440×1000 | /workspace.html?state=library&count=4&batchRecreateRegression=retry | batchRecreateRegression |
| batch-recreate-late | workspace 1440×1000 | /workspace.html?state=library&count=4&batchRecreateRegression=late&batchPreviewDelay=1500 | batchRecreateRegression |
| batch-recreate-narrow | workspace 360×740 | /workspace.html?state=library&count=4&batchRecreateRegression=narrow | batchRecreateRegression |
| batch-recreate-keyboard | workspace 360×740 | /workspace.html?state=library&count=4&batchRecreateRegression=keyboard | batchRecreateRegression |
| batch-recreate-history | workspace 1440×1000 | /workspace.html?state=library&count=4&batchRecreateRegression=history | batchRecreateRegression |
| batch-recreate-hidden | workspace 1440×1000 | /workspace.html?state=library&count=4&batchRecreateRegression=hidden | batchRecreateRegression |
| batch-recreate-all-accepted | workspace 1440×1000 | /workspace.html?state=library&count=4&batchRecreateRegression=all-accepted | batchRecreateRegression |
| batch-recreate-preflight-hidden | workspace 1440×1000 | /workspace.html?state=library&count=4&batchRecreateRegression=preflight-hidden&batchPreviewDelay=1500 | batchRecreateRegression |
| batch-recreate-retry-hidden | workspace 1440×1000 | /workspace.html?state=library&count=4&batchRecreateRegression=retry-hidden | batchRecreateRegression |
| workspace-wide | workspace 1440×1000 | /workspace.html?state=alignment | UI-LAYOUT-CANVAS, UI-IMAGE-PREVIEW |
| workspace-prompt | workspace 1440×1000 | /workspace.html?state=alignment / prompt | UI-LAYOUT-CANVAS, UI-IMAGE-PREVIEW |
| workspace-image-failed | workspace 1440×1000 | /workspace.html?state=alignment / image-failed | UI-LAYOUT-CANVAS, UI-IMAGE-PREVIEW |
| workspace-narrow | workspace 600×900 | /workspace.html?state=alignment | UI-LAYOUT-CANVAS, UI-IMAGE-PREVIEW |
| generation-readiness-workspace-magpie | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&generationReadinessRegression=magpie&generationDelay=60000 | generationReadinessRegression |
| generation-readiness-workspace-ready | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&generationReadinessRegression=ready&generationDelay=60000 | generationReadinessRegression |
| generation-readiness-workspace-blocked | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&generationReadinessRegression=blocked&generationDelay=60000 | generationReadinessRegression |
| page-reload | workspace 1440×1000 | /workspace.html?state=alignment&pageReloadRegression=1 | pageReloadRegression |
| result-delete | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&group=4&deleteFailures=1&generationDelay=60000&resultDeleteRegression=1 | resultDeleteRegression |
| result-reveal | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&group=4&task=11111111-1111-4111-8111-111111111111&generation=55555555-5555-4555-8555-555555555555&resultRevealRegression=1 | resultRevealRegression |
| generation-motion-full | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&generationMotionRegression=full&generationDelay=2500 | generationMotionRegression |
| generation-motion-failed | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&generationMotionRegression=failed&generationDelay=2500&failImage=1 | generationMotionRegression |
| generation-motion-reduce | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&generationMotionRegression=reduce&generationDelay=2500 | generationMotionRegression |
| generation-motion-reverse | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&generationMotionRegression=reverse&generationDelay=2500&reverseDelay=8000 | generationMotionRegression |
| board-stacking | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&group=4&task=11111111-1111-4111-8111-111111111111&generation=55555555-5555-4555-8555-555555555555&boardStackingRegression=1 | boardStackingRegression |
| result-restore | workspace 1440×1000 | /workspace.html?state=alignment&resultRestoreRegression=1&generationImageDelay=1500 | resultRestoreRegression |
| sprite-wide | workspace 1440×1000 | /workspace.html?state=alignment&mode=sprite&spriteRegression=wide&reverseDelay=300&generationDelay=1000&spriteFailures=anchor,2&spriteSheetFailures=1&spriteImageFailures=1 | spriteRegression |
| sprite-narrow | workspace 360×740 | /workspace.html?state=alignment&mode=sprite&spriteRegression=narrow&reverseDelay=300&generationDelay=1000&spriteFailures=anchor,2&spriteSheetFailures=1&spriteImageFailures=1&spritePlayback=move | spriteRegression |
| sprite-back-wide | workspace 1440×1000 | /workspace.html?state=alignment&mode=sprite&spriteBackRegression=wide&reverseDelay=300&generationDelay=600&spritePlayback=move&spriteFailures=back:anchor,back:1 | spriteBackRegression |
| sprite-back-narrow | workspace 360×740 | /workspace.html?state=alignment&mode=sprite&spriteBackRegression=narrow&reverseDelay=300&generationDelay=600&spritePlayback=move&spriteFailures=back:anchor,back:1 | spriteBackRegression |
| sprite-sheet-wide | workspace 1440×1000 | /workspace.html?state=alignment&mode=sprite&spriteSheetRegression=wide&spritePosed=1&reverseDelay=300&generationDelay=600&spriteFailures=sheet | spriteSheetRegression |
| sprite-sheet-narrow | workspace 360×740 | /workspace.html?state=alignment&mode=sprite&spriteSheetRegression=narrow&spritePosed=1&reverseDelay=300&generationDelay=600&spriteFailures=back:sheet | spriteSheetRegression |
| generation-actions | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&generationActionsRegression=1&generationDelay=60000&generationStartDelay=200 | generationActionsRegression |
| recreate-edit-submit | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&recreateEditRegression=submit&generationDelay=1000&generationStartDelay=200 | recreateEditRegression |
| recreate-edit-failed | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&recreateEditRegression=failed&generationDelay=1000&generationStartDelay=200&generationStart=failed | recreateEditRegression |
| recreate-edit-legacy | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&recreateEditRegression=legacy&generationDelay=1000&generationStartDelay=200&editProfile=none | recreateEditRegression |
| generation-readiness-workspace | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate | generationReadiness |
| generation-readiness-workspace-narrow | workspace 360×740 | /workspace.html?state=alignment&mode=recreate | generationReadiness |
| end-to-end-keyboard-workspace-cancel | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&endToEndKeyboard=1&startDelay=4000&reverseDelay=60000 | endToEndKeyboard |
| end-to-end-keyboard-workspace-failure | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&endToEndKeyboard=1&startDelay=4000&reverseDelay=60000&start=failed | endToEndKeyboard |
| end-to-end-keyboard-workspace-tab | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&endToEndKeyboard=1&startDelay=4000&reverseDelay=60000 | endToEndKeyboard |
| end-to-end-keyboard-workspace-tab-failure | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&endToEndKeyboard=1&startDelay=4000&reverseDelay=60000&start=failed | endToEndKeyboard |
| end-to-end-keyboard-workspace-project | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&endToEndKeyboard=1&startDelay=4000&reverseDelay=60000 | endToEndKeyboard |
| end-to-end-keyboard-workspace-project-failure | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&endToEndKeyboard=1&startDelay=4000&reverseDelay=60000&start=failed | endToEndKeyboard |
| end-to-end-workspace | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&endToEndRegression=workspace&generationDelay=1000&startDelay=200&reverseDelay=1500 | endToEndRegression |
| end-to-end-cancel | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&endToEndRegression=cancel&generationDelay=1000&startDelay=200&reverseDelay=1500 | endToEndRegression |
| end-to-end-phase-cancel | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&endToEndRegression=phase-cancel&generationDelay=1000&startDelay=200&reverseDelay=300&generationStartDelay=2000 | endToEndRegression |
| end-to-end-context | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&endToEndRegression=context&generationDelay=1000&startDelay=200&reverseDelay=1500 | endToEndRegression |
| end-to-end-reverse-failed | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&endToEndRegression=reverse-failed&generationDelay=1000&startDelay=200&reverseDelay=1500&reverse=failed | endToEndRegression |
| end-to-end-generation-failed | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&endToEndRegression=generation-failed&generationDelay=1000&startDelay=200&reverseDelay=1500&fx=failed | endToEndRegression |
| image-order-paired | workspace 1440×1000 | /workspace.html?state=projects&mode=style&imageOrderRegression=paired&inputSaveDelay=100 | imageOrderRegression |
| image-order-multi | workspace 1440×1000 | /workspace.html?state=multi&mode=multi-reenact&imageOrderRegression=multi&inputSaveDelay=100 | imageOrderRegression |
| image-order-legacy | workspace 1440×1000 | /workspace.html?state=projects&mode=style&imageOrderRegression=legacy&inputSaveDelay=100 | imageOrderRegression |
| image-order-failed | workspace 1440×1000 | /workspace.html?state=projects&mode=style&imageOrderRegression=failed&inputSaveDelay=100&inputSaveFailures=1 | imageOrderRegression |
| image-label-workspace | workspace 1440×1000 | /workspace.html?state=projects&mode=style&imageOrderRegression=label | imageOrderRegression |
| image-instruction-default-paired | workspace 1440×1000 | /workspace.html?state=projects&mode=style&imageOrderRegression=paired&instructionFixture=default&inputSaveDelay=100 | imageOrderRegression |
| image-instruction-legacy-paired | workspace 1440×1000 | /workspace.html?state=projects&mode=reenact&imageOrderRegression=instruction-legacy&instructionFixture=legacy&inputSaveDelay=100 | imageOrderRegression |
| image-instruction-default-multi | workspace 1440×1000 | /workspace.html?state=multi&mode=multi-reenact&imageOrderRegression=multi&instructionFixture=default&inputSaveDelay=100 | imageOrderRegression |
| image-order-keyboard-new | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputSaveDelay=4000&imageOrderFixture=new | imageOrderKeyboard |
| image-order-keyboard-history | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputSaveDelay=4000 | imageOrderKeyboard |
| image-order-keyboard-failure | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputSaveDelay=4000&inputSaveFailures=1 | imageOrderKeyboard |
| image-order-keyboard-late | workspace 1440×1000 | /workspace.html?state=projects&mode=style&inputSaveDelay=4000&secondTask=1 | imageOrderKeyboard |
| auto-style | workspace 1440×1000 | /workspace.html?state=projects&mode=style&autoStyleRegression=1&inputSaveDelay=250 | autoStyleRegression |
| creation-context | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&inputSaveDelay=1800&creationContextRegression=mode | creationContextRegression |
| automatic-connection-workspace | workspace 1440×1000 | /workspace.html?state=empty&connectionRegression=1 | connectionRegression |
| automatic-connection-workspace-narrow | workspace 320×740 | /workspace.html?state=empty&connectionRegression=1 | connectionRegression |
| settings-recovery-narrow | workspace 320×740 | /workspace.html?state=library&settingsRegression=1 | settingsRegression |
| settings-recovery | workspace 1440×1000 | /workspace.html?state=library&settingsRegression=1 | settingsRegression |
| plugin-instructions-failure | workspace 1440×1000 | /workspace.html?state=library&pluginInstructionsRegression=failure | pluginInstructionsRegression |
| plugin-instructions-narrow | workspace 360×740 | /workspace.html?state=library&pluginInstructionsRegression=narrow | pluginInstructionsRegression |
| service-upgrade-available | workspace 1440×1000 | /workspace.html?state=library&upgradeRegression=available | upgradeRegression |
| service-upgrade-failed | workspace 1440×1000 | /workspace.html?state=library&upgradeRegression=failed | upgradeRegression |
| service-upgrade-reload | workspace 1440×1000 | /workspace.html?state=library&upgradeRegression=reload | upgradeRegression |
| service-upgrade-blocked | workspace 1440×1000 | /workspace.html?state=library&upgradeRegression=blocked | upgradeRegression |
| service-upgrade-check-failed | workspace 1440×1000 | /workspace.html?state=library&upgradeRegression=check-failed | upgradeRegression |
| service-upgrade-current | workspace 1440×1000 | /workspace.html?state=library&upgradeRegression=current | upgradeRegression |
| service-upgrade-found | workspace 1440×1000 | /workspace.html?state=library&upgradeRegression=found | upgradeRegression |
| service-upgrade-skip | workspace 1440×1000 | /workspace.html?state=library&upgradeRegression=skip | upgradeRegression |
| service-upgrade-narrow | workspace 320×740 | /workspace.html?state=library&upgradeRegression=narrow | upgradeRegression |
| service-upgrade-outdated | workspace 1440×1000 | /workspace.html?state=library&upgradeRegression=outdated | upgradeRegression |
| service-upgrade-manual | workspace 1440×1000 | /workspace.html?state=library&upgradeRegression=manual | upgradeRegression |
| runtime-switch-reverse | workspace 1440×1000 | /workspace.html?state=result&runtimeSwitchRegression=reverse | runtimeSwitchRegression |
| runtime-switch-reverse-failure | workspace 1440×1000 | /workspace.html?state=result&runtimeSwitchRegression=reverse-failure | runtimeSwitchRegression |
| runtime-switch-channel | workspace 1440×1000 | /workspace.html?state=result&runtimeSwitchRegression=channel | runtimeSwitchRegression |
| runtime-switch-channel-failure | workspace 1440×1000 | /workspace.html?state=result&runtimeSwitchRegression=channel-failure | runtimeSwitchRegression |
| runtime-switch-channel-keys | workspace 1440×1000 | /workspace.html?state=result&runtimeSwitchRegression=channel-keys | runtimeSwitchRegression |
| runtime-switch-narrow | workspace 360×740 | /workspace.html?state=result&runtimeSwitchRegression=narrow | runtimeSwitchRegression |
| workspace-image-model-switch | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&workspaceImageModelRegression=switch&generationDelay=60000&reverseDelay=60000 | workspaceImageModelRegression |
| workspace-image-model-empty | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&workspaceImageModelRegression=empty&generationDelay=60000&reverseDelay=60000 | workspaceImageModelRegression |
| workspace-image-model-narrow | workspace 360×740 | /workspace.html?state=projects&count=4&mode=style&workspaceImageModelRegression=narrow&generationDelay=60000&reverseDelay=60000 | workspaceImageModelRegression |
| workspace-image-model-directory-failure | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&workspaceImageModelRegression=directory-failure&generationDelay=60000&reverseDelay=60000 | workspaceImageModelRegression |
| workspace-image-model-save-failure | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&workspaceImageModelRegression=save-failure&generationDelay=60000&reverseDelay=60000 | workspaceImageModelRegression |
| workspace-image-model-stale-directory | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&workspaceImageModelRegression=stale-directory&generationDelay=60000&reverseDelay=60000 | workspaceImageModelRegression |
| workspace-image-model-stale-health | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&workspaceImageModelRegression=stale-health&generationDelay=60000&reverseDelay=60000 | workspaceImageModelRegression |
| workspace-image-model-snapshot | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&workspaceImageModelRegression=snapshot&generationDelay=60000&reverseDelay=60000 | workspaceImageModelRegression |
| workspace-image-model-reverse-busy | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&workspaceImageModelRegression=reverse-busy&generationDelay=60000&reverseDelay=60000 | workspaceImageModelRegression |
| workspace-image-model-background-busy | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&workspaceImageModelRegression=background-busy&generationDelay=60000&reverseDelay=60000 | workspaceImageModelRegression |
| magpie-workflows-manual | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&magpieWorkflowsRegression=manual&generationDelay=1000&reverseDelay=300 | magpieWorkflowsRegression |
| magpie-workflows-custom | workspace 360×740 | /workspace.html?state=projects&count=4&mode=style&magpieWorkflowsRegression=custom&generationDelay=1000&reverseDelay=300 | magpieWorkflowsRegression |
| magpie-workflows-custom-invalid | workspace 360×740 | /workspace.html?state=projects&count=4&mode=style&magpieWorkflowsRegression=custom-invalid&generationDelay=1000&reverseDelay=300 | magpieWorkflowsRegression |
| magpie-workflows-continuous | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&magpieWorkflowsRegression=continuous&generationDelay=1000&reverseDelay=300 | magpieWorkflowsRegression |
| magpie-workflows-batch | workspace 1440×1000 | /workspace.html?state=library&count=4&mode=style&magpieWorkflowsRegression=batch&generationDelay=1000&reverseDelay=300 | magpieWorkflowsRegression |
| magpie-workflows-history | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&magpieWorkflowsRegression=history&generationDelay=1000&reverseDelay=300 | magpieWorkflowsRegression |
| magpie-workflows-save-retry | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&magpieWorkflowsRegression=save-retry&generationDelay=1000&reverseDelay=300 | magpieWorkflowsRegression |
| magpie-workflows-save-asset | workspace 1440×1000 | /workspace.html?state=projects&count=4&mode=style&magpieWorkflowsRegression=save-asset&generationDelay=1000&reverseDelay=300 | magpieWorkflowsRegression |
| magpie-workflows-gemini-ratios | workspace 360×740 | /workspace.html?state=projects&count=4&mode=style&magpieWorkflowsRegression=gemini-ratios&imageModel=fixture/gemini-3-pro-image&generationDelay=1000&reverseDelay=300 | magpieWorkflowsRegression |
| magpie-workflows-unknown-auto | workspace 360×740 | /workspace.html?state=projects&count=4&mode=style&magpieWorkflowsRegression=unknown-auto&imageModel=fixture/unknown&generationDelay=1000&reverseDelay=300 | magpieWorkflowsRegression |
| magpie-workflows-model-switch | workspace 360×740 | /workspace.html?state=projects&count=4&mode=style&magpieWorkflowsRegression=model-switch&generationDelay=1000&reverseDelay=300 | magpieWorkflowsRegression |
| magpie-workflows-batch-snapshot | workspace 1440×1000 | /workspace.html?state=library&count=4&mode=style&magpieWorkflowsRegression=batch-snapshot&generationDelay=1000&reverseDelay=300 | magpieWorkflowsRegression |
| generation-groups | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&generationGroupsRegression=1&generationDelay=1000&generationStagger=4000 | generationGroupsRegression |
| generation-group-grid-wide | workspace 1440×1000 | /workspace.html?state=alignment&group=8&groupState=mixed | UI-EXAMPLE-STATE, UI-LAYOUT-CANVAS |
| generation-group-grid-narrow | workspace 360×740 | /workspace.html?state=alignment&group=8&groupState=mixed | UI-EXAMPLE-STATE, UI-LAYOUT-CANVAS |
| image-settings-wide | workspace 1440×1000 | /workspace.html?state=library&imageSettingsRegression=wide | imageSettingsRegression |
| image-settings-narrow | workspace 360×740 | /workspace.html?state=library&imageSettingsRegression=narrow | imageSettingsRegression |
| image-keys-wide | workspace 1440×1000 | /workspace.html?state=library&imageKeysRegression=wide | imageKeysRegression |
| image-keys-narrow | workspace 360×740 | /workspace.html?state=library&imageKeysRegression=narrow | imageKeysRegression |
| example-workspace-empty | workspace 1440×1000 | /workspace.html?state=empty | UI-EXAMPLE-STATE |
| example-input-loading | workspace 1440×1000 | /workspace.html?state=alignment&reference=pending&referenceDelay=60000 | UI-EXAMPLE-STATE |
| example-reverse-busy | workspace 1440×1000 | /workspace.html?state=running | UI-EXAMPLE-STATE |
| example-reverse-failed | workspace 1440×1000 | /workspace.html?state=failed | UI-EXAMPLE-STATE |
| example-no-model | workspace 1440×1000 | /workspace.html?state=models-new | UI-EXAMPLE-STATE |
| example-project-switch | workspace 1440×1000 | /workspace.html?state=alignment&mode=recreate&results=4&generationImageDelay=250&openDelay=200 | UI-EXAMPLE-STATE, UI-LAYOUT-CANVAS |
| example-long-instruction | workspace 1440×1000 | /workspace.html?state=alignment | UI-EXAMPLE-STATE, UI-LAYOUT-CANVAS |
| example-result-compare | workspace 1440×1000 | /workspace.html?state=alignment | UI-EXAMPLE-STATE |
| example-result-compare-failed | workspace 1440×1000 | /workspace.html?state=alignment&jobReference=failed | UI-EXAMPLE-STATE |
| example-image-viewer | workspace 1440×1000 | /workspace.html?state=alignment | UI-EXAMPLE-KEYBOARD, UI-IMAGE-VIEWPORT |
| example-image-viewer-portrait | workspace 975×1034 | /workspace.html?state=alignment | UI-EXAMPLE-KEYBOARD, UI-IMAGE-VIEWPORT |
| example-image-viewer-narrow | workspace 320×740 | /workspace.html?state=alignment | UI-EXAMPLE-KEYBOARD, UI-IMAGE-VIEWPORT |
| example-image-viewer-short | workspace 320×360 | /workspace.html?state=alignment | UI-EXAMPLE-KEYBOARD, UI-IMAGE-VIEWPORT |
| example-image-viewer-result-short | workspace 640×360 | /workspace.html?state=alignment | UI-EXAMPLE-KEYBOARD, UI-IMAGE-VIEWPORT |
| example-native-controls | workspace 1440×1000 | /workspace.html?state=alignment | UI-EXAMPLE-KEYBOARD |
| agent-settings-layout-wide | workspace 1440×1000 | /workspace.html?state=library&settingsUi=wide&cli=wide | UI-EXAMPLE-STATE |
| agent-settings-layout-narrow | workspace 320×740 | /workspace.html?state=library&settingsUi=narrow&cli=narrow | UI-EXAMPLE-STATE |
| agent-settings-layout-360 | workspace 360×740 | /workspace.html?state=library&settingsUi=360&cli=360 | UI-EXAMPLE-STATE |
| agent-settings-layout-956 | workspace 956×1034 | /workspace.html?state=library&settingsUi=956&cli=956 | UI-EXAMPLE-STATE |
| agent-settings-layout-loading | workspace 320×740 | /workspace.html?state=library&settingsUi=loading&cli=loading | UI-EXAMPLE-STATE |
| agent-settings-layout-missing | workspace 320×740 | /workspace.html?state=library&settingsUi=missing&cli=missing | UI-EXAMPLE-STATE |
| agent-settings-layout-failed | workspace 320×740 | /workspace.html?state=library&settingsUi=failed&cli=failed | UI-EXAMPLE-STATE |
| agent-settings-layout-custom | workspace 320×740 | /workspace.html?state=library&settingsUi=custom&cli=custom | UI-EXAMPLE-STATE |
| agent-settings-layout-updating | workspace 320×740 | /workspace.html?state=library&settingsUi=updating&cli=updating | UI-EXAMPLE-STATE |
| agent-settings-layout-installing | workspace 320×740 | /workspace.html?state=library&settingsUi=installing&cli=installing | UI-EXAMPLE-STATE |
| boards-wide | workspace 1440×1000 | /workspace.html?state=works&boards=run&boardsRegression=wide&boardRunDelay=300 | boardsRegression |
| boards-narrow | workspace 360×740 | /workspace.html?state=works&boards=run&boardsRegression=narrow&boardRunDelay=300 | boardsRegression |
| boards-conflict | workspace 1440×1000 | /workspace.html?state=works&boards=run&boardsRegression=conflict&boardRunDelay=300&boardConflict=1 | boardsRegression |
| boards-subjects-wide | workspace 1440×1000 | /workspace.html?state=works&boards=many&boardsRegression=subjects-wide&boardRunDelay=300&boardSubjectRace=1 | boardsRegression |
| boards-subjects-narrow | workspace 360×740 | /workspace.html?state=works&boards=many&boardsRegression=subjects-narrow&boardRunDelay=300&boardSubjectRace=1 | boardsRegression |
| agent-settings-wide | workspace 1440×1000 | /workspace.html?state=library&agentSettingsRegression=wide | agentSettingsRegression |
| agent-settings-narrow | workspace 320×740 | /workspace.html?state=library&agentSettingsRegression=narrow | agentSettingsRegression |

## CSS 变量清单

这是声明清单，包含状态/媒体查询覆盖；同名变量有不同作用域，不代表每个数值都可全局复用。CSS 是数值唯一来源。

| 变量 | 值 | 选择器 | 来源行 |
| --- | --- | --- | --- |
| --color-background | var(--ground) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):33 |
| --color-foreground | var(--ink) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):34 |
| --color-card | var(--ground) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):35 |
| --color-card-foreground | var(--ink) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):36 |
| --color-popover | var(--ground) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):37 |
| --color-popover-foreground | var(--ink) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):38 |
| --color-primary | var(--invert) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):39 |
| --color-primary-foreground | var(--on-invert) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):40 |
| --color-secondary | var(--fill) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):41 |
| --color-secondary-foreground | var(--ink) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):42 |
| --color-muted | var(--fill) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):43 |
| --color-muted-foreground | var(--ink-soft) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):44 |
| --color-accent | var(--fill) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):45 |
| --color-accent-foreground | var(--ink) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):46 |
| --color-border | var(--line) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):47 |
| --color-input | var(--line-strong) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):48 |
| --color-ring | var(--ink-faint) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):49 |
| --color-destructive | var(--danger) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):50 |
| --color-destructive-foreground | var(--danger-ink) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):51 |
| --color-info | var(--highlight) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):52 |
| --color-info-foreground | var(--highlight) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):53 |
| --color-success | var(--success) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):54 |
| --color-success-foreground | var(--success) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):55 |
| --color-warning | var(--warning) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):56 |
| --color-warning-foreground | var(--warning-ink) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):57 |
| --color-brand | var(--brand) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):58 |
| --color-panel | var(--panel) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):59 |
| --radius-sm | 4px | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):60 |
| --radius-md | 6px | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):61 |
| --radius-lg | 8px | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):62 |
| --radius-xl | 12px | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):63 |
| --radius-2xl | 20px | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):64 |
| --font-sans | var(--font) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):65 |
| --font-heading | var(--font) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):66 |
| --font-mono | var(--mono) | theme | [browser-extension/entrypoints/popup/coss.css](../../../browser-extension/entrypoints/popup/coss.css):67 |
| --select-inset | 10px | .select-control | [browser-extension/entrypoints/popup/style.css](../../../browser-extension/entrypoints/popup/style.css):75 |
| --ground | #ffffff | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):4 |
| --panel | #f5f5f5 | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):5 |
| --ink | rgba(0, 0, 0, .9) | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):6 |
| --ink-soft | rgba(0, 0, 0, .55) | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):7 |
| --ink-faint | rgba(0, 0, 0, .3) | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):8 |
| --line | rgba(0, 0, 0, .07) | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):9 |
| --line-strong | rgba(0, 0, 0, .1) | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):10 |
| --fill | rgba(0, 0, 0, .04) | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):11 |
| --fill-hover | rgba(0, 0, 0, .06) | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):12 |
| --fill-selected | rgba(0, 0, 0, .08) | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):13 |
| --invert | #2c2c2c | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):14 |
| --invert-hover | #4a4a4a | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):15 |
| --invert-press | #1a1a1a | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):16 |
| --on-invert | #ffffff | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):17 |
| --brand | #e1ff67 | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):18 |
| --logo | #ffd440 | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):20 |
| --warning | #f59e0b | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):21 |
| --warning-ink | #b45309 | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):22 |
| --highlight | #3b82f6 | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):23 |
| --success | #22a06b | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):24 |
| --danger | #e74c3c | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):25 |
| --danger-ink | #b3261e | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):26 |
| --danger-wash | rgba(231, 76, 60, .06) | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):27 |
| --shadow-float | 0 16px 24px -8px rgba(0, 0, 0, .06), 0 4px 8px -4px rgba(0, 0, 0, .04), 0 1px 1px rgba(0, 0, 0, .02) | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):28 |
| --shadow-pop | 0 24px 48px -12px rgba(0, 0, 0, .14), 0 8px 16px -8px rgba(0, 0, 0, .06), 0 0 0 1px rgba(0, 0, 0, .05) | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):29 |
| --scrim | rgba(0, 0, 0, .32) | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):30 |
| --ease | cubic-bezier(.4, 0, .2, 1) | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):31 |
| --font | "Inter Variable", Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):32 |
| --mono | ui-monospace, "SF Mono", Menlo, monospace | :root, :host | [browser-extension/entrypoints/popup/tokens.css](../../../browser-extension/entrypoints/popup/tokens.css):33 |
| --float | 0 0 0 .5px var(--line-strong), var(--shadow-float) | .editor-board | [browser-extension/entrypoints/workspace/editor-board.css](../../../browser-extension/entrypoints/workspace/editor-board.css):5 |
| --tile | 320px | .editor-tile | [browser-extension/entrypoints/workspace/editor-board.css](../../../browser-extension/entrypoints/workspace/editor-board.css):42 |
| --tile | 200px | .editor-group .editor-tile | [browser-extension/entrypoints/workspace/editor-board.css](../../../browser-extension/entrypoints/workspace/editor-board.css):44 |
| --cols | 1 | .editor-group[data-cols="1"] | [browser-extension/entrypoints/workspace/editor-board.css](../../../browser-extension/entrypoints/workspace/editor-board.css):45 |
| --cols | 3 | .editor-group[data-cols="3"] | [browser-extension/entrypoints/workspace/editor-board.css](../../../browser-extension/entrypoints/workspace/editor-board.css):46 |
| --cols | 4 | .editor-group[data-cols="4"] | [browser-extension/entrypoints/workspace/editor-board.css](../../../browser-extension/entrypoints/workspace/editor-board.css):47 |
| --project-squeeze | cubic-bezier(0.2, 0.8, 0.2, 1) | .workspace-project-library | [browser-extension/entrypoints/workspace/project-library.css](../../../browser-extension/entrypoints/workspace/project-library.css):37 |
| --task-accent | var(--ink) | .task-orchestration | [browser-extension/entrypoints/workspace/task-orchestration.css](../../../browser-extension/entrypoints/workspace/task-orchestration.css):3 |
| --task-accent | var(--success) | .task-orchestration[data-state=success] | [browser-extension/entrypoints/workspace/task-orchestration.css](../../../browser-extension/entrypoints/workspace/task-orchestration.css):6 |
| --workspace-footer-height | 88px | .workspace-app | [browser-extension/entrypoints/workspace/workspace.css](../../../browser-extension/entrypoints/workspace/workspace.css):3 |
| --sidebar-inset | 12px | .workspace-app | [browser-extension/entrypoints/workspace/workspace.css](../../../browser-extension/entrypoints/workspace/workspace.css):3 |
| --sidebar-width | 232px | .workspace-app | [browser-extension/entrypoints/workspace/workspace.css](../../../browser-extension/entrypoints/workspace/workspace.css):3 |
| --sidebar-width | 60px | .workspace-app[data-sidebar-collapsed="true"] | [browser-extension/entrypoints/workspace/workspace.css](../../../browser-extension/entrypoints/workspace/workspace.css):36 |
| --sidebar-inset | 8px | .workspace-app[data-sidebar-collapsed="true"] | [browser-extension/entrypoints/workspace/workspace.css](../../../browser-extension/entrypoints/workspace/workspace.css):36 |
| --sidebar-width | 196px | .workspace-app | [browser-extension/entrypoints/workspace/workspace.css](../../../browser-extension/entrypoints/workspace/workspace.css):81 |
| --sidebar-inset | 10px | .workspace-app | [browser-extension/entrypoints/workspace/workspace.css](../../../browser-extension/entrypoints/workspace/workspace.css):81 |
| --sidebar-width | 52px | .workspace-app[data-sidebar-collapsed="true"] | [browser-extension/entrypoints/workspace/workspace.css](../../../browser-extension/entrypoints/workspace/workspace.css):89 |
| --sidebar-inset | 6px | .workspace-app[data-sidebar-collapsed="true"] | [browser-extension/entrypoints/workspace/workspace.css](../../../browser-extension/entrypoints/workspace/workspace.css):89 |

## 覆盖边界

- 预览示例不验证真实扩展；extension独立命令负责声明的宿主页面与closed ShadowRoot外部行为，closed ShadowRoot内部几何仍未覆盖。
- 静态 token 定义检查不证明每个选择器的继承、级联和 computed value 正确。
- visual工具提供像素对比；真实基线仍须人工审阅后接受，截图或差异阈值不能证明全部设计与动效正确。
- 仅覆盖目录列出的场景与规则；预览有通知条及尺寸修正，不能混作实机截图。
- 阶段2代表状态由生产组件及预览数据运行，覆盖图片查看、原生select、帮助、dialog键盘与焦点；不是每个组件与每种状态的笛卡尔积。
- 未覆盖原生系统下拉的像素外观、触屏/屏幕阅读器、旋转应用中禁止关闭、嵌套dialog与真实模型；headless原生picker键盘不支持时单独标记skipped。
