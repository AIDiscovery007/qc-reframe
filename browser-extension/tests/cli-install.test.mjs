import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm, realpath, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { codexBinary, createCliManager, createCodexProduct, inspectCodex, OFFICIAL_INSTALLERS } from "../bridge/cli.ts";
import { createClaudeCliManager } from "../bridge/claude-cli.ts";

// Synthetic installers only: the "official installer" each test serves writes a fake CLI into a temporary home.
async function home(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "reframe-cli-install-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function settled(manager) {
  for (let i = 0; i < 200 && manager.busy; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(manager.busy, false);
  return (await manager.detect()).operation;
}
const served = (body, requests) => async (url, options) => {
  requests.push({ url, redirect: options?.redirect });
  return body instanceof Error ? Promise.reject(body) : { ok: body !== null, url, text: async () => body };
};
const executable = async (path, body = "#!/bin/sh\nexit 0\n") => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, body, { mode: 0o700 }); return path; };

/** Lays out what Codex's standalone installer leaves behind: a versioned release and the ~/.local/bin launcher. */
async function codexStandalone(dir, version = "0.176.0") {
  const release = join(dir, ".codex/packages/standalone/releases", `${version}-x86_64-unknown-linux-musl`);
  const binary = await executable(join(release, "bin/codex"));
  await writeFile(join(release, "codex-package.json"), JSON.stringify({ layoutVersion: 1, variant: "codex", entrypoint: "bin/codex", version, target: "x86_64-unknown-linux-musl" }));
  await mkdir(join(dir, ".local/bin"), { recursive: true });
  await symlink(binary, join(dir, ".local/bin/codex"));
}
const codexRun = (dir, calls, { installerFails = false } = {}) => async (file, args, options) => {
  if (args[0] === "--version") return "codex-cli 0.176.0";
  if (args[0] === "update") return "Usage: codex update [OPTIONS]";
  calls.push({ file, script: await readFile(args[0], "utf8"), env: options.env });
  if (installerFails) throw new Error("本机命令执行失败（1），请在终端检查安装。");
  await codexStandalone(dir);
};

test("user: Given Codex is not installed, When the user installs it from settings, Then the official installer runs once and its launcher becomes the Codex the service uses", { skip: process.platform === "win32" }, async t => {
  const dir = await home(t), env = { HOME: dir, PATH: "" }, calls = [], requests = [];
  let refreshed = 0;
  const run = codexRun(dir, calls);
  const manager = createCliManager({ inspect: () => inspectCodex({ env, run }), run, latest: async () => "0.176.0", onUpdated: async () => { refreshed++; },
    product: createCodexProduct({ env, fetcher: served("#!/bin/sh\necho official codex installer\n", requests) }) });
  const before = await manager.check();
  assert.equal(before.installed, false);
  assert.equal(before.canInstall, true);
  assert.equal(codexBinary(env), "codex", "nothing installed yet");
  await manager.install();
  const operation = await settled(manager);
  assert.equal(operation.status, "completed", operation.error);
  assert.deepEqual(requests.map(request => request.url), [OFFICIAL_INSTALLERS.codex]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, "/bin/sh");
  assert.equal(calls[0].script, "#!/bin/sh\necho official codex installer\n");
  assert.equal(calls[0].env.CODEX_NON_INTERACTIVE, "1");
  const after = await manager.detect();
  assert.equal(after.source, "standalone");
  assert.equal(after.executable, join(dir, ".local/bin/codex"));
  assert.equal(codexBinary(env), join(dir, ".local/bin/codex"), "every Codex process now starts the installed launcher");
  assert.equal(refreshed, 1, "models are re-read for the new CLI");
});

test("user: Given the installer cannot be downloaded, is not a script, or fails, Then the install fails with that reason and nothing else is tried", { skip: process.platform === "win32" }, async t => {
  for (const [body, installerFails, reason] of [[null, false, /无法下载 Codex 官方安装器/], [new Error("offline"), false, /无法下载 Codex 官方安装器/],
    ["<html>challenge</html>", false, /官方安装器内容异常，未执行/], ["#!/bin/sh\nexit 1\n", true, /本机命令执行失败/]]) {
    const dir = await home(t), env = { HOME: dir, PATH: "" }, calls = [];
    const run = codexRun(dir, calls, { installerFails });
    const manager = createCliManager({ inspect: () => inspectCodex({ env, run }), run, latest: async () => "0.176.0",
      product: createCodexProduct({ env, fetcher: served(body, []) }) });
    await manager.install();
    const operation = await settled(manager);
    assert.equal(operation.status, "failed");
    assert.match(operation.error, reason);
    assert.equal(calls.length, Number(installerFails), "a bad download never runs");
    assert.equal((await manager.detect()).installed, false);
  }
});

test("user: Given an installer that leaves no detectable Codex, Then the install is reported as failed instead of succeeding silently", { skip: process.platform === "win32" }, async t => {
  const dir = await home(t), env = { HOME: dir, PATH: "" };
  const run = async (_file, args) => { if (args[0] === "--version") return "codex-cli 0.176.0"; };
  const manager = createCliManager({ inspect: () => inspectCodex({ env, run }), run, latest: async () => "0.176.0", product: createCodexProduct({ env, fetcher: served("#!/bin/sh\n", []) }) });
  await manager.install();
  const operation = await settled(manager);
  assert.equal(operation.status, "failed");
  assert.match(operation.error, /安装后的 Codex 路径或版本不符合预期/);
});

test("user: Given CODEX_BIN or CLAUDE_BIN names a CLI that is missing, Then settings offer no install that would ignore it", { skip: process.platform === "win32" }, async t => {
  const dir = await home(t);
  const codex = createCliManager({ inspect: () => inspectCodex({ env: { CODEX_BIN: join(dir, "none") } }), latest: async () => "0.176.0", product: createCodexProduct({ env: { CODEX_BIN: join(dir, "none") }, fetcher: served("#!/bin/sh\n", []) }) });
  assert.equal((await codex.check()).canInstall, false);
  await assert.rejects(codex.install(), error => error.status === 409);
  const claude = createClaudeCliManager({ env: { CLAUDE_BIN: join(dir, "none") }, latest: async () => "2.1.300", fetcher: served("#!/bin/bash\n", []) });
  assert.equal((await claude.check()).canInstall, false);
});

test("user: Given Claude Code is not installed, When the user installs it, Then the official native installer runs on the stable channel and its launcher is found", { skip: process.platform === "win32" }, async t => {
  const dir = await home(t), env = { HOME: dir, PATH: "" }, calls = [], requests = [];
  const run = async (file, args, options) => {
    if (args[0] === "--version") return "2.1.300 (Claude Code)";
    if (args[0] === "update") return "Usage: claude update [options]";
    calls.push({ file, args: args.slice(1), env: options.env });
    const binary = await executable(join(dir, ".local/share/claude/versions/2.1.300"));
    await mkdir(join(dir, ".local/bin"), { recursive: true });
    await symlink(binary, join(dir, ".local/bin/claude"));
  };
  let refreshed = 0;
  const manager = createClaudeCliManager({ env, run, latest: async () => "2.1.300", onUpdated: async () => { refreshed++; }, fetcher: served("#!/bin/bash\necho claude\n", requests) });
  assert.equal((await manager.check()).canInstall, true);
  await manager.install();
  const operation = await settled(manager);
  assert.equal(operation.status, "completed", operation.error);
  assert.deepEqual(requests.map(request => request.url), [OFFICIAL_INSTALLERS.claude]);
  assert.deepEqual(calls.map(call => [call.file, call.args]), [["/bin/bash", ["stable"]]]);
  const after = await manager.detect();
  assert.equal(after.source, "standalone");
  assert.equal(after.executable, join(dir, ".local/bin/claude"));
  assert.equal(refreshed, 1);
});
