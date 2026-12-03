import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { runAgent } from "../bridge/agent.mjs";
import { runCodex } from "../bridge/codex-agent.mjs";
import { runGeneration, readGenerationSettings } from "../bridge/generation.mjs";
import { readModelCatalog } from "../bridge/models.mjs";
import { createAgentGate } from "../bridge/agent-gate.mjs";

const RESULT = { title: "test", observations: [], promptZh: "猫", promptEn: "cat", negativePrompt: "", uncertainties: [] };

/**
 * A Codex CLI that answers the setup requests, then after turn/start sends `retry` (when given) as an `error` notification
 * with willRetry, as a CLI that announces its retries would; Codex 0.173 retries a 429 without it. With `then: "hang"` it
 * never finishes (as Codex does while it waits out a long backoff); with `then: "complete"` it finishes the turn as a reverse
 * would; with a number it says nothing for that many milliseconds, then finishes.
 */
async function fakeCodex(t, retry, then) {
  const dir = await mkdtemp(join(tmpdir(), "reframe-codex-retry-"));
  const executable = join(dir, "codex"), skillPath = join(dir, "SKILL.md"), imagePath = join(dir, "reference.png");
  const previous = process.env.CODEX_BIN;
  t.after(async () => {
    if (previous === undefined) delete process.env.CODEX_BIN;
    else process.env.CODEX_BIN = previous;
    await rm(dir, { recursive: true, force: true });
  });
  await sharp({ create: { width: 1, height: 1, channels: 3, background: "blue" } }).png().toFile(imagePath);
  await writeFile(skillPath, "---\nname: alchemy\n---\nTest");
  await writeFile(executable, `#!/usr/bin/env node
const send = message => process.stdout.write(JSON.stringify(message) + '\\n');
let start;
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const message = JSON.parse(line);
  if (message.id === undefined || !message.method) return;
  let result = {};
  if (message.method === 'account/read') result={account:{type:'chatgpt',email:'retry@example.com',planType:'test'},requiresOpenaiAuth:true};
  if (message.method === 'config/read') result={config:{model_provider:'openai'}};
  if (message.method === 'model/list') result={data:[{model:'vision',defaultReasoningEffort:'low',isDefault:true}],nextCursor:null};
  if (message.method === 'modelProvider/capabilities/read') result={imageGeneration:true};
  if (message.method === 'thread/start') { start=message.params; result={thread:{id:'test'},model:start.model,modelProvider:start.modelProvider}; }
  send({id:message.id,result});
  if (message.method !== 'turn/start') return;
  if (${JSON.stringify(retry)}) send({method:'error',params:{threadId:'test',turnId:'turn',willRetry:true,error:${JSON.stringify(retry)}}});
  const then = ${JSON.stringify(then)};
  if (then === 'hang') return;
  const finish = () => {
    send({method:'item/completed',params:{threadId:'test',item:{type:'agentMessage',text:${JSON.stringify(JSON.stringify(RESULT))}}}});
    send({method:'turn/completed',params:{threadId:'test',turn:{status:'completed'}}});
  };
  if (typeof then === 'number') setTimeout(finish, then); else finish();
});
setInterval(() => {}, 60000);
`, { mode: 0o700 });
  process.env.CODEX_BIN = executable;
  const catalog = await readModelCatalog(dir);
  const modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  return { run: runCodex, imagePath, skillPath, cwd: dir, modelSettings, mode: "recreate" };
}

const STALLED = "Codex 长时间没有响应，可能被限流，正在等它自动重试…";
const within = (promise, ms) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms))]);

const RATE_LIMITS = [
  { name: "a stream retry whose last status was 429", error: { message: "Reconnecting... 1/5", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } }, additionalDetails: "exceeded retry limit, last status: 429 Too Many Requests", misalignment: null } },
  { name: "a rate limit named by Codex", error: { message: "Reconnecting... 1/5", codexErrorInfo: "rateLimitExceeded", additionalDetails: null, misalignment: null } },
  { name: "a 429 named only in the text", error: { message: "stream disconnected - retrying sampling request (1/5)", codexErrorInfo: null, additionalDetails: "exceeded retry limit, last status: 429 Too Many Requests", misalignment: null } },
];

for (const { name, error } of RATE_LIMITS) {
  test(`user reverses an image while the Codex account is rate limited (${name}): it fails at once and says why`, async t => {
    // Given Codex answers the turn with a 429 and will only retry after a long backoff,
    // When a reverse runs, Then it stops now with a rate-limit error instead of waiting silently until the 10-minute timeout.
    const options = await fakeCodex(t, error, "hang");
    const stages = [];
    await assert.rejects(within(runAgent({ ...options, onProgress: update => update.stage && stages.push(update.stage) }), 5000),
      failure => /429/.test(failure.message) && /限流/.test(failure.message) && /稍后重试/.test(failure.message));
    assert.ok(!stages.some(stage => /重试/.test(stage)), "a rate limit is not shown as a retry in progress");
  });
}

test("user generates with Codex while the account is rate limited: the generation fails at once and says why", async t => {
  // Given Codex built-in generation answers with a 429 and a long backoff, When an image is generated, Then it fails now.
  const options = await fakeCodex(t, RATE_LIMITS[0].error, "hang");
  await assert.rejects(within(runGeneration({ ...options, prompt: "确认的提示词", negativePrompt: "" }), 5000),
    failure => /429/.test(failure.message) && /限流/.test(failure.message));
});

test("user reverses an image while Codex reconnects after a brief disconnect: the stage says so and the reverse completes", async t => {
  // Given Codex reports a dropped stream it will retry right away (no 429), When a reverse runs,
  // Then the stage shows the reconnect, and the reverse still completes.
  const options = await fakeCodex(t, { message: "Reconnecting... 2/5", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }, additionalDetails: "stream closed before response.completed", misalignment: null }, "complete");
  const stages = [];
  const result = await within(runAgent({ ...options, onProgress: update => update.stage && stages.push(update.stage) }), 5000);
  assert.equal(result.promptEn, "cat");
  assert.ok(stages.some(stage => stage === "Codex 连接中断，正在重连（2/5）…"), `stages: ${stages.join(" / ")}`);
});

test("user reverses images while Codex goes silent after the input, as it does while waiting out a 429: the stage says so, other Codex sessions wait, and both complete once Codex answers", async t => {
  // Given Codex answers each turn only after a silence longer than the gate's silence limit.
  const options = await fakeCodex(t, null, 600);
  const gate = createAgentGate({ label: "Codex", spacingMs: 0, silenceMs: 150 });
  const first = [], second = [];
  // When one reverse runs, Then after the silence its stage says Codex may be rate limited.
  const running = within(runAgent({ ...options, gate, onProgress: update => update.stage && first.push(update.stage) }), 5000);
  await within((async () => { while (!first.includes(STALLED)) await new Promise(resolve => setTimeout(resolve, 10)); })(), 3000);
  // When a batch reverse asks for Codex meanwhile, Then it waits and says why, instead of landing in the same rate-limit window.
  const waiting = within(runAgent({ ...options, gate, priority: "batch", onProgress: update => update.stage && second.push(update.stage) }), 5000);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(second, ["排队中：Codex 可能被限流，等它恢复后再开始…"]);
  // When Codex answers, Then the first reverse resumes its stage and completes, and the waiting one starts and completes too.
  assert.equal((await running).promptEn, "cat");
  assert.ok(first.lastIndexOf("Codex 正在观察图片…") > first.indexOf(STALLED), `stages: ${first.join(" / ")}`);
  assert.equal((await waiting).promptEn, "cat");
  assert.equal(second[1], "正在连接本机 Codex…");
});

const ROUTING_TIMEOUT = "workspace routing discovery timed out";

/**
 * A Codex CLI whose first `routingFailures` processes fail `account/read` the way Codex does when ChatGPT does not answer
 * its workspace-route lookup in time. With `failAfterInput` the turn itself fails with that text after the input was sent.
 * Every start and every request is logged so a test can count Codex processes and model turns.
 */
async function routingCodex(t, { routingFailures = 0, failAfterInput = false, startupError = ROUTING_TIMEOUT } = {}) {
  const options = await fakeCodex(t, null, "complete");
  const dir = options.cwd, log = join(dir, "calls.log"), plan = join(dir, "plan.json");
  await writeFile(plan, JSON.stringify({ routingFailures: 0 }));
  await writeFile(process.env.CODEX_BIN, `#!/usr/bin/env node
const fs = require('node:fs');
const send = message => process.stdout.write(JSON.stringify(message) + '\\n');
const plan = JSON.parse(fs.readFileSync(${JSON.stringify(plan)}, 'utf8'));
const failing = plan.routingFailures > 0;
if (failing) fs.writeFileSync(${JSON.stringify(plan)}, JSON.stringify({ ...plan, routingFailures: plan.routingFailures - 1 }));
fs.appendFileSync(${JSON.stringify(log)}, 'start\\n');
let start;
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const message = JSON.parse(line);
  if (message.id === undefined || !message.method) return;
  fs.appendFileSync(${JSON.stringify(log)}, message.method + '\\n');
  if (message.method === 'account/read' && failing) return send({id:message.id,error:{code:-32603,message:plan.startupError}});
  let result = {};
  if (message.method === 'account/read') result={account:{type:'chatgpt',email:'retry@example.com',planType:'test'},requiresOpenaiAuth:true};
  if (message.method === 'config/read') result={config:{model_provider:'openai',model:'vision'}};
  if (message.method === 'model/list') result={data:[{model:'vision',defaultReasoningEffort:'low',isDefault:true}],nextCursor:null};
  if (message.method === 'modelProvider/capabilities/read') result={imageGeneration:true};
  if (message.method === 'thread/start') { start=message.params; result={thread:{id:'test'},model:start.model,modelProvider:start.modelProvider}; }
  send({id:message.id,result});
  if (message.method !== 'turn/start') return;
  if (plan.failAfterInput) return send({method:'turn/completed',params:{threadId:'test',turn:{status:'failed',error:{message:${JSON.stringify(ROUTING_TIMEOUT)}}}}});
  send({method:'item/completed',params:{threadId:'test',item:{type:'agentMessage',text:${JSON.stringify(JSON.stringify(RESULT))}}}});
  send({method:'turn/completed',params:{threadId:'test',turn:{status:'completed'}}});
});
setInterval(() => {}, 60000);
`, { mode: 0o700 });
  // The account key covers the CLI file, so the verified model is read again from this CLI before the plan applies.
  const catalog = await readModelCatalog(dir);
  options.modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  await writeFile(plan, JSON.stringify({ routingFailures, failAfterInput, startupError }));
  await rm(log, { force: true });
  const calls = async () => (await readFile(log, "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
  return { options, calls, count: async name => (await calls()).filter(call => call === name).length };
}

test("user reverses an image while Codex once times out finding the account's workspace route: it starts Codex again once, says so, and completes", async t => {
  // Given Codex's first start fails its account check because ChatGPT did not answer the workspace-route lookup in time,
  // When a reverse runs, Then Reframe starts Codex once more (no input had reached the model), shows the retry, and completes.
  const { options, count } = await routingCodex(t, { routingFailures: 1 });
  const stages = [];
  const result = await within(runAgent({ ...options, onProgress: update => update.stage && stages.push(update.stage) }), 5000);
  assert.equal(result.promptEn, "cat");
  assert.equal(await count("start"), 2);
  assert.equal(await count("turn/start"), 1, "the model received the input once");
  assert.ok(stages.includes("Codex 连接 ChatGPT 超时，正在重试一次…"), `stages: ${stages.join(" / ")}`);
});

test("user generates with Codex while the workspace-route lookup times out twice: it fails after one retry and says why", async t => {
  // Given both Codex starts time out on the route lookup, When an image is generated,
  // Then Reframe stops after the second start with the Codex error, and no input reached the model.
  const { options, count } = await routingCodex(t, { routingFailures: 2 });
  await assert.rejects(within(runGeneration({ ...options, prompt: "确认的提示词", negativePrompt: "" }), 5000),
    failure => failure.message === `Codex 内置生图：${ROUTING_TIMEOUT}`);
  assert.equal(await count("start"), 2);
  assert.equal(await count("turn/start"), 0);
});

test("user generates with Codex and the route lookup times out after the prompt was sent: Reframe does not start it again", async t => {
  // Given the input already reached the model, When the turn fails with the route-lookup timeout,
  // Then the generation fails once: a second start could spend quota again or draw a duplicate image.
  const { options, count } = await routingCodex(t, { failAfterInput: true });
  await assert.rejects(within(runGeneration({ ...options, prompt: "确认的提示词", negativePrompt: "" }), 5000),
    failure => failure.message.includes(ROUTING_TIMEOUT));
  assert.equal(await count("start"), 1);
  assert.equal(await count("turn/start"), 1);
});

test("user reverses an image and Codex's account check fails for another reason: Reframe does not start it again", async t => {
  // Given the first start fails its account check with an error other than the route-lookup timeout,
  // When a reverse runs, Then it fails once with that error.
  const { options, count } = await routingCodex(t, { routingFailures: 1, startupError: "account unavailable" });
  await assert.rejects(within(runAgent(options), 5000), failure => /account unavailable/.test(failure.message));
  assert.equal(await count("start"), 1);
});

test("user queues a Codex generation while the workspace-route lookup times out once: its settings are still read", async t => {
  // Given the first start of the queue-time settings check times out on the route lookup,
  // When a generation is accepted, Then Reframe reads the settings with one more start and freezes the same model.
  const { options, count } = await routingCodex(t, { routingFailures: 1 });
  const settings = await within(readGenerationSettings({}), 5000);
  assert.equal(settings.model, "vision");
  assert.equal(settings.accountKey, options.modelSettings.accountKey);
  assert.equal(await count("start"), 2);
});
