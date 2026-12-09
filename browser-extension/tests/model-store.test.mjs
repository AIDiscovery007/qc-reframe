import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModelStore } from "../bridge/models.ts";

const catalog = { accountKey: "account", accountLabel: "ChatGPT", models: [{ model: "synthetic-model", label: "Synthetic", supportedReasoningEfforts: [] }] };

test("user: Given the models page When the list was read from the CLI Then it shows when, and only a refresh reads it again", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "reframe-models-"));
  try {
    let reads = 0;
    const store = await createModelStore({ dataDir, readCatalog: async () => { reads++; return catalog; }, verify: async () => {} });
    const before = Date.now();
    const first = await store.list();
    assert.ok(Date.parse(first.readAt) >= before, "a read list carries its read time");
    const again = await store.list();
    assert.equal(again.readAt, first.readAt);
    assert.equal(reads, 1);
    await new Promise(resolve => setTimeout(resolve, 5));
    const refreshed = await store.refresh();
    assert.ok(Date.parse(refreshed.readAt) > Date.parse(first.readAt), "a refresh reads again and moves the time");
    assert.equal(reads, 2);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("user: Given the CLI fails to list models When the page reads them Then no read time is invented", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "reframe-models-"));
  try {
    const store = await createModelStore({ dataDir, readCatalog: async () => { throw new Error("CLI 无响应"); }, verify: async () => {} });
    await assert.rejects(store.list(), /CLI 无响应/);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});
