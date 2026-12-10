import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { runImageApi } from "../bridge/image-api.ts";

// Synthetic channel and images only: no request leaves this process.
const BASE = "https://api.apikey.fan/v1";
const KEY = "sk-test-key";
const seedream = { provider: "openai", baseUrl: BASE, apiKey: KEY, model: "seedream-5-5" };
const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#808080" } }).png().toBuffer();
const IMAGE_URL = "https://cdn.example/out.png";

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const image = () => new Response(png, { headers: { "content-type": "image/png" } });

/** A fake gateway answering each request from `routes` in order, recording what it was asked. */
function gateway(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", headers: init.headers || {}, body: init.body });
    const route = routes.shift();
    if (!route) throw new Error(`unexpected request ${url}`);
    return route(String(url), init);
  };
  return { calls, fetchImpl };
}
const noWait = async () => {};
const generate = (settings, fetchImpl, extra = {}) => runImageApi({ settings, mode: "recreate", prompt: "一只猫", fetchImpl, wait: noWait, ...extra });

test("user: Given a Seedream model on an OpenAI-compatible channel, When they generate, Then the image comes from a submitted task polled to completion, submitted once", async () => {
  const { calls, fetchImpl } = gateway([
    () => json({ task_id: "imgtask_1" }, 202),
    () => json({ status: "processing" }),
    () => json({ status: "completed", result: { data: [{ url: IMAGE_URL }] } }),
    () => image(),
  ]);
  const stages = [];
  const result = await generate(seedream, fetchImpl, { onProgress: ({ stage }) => stages.push(stage) });
  assert.deepEqual(result.outputSize, { width: 8, height: 8 });
  assert.deepEqual(calls.map(({ method, url }) => `${method} ${url}`), [
    `POST ${BASE}/images/generations/async`, `GET ${BASE}/images/tasks/imgtask_1`, `GET ${BASE}/images/tasks/imgtask_1`, `GET ${IMAGE_URL}`,
  ]);
  assert.equal(JSON.parse(calls[0].body).model, "seedream-5-5");
  assert.equal(calls[1].headers.Authorization, `Bearer ${KEY}`, "the task is read with the key that submitted it");
  assert.ok(stages.some(stage => stage.includes("imgtask_1")), "the user sees the gateway task id while waiting");
});

test("user: Given a Seedream model and attached images, When they generate, Then the images go to the edits task as image[] parts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "image-api-"));
  try {
    const reference = join(dir, "ref.png");
    await writeFile(reference, png);
    const { calls, fetchImpl } = gateway([
      () => json({ task_id: "imgtask_2" }, 202),
      () => json({ status: "completed", result: { data: [{ b64_json: png.toString("base64") }] } }),
    ]);
    await generate(seedream, fetchImpl, { imagePath: reference });
    assert.equal(calls[0].url, `${BASE}/images/edits/async`);
    assert.ok(calls[0].body instanceof FormData);
    assert.equal(calls[0].body.getAll("image[]").length, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("user: Given the gateway fails the task, When they look at the error, Then it gives the gateway's reason and task id, and nothing is resubmitted", async () => {
  const { calls, fetchImpl } = gateway([
    () => json({ task_id: "imgtask_3" }, 202),
    () => json({ status: "failed", error: { message: `content rejected for ${KEY}` } }),
  ]);
  await assert.rejects(generate(seedream, fetchImpl), error => {
    assert.match(error.message, /生图 API 任务失败/);
    assert.match(error.message, /content rejected/);
    assert.match(error.message, /imgtask_3/);
    assert.doesNotMatch(error.message, new RegExp(KEY), "the key never reaches the user's error");
    return true;
  });
  assert.equal(calls.filter(({ method }) => method === "POST").length, 1);
});

test("user: Given the gateway cannot tell whether the task produced an image, When it ends, Then they are told to check the console rather than submit again", async () => {
  const { fetchImpl } = gateway([
    () => json({ task_id: "imgtask_4" }, 202),
    () => json({ status: "indeterminate" }),
  ]);
  await assert.rejects(generate(seedream, fetchImpl), /结果未知[\s\S]*控制台[\s\S]*勿重复提交[\s\S]*imgtask_4/);
});

test("user: Given a brief network drop while waiting on a task, When the next status read works, Then the image still arrives from the one task", async () => {
  const { calls, fetchImpl } = gateway([
    () => json({ task_id: "imgtask_5" }, 202),
    () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) }); },
    () => json({ status: "completed", result: { data: [{ url: IMAGE_URL }] } }),
    () => image(),
  ]);
  await generate(seedream, fetchImpl);
  assert.equal(calls.filter(({ method }) => method === "POST").length, 1);
});

test("user: Given status reads keep failing, When they give up, Then the error names the stage, the cause and the task id to look up", async () => {
  const drop = () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) }); };
  const { calls, fetchImpl } = gateway([() => json({ task_id: "imgtask_6" }, 202), drop, drop, drop]);
  await assert.rejects(generate(seedream, fetchImpl), error => {
    assert.match(error.message, /查询生图任务/);
    assert.match(error.message, /ECONNRESET/);
    assert.match(error.message, /imgtask_6/);
    assert.match(error.message, /控制台[\s\S]*勿重复提交/);
    assert.doesNotMatch(error.message, /重试/);
    return true;
  });
  assert.equal(calls.length, 4, "three failed status reads, then an explicit failure");
});

test("user: Given a task still generating at the deadline, When the wait ends, Then they learn it may still finish on the gateway, with its task id", async () => {
  const { fetchImpl } = gateway([() => json({ task_id: "imgtask_7" }, 202), ...Array.from({ length: 50 }, () => () => json({ status: "processing" }))]);
  const slowWait = ms => new Promise(resolve => setTimeout(resolve, Math.min(ms, 5)));
  await assert.rejects(generate(seedream, fetchImpl, { wait: slowWait, timeoutMs: 30 }), /超时[\s\S]*imgtask_7/);
});

test("user: Given a non-Seedream OpenAI-compatible model, When they generate, Then it still uses the direct images endpoint", async () => {
  const { calls, fetchImpl } = gateway([() => json({ data: [{ b64_json: png.toString("base64") }] })]);
  await generate({ ...seedream, model: "gpt-image-2" }, fetchImpl);
  assert.deepEqual(calls.map(({ url }) => url), [`${BASE}/images/generations`]);
});

test("user: Given the connection drops while waiting for a direct reply, When generation fails, Then the error names the stage and the network cause", async () => {
  const fetchImpl = async () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) }); };
  await assert.rejects(generate({ ...seedream, model: "gpt-image-2" }, fetchImpl), /生图 API 连接失败（等待响应：UND_ERR_SOCKET）/);
});

test("user: Given the result image download breaks, When generation fails, Then the error says the download stage failed", async () => {
  const { fetchImpl } = gateway([
    () => json({ data: [{ url: IMAGE_URL }] }),
    () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("redirect"), { code: "UND_ERR_REQ_RETRY" }) }); },
  ]);
  await assert.rejects(generate({ ...seedream, model: "gpt-image-2" }, fetchImpl), /生图 API 连接失败（下载生成图片：UND_ERR_REQ_RETRY）/);
});

test("user: Given the reply body is cut off while it is read, When generation fails, Then it is a connection failure at the read stage, not invalid JSON", async () => {
  const cut = () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"data":[')); controller.error(Object.assign(new Error("terminated"), { code: "UND_ERR_SOCKET" })); },
  }), { headers: { "content-type": "application/json" } });
  const { fetchImpl } = gateway([cut]);
  await assert.rejects(generate({ ...seedream, model: "gpt-image-2" }, fetchImpl), (error) => {
    assert.match(error.message, /生图 API 连接失败（读取响应：UND_ERR_SOCKET）/);
    assert.doesNotMatch(error.message, /有效 JSON/);
    return true;
  });
});

test("user: Given a Seedream model on another OpenAI-compatible gateway, When they generate, Then it keeps the standard synchronous images endpoint", async () => {
  const { fetchImpl, calls } = gateway([() => json({ data: [{ b64_json: png.toString("base64") }] })]);
  await generate({ ...seedream, baseUrl: "https://relay.example/v1" }, fetchImpl);
  assert.deepEqual(calls.map(call => call.url), ["https://relay.example/v1/images/generations"]);
});

test("user: Given a Seedream task is submitted, When the gateway returns its ID, Then the ID is handed over to be kept before any status read", async () => {
  const order = [];
  const { fetchImpl } = gateway([
    () => json({ task_id: "imgtask_9" }, 202),
    () => { order.push("poll"); return json({ status: "completed", result: { data: [{ b64_json: png.toString("base64") }] } }); },
  ]);
  await generate(seedream, fetchImpl, { onTask: async id => { order.push(`task:${id}`); } });
  assert.deepEqual(order, ["task:imgtask_9", "poll"]);
});

test("user: Given a finished Seedream task whose image download breaks, When generation fails, Then they are sent to the console for that task instead of retrying", async () => {
  const { calls, fetchImpl } = gateway([
    () => json({ task_id: "imgtask_dl" }, 202),
    () => json({ status: "completed", result: { data: [{ url: IMAGE_URL }] } }),
    () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) }); },
  ]);
  await assert.rejects(generate(seedream, fetchImpl), error => {
    assert.match(error.message, /下载生成图片：ECONNRESET/);
    assert.match(error.message, /控制台[\s\S]*勿重复提交[\s\S]*imgtask_dl/);
    assert.doesNotMatch(error.message, /重试/);
    return true;
  });
  assert.equal(calls.filter(call => call.method === "POST").length, 1);
});

const dropped = code => () => { throw new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) }); };

test("user: Given the gateway may have accepted a Seedream submission, When its reply is lost, Then they are sent to the console instead of retrying", async () => {
  const { calls, fetchImpl } = gateway([dropped("ECONNRESET")]);
  await assert.rejects(generate(seedream, fetchImpl), error => {
    assert.match(error.message, /提交生图任务：ECONNRESET/);
    assert.match(error.message, /控制台[\s\S]*勿重复提交/);
    assert.doesNotMatch(error.message, /重试/);
    return true;
  });
  assert.equal(calls.length, 1);
});

test("user: Given a Seedream submission still unanswered at the deadline, When the wait ends, Then they are sent to the console instead of retrying", async () => {
  const hang = (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  await assert.rejects(generate(seedream, hang, { timeoutMs: 20 }), error => {
    assert.match(error.message, /超时[\s\S]*控制台[\s\S]*勿重复提交/);
    assert.doesNotMatch(error.message, /重试/);
    return true;
  });
});

test("user: Given the gateway could not be reached at all, When the submission fails, Then they may simply retry", async () => {
  const { fetchImpl } = gateway([dropped("ECONNREFUSED")]);
  await assert.rejects(generate(seedream, fetchImpl), /生图 API 连接失败（提交生图任务：ECONNREFUSED），请检查地址和网络后重试/);
});
