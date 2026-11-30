import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { channels } from "../lib/channel.mjs";
import { createServiceControl } from "../scripts/service-control.mjs";

const refused = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
const dropped = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
const service = (extra = {}) => ({ service: "qc-alchemy", channel: "release", version: "1.2.3", ready: true, managed: true, ...extra });

// A data folder with a token, and a control whose requests go to `answer(url, init)` instead of the network.
async function installation(t, answer, { channel = channels.release, port = channel.port } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "reframe-service-control-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await mkdir(join(dataDir, "config"), { recursive: true });
  await writeFile(join(dataDir, "config", "token"), "secret\n");
  const requests = [];
  const fetch = async (url, init) => { requests.push({ url, init }); return answer(url, init); };
  const control = createServiceControl({ dataDir, port, channel, version: "1.2.3", fetch, sleep: async () => {} });
  return { dataDir, control, requests };
}

test("user's start finds no service when the port refuses connections", async t => {
  // Given nothing listens on the installation's port
  const { control, requests } = await installation(t, () => { throw refused(); });
  // When start asks whether a service runs
  const health = await control.probe();
  // Then it is absent, and the question was passive and carried this folder's token
  assert.equal(health, null);
  assert.equal(control.runningService(health), "absent");
  assert.equal(requests[0].init.headers.Authorization, "Bearer secret");
  assert.equal(requests[0].init.headers["X-Reframe-Probe"], "passive");
});

test("user's start reuses this installation's service of the same version and replaces one of another version", async t => {
  // Given this installation's managed service answers
  const { control } = await installation(t, () => reply(200, service()));
  // Then the same version is reused, and any other managed version is replaced, newer included (a rolled-back install)
  assert.equal(control.runningService(await control.probe()), "current");
  assert.equal(control.runningService(service({ version: "1.2.2" })), "replace");
  assert.equal(control.runningService(service({ version: "1.3.0" })), "replace");
  // But one started from a terminal, or one whose skill is not ready, is left alone with what to do
  assert.throws(() => control.runningService(service({ version: "1.2.2", managed: false })), /此服务由原终端启动，请在原终端按 Ctrl\+C 停止后再运行 npm start/);
  assert.throws(() => control.runningService(service({ ready: false })), /Alchemy skill 未就绪/);
});

test("user is told when the port belongs to something else and nothing is changed", async t => {
  // Given the port answers without accepting this folder's token
  const other = await installation(t, () => reply(401, { error: "Unauthorized" }));
  await assert.rejects(other.control.probe(), /端口 43187 已被其他服务或另一份 QC-Reframe 安装占用，未改动现有服务/);
  // Given an unrelated service answers
  const foreign = await installation(t, () => reply(200, { service: "other" }));
  await assert.rejects(foreign.control.probe(), /端口 43187 已占用；可能是旧版服务/);
  // Given this folder's service of the other channel answers on this port
  const dev = await installation(t, () => reply(200, service({ channel: "dev" })));
  await assert.rejects(dev.control.probe(), /正运行同一数据目录的QC-Reframe Dev服务，未改动它。请先运行 npm run dev:stop/);
  // Given the port neither answers nor refuses
  const silent = await installation(t, () => { throw new TypeError("fetch failed"); });
  await assert.rejects(silent.control.probe(), /无法确认 http:\/\/127\.0\.0\.1:43187 的状态，未启动或停止任何现有服务/);
});

test("user is told which service already serves this data folder on another port", async t => {
  // Given the folder records a dev service on a custom port, and it still answers
  const { dataDir, control, requests } = await installation(t, () => reply(200, service({ channel: "dev" })));
  await mkdir(join(dataDir, "runtime"), { recursive: true });
  await writeFile(join(dataDir, "runtime", "service.json"), JSON.stringify({ port: 45000, channel: "dev", pid: 1 }));
  // When start checks the folder is free
  await assert.rejects(control.assertDataDirFree(), new RegExp(`数据目录 .* 正由QC-Reframe Dev服务（端口 45000）使用.*请先运行 npm run dev:stop（带 ALCHEMY_PORT=45000）`));
  assert.equal(requests[0].url, "http://127.0.0.1:45000/health");
});

test("user's start ignores a stale record of a service that no longer answers", async t => {
  // Given the folder records a service on another port, but nothing answers there
  const { dataDir, control } = await installation(t, () => { throw refused(); });
  await mkdir(join(dataDir, "runtime"), { recursive: true });
  await writeFile(join(dataDir, "runtime", "service.json"), JSON.stringify({ port: 45000, channel: "release", pid: 1 }));
  // Then the folder counts as free
  await control.assertDataDirFree();
});

test("user's stop waits until the service has let go of its port", async t => {
  // Given the service accepts the stop, drops one connection while exiting, then refuses
  const answers = [reply(200, { stopped: true }), reply(200, service()), dropped(), refused()];
  const { control, requests } = await installation(t, () => { const next = answers.shift(); if (next instanceof Error) throw next; return next; });
  // When the user stops it
  await control.stop();
  // Then stop was asked with the token, and it returned only once the port refused
  assert.equal(requests[0].url, "http://127.0.0.1:43187/shutdown");
  assert.equal(requests[0].init.headers.Authorization, "Bearer secret");
  assert.equal(requests.length, 4);
  assert.equal(answers.length, 0);
});

test("user's stop is refused with the service's reason while it is busy", async t => {
  // Given a task is running
  const { control } = await installation(t, () => reply(409, { error: "任务或 Agent CLI 安装更新执行中，请等待完成后再停止服务。" }));
  // Then stop reports why and does not wait
  await assert.rejects(control.stop(), /任务或 Agent CLI 安装更新执行中/);
});
