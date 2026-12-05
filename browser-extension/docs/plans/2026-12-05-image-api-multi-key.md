# OpenAI 兼容与 Gemini 渠道的多 Key 与模型

用户确认的需求（2026-12-05）：不新增专属渠道；在现有「OpenAI 兼容」「Gemini」两个 API 渠道上支持多个 Key，每个 Key 带自己的模型分组，模型跟着 Key 走。工作台「生成图片」旁的生图渠道菜单用 coss ui 嵌套菜单：首层渠道，OpenAI 兼容与 Gemini 的下一级是 Key，再下一级是模型。

## 行为合同

- 每个 API 渠道保存若干 Key：名称、API 地址、密钥、模型列表、目录读取时间，以及该渠道当前的「Key + 模型」选择。每个 Key 自带地址，同一渠道可混用中转与官方地址。
- 添加 Key 与刷新只读取模型目录，不生图：OpenAI 兼容 `GET {地址}/models`（Bearer），Gemini `GET {地址}/models`（`x-goog-api-key`，只保留支持 `generateContent` 的模型）。读取失败不保存 Key。目录不按模型名过滤。
- 可为 Key 手动补充模型 ID；刷新只替换目录部分，手动部分保留。
- 选择模型即同时选择其 Key；保存后之后提交的生图使用该 Key。生图受理时冻结 Key ID、名称、地址、模型和密钥（密钥只在内存）；生成记录保存 Key ID 与名称，不保存密钥。
- 删除选中的 Key 清空该渠道的选择；在途任务按冻结快照完成。选中模型不在 Key 的模型列表中时保留选择并标示，生图前拒绝。
- 401/429 等失败明确结束，不换 Key、不换渠道、不重试。
- 旧单 Key 配置（`baseUrl`、`model`、`apiKey`）读作名为「默认 Key」的一个 Key，原模型作为手动模型并保持选中；首次写入时转为新格式。旧生成记录照旧显示。新格式文件交给旧版本服务会拒绝启动并保留原文件。
- 设置回包与健康状态只返回 Key 名称、地址、末四位提示和模型，不返回密钥。

## 验收场景

1. user adds a key and sees its models — Given Gemini 渠道，When 添加有效 Key，Then 菜单第二级出现该 Key，第三级列出其目录模型；Given 无效 Key，When 添加，Then 显示失败原因且不保存。
2. user picks a model under a second key — Given 同渠道两个 Key，When 选择 Key B 下的模型，Then 下一次生图请求携带 Key B 的地址与密钥。
3. user generates through the channel protocol — Given OpenAI 兼容 Key 的模型，When 文生图/附图，Then 分别调用 generations/edits；Given Gemini Key 的模型，Then 调用 `generateContent`。
4. user removes the selected key — Given 选中 Key 有在途任务，When 删除该 Key，Then 渠道选择清空、新生图被拒绝并提示选择，在途任务用冻结 Key 完成。
5. user refreshes a key whose selected model disappeared — When 刷新目录，Then 原选择保留并标示、生图前拒绝；手动模型仍在。
6. user upgrades with a legacy single-key config — Then 出现「默认 Key」及原模型且仍选中，旧生成记录照常显示。
7. user hits an exhausted key — When 生图返回 401/429，Then 任务失败并说明原因，不调用其他 Key。
8. user never sees a key again — 设置回包、健康状态、生成记录与错误信息均不含密钥原文。

## 验证记录（2026-12-05）

- 自动化：8 个场景均有先红后绿的 Node 测试（`image-catalog`、`image-settings`、`image-api-bridge`、`image-settings-sync`、`runtime-switch`）；`npm run compile` 0 错误，`npm test` 1350 项通过。新增 UI 场景 `runtime-switch-channel-keys`（三级菜单）与 `image-keys-{wide,narrow}`（Key 管理），只用合成目录。
- 真实调用（鱼鱼连线 `app.yylx.io`，共 3 张图）：
  - Gemini 分组 Key 读目录得 7 个 `generateContent` 模型；GPT 分组 Key 读 `/v1/models` 得 6 个 gpt-image 模型。两次读取都没有返回或打印密钥。
  - GPT 分组 Key 加到 Gemini 渠道：`/v1beta/models` 返回 HTTP 400，未保存。
  - Gemini Key · `gemini-3.1-flash-image` 文生图 1 张（1024×1024，33 s）；GPT Key · `gpt-image-2` 文生图 1 张（15.8 s），以 Gemini 结果为参考图走 edits 1 张（19.3 s，构图保持、颜色按提示更改）。
  - 设置文件写为 `version: 2`、权限 `600`。
- 迁移：以开发版真实 `image-settings.json` 的副本读取，OpenAI 与 Gemini 各得 id 为 `legacy` 的「默认 Key」，原模型为手动且保持选中；保存后写为 version 2，原密钥保留，原文件未改动。
