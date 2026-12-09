import test from "node:test";
import assert from "node:assert/strict";
import { createServiceGate } from "../bridge/service-gate.ts";

const CLI = "Agent CLI 正在安装、更新或登录，请等待完成。";
const VERIFYING = "正在验证模型，请稍候。";
const WORK = "已有任务或模型验证正在执行，请等待完成或取消。";

// A gate over switchable activity, as the service sees it.
const setup = (now = {}) => {
  const state = { cliChanging: false, verifying: false, working: false, ...now };
  const gate = createServiceGate({ cliChanging: () => state.cliChanging, verifying: () => state.verifying, working: () => state.working });
  return { state, gate };
};
const refused = (gate, operation, message) => assert.throws(() => gate.assert(operation), { status: 409, message });

test("user can start anything while the service is idle", () => {
  // Given nothing is running.
  const { gate } = setup();
  for (const operation of ["agent", "task", "maintain", "switchAgent", "restart", "stop", "upgrade"]) {
    // When the user starts the operation, Then nothing stands in the way.
    assert.equal(gate.blocked(operation), null);
    assert.doesNotThrow(() => gate.assert(operation));
  }
});

test("user waits for an Agent CLI install or update before anything that uses an Agent", () => {
  // Given an Agent CLI is being installed or updated.
  const { gate } = setup({ cliChanging: true });
  // When the user reads sessions or models, starts a task, or changes a CLI or model, Then each waits with the same reason.
  for (const operation of ["agent", "task", "maintain"]) refused(gate, operation, CLI);
  // And switching Agent, restarting, stopping and upgrading wait with their own words.
  refused(gate, "switchAgent", "请等待当前任务完成，再切换 Agent。");
  refused(gate, "restart", "任务、模型验证或 Agent CLI 操作执行中，请等待完成后再重启。");
  refused(gate, "stop", "任务或 Agent CLI 安装更新执行中，请等待完成后再停止服务。");
  assert.equal(gate.blocked("upgrade"), "请等待当前任务、模型验证或 Agent CLI 操作完成后再升级。");
});

test("user starts no task while a model is verified, but can still read sessions and models", () => {
  // Given a model is being verified, which also counts as work in progress.
  const { gate } = setup({ verifying: true, working: true });
  // When the user starts a reverse, generation or batch, Then it waits with one wording.
  refused(gate, "task", VERIFYING);
  // When the user reads sessions or models, Then the read goes ahead.
  assert.equal(gate.blocked("agent"), null);
});

test("user changes no Agent CLI or model while tasks run, and keeps starting new tasks", () => {
  // Given a task, batch or session read is running.
  const { gate } = setup({ working: true });
  // When the user installs or updates a CLI or verifies a model, Then it waits for the work.
  refused(gate, "maintain", WORK);
  // When the user switches Agent, restarts, stops or upgrades, Then each waits too.
  for (const operation of ["switchAgent", "restart", "stop"]) assert.throws(() => gate.assert(operation), { status: 409 });
  assert.ok(gate.blocked("upgrade"));
  // When the user starts another task or reads sessions, Then it goes ahead.
  assert.equal(gate.blocked("task"), null);
  assert.equal(gate.blocked("agent"), null);
});

test("user's operation is checked against the service at that moment", () => {
  // Given a model verification that has since finished.
  const { state, gate } = setup({ verifying: true });
  refused(gate, "task", VERIFYING);
  state.verifying = false;
  // When the user starts again, Then the gate reads the current state.
  assert.equal(gate.blocked("task"), null);
});

test("an operation the gate does not know is a programming error", () => {
  const { gate } = setup();
  assert.throws(() => gate.assert("reverse"), /未登记/);
});
