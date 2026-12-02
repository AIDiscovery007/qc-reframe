import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { withCodex } from "../bridge/codex-rpc.mjs";
import { runAgent } from "../bridge/agent.mjs";
import { runCodex } from "../bridge/codex-agent.mjs";
import { readModelCatalog } from "../bridge/models.mjs";
import { createReverseMetrics } from "../bridge/reverse-metrics.mjs";
import { runGeneration } from "../bridge/generation.mjs";

async function fakeCodex(t, turnCode, initializeCode = "", config = {}) {
  const dir = await mkdtemp(join(tmpdir(), "alchemy-inspection-rpc-"));
  const file = join(dir, "codex");
  const log = join(dir, "calls.jsonl");
  await writeFile(file, `#!/usr/bin/env node
const fs = require('node:fs');
const send = x => process.stdout.write(JSON.stringify(x) + '\\n');
const done = () => {
  send({method:'item/completed',params:{threadId:'test',item:{type:'agentMessage',text:JSON.stringify({title:'test',observations:[],promptZh:'猫',promptEn:'cat',negativePrompt:'',uncertainties:[]})}}});
  send({method:'turn/completed',params:{threadId:'test',turn:{status:'completed'}}});
};
let start, expectedReplies = 1;
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({method:'process/started',cwd:process.cwd()})+'\\n');
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const m = JSON.parse(line); fs.appendFileSync(${JSON.stringify(log)},line+'\\n');
  if (m.id === undefined) return;
  if (!m.method) { if (--expectedReplies === 0) done(); return; }
  if (m.method === 'initialize') { ${initializeCode} }
  let result = {};
  if (m.method === 'account/read') result={account:{type:'chatgpt',email:'inspection@example.com',planType:'test'},requiresOpenaiAuth:true};
  if (m.method === 'config/read') result={config:{model_provider:'openai',...${JSON.stringify(config)}}};
  if (m.method === 'model/list') result={data:[{model:'vision',defaultReasoningEffort:'low',isDefault:true}],nextCursor:null};
  if (m.method === 'modelProvider/capabilities/read') result={imageGeneration:true};
  if (m.method === 'thread/start') { start=m.params; result={thread:{id:'test'},model:m.params.model,modelProvider:m.params.modelProvider}; }
  send({id:m.id,result});
  if (m.method === 'turn/start') { ${turnCode} }
});
`, { mode: 0o700 });
  const previous = process.env.CODEX_BIN;
  const previousPersistence = process.env.ALCHEMY_PERSIST_CODEX_SESSIONS;
  delete process.env.ALCHEMY_PERSIST_CODEX_SESSIONS;
  process.env.CODEX_BIN = file;
  t.after(async () => {
    if (previous === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = previous;
    if (previousPersistence === undefined) delete process.env.ALCHEMY_PERSIST_CODEX_SESSIONS; else process.env.ALCHEMY_PERSIST_CODEX_SESSIONS = previousPersistence;
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, calls: async () => (await readFile(log, "utf8")).trim().split("\n").map(JSON.parse) };
}

test("runAgent registers input-scoped inspection and RPC delivers actual ordered image pixels and recoverable tool errors", async t => {
  const { dir, calls } = await fakeCodex(t, `
    expectedReplies = 3;
    send({method:'item/started',params:{threadId:'other',item:{type:'dynamicToolCall',tool:'alchemy_inspect_image',arguments:{image:99}}}});
    send({method:'item/started',params:{threadId:'test',item:{type:'dynamicToolCall',tool:'alchemy_inspect_image',arguments:{image:1}}}});
    send({method:'item/started',params:{threadId:'test',item:{type:'dynamicToolCall',tool:'alchemy_inspect_image',arguments:{image:2,bbox:{x:0,y:0,width:1,height:1},scale:3}}}});
    send({method:'item/completed',params:{threadId:'test',item:{type:'dynamicToolCall',tool:'alchemy_inspect_image',success:false,contentItems:[{type:'inputText',text:'invalid bbox'}]}}});
    send({id:'bad',method:'item/tool/call',params:{threadId:'test',turnId:'t',callId:'bad',tool:'alchemy_inspect_image',arguments:{image:3}}});
    send({id:'first',method:'item/tool/call',params:{threadId:'test',turnId:'t',callId:'first',tool:'alchemy_inspect_image',arguments:{image:1,bbox:{x:0,y:0,width:1,height:1},scale:2}}});
    send({id:'last',method:'item/tool/call',params:{threadId:'test',turnId:'t',callId:'last',tool:'alchemy_inspect_image',arguments:{image:2}}});
  `);
  const skillPath = join(dir, "SKILL.md");
  await writeFile(skillPath, "---\nname: alchemy\n---\nTest");
  const subjectImagePath = join(dir, "subject.png");
  const imagePath = join(dir, "reference.png");
  await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toFile(subjectImagePath);
  await sharp({ create: { width: 1, height: 1, channels: 3, background: "blue" } }).png().toFile(imagePath);
  const catalog = await readModelCatalog(dir);
  const modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  const stages = [];
  const result = await runAgent({ run: runCodex, mode: "reenact", imagePath, subjectImagePath, basePrompt: "保留主体", skillPath, cwd: dir, modelSettings, onProgress: ({ stage }) => stages.push(stage) });
  assert.equal(result.promptEn, "cat");
  assert.ok(stages.includes("正在查看图 1整体…"));
  assert.ok(stages.includes("正在检查图 2局部 · 目标放大 3 倍…"));
  assert.ok(stages.includes("图片检查失败：invalid bbox"));
  assert.ok(stages.every(stage => !stage.includes("99")));
  const messages = await calls();
  assert.equal(messages.filter(m => m.method === "initialize").at(-1).params.capabilities.experimentalApi, true);
  const start = messages.find(m => m.method === "thread/start").params;
  assert.equal(start.sandbox, "read-only");
  assert.equal(start.approvalPolicy, "never");
  assert.equal(start.ephemeral, true);
  assert.deepEqual(start.dynamicTools.map(s => [s.name, s.type, s.inputSchema.properties.image?.maximum]), [["alchemy_inspect_image", "function", 2], ["alchemy_read_reference", "function", undefined]]);
  assert.equal(messages.find(m => m.id === "bad").result.success, false);
  for (const [id, rgb] of [["first", [255, 0, 0]], ["last", [0, 0, 255]]]) {
    const response = messages.find(m => m.id === id).result;
    assert.equal(response.success, true);
    const image = response.contentItems.find(c => c.type === "inputImage");
    const pixels = await sharp(Buffer.from(image.imageUrl.split(",")[1], "base64")).raw().toBuffer();
    assert.deepEqual([...pixels.subarray(0, 3)], rgb);
  }
});

// Only Reframe's task prompt, the selected skill snapshot, the task text, the chosen images and Reframe tools reach the model.
// Codex also skips capturing the user's shell environment, which a task without shell has no use for.
const CODEX_ISOLATION = {
  project_doc_max_bytes: 0, include_permissions_instructions: false, include_environment_context: false,
  include_collaboration_mode_instructions: false, include_apps_instructions: false, web_search: "disabled",
  agents: { enabled: false }, skills: { include_instructions: false, bundled: { enabled: false } },
  features: { apps: false, plugins: false, remote_plugin: false, computer_use: false, browser_use: false, browser_use_external: false,
    in_app_browser: false, goals: false, hooks: false, multi_agent_v2: false, shell_tool: false, shell_snapshot: false, sleep_tool: false,
    skill_search: false, tool_suggest: false, image_generation: false, view_image: false },
  tools: { experimental_request_user_input: { enabled: false } },
};

test("user's Codex reverse sees only the task prompt, skill snapshot, chosen images, task text and Reframe tools", async t => {
  // Given a skill with one reference, the user's own Codex MCP servers, and the bridge folder with its own Codex settings.
  const { dir, calls } = await fakeCodex(t, `
    expectedReplies = 2;
    send({method:'item/started',params:{threadId:'test',item:{type:'dynamicToolCall',tool:'alchemy_read_reference',arguments:{path:'references/style.md'}}}});
    send({id:'ref',method:'item/tool/call',params:{threadId:'test',turnId:'t',callId:'ref',tool:'alchemy_read_reference',arguments:{path:'references/style.md'}}});
    send({id:'escape',method:'item/tool/call',params:{threadId:'test',turnId:'t',callId:'escape',tool:'alchemy_read_reference',arguments:{path:'../SKILL.md'}}});
  `, "", { mcp_servers: { "computer-use": { command: "a" }, "team.docs": { command: "b" } } });
  await mkdir(join(dir, "skill/references"), { recursive: true });
  const skillPath = join(dir, "skill/SKILL.md"), imagePath = join(dir, "reference.png");
  await writeFile(skillPath, "---\nname: alchemy\n---\n技能正文");
  await writeFile(join(dir, "skill/references/style.md"), "风格参考");
  await sharp({ create: { width: 1, height: 1, channels: 3, background: "blue" } }).png().toFile(imagePath);
  const catalog = await readModelCatalog(dir);
  const modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  // When the user reverses one reference image with an extra instruction.
  const stages = [];
  const result = await runAgent({ run: runCodex, mode: "recreate", imagePath, instruction: "用户附加要求", skillPath, cwd: dir, modelSettings, onProgress: ({ stage }) => stages.push(stage) });
  // Then Codex runs in a private empty folder with Reframe's prompt in place of its own and every optional context source off.
  assert.equal(result.promptEn, "cat");
  const messages = await calls();
  const start = messages.find(m => m.method === "thread/start").params, turn = messages.find(m => m.method === "turn/start").params;
  assert.ok(!start.cwd.startsWith(dir));
  assert.equal(messages.filter(m => m.method === "process/started").at(-1).cwd, start.cwd);
  assert.equal(messages.filter(m => m.method === "config/read").at(-1).params.cwd, start.cwd);
  await assert.rejects(access(start.cwd), { code: "ENOENT" });
  assert.equal(start.developerInstructions, undefined);
  assert.match(start.baseInstructions, /^仅分析用户选中的图片[\s\S]*技能正文[\s\S]*alchemy_read_reference[\s\S]*references\/style\.md/);
  assert.deepEqual(start.config, { model_reasoning_effort: "low", ...CODEX_ISOLATION,
    mcp_servers: { "computer-use": { enabled: false }, "team.docs": { enabled: false } } });
  assert.deepEqual(start.dynamicTools.map(tool => tool.name), ["alchemy_inspect_image", "alchemy_read_reference"]);
  assert.deepEqual(turn.input.filter(item => item.type !== "text"), [{ type: "localImage", path: imagePath }]);
  assert.ok(turn.input.some(item => item.type === "text" && item.text.includes("用户附加要求")));
  // And it reads only the selected skill's references.
  assert.deepEqual(messages.find(m => m.id === "ref").result, { success: true, contentItems: [{ type: "inputText", text: "风格参考" }] });
  const escape = messages.find(m => m.id === "escape").result;
  assert.equal(escape.success, false);
  assert.match(escape.contentItems[0].text, /仅允许读取本次技能的参考文档/);
  assert.ok(stages.includes("正在读取技能参考资料…"));
});

test("user's Codex model list and model check ignore the bridge folder", async t => {
  // Given a verified model.
  const { dir, calls } = await fakeCodex(t, "done();");
  const catalog = await readModelCatalog(dir);
  const modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  // When the model is checked.
  await runCodex({ cwd: dir, input: [{ type: "text", text: "仅回复 OK。" }], instructions: "连接检查", modelSettings, probe: true });
  // Then listing and checking run in private folders with only the check prompt.
  const messages = await calls();
  assert.ok(!messages.find(m => m.method === "config/read").params.cwd.startsWith(dir));
  const probe = messages.find(m => m.method === "thread/start").params;
  assert.ok(!probe.cwd.startsWith(dir));
  assert.equal(probe.baseInstructions, "连接检查");
  assert.equal(probe.developerInstructions, undefined);
  assert.deepEqual(probe.config, { model_reasoning_effort: "low", ...CODEX_ISOLATION, mcp_servers: {} });
});

test("user's Codex generation sees only the generation rules, confirmed prompt, ordered images and the image tool", async t => {
  // Given the user's own Codex MCP servers and the bridge folder with its own Codex settings.
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer();
  const { dir, calls } = await fakeCodex(t, `
    send({method:'item/completed',params:{threadId:'test',item:{type:'imageGeneration',status:'completed',result:${JSON.stringify(png.toString("base64"))}}}});
    done();
  `, "", { mcp_servers: { "computer-use": { command: "a" } } });
  const reference = join(dir, "reference.png"), subject = join(dir, "subject.png");
  await writeFile(reference, png); await writeFile(subject, png);
  const catalog = await readModelCatalog(dir);
  const modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  // When the user generates a confirmed prompt from a reference and a subject image.
  const result = await runGeneration({ mode: "reenact", imagePath: reference, subjectImagePath: subject, referenceIndex: 0,
    prompt: "确认的提示词", negativePrompt: "排除项", modelSettings });
  // Then Codex runs in a private empty folder with Reframe's generation rules in place of its own prompt and only image generation on.
  assert.deepEqual(result.bytes, png);
  const messages = await calls();
  const start = messages.find(m => m.method === "thread/start").params, turn = messages.find(m => m.method === "turn/start").params;
  assert.ok(!start.cwd.startsWith(dir));
  assert.equal(messages.filter(m => m.method === "process/started").at(-1).cwd, start.cwd);
  assert.equal(messages.filter(m => m.method === "config/read").at(-1).params.cwd, start.cwd);
  await assert.rejects(access(start.cwd), { code: "ENOENT" });
  assert.equal(start.developerInstructions, undefined);
  assert.match(start.baseInstructions, /^用户已点击生成图片/);
  assert.doesNotMatch(start.baseInstructions, /技能|skill/);
  assert.deepEqual(start.config, { model_reasoning_effort: "low", ...CODEX_ISOLATION,
    features: { ...CODEX_ISOLATION.features, image_generation: true }, mcp_servers: { "computer-use": { enabled: false } } });
  assert.equal(start.dynamicTools, undefined);
  // And the turn carries only the task text with the confirmed prompt and the images in their accepted order.
  assert.deepEqual(turn.input.map(item => item.type), ["text", "localImage", "localImage"]);
  assert.deepEqual(turn.input.slice(1).map(item => item.path), [reference, subject]);
  assert.ok(turn.input[0].text.includes(JSON.stringify({ prompt: "确认的提示词", negativePrompt: "排除项" })));
});

test("user's Codex reverse stops without a model call when the skill snapshot cannot be read", async t => {
  // Given a skill path that no longer exists.
  const { dir, calls } = await fakeCodex(t, "done();");
  const catalog = await readModelCatalog(dir);
  const modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  // When a reverse task starts, Then it fails before any Codex thread starts.
  await assert.rejects(runCodex({ cwd: dir, modelSettings, instructions: "规则", input: [{ type: "skill", name: "alchemy", path: join(dir, "missing/SKILL.md") }] }), { code: "ENOENT" });
  assert.ok(!(await calls()).some(m => m.method === "thread/start"));
});

test("generation and probe never register inspection or opt into experimental tool APIs", async t => {
  const { dir, calls } = await fakeCodex(t, "done();");
  const catalog = await readModelCatalog(dir);
  const modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  const dynamicTools = [{ spec: { name: "alchemy_inspect_image" }, call() { assert.fail("unexpected dispatch"); } }];
  for (const options of [{ generation: true }, { probe: true }])
    await runCodex({ cwd: dir, input: [], modelSettings, dynamicTools, ...options });
  const messages = await calls();
  assert.ok(messages.filter(m => m.method === "initialize").every(m => m.params.capabilities === undefined));
  assert.ok(messages.filter(m => m.method === "thread/start").every(m => m.params.dynamicTools === undefined && m.params.sandbox === "read-only" && m.params.approvalPolicy === "never"));
  assert.ok(messages.filter(m => m.method === "thread/start").every(m => m.params.ephemeral === true));
});

test("explicit session debugging keeps task history but model probes remain ephemeral", async t => {
  const { dir, calls } = await fakeCodex(t, "done();");
  const catalog = await readModelCatalog(dir);
  const modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  process.env.ALCHEMY_PERSIST_CODEX_SESSIONS = "1";
  for (const options of [{}, { generation: true }, { probe: true }])
    await runCodex({ cwd: dir, input: [], modelSettings, ...options });
  assert.deepEqual((await calls()).filter(m => m.method === "thread/start").map(m => m.params.ephemeral), [false, false, true]);
});

for (const source of ["base64", "savedPath"]) test(`ephemeral generation returns real image bytes from ${source} without reading thread history`, async t => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer();
  const { dir, calls } = await fakeCodex(t, `
    if (!start.ephemeral) throw Error('expected ephemeral thread');
    send({method:'item/completed',params:{threadId:'test',item:{type:'imageGeneration',status:'completed',
      ${source === "savedPath" ? "savedPath:process.env.CODEX_HOME+'/generated_images/test.png'" : `result:${JSON.stringify(png.toString("base64"))}`}
    }}});
    done();
  `);
  const previousHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = dir;
  t.after(() => { if (previousHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previousHome; });
  await mkdir(join(dir, "generated_images"));
  await writeFile(join(dir, "generated_images/test.png"), png);
  const catalog = await readModelCatalog(dir);
  const modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  const result = await runGeneration({ prompt: "red square", modelSettings });
  assert.deepEqual(result.bytes, png);
  assert.equal(result.extension, "png");
  assert.ok((await calls()).every(m => !["thread/read", "thread/resume"].includes(m.method)));
});

for (const outcome of ["failed", "cancelled"]) test(`a ${outcome} task does not fall back to a persistent thread`, async t => {
  const { dir, calls } = await fakeCodex(t, `send({method:'turn/completed',params:{threadId:'test',turn:{status:'failed',error:{message:'test failure'}}}});`);
  const catalog = await readModelCatalog(dir);
  const modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  const controller = new AbortController();
  await assert.rejects(runCodex({ cwd: dir, input: [], modelSettings, signal: controller.signal,
    onProgress: ({ threadId }) => { if (threadId && outcome === "cancelled") controller.abort(); },
  }), outcome === "cancelled" ? /取消/ : /test failure/);
  assert.deepEqual((await calls()).filter(m => m.method === "thread/start").map(m => m.params.ephemeral), [true]);
});

for (const [label, method, params] of [
  ["unregistered tools", "item/tool/call", { threadId: "test", tool: "other" }],
  ["another thread", "item/tool/call", { threadId: "other", tool: "alchemy_inspect_image" }],
  ["namespaced tools", "item/tool/call", { threadId: "test", namespace: "other", tool: "alchemy_inspect_image" }],
  ["approval requests", "item/permissions/requestApproval", { threadId: "test" }],
]) test(`RPC continues rejecting ${label}`, async t => {
  const { dir } = await fakeCodex(t, `send({id:'forbidden',method:${JSON.stringify(method)},params:${JSON.stringify(params)}});`);
  const tool = { spec: { type: "function", name: "alchemy_inspect_image", description: "test", inputSchema: {} }, call() { assert.fail("must not execute"); } };
  await assert.rejects(withCodex({ cwd: dir, dynamicTools: [tool] }, async request => {
    await request("thread/start", { dynamicTools: [tool.spec] });
    await request("turn/start", { threadId: "test" });
    await new Promise(() => {});
  }), /交互式操作/);
});

test("cancelling RPC aborts an active handler and prevents subsequent work and tool responses", async t => {
  const { dir, calls } = await fakeCodex(t, `send({id:'active',method:'item/tool/call',params:{threadId:'test',tool:'alchemy_inspect_image',arguments:{image:1}}});`);
  const controller = new AbortController();
  const started = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  let nextStage = false, toolSignal;
  const tool = {
    spec: { type: "function", name: "alchemy_inspect_image", description: "test", inputSchema: {} },
    async call(args, { signal }) {
      toolSignal = signal;
      started.resolve();
      try {
        await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
        signal.throwIfAborted();
        nextStage = true;
      } finally { stopped.resolve(); }
    },
  };
  const running = withCodex({ cwd: dir, signal: controller.signal, dynamicTools: [tool] }, async request => {
    await request("thread/start", { dynamicTools: [tool.spec] });
    await request("turn/start", { threadId: "test" });
    await new Promise(() => {});
  });
  const rejected = assert.rejects(running, /取消/);
  await started.promise;
  controller.abort();
  await rejected;
  await stopped.promise;
  assert.equal(toolSignal.aborted, true);
  assert.equal(nextStage, false);
  assert.ok((await calls()).every(m => m.id !== "active"));
});

async function pendingRpc(t, initializeCode) {
  const { dir } = await fakeCodex(t, `send({method:'test/ready'});`,
    `send({method:'test/pid',params:{pid:process.pid}}); ${initializeCode}`);
  const controller = new AbortController(), spawned = Promise.withResolvers(), started = Promise.withResolvers();
  // Startup is real I/O; advance the operation clock explicitly after the chosen handshake.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const running = withCodex({ cwd: dir, signal: AbortSignal.any([controller.signal, t.signal]), timeoutMs: 1500,
    onNotification(message) {
      if (message.method === "test/pid") spawned.resolve(message.params.pid);
      if (message.method === "test/ready") started.resolve();
    },
  }, async request => {
    await request("turn/start", {});
    await new Promise(() => {});
  });
  const ready = Promise.race([started.promise, running]);
  ready.catch(() => {});
  t.after(async () => {
    controller.abort();
    await running.catch(() => {});
    t.mock.timers.reset();
  });
  return { running, ready, spawned: Promise.race([spawned.promise, running]), cancel: () => controller.abort() };
}

async function assertChildExited(pid) {
  assert.ok(Number.isInteger(pid) && pid > 0, "fixture must identify its actual child");
  for (let attempt = 0; attempt < 100; attempt++) {
    try { process.kill(pid, 0); }
    catch (error) { assert.equal(error.code, "ESRCH"); return; }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("Codex child survived the operation");
}

for (const outcome of ["cancel", "timeout"]) test(`RPC ${outcome} terminates its actual child process`, { timeout: 10_000 }, async t => {
  const rpc = await pendingRpc(t, `setTimeout(() => send({id:m.id,result:{}}), 1700); return;`);
  const pid = await rpc.spawned;
  await rpc.ready;
  const rejected = assert.rejects(rpc.running, outcome === "cancel" ? /取消/ : /超时/);
  if (outcome === "cancel") rpc.cancel();
  else t.mock.timers.tick(1500);
  await rejected;
  t.mock.timers.reset();
  await assertChildExited(pid);
});

for (const outcome of ["failed", "unready"]) test(`RPC ${outcome} initialization ends readiness waiting and cleans its child`, { timeout: 10_000 }, async t => {
  const rpc = await pendingRpc(t, outcome === "failed" ? `send({id:m.id,error:{message:'fixture initialization failed'}}); return;` : "return;");
  const pid = await rpc.spawned;
  if (outcome === "unready") t.mock.timers.tick(1500);
  const error = await rpc.running.catch(error => error);
  assert.match(error.message, outcome === "failed" ? /fixture initialization failed/ : /Codex 请求超时/);
  await assert.rejects(rpc.ready, failure => failure === error);
  t.mock.timers.reset();
  await assertChildExited(pid);
});

test("user's Codex reverse records CLI version, model calls, tokens and tool spans", async t => {
  // Given a Codex turn with two model calls and one tool call, When the reverse finishes, Then the record holds each without coordinates.
  const usage = (input, cached, output) => ({ totalTokens: input + output, inputTokens: input, cachedInputTokens: cached, outputTokens: output, reasoningOutputTokens: 1 });
  const { dir } = await fakeCodex(t, `
    send({method:'thread/tokenUsage/updated',params:{threadId:'test',turnId:'t',tokenUsage:{total:${JSON.stringify(usage(100, 0, 10))},last:${JSON.stringify(usage(100, 0, 10))},modelContextWindow:1000}}});
    send({method:'thread/tokenUsage/updated',params:{threadId:'test',turnId:'t',tokenUsage:{total:${JSON.stringify(usage(300, 150, 30))},last:${JSON.stringify(usage(200, 150, 20))},modelContextWindow:1000}}});
    send({method:'item/started',params:{threadId:'test',item:{type:'agentMessage',phase:'final_answer',text:''}}});
    send({id:'one',method:'item/tool/call',params:{threadId:'test',turnId:'t',callId:'one',tool:'alchemy_inspect_image',arguments:{image:1,bbox:{x:0,y:0,width:1,height:1},scale:2}}});
  `, "send({id:m.id,result:{userAgent:'qc_reframe/0.172.0 (Mac OS 27.0.0; arm64) Terminal'}}); return;");
  const skillPath = join(dir, "SKILL.md");
  await writeFile(skillPath, "---\nname: alchemy\n---\nTest");
  const imagePath = join(dir, "reference.png");
  await sharp({ create: { width: 3, height: 2, channels: 3, background: "blue" } }).png().toFile(imagePath);
  const catalog = await readModelCatalog(dir);
  const metrics = createReverseMetrics({});
  await runAgent({ run: runCodex, mode: "recreate", imagePath, skillPath, cwd: dir, metrics,
    modelSettings: { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider } });
  const record = metrics.record("completed");
  assert.equal(record.cli, "0.172.0");
  assert.equal(record.kind, "recreate");
  assert.deepEqual(record.images, [{ width: 3, height: 2 }]);
  assert.deepEqual(record.calls.map(({ at, ...tokens }) => tokens), [
    { input: 100, cached: 0, output: 10, reasoning: 1 }, { input: 200, cached: 150, output: 20, reasoning: 1 }]);
  assert.deepEqual(record.usage, { input: 300, cached: 150, output: 30, reasoning: 1 });
  assert.equal(record.tools.length, 1);
  const { start, end, ...tool } = record.tools[0];
  assert.deepEqual(tool, { name: "alchemy_inspect_image", image: 1, regions: 1 });
  assert.ok(end >= start);
  const { process: spawned, ready, thread, turn, firstOutput, turnEnd } = record.marks;
  assert.ok(spawned <= ready && ready <= thread && thread <= turn && firstOutput <= turnEnd, JSON.stringify(record.marks));
});

test("user sees the Codex prompt as it is written, from the final answer only and never as raw output", async t => {
  // Given a Chinese reverse whose Codex turn first narrates, then streams its final JSON answer in chunks
  const answer = ['{"title":"t","observations":[],"pro', 'mptZh":"红色', '机甲\\n站', '在圆形前","negativePrompt":""'];
  const { dir } = await fakeCodex(t, `
    send({method:'item/started',params:{threadId:'test',item:{id:'note',type:'agentMessage',phase:'commentary',text:''}}});
    send({method:'item/agentMessage/delta',params:{threadId:'test',turnId:'t',itemId:'note',delta:'{"promptZh":"旁白'}});
    send({method:'item/started',params:{threadId:'test',item:{id:'final',type:'agentMessage',phase:'final_answer',text:''}}});
    for (const delta of ${JSON.stringify(answer)}) send({method:'item/agentMessage/delta',params:{threadId:'test',turnId:'t',itemId:'final',delta}});
    done();
  `);
  const skillPath = join(dir, "SKILL.md"), imagePath = join(dir, "reference.png");
  await writeFile(skillPath, "---\nname: alchemy\n---\nTest");
  await sharp({ create: { width: 3, height: 2, channels: 3, background: "blue" } }).png().toFile(imagePath);
  const catalog = await readModelCatalog(dir);
  const updates = [];
  // When the reverse runs
  const result = await runAgent({ run: runCodex, mode: "style", imagePath, skillPath, cwd: dir, language: "zh", onProgress: update => updates.push(update),
    modelSettings: { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider } });
  // Then each chunk of the final answer shows the prompt written so far (nothing before the field opens), and the narration shows none
  assert.deepEqual(updates.filter(update => "partialPrompt" in update).map(update => update.partialPrompt), ["", "红色", "红色机甲\n站", "红色机甲\n站在圆形前"]);
  assert.ok(updates.every(update => !("output" in update)), "the raw answer never reaches the task");
  // And the committed result still comes from the completed answer alone
  assert.equal(result.promptZh, "猫");
});

test("user's reverse states each image's upright size and carries the always-read references, so Codex spends no call on either", async t => {
  // Given a 4×2 subject photo stored sideways (EXIF orientation 6), a 3×5 template and a skill whose workflow, prompt
  // contract and template references all exist next to one situational reference.
  const { dir, calls } = await fakeCodex(t, "done();");
  await mkdir(join(dir, "skill/references"), { recursive: true });
  const skillPath = join(dir, "skill/SKILL.md"), imagePath = join(dir, "reference.png"), subjectImagePath = join(dir, "subject.jpg");
  await writeFile(skillPath, "---\nname: alchemy\n---\n技能正文");
  for (const [name, text] of [["workflow", "流程全文"], ["prompt-contract", "契约全文"], ["domain-adaptation", "场景全文"], ["template-reconstruction", "模板全文"], ["color-matching", "配色全文"]])
    await writeFile(join(dir, `skill/references/${name}.md`), text);
  await sharp({ create: { width: 3, height: 5, channels: 3, background: "blue" } }).png().toFile(imagePath);
  await sharp({ create: { width: 4, height: 2, channels: 3, background: "red" } }).jpeg().withMetadata({ orientation: 6 }).toFile(subjectImagePath);
  const catalog = await readModelCatalog(dir);
  const modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  // When the user reenacts the template with the subject.
  await runAgent({ run: runCodex, mode: "reenact", imagePath, subjectImagePath, referenceIndex: 0, instruction: "保留主体", skillPath, cwd: dir, modelSettings });
  const messages = await calls();
  const start = messages.find(m => m.method === "thread/start").params, turn = messages.find(m => m.method === "turn/start").params;
  // Then the sizes, numbered in the attached order and upright, come right before the images.
  const first = turn.input.findIndex(item => item.type === "localImage");
  assert.equal(turn.input[first - 1].text, "图片编号与尺寸（EXIF 方向校正后的原图像素，alchemy_inspect_image 的 bbox 使用此坐标）：图 1 3×5；图 2 2×4。");
  assert.deepEqual(turn.input.slice(first).map(item => item.path), [imagePath, subjectImagePath]);
  // And the task asks for planned regions in one call instead of a size call or a whole-image re-inspection.
  const task = turn.input[0].text;
  assert.doesNotMatch(task, /先获取各图原始尺寸/);
  assert.match(task, /用 regions 在一次调用中提交/);
  assert.match(task, /整图回看直接看已附原图/);
  // And the always-read references ride in full in the prompt; only the situational one is left to read on demand.
  for (const [name, text] of [["workflow", "流程全文"], ["prompt-contract", "契约全文"], ["domain-adaptation", "场景全文"], ["template-reconstruction", "模板全文"]])
    assert.ok(start.baseInstructions.includes(`<reference path="references/${name}.md">\n${text}\n</reference>`), name);
  assert.match(start.baseInstructions, /path 使用以下名称：\nreferences\/color-matching\.md$/m);
  assert.ok(!start.baseInstructions.includes("配色全文"));
});

test("user's plain recreate preloads only the references every path follows and still reverses when an image size cannot be read", async t => {
  // Given a skill with every reference and a template whose size cannot be read.
  const { dir, calls } = await fakeCodex(t, "done();");
  await mkdir(join(dir, "skill/references"), { recursive: true });
  const skillPath = join(dir, "skill/SKILL.md"), imagePath = join(dir, "reference.png");
  await writeFile(skillPath, "---\nname: alchemy\n---\n技能正文");
  for (const name of ["workflow", "prompt-contract", "domain-adaptation", "template-reconstruction"]) await writeFile(join(dir, `skill/references/${name}.md`), `${name} 全文`);
  await writeFile(imagePath, "not an image");
  const catalog = await readModelCatalog(dir);
  const modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  // When the user recreates it.
  const result = await runAgent({ run: runCodex, mode: "recreate", imagePath, skillPath, cwd: dir, modelSettings });
  // Then the reverse still runs, without a size line, and the template reference stays one read away.
  assert.equal(result.promptEn, "cat");
  const messages = await calls();
  const start = messages.find(m => m.method === "thread/start").params, turn = messages.find(m => m.method === "turn/start").params;
  assert.ok(turn.input.every(item => !item.text?.startsWith("图片编号与尺寸")));
  assert.ok(start.baseInstructions.includes('<reference path="references/workflow.md">'));
  assert.ok(start.baseInstructions.includes("domain-adaptation 全文"));
  assert.ok(!start.baseInstructions.includes("template-reconstruction 全文"));
  assert.match(start.baseInstructions, /references\/template-reconstruction\.md$/m);
});
