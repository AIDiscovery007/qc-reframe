import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentProcess } from "../bridge/agent-process.mjs";

// A stand-in CLI: a Node script run with `node -e`, so each test states exactly what the CLI does.
const cli = source => ({ command: process.execPath, args: ["-e", source] });
const common = { label: "测试 Agent", missing: () => new Error("找不到测试 Agent CLI。"), timeoutMs: 15_000 };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("user's cancelled Agent stops its CLI even when the CLI ignores the first stop request", async () => {
  // Given a CLI that reports its process id and then ignores SIGTERM.
  const controller = new AbortController();
  let pid;
  const running = runAgentProcess({ ...common, ...cli(`process.on("SIGTERM", () => {}); console.log(JSON.stringify({ pid: process.pid })); setInterval(() => {}, 1000);`),
    signal: controller.signal, onEvent(event) { pid = event.pid; controller.abort(); } });
  // When the user cancels after the CLI started, Then the task is cancelled only after the CLI has exited.
  await assert.rejects(running, { message: "测试 Agent 任务已取消。" });
  assert.ok(pid);
  assert.equal(alive(pid), false);
});

test("user's Agent task that was cancelled before starting never starts a CLI", async () => {
  // Given a cancelled task, When its CLI would start, Then it is refused as a rejected promise.
  const controller = new AbortController();
  controller.abort();
  const running = runAgentProcess({ ...common, ...cli(`require("node:fs").writeFileSync(${JSON.stringify(join(tmpdir(), "reframe-agent-process-must-not-run"))}, "")`), signal: controller.signal });
  await assert.rejects(running, { name: "AbortError" });
});

test("user's Agent that stops answering times out", async () => {
  // Given a CLI that never answers, When the time limit passes, Then the task fails with a retry hint.
  await assert.rejects(runAgentProcess({ ...common, ...cli("setInterval(() => {}, 1000);"), timeoutMs: 200, onEvent() {} }),
    { message: "测试 Agent 响应超时，请重试。" });
});

test("user's Agent output over the limit stops the CLI", async () => {
  // Given a CLI that keeps writing, When its output passes the limit, Then the task fails instead of buffering without end.
  await assert.rejects(runAgentProcess({ ...common, ...cli(`const line = JSON.stringify({ pad: "x".repeat(1024) }) + "\\n"; setInterval(() => process.stdout.write(line), 1);`), maxOutput: 16 * 1024, onEvent() {} }),
    { message: "测试 Agent 输出超过限制。" });
});

test("user's Agent events arrive line by line, including a final line without a newline", async () => {
  // Given a CLI that splits one event across writes and ends without a newline.
  const events = [];
  const result = await runAgentProcess({ ...common, ...cli(`process.stdout.write('{"n"'); setTimeout(() => process.stdout.write(':1}\\n\\n{"n":2}'), 20);`),
    onEvent(event) { events.push(event.n); } });
  // Then every event arrives once and in order, and the exit code is returned.
  assert.deepEqual(events, [1, 2]);
  assert.equal(result.code, 0);
});

test("user sees an unreadable Agent line as a CLI format error, and an event the adapter refuses stops the CLI", async () => {
  // Given a CLI that prints a line that is not JSON, Then the task asks to update the CLI and leads to its management.
  await assert.rejects(runAgentProcess({ ...common, ...cli(`console.log("not json"); setInterval(() => {}, 1000);`), onEvent() {} }),
    { message: "测试 Agent 输出格式无法识别，请更新 CLI 后重试。", recovery: "cli" });
  // Given an adapter that refuses an event, Then the CLI stops and the adapter's own error is kept.
  const events = [];
  await assert.rejects(runAgentProcess({ ...common, ...cli(`console.log('{"n":1}'); console.log('{"n":2}'); setInterval(() => {}, 1000);`),
    onEvent(event) { events.push(event.n); throw new Error("预期之外的工具"); } }), { message: "预期之外的工具" });
  assert.deepEqual(events, [1]);
});

test("user sees a missing CLI and a CLI that cannot start as different errors", async t => {
  // Given a CLI path that does not exist, and a file without permission to run.
  const dir = await mkdtemp(join(tmpdir(), "reframe-agent-process-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const locked = join(dir, "locked");
  await writeFile(locked, "#!/bin/sh\n", { mode: 0o600 });
  // When each one starts, Then the user is told to install it or to check its permissions, both in its CLI management.
  await assert.rejects(runAgentProcess({ ...common, command: join(dir, "missing"), args: [] }), { message: "找不到测试 Agent CLI。", recovery: "cli" });
  await assert.rejects(runAgentProcess({ ...common, command: locked, args: [] }), { message: "测试 Agent CLI 无法启动，请检查安装与执行权限。", recovery: "cli" });
});

test("user's Agent without an event stream returns its output, its exit code and only the end of its error output", async () => {
  // Given a CLI that prints a status, writes 40 KB of errors ending in a marker and exits with status 3.
  const seen = [];
  const result = await runAgentProcess({ ...common, ...cli(`console.log("status"); process.stderr.write("e".repeat(40 * 1024) + "READY"); process.exitCode = 3;`),
    onStderr(tail) { seen.push(tail.includes("READY")); } });
  // Then the output and code are returned, the error output keeps its last 16 KB, and the adapter could watch it arrive.
  assert.equal(result.stdout, "status\n");
  assert.equal(result.code, 3);
  assert.ok(result.stderr.endsWith("READY") && result.stderr.length <= 16 * 1024);
  assert.equal(seen.at(-1), true);
});

test("user's task input is not an error when the CLI exits before reading it", async () => {
  // Given a CLI that exits at once, When a large input is still being written, Then the closed pipe is not reported as a failure.
  const result = await runAgentProcess({ ...common, ...cli("process.exit(0);"), input: "x".repeat(8 * 1024 * 1024) });
  assert.equal(result.code, 0);
});

test("user sees a task too long for the system to start the CLI with as a size error, not as a broken CLI", async () => {
  // Given a task whose argument is larger than the system lets a program start with.
  const huge = "x".repeat(4 * 1024 * 1024);
  // When the Agent CLI is started, Then the user is told the task is too long, and is not sent to CLI management.
  await assert.rejects(runAgentProcess({ ...common, command: process.execPath, args: ["-e", "", huge] }), error => {
    assert.equal(error.message, "任务说明与技能资料过长，测试 Agent 无法在一次调用中接收。");
    assert.equal(error.recovery, undefined);
    return true;
  });
});
