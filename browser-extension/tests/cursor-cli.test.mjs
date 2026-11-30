import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createCursorCliManager, inspectCursor, latestCursorRelease, resolveCursorExecutable } from "../bridge/cursor-cli.mjs";

const VERSION = "2026.11.22-e9042b2";
async function directory(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "reframe-cursor-cli-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function executable(path) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  return path;
}
async function linked(target, link) {
  await mkdir(dirname(link), { recursive: true });
  await symlink(target, link);
  return link;
}
const run = (version = VERSION, help = "Usage: agent update [options]") => async (_file, args) => args[0] === "--version" ? version : help;
async function settled(manager) {
  for (let i = 0; i < 100 && manager.busy; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(manager.busy, false);
  return manager.status();
}

test("user's installer-managed Cursor CLI is found without CURSOR_BIN and upgraded only through its own launcher", { skip: process.platform === "win32" }, async t => {
  // Given the official installer's cursor-agent launcher links to a versioned folder that offers `update`.
  const home = await directory(t);
  const binary = await executable(join(home, `.local/share/cursor-agent/versions/${VERSION}/cursor-agent`));
  const launcher = await linked(binary, join(home, ".local/bin/cursor-agent"));
  // When the bridge looks for Cursor with an empty PATH.
  const env = { HOME: home, PATH: "" };
  assert.equal((await resolveCursorExecutable(env)).executable, launcher);
  const info = await inspectCursor({ env, run: run() });
  // Then only the launcher is a manager; a launcher without `update`, a pinned version file or a mismatched folder stays manual.
  assert.equal(info.source, "standalone");
  assert.equal(info.version, VERSION);
  assert.equal(info.manager, launcher);
  assert.equal((await inspectCursor({ env, run: run(VERSION, "Usage: agent [options]") })).manager, undefined);
  const pinned = await inspectCursor({ env: { ...env, CURSOR_BIN: binary }, run: run() });
  assert.equal(pinned.manager, undefined);
  assert.match(pinned.reason, /固定到某个版本文件/);
  assert.equal((await inspectCursor({ env, run: run("2026.11.21-0000000") })).source, "custom");
});

test("user sees a manual path for custom, broken and missing Cursor CLI installs", { skip: process.platform === "win32" }, async t => {
  // Given a Cursor CLI outside the installer's versions folder, one that cannot report its version, and none at all.
  const dir = await directory(t);
  const custom = await executable(join(dir, "custom/cursor-agent"));
  // When each is inspected, Then none receives an automatic updater and each names what to do.
  const info = await inspectCursor({ env: { CURSOR_BIN: custom }, run: run() });
  assert.equal(info.source, "custom");
  assert.equal(info.manager, undefined);
  assert.match(info.reason, /原安装方式/);
  assert.match((await inspectCursor({ env: { CURSOR_BIN: custom }, run: async () => { throw new Error("spawn failed"); } })).reason, /无法运行或版本无法识别/);
  assert.match((await inspectCursor({ env: { CURSOR_BIN: join(dir, "missing") }, run: run() })).reason, /CURSOR_BIN/);
  assert.match((await inspectCursor({ env: { HOME: dir, PATH: "" }, run: run() })).reason, /未找到本机 Cursor CLI/);
});

test("user upgrades an installer-managed Cursor CLI with its fixed update command and must re-verify models", async () => {
  // Given an installer-managed Cursor CLI whose own release channel has a newer build.
  let version = VERSION, refreshed = 0;
  const commands = [];
  const manager = createCursorCliManager({
    inspect: async () => ({ installed: true, version, executable: "/home/.local/bin/cursor-agent", source: "standalone", manager: "/home/.local/bin/cursor-agent", managerEnv: {} }),
    latest: async () => "2026.11.29-abc1234",
    run: async (file, args) => { commands.push([file, args]); version = "2026.11.29-abc1234"; },
    onUpdated: async () => { refreshed++; },
  });
  // When the user checks and upgrades.
  const checked = await manager.check();
  assert.equal(checked.command, "'/home/.local/bin/cursor-agent' update");
  assert.equal(checked.instructions.loginCommand, "'/home/.local/bin/cursor-agent' login");
  assert.equal(checked.comparisonReference, undefined);
  await manager.update();
  // Then only `cursor-agent update` ran, the new build is confirmed and the model selection is reset.
  assert.equal((await settled(manager)).operation.status, "completed");
  assert.deepEqual(commands, [["/home/.local/bin/cursor-agent", ["update"]]]);
  assert.equal(refreshed, 1);
  // Given a custom install, Then the channel's build is only a reference and upgrading is refused.
  const custom = createCursorCliManager({
    inspect: async () => ({ installed: true, version: VERSION, executable: "/opt/cursor-agent", source: "custom", reason: "此安装来源无法安全自动升级，请通过原安装方式更新。" }),
    latest: async () => "2026.11.29-abc1234", run: async () => assert.fail("custom installs must not run commands"),
  });
  const state = await custom.check();
  assert.ok(state.comparisonReference);
  assert.equal(state.canUpdate, false);
  await assert.rejects(custom.update(), /原安装方式/);
});

test("user's update check asks the installed Cursor CLI for its own channel and rejects unusable answers", async t => {
  // Given the installed CLI's `about` report.
  const home = await directory(t);
  const launcher = await executable(join(home, ".local/bin/cursor-agent"));
  const env = { HOME: home, PATH: "" };
  const calls = [];
  const about = body => async (file, args) => { calls.push([file, args]); return typeof body === "string" ? body : JSON.stringify(body); };
  // When the latest version is read, Then only a usable channel answer is accepted.
  assert.equal(await latestCursorRelease("standalone", { env, run: about({ latestStatus: "update_available", latestVersion: "2026.11.29-abc1234" }) }), "2026.11.29-abc1234");
  assert.deepEqual(calls[0], [launcher, ["about", "--format", "json"]]);
  assert.equal(await latestCursorRelease("standalone", { env, run: about({ latestStatus: "up_to_date", latestVersion: VERSION }) }), VERSION);
  await assert.rejects(latestCursorRelease("standalone", { env, run: about({ latestStatus: "disabled", latestVersion: null }) }), /无法确认/);
  await assert.rejects(latestCursorRelease("standalone", { env, run: about({ latestStatus: "up_to_date", latestVersion: "next" }) }), /无法识别/);
  await assert.rejects(latestCursorRelease("standalone", { env, run: about("Not logged in") }), /无法确认/);
});
