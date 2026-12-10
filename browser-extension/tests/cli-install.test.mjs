import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm, realpath, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { codexBinary, createCliManager, createCodexProduct, inspectCodex, OFFICIAL_INSTALLERS } from "../bridge/cli.ts";
import { createClaudeCliManager } from "../bridge/claude-cli.ts";
import { createPiCliManager } from "../bridge/pi-cli.ts";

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

test("user: Given Codex installed with npm on macOS, When the user upgrades it from settings, Then the new package is released from Chrome's quarantine before anything runs it", async () => {
  // Given an npm Codex whose vendor binary has no notarized signature, upgraded by a service Chrome started.
  const target = { installed: true, version: "0.100.0", executable: "/opt/p/bin/codex", source: "npm", manager: "/opt/p/bin/npm", prefix: "/opt/p", managerEnv: {} };
  const options = { env: {}, signal: new AbortController().signal, timeout: 1000, requested: "0.101.0", install: false, report() {} };
  for (const platform of ["darwin", "linux"]) {
    const calls = [];
    // When the upgrade runs.
    await createCodexProduct({ platform }).upgrade(async (file, args) => { calls.push([file, ...args]); return ""; }, target, options);
    // Then on macOS npm's package folder is cleared right after npm, and Linux has no such step.
    assert.deepEqual(calls.map(call => call.slice(0, 2)), [["/opt/p/bin/npm", "install"], ...(platform === "darwin" ? [["/usr/bin/xattr", "-s"]] : [])]);
    if (platform === "darwin") assert.deepEqual(calls[1].slice(-2), ["com.apple.quarantine", "/opt/p/lib/node_modules/@openai/codex"]);
  }
  // And when macOS refuses, the upgrade fails with the reason instead of leaving a CLI Gatekeeper blocks.
  const refused = async file => { if (file === "/usr/bin/xattr") throw Object.assign(new Error("failed"), { stderr: "Operation not permitted" }); return ""; };
  await assert.rejects(createCodexProduct({ platform: "darwin" }).upgrade(refused, target, options), /无法解除 macOS 隔离标记.*Operation not permitted/);
});

/** What npm leaves after installing Pi into a prefix: the package with its `pi` bin and a native module macOS would block. */
async function piPackage(prefix, version) {
  const root = join(prefix, "node_modules/@earendil-works/pi-coding-agent");
  await mkdir(join(root, "dist"), { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent", version, bin: { pi: "dist/cli.js" } }));
  await writeFile(join(root, "dist/cli.js"), "", { mode: 0o755 });
}
const piHelp = "--mode --print --no-tools --no-session --no-extensions --no-skills --no-prompt-templates --no-context-files --no-themes --no-approve --offline --system-prompt --append-system-prompt --extension --tools --model --provider --thinking rpc";

test("user: Given Pi is missing on macOS, When the user installs it from settings, Then npm's files are released from Chrome's quarantine before Pi first runs, or the install fails with the reason", { skip: process.platform === "win32" }, async t => {
  for (const refuse of [false, true]) {
    // Given no Pi and a supported local Node, installed by a service Chrome started.
    const dir = await home(t), dataDir = join(dir, "data"), env = { HOME: dir, PATH: "" }, calls = [];
    const run = async (file, args) => {
      calls.push([file, ...args]);
      if (file === "/usr/bin/xattr" && refuse) throw Object.assign(new Error("failed"), { stderr: "Operation not permitted" });
      if (args[1] === "install") await piPackage(args[args.indexOf("--prefix") + 1], "1.2.3");
      if (args[1] === "--version") return "1.2.3";
      if (args[1] === "--help") return piHelp;
      return "";
    };
    const manager = createPiCliManager({ env, dataDir, run, platform: "darwin", latest: async () => "1.2.3", verify: async () => {},
      runtime: async () => ({ node: "/fake/node", npm: "/fake/npm-cli.js", version: "22.19.0" }) });
    await manager.check();
    // When the user installs Pi.
    await manager.install();
    const operation = await settled(manager);
    const steps = calls.map(call => call[0] === "/usr/bin/xattr" ? "xattr" : call[2] === "install" ? "npm" : call[2]);
    if (!refuse) {
      // Then the release's node_modules is cleared right after npm and before Pi's first run.
      assert.equal(operation.status, "completed", operation.error);
      assert.deepEqual(steps.slice(0, 3), ["npm", "xattr", "--version"]);
      assert.match(calls[1].at(-1), /\/runtime\/cli\/pi\/release-[^/]+\/node_modules$/);
    } else {
      // Then a refusal fails the install with the reason, Pi never runs, and nothing is activated.
      assert.equal(operation.status, "failed");
      assert.match(operation.error, /无法解除 macOS 隔离标记.*Operation not permitted/);
      assert.deepEqual(steps, ["npm", "xattr"]);
      assert.equal((await manager.detect()).installed, false);
    }
  }
});

test("user: Given Pi installed with npm on macOS, When the user updates it from settings, Then npm's Pi package is released from Chrome's quarantine before the new Pi runs", { skip: process.platform === "win32" }, async t => {
  // Given a proven npm installation of Pi 1.0.0 under a global prefix.
  const dir = await home(t), prefix = join(dir, "prefix"), env = { HOME: dir, PATH: "" }, calls = [];
  let version = "1.0.0";
  const target = { installed: true, version: "1.0.0", executable: join(prefix, "bin/pi"), resolved: join(prefix, "lib/node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
    source: "npm", manager: join(prefix, "bin/npm"), managerResolved: "/fake/npm-cli.js", node: "/fake/node", nodeResolved: "/fake/node", managerEnv: { PATH: "" }, prefix, nativeUpdate: false, npmPrefixVerified: true };
  const run = async (file, args) => {
    calls.push([file, ...args]);
    if (args[1] === "install") version = "1.2.3";
    if (args[1] === "--version") return version;
    if (args[1] === "--help") return piHelp;
    return "";
  };
  const manager = createPiCliManager({ env, dataDir: join(dir, "data"), run, platform: "darwin", latest: async () => "1.2.3", verify: async () => {},
    inspect: async () => ({ ...target, version }), runtime: async () => ({ node: "/fake/node", npm: "/fake/npm-cli.js", version: "22.19.0" }) });
  // When the user updates Pi.
  await manager.update();
  const operation = await settled(manager);
  // Then the package folder npm rewrote is cleared before the new Pi reports its version.
  assert.equal(operation.status, "completed", operation.error);
  const steps = calls.map(call => call[0] === "/usr/bin/xattr" ? "xattr" : call[2] === "install" ? "npm" : call[2]);
  assert.deepEqual(steps.slice(0, 3), ["npm", "xattr", "--version"]);
  assert.equal(calls[1].at(-1), join(prefix, "lib/node_modules/@earendil-works/pi-coding-agent"));
});
