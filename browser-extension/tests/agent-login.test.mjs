import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLoginManager } from "../bridge/agent-login.ts";
import { codexLoginDriver } from "../bridge/codex-login.ts";
import { claudeLoginDriver } from "../bridge/claude-agent.ts";
import { piLoginDriver } from "../bridge/pi-agent.ts";

// Synthetic app-servers and CLIs only: nothing here signs in to a real account.
const settle = async (manager, done = state => state.login?.status !== "waiting" && !manager.busy) => {
  for (let i = 0; i < 400; i++) {
    const state = await manager.status();
    if (done(state)) return state;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail("登录没有结束");
};

/** A Codex app-server stand-in: answers requests from `answers` and lets the test send notifications. */
function codexServer(answers) {
  const requests = [];
  let notify = () => {};
  const session = async ({ onNotification = () => {} }, action) => {
    notify = onNotification;
    return action(async (method, params) => {
      requests.push([method, params]);
      const answer = answers[method];
      if (answer instanceof Error) throw answer;
      return typeof answer === "function" ? answer(params) : answer;
    });
  };
  return { requests, session, notify: message => notify(message) };
}
const codexManager = (server, options = {}) => {
  const events = [];
  const manager = createLoginManager({ label: "Codex", driver: codexLoginDriver({ session: server.session, executable: () => "codex" }),
    onChanged: async event => { events.push(event); }, ...options });
  return { manager, events };
};

test("user: Given Codex is signed out, When the user signs in with ChatGPT, Then the link opens at once and, once Codex confirms, the account email shows and models are re-read", async () => {
  let signedIn = false;
  const server = codexServer({
    "account/read": () => signedIn ? { account: { type: "chatgpt", email: "mia@example.com", planType: "plus" }, requiresOpenaiAuth: true } : { account: null, requiresOpenaiAuth: true },
    "account/login/start": { type: "chatgpt", loginId: "login-1", authUrl: "https://auth.example.com/authorize?x=1" },
  });
  const { manager, events } = codexManager(server);
  assert.deepEqual((await manager.status()).account, { signedIn: false, email: null, label: null });
  const started = await manager.start({ method: "chatgpt" });
  assert.equal(started.login.status, "waiting");
  assert.equal(started.login.authUrl, "https://auth.example.com/authorize?x=1");
  assert.deepEqual(server.requests.find(([method]) => method === "account/login/start")[1], { type: "chatgpt" });
  assert.equal(manager.busy, true, "a waiting login holds the Agent's tasks");
  signedIn = true;
  server.notify({ method: "account/login/completed", params: { loginId: "login-1", success: true, error: null } });
  const done = await settle(manager);
  assert.equal(done.login.status, "completed");
  assert.equal(done.account.email, "mia@example.com");
  assert.equal(done.account.label, "ChatGPT · plus");
  assert.deepEqual(events, ["login"]);
});

test("user: Given the user picks device-code sign-in, When Codex returns a code, Then the code and its verification page are shown", async () => {
  const server = codexServer({ "account/read": { account: null, requiresOpenaiAuth: true },
    "account/login/start": { type: "chatgptDeviceCode", loginId: "login-2", userCode: "ABCD-EFGH", verificationUrl: "https://auth.example.com/device" } });
  const { manager } = codexManager(server);
  const started = await manager.start({ method: "device" });
  assert.deepEqual(server.requests.at(-1), ["account/login/start", { type: "chatgptDeviceCode" }]);
  assert.equal(started.login.userCode, "ABCD-EFGH");
  assert.equal(started.login.verificationUrl, "https://auth.example.com/device");
  manager.cancel({ id: started.login.id });
  assert.equal((await settle(manager)).login.status, "cancelled");
  assert.deepEqual(server.requests.find(([method]) => method === "account/login/cancel"), ["account/login/cancel", { loginId: "login-2" }], "cancelling tells Codex to stop its login");
});

test("user: Given Codex reports the login failed, Then the reason is shown, nothing is retried and the models are not touched", async () => {
  const server = codexServer({ "account/read": { account: null, requiresOpenaiAuth: true },
    "account/login/start": { type: "chatgpt", loginId: "login-3", authUrl: "https://auth.example.com/a" } });
  const { manager, events } = codexManager(server);
  await manager.start({ method: "chatgpt" });
  server.notify({ method: "account/login/completed", params: { loginId: "other", success: true } });
  assert.equal((await manager.status()).login.status, "waiting", "another login's result is ignored");
  server.notify({ method: "account/login/completed", params: { loginId: "login-3", success: false, error: "access denied" } });
  const failed = await settle(manager);
  assert.equal(failed.login.status, "failed");
  assert.match(failed.login.error, /Codex 登录未完成：access denied/);
  assert.equal(server.requests.filter(([method]) => method === "account/login/start").length, 1);
  assert.deepEqual(events, []);
});

test("user: Given a Codex API key, When the user saves it, Then Codex signs in with it directly without a link", async () => {
  const server = codexServer({ "account/read": { account: { type: "apiKey" } }, "account/login/start": { type: "apiKey" } });
  const { manager, events } = codexManager(server);
  const done = await manager.start({ method: "apiKey", apiKey: "  sk-fixture-0001  " });
  assert.deepEqual(server.requests.find(([method]) => method === "account/login/start")[1], { type: "apiKey", apiKey: "sk-fixture-0001" });
  assert.equal(done.login.status, "completed");
  assert.equal(done.login.authUrl, undefined);
  assert.equal((await settle(manager)).account.label, "API Key");
  assert.deepEqual(events, ["login"]);
  assert.ok(!JSON.stringify(await manager.status()).includes("sk-fixture"), "the key never comes back");
});

test("user: Given invalid or overlapping sign-in requests, Then each is refused with its reason and the running login keeps going", async () => {
  const server = codexServer({ "account/read": { account: null, requiresOpenaiAuth: true }, "account/login/start": { loginId: "login-4", authUrl: "https://auth.example.com/a" } });
  const { manager } = codexManager(server);
  await assert.rejects(manager.start({ method: "password" }), error => error.status === 400 && /不支持这种登录方式/.test(error.message));
  await assert.rejects(manager.start({ method: "apiKey" }), /有效的 API Key/);
  await assert.rejects(manager.start({ method: "chatgpt", apiKey: "x" }), /无效登录请求/);
  await assert.rejects(manager.start({ method: "chatgpt", command: "rm" }), /无效登录请求/);
  const started = await manager.start({ method: "chatgpt" });
  await assert.rejects(manager.start({ method: "device" }), error => error.status === 409 && /正在登录/.test(error.message));
  await assert.rejects(manager.logout({}), /正在登录/);
  assert.throws(() => manager.cancel({ id: "other" }), /已结束/);
  assert.throws(() => manager.submit({ id: started.login.id, code: "x" }), /不需要输入授权码/);
  manager.cancel({ id: started.login.id });
  await settle(manager);
});

test("user: Given the login link is never completed, Then it fails with a timeout and the terminal command, not a silent wait", async () => {
  const server = codexServer({ "account/read": { account: null, requiresOpenaiAuth: true }, "account/login/start": { loginId: "login-5", authUrl: "https://auth.example.com/a" } });
  const { manager } = codexManager(server, { timeoutMs: 40 });
  await manager.start({ method: "device" });
  const failed = await settle(manager);
  assert.equal(failed.login.status, "failed");
  assert.match(failed.login.error, /Codex 登录超时。请在终端运行 codex login --device-auth 完成登录。/);
});

test("user: Given Codex is signed in, When the user signs out, Then Codex logs out and the model selection is cleared", async () => {
  let signedIn = true;
  const server = codexServer({ "account/read": () => signedIn ? { account: { type: "chatgpt", email: "mia@example.com" } } : { account: null, requiresOpenaiAuth: true },
    "account/logout": () => { signedIn = false; return {}; } });
  const { manager, events } = codexManager(server);
  assert.equal((await manager.status()).account.email, "mia@example.com");
  const after = await manager.logout({});
  assert.equal(after.account.signedIn, false);
  assert.deepEqual(events, ["logout"]);
  await assert.rejects(manager.logout({ provider: "x" }), /无效退出请求/);
});

async function script(t, body) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "reframe-login-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "cli");
  await writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  return { dir, path };
}

test("user: Given Claude Code prints its sign-in link without a terminal, When the user pastes the code back, Then Claude Code finishes and the account email shows", { skip: process.platform === "win32" }, async t => {
  const { dir, path } = await script(t, `
state="$(dirname "$0")/state"
if [ "$1 $2" = "auth status" ]; then
  if [ -f "$state" ]; then echo '{"loggedIn":true,"email":"mia@example.com","subscriptionType":"max"}'; else echo '{"loggedIn":false}'; fi
  exit 0
fi
if [ "$1 $2 $3" = "auth login --console" ]; then
  echo "Opening browser to sign in…"
  echo "If the browser didn't open, visit: https://claude.example.com/oauth/authorize?code=true&state=abc"
  read code
  [ "$code" = "pasted#code" ] && touch "$state" && exit 0
  exit 3
fi
exit 9`);
  const events = [];
  const manager = createLoginManager({ label: "Claude Code", driver: claudeLoginDriver({ env: { CLAUDE_BIN: path, PATH: process.env.PATH, HOME: dir } }), onChanged: async event => { events.push(event); } });
  assert.equal((await manager.status()).account.signedIn, false);
  const started = await manager.start({ method: "console" });
  assert.equal(started.login.authUrl, "https://claude.example.com/oauth/authorize?code=true&state=abc");
  assert.equal(started.login.acceptsCode, true);
  assert.throws(() => manager.submit({ id: started.login.id, code: "two words" }), /有效的授权码/);
  manager.submit({ id: started.login.id, code: "pasted#code" });
  const done = await settle(manager);
  assert.equal(done.login.status, "completed");
  assert.equal(done.account.email, "mia@example.com");
  assert.equal(done.account.label, "Claude Max");
  assert.deepEqual(events, ["login"]);
});

test("user: Given Claude Code gives no link, or exits with an error, Then the login fails with the terminal command and its output is not shown", { skip: process.platform === "win32" }, async t => {
  const silent = await script(t, `[ "$1 $2" = "auth status" ] && echo '{"loggedIn":false}' && exit 0; sleep 5`);
  const quiet = createLoginManager({ label: "Claude Code", driver: claudeLoginDriver({ env: { CLAUDE_BIN: silent.path, PATH: process.env.PATH } }), promptLimitMs: 60 });
  const waited = await quiet.start({ method: "claudeai" });
  assert.equal(waited.login.status, "failed");
  assert.match(waited.login.error, /Claude Code 没有给出登录链接或验证码。请在终端运行 claude auth login --claudeai 完成登录。/);
  const broken = await script(t, `[ "$1 $2" = "auth status" ] && echo '{"loggedIn":false}' && exit 0; echo "token=secret-value" >&2; exit 4`);
  const failing = createLoginManager({ label: "Claude Code", driver: claudeLoginDriver({ env: { CLAUDE_BIN: broken.path, PATH: process.env.PATH } }) });
  const failed = await failing.start({ method: "sso" });
  assert.equal(failed.login.status, "failed");
  assert.match(failed.login.error, /Claude Code 登录未完成（退出码 4）。请在终端运行 claude auth login --sso 查看原因。/);
  assert.ok(!failed.login.error.includes("secret-value"));
  const missing = createLoginManager({ label: "Claude Code", driver: claudeLoginDriver({ env: { CLAUDE_BIN: join(silent.dir, "none"), PATH: "" } }) });
  assert.match((await missing.start({ method: "claudeai" })).login.error, /找不到 Claude Code CLI/);
});

test("user: Given Pi with several providers, When the user signs in to one with a device code, Then Pi's code is shown and only that provider is checked and signed out", { skip: process.platform === "win32" }, async t => {
  const { dir, path } = await script(t, `
state="$(dirname "$0")/ready-$4"
if [ "$1 $2" = "auth check" ]; then
  if [ -f "$state" ]; then echo '{"ready":true}'; else echo '{"ready":false}'; fi; exit 0
fi
if [ "$1 $2" = "auth login" ] && [ "$4" = "--no-browser" ]; then
  echo "Open https://github.com/login/device and enter code: WXYZ-1234"
  sleep 0.2; touch "$(dirname "$0")/ready-$3"; exit 0
fi
if [ "$1 $2" = "auth logout" ]; then rm -f "$(dirname "$0")/ready-$3"; exit 0; fi
exit 9`);
  const events = [];
  const manager = createLoginManager({ label: "Pi", driver: piLoginDriver({ env: { PI_BIN: path, PATH: process.env.PATH, HOME: dir } }), onChanged: async event => { events.push(event); } });
  await assert.rejects(manager.start({ method: "device" }), /有效的登录提供方/);
  await assert.rejects(manager.start({ method: "device", provider: "unknown" }), /有效的登录提供方/);
  const started = await manager.start({ method: "device", provider: "github-copilot" });
  assert.equal(started.login.userCode, "WXYZ-1234");
  assert.equal(started.login.verificationUrl, "https://github.com/login/device");
  const done = await settle(manager);
  assert.equal(done.login.status, "completed");
  assert.deepEqual(done.account.providers, ["github-copilot"]);
  await assert.rejects(manager.logout({}), /要退出的提供方/);
  assert.deepEqual((await manager.logout({ provider: "github-copilot" })).account.providers, []);
  assert.deepEqual(events, ["login", "logout"]);
});

test("user: Given an older Pi without sign-in commands, Then its status says to upgrade Pi instead of guessing", { skip: process.platform === "win32" }, async t => {
  const { path } = await script(t, `echo "unknown command" >&2; exit 1`);
  const manager = createLoginManager({ label: "Pi", driver: piLoginDriver({ env: { PI_BIN: path, PATH: process.env.PATH } }) });
  const state = await manager.status();
  assert.equal(state.account, null);
  assert.match(state.accountError, /升级 Pi/);
});

test("user: Given the plugin signs Codex in through the service, Then the routes pass only sign-in fields, hold tasks while waiting and release them on cancel", async t => {
  const { once } = await import("node:events");
  const { createBridge } = await import("../bridge/server.ts");
  const dir = await mkdtemp(join(tmpdir(), "reframe-login-routes-"));
  await writeFile(join(dir, "token"), "fixture-token");
  const server = codexServer({ "account/read": { account: null, requiresOpenaiAuth: true },
    "account/login/start": { type: "chatgpt", loginId: "login-r", authUrl: "https://auth.example.com/r" } });
  const { manager } = codexManager(server);
  const app = await createBridge({ dataDir: dir, skillPath: join(dir, "missing-skill"), extensionId: "", agentOverrides: { codex: { login: manager } } });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  t.after(async () => { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (path, body) => {
    const response = await fetch(url + path, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer fixture-token", "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  };
  const account = await call("/cli/account?agent=codex");
  assert.equal(account.status, 200);
  assert.equal(account.body.agent, "codex");
  assert.deepEqual(account.body.methods.map(method => method.id), ["chatgpt", "device", "apiKey"]);
  assert.equal((await call("/cli/login?agent=codex", { method: "chatgpt", command: "x" })).status, 400);
  const started = await call("/cli/login?agent=codex", { method: "chatgpt" });
  assert.equal(started.status, 202);
  assert.equal(started.body.login.authUrl, "https://auth.example.com/r");
  assert.equal((await call("/health")).body.cliBusy, true, "tasks wait while the account may change");
  assert.equal((await call("/cli/logout?agent=codex", {})).status, 409);
  const cancelled = await call("/cli/login/cancel?agent=codex", { id: started.body.login.id });
  assert.equal(cancelled.status, 200);
  await settle(manager);
  assert.equal((await call("/health")).body.cliBusy, false);
});
