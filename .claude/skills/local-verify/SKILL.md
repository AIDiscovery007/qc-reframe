---
name: local-verify
description: Use when the user says 处理积压 or asks to verify PRs labelled needs-local-verify, or when a session reaches a step only the maintainer's Mac can run (real model calls, the installed extension, the local service, human visual review).
---

# 待本机验证

本机步骤的范围和分工见 [Contribution.md「云端与本机协作」](../../../Contribution.md#云端与本机协作)。环境变量 `CLAUDE_CODE_REMOTE=true` 表示当前在云端会话。

## 标记：会话做不了本机步骤时

1. 在 PR 正文末尾维护一节 `## 待本机验证`，每个本机步骤写一行未勾选的清单项：验证什么、怎么做、预期结果。已有这一节时只追加。
2. 运行 `gh pr edit <PR> --add-label needs-local-verify`。被拒时保留正文清单即可，清单本身也能被检索到。
3. 继续不依赖本机的工作。交付说明把这些步骤列为「待本机验证」。

完成标准：每个本机步骤都在清单里有一行，PR 带标签或正文有这一节。

## 处理积压：本机上线后

1. **确认在本机。**`CLAUDE_CODE_REMOTE` 为 `true` 时停下，告诉用户这一步要在本机会话里做。记下 `git status --short` 和当前分支，保留未提交的改动。
2. **拉出积压。**取两次查询的并集：
   - `gh pr list --state open --label needs-local-verify --json number,title,headRefName,url`
   - `gh pr list --state open --search '"待本机验证" in:body' --json number,title,headRefName,url`
3. **逐个处理。**对每个 PR：
   - 当前 head 的 `CI / ci` 没通过（失败、进行中或未运行）时记为「跳过」，说明原因：修复方还在推送。
   - 检出 PR head。当前工作区有未提交改动时，用 `git worktree add` 另开目录。
   - 按清单逐项验证。方法遵循 Contribution.md「实现与验证」和 [agent-tool/README.md](../../../agent-tool/README.md)；真实模型调用会消耗额度，只做清单列出的项。
   - 通过的项在正文勾选，并用 PR 评论附上证据（命令、报告路径、截图或观察结果）。失败的项保持未勾选，在评论里写现象和复现步骤；用户授权修复时，在该 PR 分支修复并重验。
   - 全部勾选后运行 `gh pr edit <PR> --remove-label needs-local-verify`。
4. **复原。**回到第 1 步记下的分支，移除本次建的 worktree，再按 Contribution.md「GitHub 同步」清理上游已 `[gone]` 的本地分支。
5. **汇报。**逐个列出 PR：通过、失败或跳过，附链接。合并由用户决定，汇报里只说明哪些 PR 已满足合并条件。

完成标准：第 2 步查出的每个 PR 都出现在汇报里，状态是通过、失败或跳过之一。
