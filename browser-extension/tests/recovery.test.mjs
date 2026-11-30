import test from "node:test";
import assert from "node:assert/strict";
import { recoveryLabel, recoveryTarget, recoveryTargetFrom } from "../lib/recovery.ts";

test("user sees a newly added Agent's CLI failure lead to that Agent's CLI management, not Codex's", () => {
  // Given a task that ran on an Agent the extension has no wording rules for.
  for (const message of ["找不到 Cursor CLI，请先安装 Cursor 或配置 CURSOR_BIN。", "Cursor CLI 无法启动，请检查安装与执行权限。", "Cursor 输出格式无法识别，请更新 CLI 后重试。"])
    // When its error is routed with the task's Agent, Then that Agent's CLI management opens.
    assert.deepEqual(recoveryTarget(message, { agent: "cursor" }), { section: "cli", agent: "cursor" });
  // Given the same error from a request with no task behind it, Then the selected Agent's CLI opens, never Codex's.
  assert.deepEqual(recoveryTarget("Cursor CLI 无法启动，请检查安装与执行权限。"), { section: "cli" });
});

test("user with a Gemini-named reverse Agent is not sent to image generation settings", () => {
  // Given a reverse Agent whose name is also an image provider's.
  assert.deepEqual(recoveryTarget("Gemini CLI 无法启动，请检查安装与执行权限。", { agent: "gemini" }), { section: "cli", agent: "gemini" });
  assert.deepEqual(recoveryTarget("Gemini 未登录，请在终端登录后刷新模型列表。", { agent: "gemini" }), { section: "models", agent: "gemini" });
  // Then only image generation failures lead to the generation settings.
  for (const message of ["生图 API Key 尚未配置", "Gemini API 返回错误：quota exceeded", "请先配置生图渠道"])
    assert.deepEqual(recoveryTarget(message, { agent: "gemini" }), { section: "generation", agent: "gemini" });
});

test("user's failed task follows the recovery the local service recorded before its wording", () => {
  // Given a task record whose failure carries the service's recovery.
  assert.deepEqual(recoveryTarget("Cursor 未完成任务：unexpected end", { agent: "cursor", recovery: "models" }), { section: "models", agent: "cursor" });
  assert.deepEqual(recoveryTarget("账号已变化", { agent: "cursor", recovery: "cli" }), { section: "cli", agent: "cursor" });
  // Given a recovery value the extension does not know, Then the wording decides.
  assert.deepEqual(recoveryTarget("Cursor CLI 无法启动", { agent: "cursor", recovery: "shell" }), { section: "cli", agent: "cursor" });
  // Given an Agent id of the wrong shape, Then it is not carried to settings.
  assert.deepEqual(recoveryTarget("Cursor CLI 无法启动", { agent: "Bad Agent" }), { section: "cli" });
});

test("user's Codex-only failures open Codex management whichever Agent is selected or ran the task", () => {
  // Given Codex built-in generation, Codex sessions or Codex interface failures during a Pi task.
  for (const message of ["Codex 内置生图：请先登录", "Codex 内置生图：账号已变化，请重新验证", "无法读取本机 Codex 会话，请检查 CLI 后重试", "当前 Codex CLI 不支持接口", "app-server method not found"])
    assert.deepEqual(recoveryTarget(message, { agent: "pi" }), { section: "cli", agent: "codex" });
  // Given Codex account wording, Then models still open, for Codex.
  assert.deepEqual(recoveryTarget("请先在本机 Codex CLI 登录，然后刷新模型列表。", { agent: "pi" }), { section: "models", agent: "codex" });
});

test("user's saved task errors from Codex, Pi and Claude Code keep their recovery", () => {
  // Given errors persisted as text by earlier versions.
  const cases = [
    ["当前 Codex CLI 不支持接口", "cli"], ["模型列表读取失败，请登录", "models"], ["配对码不正确", "connection"],
    ["找不到 Alchemy 技能，请设置 ALCHEMY_SKILL_PATH", "connection"], ["Codex 账号、登录或提供方已变化（或 CLI 已更换），请刷新模型列表并重新验证。", "models"],
    ["Pi CLI 未安装，请安装后重试", "cli"], ["Pi 无法启动，请检查路径", "cli"], ["Pi 模型当前不可用", "models"], ["Pi 执行失败（1）", "models"],
    ["Pi 未加载 Reframe 图像工具，请更新 Pi 后重试。", "cli"], ["Pi 认证或配置已更新，请刷新模型列表并重新验证。", "models"],
    ["找不到 Claude Code CLI，请先安装 Claude Code 或配置 CLAUDE_BIN。", "cli"], ["Claude Code 无法启动，请检查路径", "cli"],
    ["CLAUDE_BIN 指定的 Claude Code 不存在，请修正配置后重试。", "cli"], ["Claude Code CLI 无法读取登录状态，请更新 CLI 后重试。", "cli"],
    ["Claude Code 未登录，请在终端运行 claude auth login 后刷新模型列表。", "models"], ["Claude Code 无法使用所选模型，请刷新模型列表后重新选择。", "models"],
    ["Claude Code 登录账号或本机程序已变化，请刷新模型列表并重新验证。", "models"], ["Claude Code 未完成任务：boom", "models"],
    ["Codex 内置生图：app-server 无法启动", "cli"], ["生图 API Key 尚未配置", "generation"],
  ];
  // Then each opens the same settings section as before.
  for (const [message, section] of cases) assert.equal(recoveryTarget(message)?.section, section, message);
  // Given an error no settings section can fix, Then no recovery is offered.
  for (const message of ["图片过大", "任务结果未能保存，请检查本机数据目录后重试", ""]) assert.equal(recoveryTarget(message, { agent: "cursor" }), undefined);
});

test("user's settings link opens only a known section and a well-formed Agent", () => {
  // Given values read from a workspace URL or a handoff message.
  assert.deepEqual(recoveryTargetFrom("cli", "cursor"), { section: "cli", agent: "cursor" });
  assert.deepEqual(recoveryTargetFrom("cli", null), { section: "cli" });
  assert.deepEqual(recoveryTargetFrom("generation", undefined), { section: "generation" });
  // Given an old link that named the Agent in its section, Then it still opens that Agent's CLI management.
  assert.deepEqual(recoveryTargetFrom("pi-cli", null), { section: "cli", agent: "pi" });
  assert.deepEqual(recoveryTargetFrom("claude-cli", undefined), { section: "cli", agent: "claude" });
  // Then unknown sections, malformed Agents and an old section paired with an Agent are refused.
  for (const [section, agent] of [["storage", null], ["cli", "Bad Agent"], ["models", 7], [undefined, "pi"], ["pi-cli", "claude"]])
    assert.equal(recoveryTargetFrom(section, agent), undefined, `${section}:${agent}`);
});

test("user sees recovery actions named by what they open", () => {
  assert.equal(recoveryLabel({ section: "cli", agent: "codex" }), "管理 Codex CLI");
  assert.equal(recoveryLabel({ section: "cli", agent: "cursor" }), "管理 Agent CLI");
  assert.equal(recoveryLabel({ section: "cli" }), "管理 Agent CLI");
  assert.equal(recoveryLabel({ section: "models", agent: "cursor" }), "检查模型与登录");
  assert.equal(recoveryLabel({ section: "generation" }), "配置生图渠道");
  assert.equal(recoveryLabel({ section: "connection" }), "检查本机连接");
});

test("user's failed task from before Agent selection recovers as a Codex task", async () => {
  const { taskRecovery } = await import("../lib/recovery.ts");
  // Given task records with and without an Agent.
  assert.deepEqual(taskRecovery({ error: "CLI 无法启动" }), { agent: "codex", recovery: undefined });
  assert.deepEqual(taskRecovery({ agent: "cursor", recovery: "models" }), { agent: "cursor", recovery: "models" });
  // Then an old failure opens Codex's CLI even while another Agent is selected.
  assert.deepEqual(recoveryTarget("CLI 无法启动", taskRecovery({})), { section: "cli", agent: "codex" });
});
