import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, access, mkdir } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { runCursor, readCursorCatalog, verifyCursorModel } from "../bridge/cursor-agent.mjs";

// A stand-in for `cursor-agent`: answers --version, status, about, models and one `-p` stream-json run.
const fake = `
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
// The adapter passes only allow-listed variables, so the scenario comes from a file next to the stub.
const cfg = JSON.parse(fs.readFileSync(require('node:path').join(__dirname, 'scenario.json'), 'utf8'));
const args = process.argv.slice(2);
const out = m => process.stdout.write(JSON.stringify(m) + '\\n');
const flag = name => args[args.indexOf(name) + 1];
// Like the real CLI: cli-config.json from CURSOR_CONFIG_DIR (default ~/.cursor), mcp.json only from ~/.cursor and the workspace.
const config = process.env.CURSOR_CONFIG_DIR || process.env.HOME + '/.cursor';
const read = path => fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, 'utf8')) : null;
const snapshot = () => ({ args, cwd: process.cwd(), env: process.env, keychains: fs.readlinkSync(process.env.HOME + '/Library/Keychains'),
  home: fs.readdirSync(process.env.HOME), cursor: fs.readdirSync(process.env.HOME + '/.cursor').sort(),
  writable: ['plugins', 'skills-cursor'].map(name => { try { fs.accessSync(process.env.HOME + '/.cursor/' + name, fs.constants.W_OK); return name; } catch { return null; } }).filter(Boolean),
  settings: read(config + '/cli-config.json'),
  mcp: read(process.env.HOME + '/.cursor/mcp.json') || read(process.cwd() + '/.cursor/mcp.json') });
const record = (name, value) => { if (cfg.capture) fs.writeFileSync(cfg.capture + '.' + name + '.json', JSON.stringify(value)); };
if (args[0] === '--version') { console.log('2026.11.22-e9042b2'); process.exit(0); }
if (args[0] === 'status') {
  record('status', snapshot());
  console.log(JSON.stringify(cfg.status || { status: 'authenticated', isAuthenticated: true, hasAccessToken: true, hasRefreshToken: true,
    userInfo: { email: 'person@example.test', userId: 7, firstName: 'Person', createdAt: '2026-01-01T00:00:00.000Z' } }));
  process.exit(0);
}
if (args[0] === 'about') { record('about', snapshot()); console.log(JSON.stringify(cfg.about || { cliVersion: '2026.11.22-e9042b2', subscriptionTier: 'Free', userEmail: 'person@example.test' })); process.exit(0); }
if (args[0] === 'models') {
  record('models', snapshot());
  process.stdout.write(cfg.models ?? 'Available models\\n\\nauto - Auto  (default)\\ncomposer-2 - Composer 2\\ngpt-5.5-high - GPT-5.5  High\\u200b\\u200b\\nbad model - Broken\\n\\nTip: use --model <id> (or /model <id> in interactive mode) to switch.\\n');
  process.exit(0);
}
const run = { ...snapshot(), prompt: args[args.length - 1] };
if (run.mcp && cfg.probeMcp) {
  const server = run.mcp.mcpServers.reframe;
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'alchemy_inspect_image', arguments: { image: 1 } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'alchemy_read_reference', arguments: { path: 'references/style.md' } } },
  ];
  const result = spawnSync(server.command, server.args, { input: requests.map(r => JSON.stringify(r)).join('\\n') + '\\n', encoding: 'utf8' });
  run.served = result.stdout.trim().split('\\n').filter(Boolean).map(line => JSON.parse(line)).sort((a, b) => a.id - b.id);
  run.manifest = read(server.args[1]);
}
record('run', run);
for (const event of cfg.events || []) out(event);
if (cfg.stderr) process.stderr.write(cfg.stderr);
if (cfg.hang) setInterval(() => {}, 1000); else process.exit(cfg.exit || 0);
`;

const init = (model = "GPT-5.5 High​") => ({ type: "system", subtype: "init", apiKeySource: "login", cwd: "/private", session_id: "s", model, permissionMode: "default" });
const mcp = (subtype, image, extra = {}) => ({ type: "tool_call", subtype, call_id: `c${image}`, session_id: "s",
  tool_call: { mcpToolCall: { args: { name: "reframe-alchemy_inspect_image", args: { image, ...extra }, toolCallId: `c${image}`, providerIdentifier: "reframe", toolName: "alchemy_inspect_image" },
    ...(subtype === "completed" ? { result: { success: { content: [{ text: { text: "{}" } }] } } } : {}) } } });
const inspected = (...images) => images.flatMap(image => [mcp("started", image), mcp("completed", image)]);
const said = text => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] }, session_id: "s" });
// Cursor's result joins every assistant message of the run, including narration before tool calls.
const answer = (text = '{"title":"完成"}', narration = "") => [said(text), { type: "result", subtype: "success", is_error: false, duration_ms: 1, result: narration + text, session_id: "s" }];
const selected = { model: "gpt-5.5-high", label: "GPT-5.5 High" };
const darwin = { skip: process.platform !== "darwin" && "Cursor 隔离运行仅支持 macOS" };

async function fixture(t, config = {}) {
  const dir = await mkdtemp(join(tmpdir(), "reframe-cursor-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = join(dir, "cursor-agent"), capture = join(dir, "capture"), home = join(dir, "home");
  await mkdir(home);
  await writeFile(bin, `#!${process.execPath}\n${fake}`, { mode: 0o700 });
  // Each call sets the scenario the stub plays next; tests run their calls one after another.
  const env = cfg => { writeFileSync(join(dir, "scenario.json"), JSON.stringify({ capture, ...cfg })); return { PATH: process.env.PATH, HOME: home, CURSOR_BIN: bin }; };
  return { dir, home, env: env(config), withConfig: env, captured: async (name = "run") => JSON.parse(await readFile(`${capture}.${name}.json`, "utf8")) };
}
async function accountKey(env) { return (await readCursorCatalog(undefined, { env })).accountKey; }
async function images(dir) {
  const first = join(dir, "first.png"), second = join(dir, "second.png");
  await writeFile(first, await sharp({ create: { width: 2400, height: 600, channels: 4, background: "#08f8" } }).png().toBuffer());
  await writeFile(second, await sharp({ create: { width: 8, height: 6, channels: 3, background: "red" } }).png().toBuffer());
  return [{ type: "localImage", path: first }, { type: "localImage", path: second }];
}

test("user receives Cursor results from a private home, config and workspace that expose only the Reframe tools", darwin, async t => {
  // Given two images, task text and a skill with a reference, plus host Cursor variables from an IDE terminal and unrelated tool folders.
  const narration = "先查看两张图片。";
  const { dir, home, env, captured } = await fixture(t, { probeMcp: true, events: [init(), said(narration), ...inspected(1, 2), ...answer(undefined, narration)] });
  await mkdir(join(dir, "skill/references"), { recursive: true });
  await writeFile(join(dir, "skill/SKILL.md"), "技能正文");
  await writeFile(join(dir, "skill/references/style.md"), "风格参考");
  const host = { CURSOR_TRACE_ID: "host-trace", CURSOR_AGENT: "1", CURSOR_CONFIG_DIR: join(dir, "user-config"), XDG_CONFIG_HOME: join(dir, "xdg"), CLAUDE_CONFIG_DIR: join(dir, "claude") };
  const own = { CURSOR_API_KEY: "key_own", HTTPS_PROXY: "http://proxy.example.test:8080" };
  const stages = [];
  // When the user reverses with the verified model.
  const result = await runCursor({ env: { ...env, ...host, ...own }, instructions: "只做图片分析", schema: { type: "object" },
    modelSettings: { ...selected, accountKey: await accountKey({ ...env, ...own }) }, onProgress: progress => stages.push(progress.stage),
    input: [{ type: "text", text: "任务提示词" }, ...await images(dir), { type: "skill", name: "alchemy", path: join(dir, "skill/SKILL.md") }] });
  // Then only the final answer returns, the CLI ran headless in a private workspace with only the user's login reachable, and nothing remains.
  assert.deepEqual(result, { text: '{"title":"完成"}', images: [] });
  const run = await captured();
  const value = name => run.args[run.args.indexOf(name) + 1];
  assert.equal(run.args[0], "-p");
  for (const [name, expected] of [["--output-format", "stream-json"], ["--model", "gpt-5.5-high"], ["--workspace", run.cwd]]) assert.equal(value(name), expected, name);
  for (const name of ["--trust", "--approve-mcps"]) assert.ok(run.args.includes(name), name);
  assert.ok(!run.args.includes("--force") && !run.args.includes("--yolo"));
  assert.notEqual(run.env.HOME, home);
  assert.deepEqual(run.home, [".cursor", "Library"]);
  // Cursor cannot download the account's plugins or its own skills into the private home, so only its core tools and Reframe's remain.
  assert.deepEqual(run.cursor, ["cli-config.json", "mcp.json", "plugins", "skills-cursor"]);
  assert.deepEqual(run.writable, []);
  // Only system folders are searchable, so Cursor cannot fetch and start npm packages such as its TypeScript language server.
  assert.equal(run.env.PATH, "/usr/bin:/bin:/usr/sbin:/sbin");
  assert.equal(run.keychains, join(home, "Library/Keychains"));
  assert.notEqual(run.env.CURSOR_CONFIG_DIR, host.CURSOR_CONFIG_DIR);
  for (const key of ["CURSOR_TRACE_ID", "CURSOR_AGENT", "XDG_CONFIG_HOME", "CLAUDE_CONFIG_DIR"]) assert.equal(run.env[key], undefined, key);
  for (const [key, expected] of Object.entries(own)) assert.equal(run.env[key], expected, key);
  assert.deepEqual(run.settings.permissions.deny, ["Shell(*)", "Read(**)", "Write(**)", "Grep(**)", "WebFetch(*)", "WebSearch(*)"]);
  assert.deepEqual(run.settings.permissions.allow, ["Mcp(reframe:*)"]);
  assert.equal(run.settings.permissions.readBoundary, "workspace");
  assert.deepEqual(Object.keys(run.mcp.mcpServers), ["reframe"]);
  assert.equal(run.mcp.mcpServers.reframe.command, process.execPath);
  assert.match(run.prompt, /只做图片分析[\s\S]*技能正文[\s\S]*references\/style\.md[\s\S]*共 2 张[\s\S]*alchemy_inspect_image[\s\S]*任务提示词/);
  assert.match(run.prompt, /JSON Schema/);
  assert.deepEqual(run.manifest.limits, { maxEdge: 2000, maxPixels: 4_000_000, maxBytes: 3_750_000 });
  const [initialized, listed, image, reference] = run.served;
  assert.equal(initialized.result.serverInfo.name, "reframe");
  assert.deepEqual(listed.result.tools.map(tool => tool.name), ["alchemy_inspect_image", "alchemy_read_reference"]);
  assert.deepEqual(image.result.content.map(item => item.type), ["text", "image"]);
  assert.deepEqual(reference.result.content, [{ type: "text", text: "风格参考" }]);
  assert.ok(stages.some(stage => /Cursor 正在检查图 2/.test(stage)));
  await assert.rejects(access(run.cwd), { code: "ENOENT" });
  await assert.rejects(access(run.env.HOME), { code: "ENOENT" });
});

test("user receives Cursor's answer when it updates its todo list before or after answering", darwin, async t => {
  // Given Cursor keeps a todo list around its answer.
  const { dir, withConfig } = await fixture(t);
  const pictures = await images(dir);
  const settings = { ...selected, accountKey: await accountKey(withConfig()) };
  const todo = id => ["started", "completed"].map(subtype => ({ type: "tool_call", subtype, call_id: id, session_id: "s", tool_call: { updateTodosToolCall: { args: { todos: [{ content: "分析图片", status: "completed" }] } } } }));
  const finished = { type: "result", subtype: "success", is_error: false, duration_ms: 1, result: "", session_id: "s" };
  const attempt = events => runCursor({ env: withConfig({ events }), input: [{ type: "text", text: "任务" }, ...pictures], schema: { type: "object" }, modelSettings: settings });
  // When it answers and then marks its todos complete, or narrates a todo update before answering.
  // Then the answer is what returns, not an empty result or the narration.
  assert.equal((await attempt([init(), ...inspected(1, 2), said('{"title":"完成"}'), ...todo("t1"), finished])).text, '{"title":"完成"}');
  assert.equal((await attempt([init(), ...inspected(1, 2), said("更新待办。"), ...todo("t2"), ...answer()])).text, '{"title":"完成"}');
});

test("user's Cursor task stops when an image was never inspected, another tool is called or the answer is not JSON", darwin, async t => {
  // Given each broken Cursor session, When the task runs, Then it fails with an explicit reason instead of a guessed answer.
  const { dir, withConfig } = await fixture(t);
  const pictures = await images(dir);
  const env = withConfig();
  const settings = { ...selected, accountKey: await accountKey(env) };
  const attempt = (events, schema = { type: "object" }) => runCursor({ env: withConfig({ events }), input: [{ type: "text", text: "任务" }, ...pictures], schema, modelSettings: settings });
  await assert.rejects(attempt([init(), ...inspected(1), ...answer()]), /未查看全部输入图片/);
  await assert.rejects(attempt([init(), mcp("completed", 1, { bbox: { x: 0, y: 0, width: 2, height: 2 } }), ...inspected(2), ...answer()]), /未查看全部输入图片/);
  const shell = { type: "tool_call", subtype: "started", call_id: "x", tool_call: { shellToolCall: { args: { command: "ls" } } } };
  await assert.rejects(attempt([init(), shell, ...inspected(1, 2), ...answer()]), /预期之外的工具/);
  const foreign = { type: "tool_call", subtype: "started", call_id: "y", tool_call: { mcpToolCall: { args: { providerIdentifier: "other", toolName: "alchemy_inspect_image", args: { image: 1 } } } } };
  await assert.rejects(attempt([init(), foreign, ...inspected(1, 2), ...answer()]), /预期之外的工具/);
  await assert.rejects(attempt([init(), ...inspected(1, 2), ...answer("不是 JSON")]), /不是有效 JSON/);
  assert.equal((await attempt([init(), ...inspected(1, 2), ...answer("```json\n{\"title\":\"完成\"}\n```")])).text, '{"title":"完成"}');
});

test("user sees a substituted, unavailable or failed Cursor model stop explicitly without fallback", darwin, async t => {
  // Given a verified model, When Cursor starts another model, Then the selection must be re-verified;
  // When the CLI exits with an error and no result, Then the error tail is shown; an error result is not returned as text.
  const { withConfig } = await fixture(t);
  const env = withConfig();
  const settings = { ...selected, accountKey: await accountKey(env) };
  const attempt = config => runCursor({ env: withConfig(config), input: [{ type: "text", text: "任务" }], modelSettings: settings });
  await assert.rejects(attempt({ events: [init("Auto"), ...answer("x")] }), error => error.modelContextChanged === true && error.recovery === "models" && /不一致/.test(error.message));
  await assert.rejects(attempt({ events: [], stderr: "Error: Cannot use this model: gpt-5.5-high. Available models: auto", exit: 1 }),
    error => error.modelUnavailable === true && error.recovery === "models");
  await assert.rejects(attempt({ events: [init()], stderr: "Error: socket hang up", exit: 1 }), /Cursor 未完成任务：Error: socket hang up/);
  await assert.rejects(attempt({ events: [init(), { type: "result", subtype: "error", is_error: true, result: "rate limited" }] }), /Cursor 未完成任务：rate limited/);
  await assert.rejects(runCursor({ env, input: [], modelSettings: { model: "gpt-5.5-high", accountKey: settings.accountKey } }), /重新验证/);
});

test("user can cancel a running Cursor task and release its private folder", darwin, async t => {
  // Given a Cursor stub that starts answering and then stops responding.
  const { withConfig, captured } = await fixture(t);
  const env = withConfig();
  const settings = { ...selected, accountKey: await accountKey(env) };
  const controller = new AbortController();
  // When the user cancels once the answer has started.
  const result = runCursor({ env: withConfig({ hang: true, events: [init(), answer()[0]] }), input: [], modelSettings: settings, signal: controller.signal,
    onProgress: progress => { if (progress.stage === "Cursor 正在整理提示词…") controller.abort(); } });
  // Then the task is cancelled and its private folder no longer exists.
  await assert.rejects(result, { message: "Cursor 任务已取消。" });
  await assert.rejects(access((await captured()).cwd), { code: "ENOENT" });
});

test("user verifies a Cursor model with a tool-free probe and must re-verify after an account change", darwin, async t => {
  // Given a selected model, When the user verifies it, Then no MCP server is configured and only the probe text is sent.
  const { withConfig, captured } = await fixture(t);
  const env = withConfig({ events: [init(), ...answer("OK")] });
  const key = await accountKey(env);
  await verifyCursorModel({ env, selection: { ...selected, accountKey: key } });
  const probe = await captured();
  assert.equal(probe.mcp, null);
  assert.ok(!probe.args.includes("--approve-mcps"));
  assert.match(probe.prompt, /仅回复 OK。$/);
  // Given another API key or login, Then the task stops before calling the model.
  await assert.rejects(runCursor({ env: { ...env, CURSOR_API_KEY: "key_b" }, input: [], modelSettings: { ...selected, accountKey: key } }), error => error.modelContextChanged === true);
  const other = withConfig({ events: [init(), ...answer("OK")], status: { status: "authenticated", isAuthenticated: true, userInfo: { email: "other@example.test", userId: 8 } } });
  await assert.rejects(runCursor({ env: other, input: [], modelSettings: { ...selected, accountKey: key } }), error => error.modelContextChanged === true && error.recovery === "models");
});

test("user sees the Cursor model catalog and login guidance without personal account details", darwin, async t => {
  // Given the CLI's model list with padded labels and an invalid id, When the catalog loads,
  // Then each usable model appears once, Auto is the default, effort stays in the model id and only the plan names the account.
  const { home, withConfig, captured } = await fixture(t);
  const catalog = await readCursorCatalog(undefined, { env: withConfig() });
  assert.equal(catalog.provider, "cursor");
  assert.equal(catalog.accountLabel, "Cursor · Free");
  assert.doesNotMatch(JSON.stringify(catalog), /person@example\.test|Person/);
  assert.deepEqual(catalog.models, [
    { model: "auto", label: "Auto", reasoningEffort: undefined, supportedReasoningEfforts: [], isDefault: true },
    { model: "composer-2", label: "Composer 2", reasoningEffort: undefined, supportedReasoningEfforts: [], isDefault: false },
    { model: "gpt-5.5-high", label: "GPT-5.5 High", reasoningEffort: undefined, supportedReasoningEfforts: [], isDefault: false },
  ]);
  const listed = await captured("models");
  assert.notEqual(listed.env.HOME, home);
  assert.deepEqual(listed.home, [".cursor", "Library"]);
  assert.deepEqual(listed.cursor, ["cli-config.json", "plugins", "skills-cursor"]);
  assert.deepEqual(listed.writable, []);
  assert.equal(listed.cwd, (await captured("status")).cwd);
  // Given a logged-out CLI or an unreadable list, Then the user is told what to do.
  await assert.rejects(readCursorCatalog(undefined, { env: withConfig({ status: { status: "unauthenticated", isAuthenticated: false } }) }), /未登录[\s\S]*login/);
  await assert.rejects(readCursorCatalog(undefined, { env: withConfig({ models: "Something else\n" }) }), /无法读取 Cursor 模型目录/);
});

test("user must select a Cursor model before running a task", async () => {
  // Given no selection, When a probe starts, Then the adapter asks for a model before touching the CLI.
  await assert.rejects(runCursor({ input: [], probe: true }), /选择.*Cursor 模型/);
});

test("user on another system sees Cursor refused explicitly instead of a run that could load personal context", { skip: process.platform === "darwin" }, async t => {
  // Given a Cursor CLI on a system where the private home cannot keep the login, When a task runs, Then it is refused before any call.
  const { env } = await fixture(t);
  await assert.rejects(runCursor({ env, input: [], modelSettings: selected }), /仅支持 macOS/);
});
