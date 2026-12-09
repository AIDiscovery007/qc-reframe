# Reframe 提示音来源

- 上游：[akx/Notifications](https://github.com/akx/Notifications/tree/db184d33834a94028b6600d155d312ce7b704e8d)。
- 固定提交：`db184d33834a94028b6600d155d312ce7b704e8d`。
- 导入日期：2026-10-04。
- 使用上游 README 提供的 **CC0 Public Domain** 许可选项；未选择另一项 CC Attribution 3.0。
- 上游将该选项称为 CC0，但其链接指向 Public Domain Mark 1.0；此处如实保留声明及链接，不将其改写成另一份许可文本。完整原文见 [UPSTREAM-README.md](UPSTREAM-README.md)。
- 以下文件逐字节复制自上游 `OGG/`，保留原名；未剪辑、合成、转码或归一化。
- 选择依据：适合安静创作工作台的柔和短通知，避开长旋律、警报及接近满幅的候选。筛选基于原名、解码时长、峰值、RMS 和频谱统计，未做人工听音验收。2026-12 起只保留这一种完成提示音，其余九种已移除。
- 时长与电平由 FFmpeg/FFprobe 对原始 OGG 解码测得；峰值为 sample peak，非 true peak，实际听感及响度仍由播放音量与设备决定。

| 原始文件 | 中文名 | 时长（秒） | 峰值（dBFS） | RMS（dBFS） | 字节 | SHA256 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `Calm.ogg` | 静谧 | 1.656 | -16.74 | -31.54 | 30652 | `e9cfce1c30e7c6b8550c109bcc0b938d33252bbf5a298d9d57f14cfbce1c0262` |

音频总大小：**30,652 字节（29.9 KiB）**。
