import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { runAgent } from "../bridge/agent.mjs";
import { runCodex } from "../bridge/codex-agent.mjs";
import { runGeneration } from "../bridge/generation.mjs";
import { readModelCatalog } from "../bridge/models.mjs";

const RESULT = { title: "test", observations: [], promptZh: "猫", promptEn: "cat", negativePrompt: "", uncertainties: [] };

/**
 * A Codex CLI that answers the setup requests, then after turn/start sends `retry` as an `error` notification
 * with willRetry. With `then: "hang"` it never finishes (as Codex does while it waits out a long backoff);
 * with `then: "complete"` it finishes the turn as a reverse would.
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
  send({method:'error',params:{threadId:'test',turnId:'turn',willRetry:true,error:${JSON.stringify(retry)}}});
  if (${JSON.stringify(then)} === 'hang') return;
  send({method:'item/completed',params:{threadId:'test',item:{type:'agentMessage',text:${JSON.stringify(JSON.stringify(RESULT))}}}});
  send({method:'turn/completed',params:{threadId:'test',turn:{status:'completed'}}});
});
setInterval(() => {}, 60000);
`, { mode: 0o700 });
  process.env.CODEX_BIN = executable;
  const catalog = await readModelCatalog(dir);
  const modelSettings = { ...catalog.models[0], accountKey: catalog.accountKey, provider: catalog.provider };
  return { run: runCodex, imagePath, skillPath, cwd: dir, modelSettings, mode: "recreate" };
}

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
