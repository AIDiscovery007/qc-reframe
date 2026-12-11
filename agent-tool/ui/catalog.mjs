// Rule ownership and coverage, not a second source of design values.
const popup = 'browser-extension/entrypoints/popup/';
const workspace = 'browser-extension/entrypoints/workspace/';
export const rules = [
  { id: 'UI-CSS-IMPORT', title: '共享样式装载边界', kind: 'static', surfaces: ['workspace', 'content'], sources: [popup + 'style.css', popup + 'tokens.css', 'browser-extension/entrypoints/content.ts', workspace + 'main.tsx'], intent: '工作台组件样式通过 style.css 聚合；网页浮层只把 tokens.css 与 shell.css 注入 ShadowRoot；组件不直接加载 CSS。' },
  { id: 'UI-TOKEN-DEFINED', title: '变量有定义或回退', kind: 'static', surfaces: ['workspace', 'content'], sources: [popup + 'tokens.css', popup + 'style.css', workspace + 'results.css'], intent: 'CSS 变量必须有已知定义或合法回退；静态检查不证明运行时继承作用域。' },
  { id: 'UI-TOKEN-COLOR', title: '品牌色复用 token', kind: 'static', surfaces: ['workspace', 'content'], sources: [popup + 'tokens.css', popup + 'style.css'], intent: '新声明复用已有品牌色变量；存量裸值先警告，不把所有固定数值视为错误。' },
  { id: 'UI-LAYOUT-CANVAS', title: '工作台画板关系', kind: 'geometry', surfaces: ['workspace'], sources: [workspace + 'EditorBoard.tsx', workspace + 'editor-board.css', 'browser-extension/lib/editor-board.ts'], intent: '画板铺满工作区；节点适配后都在画板内、工具栏之上，连线数与节点相符；底部工具栏居中不溢出，缩放岛不压工具栏。' },
  { id: 'UI-IMAGE-PREVIEW', title: '图片预览入口', kind: 'geometry', surfaces: ['workspace'], sources: [popup + 'ImagePreview.tsx', popup + 'image-preview.css'], intent: '预览按钮贴合实际 contain 图片边缘，图片失败后不提供无效入口。' },
  { id: 'UI-IMAGE-VIEWPORT', title: '图片视口与独立缩放栏', kind: 'interaction', surfaces: ['workspace'], sources: [popup + 'ImageViewer.tsx', popup + 'image-viewer.css', popup + 'ImagePreview.tsx', popup + 'image-preview.css'], intent: '控制行占独立空间，不与图片视口相交；适配完整可见，缩放平移裁剪于视口，工具栏不触发图片手势。' },
  { id: 'UI-EXAMPLE-STATE', title: '生产组件代表状态', kind: 'interaction', surfaces: ['workspace'], sources: [workspace + 'CanvasWorkspace.tsx'], intent: '预览数据驱动真实组件的空态、读取、忙碌、失败、禁用和长文本；不通过改DOM伪造业务状态。' },
  { id: 'UI-EXAMPLE-KEYBOARD', title: '原生控件与浮层交互', kind: 'interaction', surfaces: ['workspace'], sources: [popup + 'SelectField.tsx', popup + 'SettingsCenter.tsx', popup + 'ImagePreview.tsx', 'browser-extension/lib/motion-dialog.ts'], intent: '真实键盘验证设置切换组、图片缩放、dialog焦点约束、Escape关闭和焦点返回。' },
];

export const components = [
  { name: 'GenerationModelField', source: popup + 'GenerationModelField.tsx', use: 'Magpie 工作台目标尺寸旁的目录模型选择；保存全局设置并跟随健康快照，失败保留当前选择。' },
  { name: 'GenerationGrid', source: popup + 'GenerationGrid.tsx', use: '画板上的一组结果节点；多张时成组排成最多4列的缩略图，按预期比例占位，生成一张显示一张，格子是原生按钮，选中后显示对象操作条。' },
  { name: 'GenerationSizeFields', source: popup + 'GenerationSizeFields.tsx', use: '原尺寸位置按生图模型展示预设；保留原始像素意图和历史提交快照，比例渠道独立。' },
  { name: 'ImageGenerationSettings', source: popup + 'ImageGenerationSettings.tsx', use: '设置中的生图渠道、私有凭据及保存反馈。' },
  { name: 'ApiKeySettings', source: popup + 'ApiKeySettings.tsx', use: 'OpenAI 兼容与 Gemini 渠道的多 Key 管理：添加时读取模型目录、刷新、重命名、删除、手动模型，以及按 Key 选模型保存。' },
  { name: 'AgentSetup', source: popup + 'settings/AgentSetup.tsx', use: '当前 Agent 的安装、登录与 CLI 版本；一键安装、浏览器/设备码/API Key 登录，迟到响应按目标隔离。' },
  { name: 'AgentSettings', source: popup + 'settings/AgentSettings.tsx', use: '设置中的逆向 Agent 选择与模型行，选择即验证，失败保留。' },
  { name: 'RuntimeSwitch / ChannelSwitch', source: popup + 'RuntimeSwitch.tsx', use: '底部工具栏设置面板里的配置行；展开 coss Menu（ui/menu.tsx，原样引入，弹层挂进面板），嵌套切换 Agent → 模型 → 强度，或生图渠道（API 渠道再分 Key → 模型）。' },
  { name: 'coss Button / Toggle / Empty / Badge', source: popup + 'ui/button.tsx', use: '所有动作按钮、分段选择（segmented.ts）、空状态与标签；ui/*.tsx 原样取自 coss UI，只改导入路径，经 coss.css 映射到 Lovart token，不另写替代。' },
  { name: 'SelectField', source: popup + 'SelectField.tsx', use: '所有下拉框；保留原生键盘、禁用及 Escape 行为。' },
  { name: 'ImageCompare', source: popup + 'ImageCompare.tsx', use: '对照原图：参考图与生成结果叠在结果图原位，一条竖线左右拖动（或用方向键、Home/End）分开两者；最左全是结果，最右全是参考图。' },
  { name: 'ImagePreview / ImageViewer', source: popup + 'ImagePreview.tsx', use: '可放大图片；列表缩略图不开放预览，编辑输入才传旋转能力。' },
  { name: 'CanvasWorkspace', source: workspace + 'CanvasWorkspace.tsx', use: '工作台的输入、提示词和结果节点，并把主操作、更多操作与设置送进画板工具栏的插槽。' },
  { name: 'EditorBoard', source: workspace + 'EditorBoard.tsx', use: '无限画板：节点、连线、平移缩放与自动适配，底部唯一工具栏（选择/平移、设置芯片、主操作与更多菜单）和锚定在工具栏上的设置面板。新增控件放进已有插槽，不另起工具栏。' },
  { name: 'TaskInstruction', source: popup + 'TaskInstruction.tsx', use: '共用任务指令；沿用领域层的提交保护。' },
  { name: 'SettingsCenter', source: popup + 'SettingsCenter.tsx', use: '设置中心：原生 dialog 内的 coss Tabs 五页；每行直接放 coss Switch、ToggleGroup、Select 或 Menu，改动即存，不加说明文字。' },
  { name: 'motion-dialog', source: 'browser-extension/lib/motion-dialog.ts', use: '原生 dialog 的蒙板关闭、忙碌保护与焦点恢复。' },
  { name: 'BoardsView', source: workspace + 'BoardsView.tsx', use: '灵感板列表与详情：运行设置、参考图排序与上传、运行记录与参考/结果对比；状态只在 lib/board-session.ts。' },
];

const wide = { width: 1440, height: 1000 };
export const scenarios = [
  ...['retry', 'remove-recovery', 'save-failure', 'duplicate', 'read-late', 'read-failure-late', 'save-late', 'save-failure-late', 'rotation-failure', 'remove-failure'].map(flow => ({
    id: `input-operation-workspace-${flow}`, surface: 'workspace',
    path: `/workspace.html?state=projects&mode=style&inputOperationRegression=${flow}`,
    viewport: wide, regression: 'inputOperationRegression', rules: [],
  })),
  ...['multi-upload', 'multi-failure'].map(flow => ({
    id: `input-operation-${flow}`, surface: 'workspace', path: `/workspace.html?state=multi&mode=multi-reenact&inputOperationRegression=${flow}`,
    viewport: wide, regression: 'inputOperationRegression', rules: [],
  })),
  ...['codex-to-magpie-manual', 'codex-to-magpie-continuous', 'codex-to-magpie-batch', 'magpie-to-codex-manual', 'magpie-to-codex-continuous', 'magpie-to-codex-batch', 'stale-health', 'rapid-switch', 'reopen-draft', 'snapshot'].map(flow => ({
    id: `image-settings-sync-${flow}`, surface: 'workspace',
    path: `/workspace.html?state=projects&count=4&mode=style&imageSettingsSyncRegression=${flow}&generationDelay=60000&reverseDelay=300`,
    viewport: wide, regression: 'imageSettingsSyncRegression', rules: [],
  })),
  ...[360, 650, 651, 877, 1440].map(width => ({
    id: `batch-toolbar-${width}`, surface: 'workspace', path: '/workspace.html?state=library&count=24',
    viewport: { width, height: 1034 }, regression: 'batchToolbar', batchToolbar: true, rules: [],
  })),
  ...[[360], [1440], [1440, 'full']].map(([width, motion]) => ({
    id: `project-pagination-${motion ? 'motion-' : ''}${width}`, surface: 'workspace', path: '/workspace.html?state=library&count=61',
    viewport: { width, height: 800 }, regression: 'projectPagination', projectPagination: true, rules: [], ...motion ? { motion } : {},
  })),
  ...['mixed', 'retry', 'late', 'narrow', 'keyboard', 'history', 'hidden', 'all-accepted', 'preflight-hidden', 'retry-hidden'].map(flow => ({
    id: `batch-recreate-${flow}`, surface: 'workspace',
    path: `/workspace.html?state=library&count=4&batchRecreateRegression=${flow}${['late', 'preflight-hidden'].includes(flow) ? '&batchPreviewDelay=1500' : ''}`,
    viewport: ['narrow', 'keyboard'].includes(flow) ? { width: 360, height: 740 } : wide,
    regression: 'batchRecreateRegression', batchKeyboard: ['keyboard', 'all-accepted'].includes(flow), batchAllAccepted: flow === 'all-accepted', rules: [],
  })),
  { id: 'workspace-wide', surface: 'workspace', path: '/workspace.html?state=alignment', viewport: wide, rules: ['UI-LAYOUT-CANVAS', 'UI-IMAGE-PREVIEW'] },
  { id: 'workspace-prompt', surface: 'workspace', path: '/workspace.html?state=alignment', viewport: wide, prepare: 'prompt', rules: ['UI-LAYOUT-CANVAS', 'UI-IMAGE-PREVIEW'] },
  { id: 'workspace-image-failed', surface: 'workspace', path: '/workspace.html?state=alignment', viewport: wide, prepare: 'image-failed', rules: ['UI-LAYOUT-CANVAS', 'UI-IMAGE-PREVIEW'] },
  { id: 'workspace-narrow', surface: 'workspace', path: '/workspace.html?state=alignment', viewport: { width: 600, height: 900 }, rules: ['UI-LAYOUT-CANVAS', 'UI-IMAGE-PREVIEW'] },
  ...['magpie', 'ready', 'blocked'].map(state => ({
    id: `generation-readiness-workspace-${state}`, surface: 'workspace',
    path: `/workspace.html?state=alignment&mode=recreate&generationReadinessRegression=${state}&generationDelay=60000`,
    viewport: wide, regression: 'generationReadinessRegression', rules: [],
  })),
  { id: 'page-reload', surface: 'workspace', path: '/workspace.html?state=alignment&pageReloadRegression=1', viewport: wide, regression: 'pageReloadRegression', rules: [] },
  { id: 'result-delete', surface: 'workspace', path: '/workspace.html?state=alignment&mode=recreate&group=4&deleteFailures=1&generationDelay=60000&resultDeleteRegression=1', viewport: wide, regression: 'resultDeleteRegression', rules: [] },
  { id: 'result-reveal', surface: 'workspace', path: '/workspace.html?state=alignment&mode=recreate&group=4&task=11111111-1111-4111-8111-111111111111&generation=55555555-5555-4555-8555-555555555555&resultRevealRegression=1', viewport: wide, regression: 'resultRevealRegression', rules: [] },
  ...['full', 'failed', 'reduce', 'reverse'].map(flow => ({
    id: `generation-motion-${flow}`, surface: 'workspace', viewport: wide, regression: 'generationMotionRegression', rules: [], motion: flow === 'reduce' ? 'reduce' : 'full',
    path: `/workspace.html?state=alignment&mode=recreate&generationMotionRegression=${flow}&generationDelay=2500${flow === 'failed' ? '&failImage=1' : ''}${flow === 'reverse' ? '&reverseDelay=8000' : ''}`,
  })),
  { id: 'board-stacking', surface: 'workspace', path: '/workspace.html?state=alignment&mode=recreate&group=4&task=11111111-1111-4111-8111-111111111111&generation=55555555-5555-4555-8555-555555555555&boardStackingRegression=1', viewport: wide, regression: 'boardStackingRegression', rules: [] },
  { id: 'result-restore', surface: 'workspace', path: '/workspace.html?state=alignment&resultRestoreRegression=1&generationImageDelay=1500', viewport: wide, regression: 'resultRestoreRegression', rules: [] },
  ...[['wide', wide], ['narrow', { width: 360, height: 740 }]].map(([flow, viewport]) => ({
    id: `sprite-${flow}`, surface: 'workspace',
    path: `/workspace.html?state=alignment&mode=sprite&spriteRegression=${flow}&reverseDelay=300&generationDelay=1000&spriteFailures=anchor,2&spriteSheetFailures=1&spriteImageFailures=1${flow === 'narrow' ? '&spritePlayback=move' : ''}`,
    viewport, regression: 'spriteRegression', rules: [],
  })),
  ...[['wide', wide], ['narrow', { width: 360, height: 740 }]].map(([flow, viewport]) => ({
    id: `sprite-back-${flow}`, surface: 'workspace',
    path: `/workspace.html?state=alignment&mode=sprite&spriteBackRegression=${flow}&reverseDelay=300&generationDelay=600&spritePlayback=move&spriteFailures=back:anchor,back:1`,
    viewport, regression: 'spriteBackRegression', rules: [],
  })),
  ...[['wide', wide, 'sheet'], ['narrow', { width: 360, height: 740 }, 'back:sheet']].map(([flow, viewport, failures]) => ({
    id: `sprite-sheet-${flow}`, surface: 'workspace',
    path: `/workspace.html?state=alignment&mode=sprite&spriteSheetRegression=${flow}&spritePosed=1&reverseDelay=300&generationDelay=600&spriteFailures=${failures}`,
    viewport, regression: 'spriteSheetRegression', rules: [],
  })),
  { id: 'generation-actions', surface: 'workspace', path: '/workspace.html?state=alignment&mode=recreate&generationActionsRegression=1&generationDelay=60000&generationStartDelay=200', viewport: wide, regression: 'generationActionsRegression', rules: [] },
  ...['submit', 'failed', 'legacy'].map(flow => ({
    id: `recreate-edit-${flow}`, surface: 'workspace', viewport: wide, regression: 'recreateEditRegression', rules: [],
    path: `/workspace.html?state=alignment&mode=recreate&recreateEditRegression=${flow}&generationDelay=1000&generationStartDelay=200${flow === 'failed' ? '&generationStart=failed' : ''}${flow === 'legacy' ? '&editProfile=none' : ''}`,
  })),
  ...['workspace', 'workspace-narrow'].map(surface => ({
    id: `generation-readiness-${surface}`, surface: 'workspace',
    path: '/workspace.html?state=alignment&mode=recreate',
    viewport: surface === 'workspace' ? wide : { width: 360, height: 740 },
    regression: 'generationReadiness', generationReadiness: true, rules: [],
  })),
  ...['cancel', 'failure', 'tab', 'tab-failure', 'project', 'project-failure'].map(flowKeyboardCase => ({
    id: `end-to-end-keyboard-workspace-${flowKeyboardCase}`, surface: 'workspace',
    path: `/workspace.html?state=alignment&mode=recreate&endToEndKeyboard=1&startDelay=4000&reverseDelay=60000${flowKeyboardCase.includes('failure') ? '&start=failed' : ''}`,
    viewport: wide, regression: 'endToEndKeyboard', flowKeyboardCase, rules: [],
  })),
  ...['workspace', 'cancel', 'phase-cancel', 'context', 'reverse-failed', 'generation-failed'].map(flow => ({
    id: `end-to-end-${flow}`, surface: 'workspace',
    path: `/workspace.html?state=alignment&mode=recreate&endToEndRegression=${flow}&generationDelay=1000&startDelay=200${flow === 'phase-cancel' ? '&reverseDelay=300&generationStartDelay=2000' : '&reverseDelay=1500'}${flow === 'reverse-failed' ? '&reverse=failed' : ''}${flow === 'generation-failed' ? '&fx=failed' : ''}`,
    viewport: wide, regression: 'endToEndRegression', rules: [],
  })),
  ...[
    ['image-order-paired', 'projects', 'style', 'paired'],
    ['image-order-multi', 'multi', 'multi-reenact', 'multi'],
    ['image-order-legacy', 'projects', 'style', 'legacy'],
    ['image-order-failed', 'projects', 'style', 'failed'],
  ].map(([id, state, mode, regression]) => ({ id, surface: 'workspace', path: `/workspace.html?state=${state}&mode=${mode}&imageOrderRegression=${regression}&inputSaveDelay=100${regression === 'failed' ? '&inputSaveFailures=1' : ''}`, viewport: wide, regression: 'imageOrderRegression', rules: [] })),
  { id: 'image-label-workspace', surface: 'workspace', path: '/workspace.html?state=projects&mode=style&imageOrderRegression=label', viewport: wide, regression: 'imageOrderRegression', rules: [] },
  ...[
    ['default-paired', 'projects', 'style', 'paired', 'default'],
    ['legacy-paired', 'projects', 'reenact', 'instruction-legacy', 'legacy'],
    ['default-multi', 'multi', 'multi-reenact', 'multi', 'default'],
  ].map(([id, state, mode, regression, instruction]) => ({ id: `image-instruction-${id}`, surface: 'workspace', path: `/workspace.html?state=${state}&mode=${mode}&imageOrderRegression=${regression}&instructionFixture=${instruction}&inputSaveDelay=100`, viewport: wide, regression: 'imageOrderRegression', rules: [] })),
  ...['new', 'history', 'failure', 'late'].map(keyboardCase => ({ id: `image-order-keyboard-${keyboardCase}`, surface: 'workspace', path: `/workspace.html?state=projects&mode=style&inputSaveDelay=4000${keyboardCase === 'new' ? '&imageOrderFixture=new' : ''}${keyboardCase === 'failure' ? '&inputSaveFailures=1' : ''}${keyboardCase === 'late' ? '&secondTask=1' : ''}`, viewport: wide, regression: 'imageOrderKeyboard', keyboardCase, rules: [] })),
  { id: 'auto-style', surface: 'workspace', path: '/workspace.html?state=projects&mode=style&autoStyleRegression=1&inputSaveDelay=250', viewport: wide, regression: 'autoStyleRegression', rules: [] },
  { id: 'creation-context', surface: 'workspace', path: '/workspace.html?state=alignment&mode=recreate&inputSaveDelay=1800&creationContextRegression=mode', viewport: wide, regression: 'creationContextRegression', rules: [] },
  ...[['workspace', wide], ['workspace-narrow', { width: 320, height: 740 }]].map(([surface, viewport]) => ({
    id: `automatic-connection-${surface}`, surface: 'workspace',
    path: '/workspace.html?state=empty&connectionRegression=1', viewport, regression: 'connectionRegression', rules: [],
  })),
  { id: 'settings-recovery-narrow', surface: 'workspace', path: '/workspace.html?state=library&settingsRegression=1', viewport: { width: 320, height: 740 }, regression: 'settingsRegression', rules: [] },
  { id: 'settings-recovery', surface: 'workspace', path: '/workspace.html?state=library&settingsRegression=1', viewport: wide, regression: 'settingsRegression', rules: [] },
  ...['failure', 'narrow'].map(variant => ({ id: `plugin-instructions-${variant}`, surface: 'workspace', path: `/workspace.html?state=library&pluginInstructionsRegression=${variant}`, viewport: variant === 'narrow' ? { width: 360, height: 740 } : wide, regression: 'pluginInstructionsRegression', rules: [] })),
  ...['available', 'failed', 'reload', 'blocked', 'check-failed', 'current', 'found', 'skip', 'narrow', 'outdated', 'manual'].map(flow => ({
    id: `service-upgrade-${flow}`, surface: 'workspace', path: `/workspace.html?state=library&upgradeRegression=${flow}`,
    viewport: flow === 'narrow' ? { width: 320, height: 740 } : wide, regression: 'upgradeRegression', rules: [],
  })),
];

export const exampleScenarios = [
  ...['reverse', 'reverse-failure', 'channel', 'channel-failure', 'channel-keys', 'narrow'].map(flow => ({
    id: `runtime-switch-${flow}`, surface: 'workspace', path: `/workspace.html?state=result&runtimeSwitchRegression=${flow}`,
    viewport: flow === 'narrow' ? { width: 360, height: 740 } : wide, regression: 'runtimeSwitchRegression', rules: [],
    example: 'runtime-switch', title: `工具栏设置面板配置切换：${flow}`, components: ['RuntimeSwitch / ChannelSwitch'],
    states: flow.endsWith('failure') ? ['failed'] : flow === 'narrow' ? ['narrow'] : ['busy'],
    steps: '从工具栏芯片打开设置面板，在逆向与生图配置行展开 coss 菜单，切换 Agent → 模型 → 强度或生图渠道 → Key → 模型；合成目录，不调用真实模型。',
  })),
  ...['switch', 'empty', 'narrow', 'directory-failure', 'save-failure', 'stale-directory', 'stale-health', 'snapshot', 'reverse-busy', 'background-busy'].map(flow => ({
    example: 'workspace-image-model', title: `工作台生图模型：${flow}`, states: [flow], components: ['GenerationModelField'],
    steps: '合成消息自动运行模型切换、设置同步、尺寸草稿保留、失败重试与迟到响应反例；不调用真实模型。',
    id: `workspace-image-model-${flow}`, surface: 'workspace',
    path: `/workspace.html?state=projects&count=4&mode=style&workspaceImageModelRegression=${flow}&generationDelay=60000&reverseDelay=60000`,
    viewport: flow === 'narrow' ? { width: 360, height: 740 } : wide, regression: 'workspaceImageModelRegression', rules: [],
  })),
  ...['manual', 'custom', 'custom-invalid', 'continuous', 'batch', 'history', 'save-retry', 'save-asset', 'gemini-ratios', 'unknown-auto', 'model-switch', 'batch-snapshot'].map(flow => ({
    example: 'magpie-workflows', title: `Magpie 生图工作流：${flow}`, states: ['saved', 'failed', 'narrow'], components: ['GenerationSizeFields'],
    steps: '合成消息自动运行尺寸选择、快照提交或保存恢复反例；不调用真实模型。',
    id: `magpie-workflows-${flow}`, surface: 'workspace',
    path: `/workspace.html?state=${flow.startsWith('batch') ? 'library' : 'projects'}&count=4&mode=style&magpieWorkflowsRegression=${flow}${flow === 'gemini-ratios' ? '&imageModel=fixture/gemini-3-pro-image' : flow === 'unknown-auto' ? '&imageModel=fixture/unknown' : ''}&generationDelay=1000&reverseDelay=300`,
    viewport: ['custom', 'custom-invalid', 'gemini-ratios', 'unknown-auto', 'model-switch'].includes(flow) ? { width: 360, height: 740 } : wide, regression: 'magpieWorkflowsRegression', rules: [],
  })),
  { example: 'generation-groups', title: '多张并行生图宫格', states: ['busy', 'failed', 'keyboard', 'focus'], components: ['GenerationGrid', 'SelectField'],
    steps: '合成消息选择 3 张并生成：逐张填入宫格、选中单张显示图片操作条、按记录切换数量、取消剩余；不调用真实模型。',
    id: 'generation-groups', surface: 'workspace', path: '/workspace.html?state=alignment&mode=recreate&generationGroupsRegression=1&generationDelay=1000&generationStagger=4000',
    viewport: wide, regression: 'generationGroupsRegression' },
  ...[['wide', wide], ['narrow', { width: 360, height: 740 }]].map(([variant, viewport]) => ({ example: 'grid', title: `生图宫格：${variant === 'wide' ? '宽屏' : '窄屏'}`,
    states: ['busy', 'failed', ...(variant === 'narrow' ? ['narrow'] : [])], components: ['GenerationGrid'], steps: '8 张一组，其中 1 张生成中、1 张排队等待生图、1 张失败并显示原因；检查宫格与操作栏不重叠。',
    id: `generation-group-grid-${variant}`, surface: 'workspace', path: '/workspace.html?state=alignment&group=8&groupState=mixed', viewport })),
  ...['wide', 'narrow'].map(variant => ({ id: `image-settings-${variant}`, surface: 'workspace', path: `/workspace.html?state=library&imageSettingsRegression=${variant}`, viewport: variant === 'narrow' ? { width: 360, height: 740 } : wide, regression: 'imageSettingsRegression', example: 'image-settings', title: '生图渠道设置', states: ['saved', 'failure', 'narrow'], components: ['ImageGenerationSettings'], steps: '打开设置保存直连API与Magpie，检查连接失败、旧目录迟到、保存恢复、重开与密钥不回显。', rules: [] })),
  ...['wide', 'narrow'].map(variant => ({ id: `image-keys-${variant}`, surface: 'workspace', path: `/workspace.html?state=library&imageKeysRegression=${variant}`, viewport: variant === 'narrow' ? { width: 360, height: 740 } : wide, regression: 'imageKeysRegression', example: 'image-keys', title: 'API 渠道的 Key 与模型', states: ['saved', 'failure', 'narrow'], components: ['ApiKeySettings'], steps: '在生图渠道设置中添加被拒与可用的 Key、刷新目录、手动加减模型、按 Key 选模型保存、重命名与删除已选 Key；合成目录，不调用真实服务。', rules: [] })),
  { id: 'example-workspace-empty', title: '工作台新项目空态', surface: 'workspace', path: '/workspace.html?state=empty', viewport: wide, example: 'empty', states: ['empty'], components: ['CanvasWorkspace'], steps: '首次打开直接查看尚未选择参考图的工作台。' },
  { id: 'example-input-loading', title: '参考图读取中', surface: 'workspace', path: '/workspace.html?state=alignment&reference=pending&referenceDelay=60000', viewport: wide, example: 'loading', states: ['loading', 'disabled'], components: ['CanvasWorkspace'], steps: '读取延迟60秒，检查原画布等待反馈与提交保护。' },
  { id: 'example-reverse-busy', title: '逆向忙碌与取消入口', surface: 'workspace', path: '/workspace.html?state=running', viewport: wide, example: 'busy', states: ['busy', 'disabled'], components: ['CanvasWorkspace'], steps: '查看阶段状态、取消入口和输入禁用；不调用真实模型。' },
  { id: 'example-reverse-failed', title: '逆向失败与恢复入口', surface: 'workspace', path: '/workspace.html?state=failed', viewport: wide, example: 'failed', states: ['failed'], components: ['CanvasWorkspace'], steps: '查看可读错误与检查模型/登录的恢复入口。' },
  { id: 'example-no-model', title: '模型未验证的禁用保护', surface: 'workspace', path: '/workspace.html?state=models-new', viewport: wide, example: 'disabled', states: ['disabled'], components: ['CanvasWorkspace'], steps: '参考图存在但没有已验证模型，提交与指令输入应禁用。' },
  { id: 'example-project-switch', title: '切换项目时画板只绘制一次', surface: 'workspace', path: '/workspace.html?state=alignment&mode=recreate&results=4&generationImageDelay=250&openDelay=200', viewport: wide, example: 'switch', states: ['loading'], components: ['EditorBoard', 'GenerationGrid'], steps: '有结果的项目切到另一个项目再切回，再点一次当前项目（打开有 200ms 往返）；逐帧记录，显示后节点不移动、不变形、不闪过读取中，控件不变灰，指令不显示正在提交。' },
  { id: 'example-long-instruction', title: '长指令与编辑提示词', surface: 'workspace', path: '/workspace.html?state=alignment', viewport: wide, example: 'long', states: ['long-text'], components: ['CanvasWorkspace', 'TaskInstruction'], steps: '切到完整复刻，输入长指令并在提示词节点点编辑；自动验收保留草稿并检查几何。' },
  ...[['', '对照原图：参考图与结果叠放、竖线滑动', ''], ['-failed', '对照原图：参考图读取失败', '&jobReference=failed']].map(([suffix, title, option]) => ({
    id: `example-result-compare${suffix}`, title, surface: 'workspace', path: `/workspace.html?state=alignment${option}`, viewport: wide, example: 'compare', compareFails: !!suffix,
    states: suffix ? ['failed'] : ['keyboard', 'geometry'], components: ['ImageCompare', 'GenerationGrid'],
    steps: suffix ? '选中结果点对照原图，参考图读不到：原位说明原因，不出现滑杆。' : '选中结果点对照原图：参考图与结果在结果原位叠放；拖竖线到最左全是结果、最右全是参考图；Home/End 同样可达；拖动不平移画板。' })),
  { id: 'example-image-viewer', title: '图片查看与键盘返回', surface: 'workspace', path: '/workspace.html?state=alignment', viewport: wide, example: 'image', states: ['keyboard', 'dialog', 'focus'], components: ['ImagePreview / ImageViewer', 'motion-dialog'], steps: '聚焦图片放大入口按Enter，缩放/适应窗口；Tab留在dialog内，Escape返回触发器。' },
  ...[
    ['portrait', '竖图预览与独立控制行', 'workspace', { width: 975, height: 1034 }, 'input'],
    ['narrow', '320px 图片预览与旋转', 'workspace', { width: 320, height: 740 }, 'input'],
    ['short', '320px 矮窗口图片预览', 'workspace', { width: 320, height: 360 }, 'input'],
    ['result-short', '矮窗口只读结果预览', 'workspace', { width: 640, height: 360 }, 'result'],
  ].map(([suffix, title, surface, viewport, imageTarget]) => ({ id: `example-image-viewer-${suffix}`, title, surface, path: `/${surface}.html?state=alignment`, viewport, imageTarget, ...(suffix === 'result-short' ? { imageOpenViewport: { width: 640, height: 740 } } : suffix === 'short' ? { imageOpenViewport: { width: 320, height: 740 } } : {}), example: 'image', states: ['keyboard', 'dialog', 'focus', 'geometry', 'zoom', ...(imageTarget === 'input' ? ['rotation'] : ['read-only'])], components: ['ImagePreview / ImageViewer', 'motion-dialog'], steps: `${suffix === 'result-short' ? '先在640×740打开，缩小到640×360验证弹窗，恢复原尺寸再检查焦点返回；' : ''}打开图片预览，检查适配/放大/拖拽与控制栏不交叠；输入图旋转后重新适配，Escape返回入口。` })),
  { id: 'example-native-controls', title: '设置切换组与设置弹窗', surface: 'workspace', path: '/workspace.html?state=alignment', viewport: wide, example: 'controls', states: ['keyboard', 'dialog', 'focus'], components: ['SettingsCenter', 'motion-dialog'], steps: '打开设置→通用；方向键与空格切换减少动效；Tab 不离开弹窗，最后Escape关闭设置并回到入口。' },
  ...['wide', 'narrow', '360', '956', 'loading', 'missing', 'failed', 'custom', 'updating', 'installing'].map(state => ({
    id: `agent-settings-layout-${state}`, title: `模型表单与本机管理 · ${state}`,
    surface: 'workspace', path: `/workspace.html?state=library&settingsUi=${state}&cli=${state}`,
    viewport: state === 'wide' ? wide : { width: state === '956' ? 956 : state === '360' ? 360 : 320, height: state === '956' ? 1034 : 740 }, example: 'agent-settings-layout', settingsUi: state,
    states: [state, 'geometry', ...(['wide', 'narrow'].includes(state) ? ['keyboard', 'focus'] : [])],
    components: ['AgentSettings', 'AgentSetup'], steps: '检查生产模型表单与CLI管理区的实际尺寸、可读反馈与长路径，分别留存截图；宽窄常态使用真实Space/Tab，验证 Agent 选择、强度自动验证成功和旧恢复入口焦点。仅合成消息。',
  })),
  ...['wide', 'narrow', 'conflict'].map(flow => ({
    id: `boards-${flow}`, title: `灵感板 · ${{ wide: '宽屏', narrow: '窄屏', conflict: '其他窗口已修改' }[flow]}`, surface: 'workspace',
    path: `/workspace.html?state=works&boards=run&boardsRegression=${flow}&boardRunDelay=300${flow === 'conflict' ? '&boardConflict=1' : ''}`,
    viewport: flow === 'narrow' ? { width: 360, height: 740 } : wide, example: 'boards', regression: 'boardsRegression',
    states: flow === 'conflict' ? ['failed', 'saved'] : ['busy', 'failed', 'dialog', ...(flow === 'narrow' ? ['narrow'] : [])],
    components: ['BoardsView', 'SelectField', 'TaskInstruction', 'motion-dialog'],
    steps: flow === 'conflict' ? '改名被其他窗口的修改拒绝：显示原因并载入已保存的灵感板，再次修改后保存。仅使用合成消息。'
      : '打开运行中的灵感板查看各阶段，改数量后预检并连点确认只启动一次，对比参考与结果，取消剩余与重试失败项，排序、移出与上传参考图，任务中心每次运行一行' + (flow === 'wide' ? '，从项目库多选加入灵感板' : '') + '。仅使用合成消息，不调用真实模型。',
  })),
  ...['wide', 'narrow'].map(width => ({
    id: `boards-subjects-${width}`, title: `灵感板 · 一张参考多个主体 · ${width === 'narrow' ? '窄屏' : '宽屏'}`, surface: 'workspace',
    path: `/workspace.html?state=works&boards=many&boardsRegression=subjects-${width}&boardRunDelay=300&boardSubjectRace=1`,
    viewport: width === 'narrow' ? { width: 360, height: 740 } : wide, example: 'boards', regression: 'boardsRegression',
    states: ['busy', 'failed', 'dialog', ...(width === 'narrow' ? ['narrow'] : [])],
    components: ['BoardsView', 'SelectField', 'motion-dialog'],
    steps: '一张参考图配五个主体的运行逐个显示阶段与主体；主体排序、移除、上传与重复拒绝，从两个项目多选主体；取消再选参考图；预检并连点只启动一次；对比主体、参考与结果；取消剩余后只重试失败的主体；切回多张参考。仅使用合成消息，不调用真实模型。',
  })),
  ...['wide', 'narrow'].map(variant => ({
    id: `agent-settings-${variant}`, title: `逆向 Agent 设置 · ${variant === 'narrow' ? '窄屏' : '宽屏'}`,
    surface: 'workspace', path: `/workspace.html?state=library&agentSettingsRegression=${variant}`,
    viewport: variant === 'narrow' ? { width: 320, height: 740 } : wide, example: 'agent-settings', regression: 'agentSettingsRegression',
    states: ['failed', 'disabled', 'focus', ...(variant === 'narrow' ? ['narrow'] : [])],
    components: ['AgentSettings', 'AgentSetup'], steps: '自动打开模型页：验证切换失败保留、独立模型、Pi安装失败重试/更新、登录与退出、管理目标恢复与迟到响应、重开恢复。仅使用合成消息。',
  })),
].map(scenario => ({ ...scenario, rules: [scenario.example === 'image' || scenario.example === 'controls' ? 'UI-EXAMPLE-KEYBOARD' : 'UI-EXAMPLE-STATE', ...(scenario.example === 'image' ? ['UI-IMAGE-VIEWPORT'] : []), ...(['long', 'grid', 'switch'].includes(scenario.example) ? ['UI-LAYOUT-CANVAS'] : [])] }));
scenarios.push(...exampleScenarios);
for (const component of components) component.examples = exampleScenarios.filter(scenario => scenario.components.includes(component.name)).map(scenario => scenario.id);

export const uncovered = [
  '预览示例不验证真实扩展；extension独立命令负责声明的宿主页面与closed ShadowRoot外部行为，closed ShadowRoot内部几何仍未覆盖。',
  '静态 token 定义检查不证明每个选择器的继承、级联和 computed value 正确。',
  'visual工具提供像素对比；真实基线仍须人工审阅后接受，截图或差异阈值不能证明全部设计与动效正确。',
  '仅覆盖目录列出的场景与规则；预览有通知条及尺寸修正，不能混作实机截图。',
  '阶段2代表状态由生产组件及预览数据运行，覆盖图片查看、原生select、帮助、dialog键盘与焦点；不是每个组件与每种状态的笛卡尔积。',
  '未覆盖原生系统下拉的像素外观、触屏/屏幕阅读器、旋转应用中禁止关闭、嵌套dialog与真实模型；headless原生picker键盘不支持时单独标记skipped。',
];
