import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
const exports = {};
runInNewContext(ts.transpileModule(await readFile(new URL("../lib/catalog-age.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports, Date });
const { catalogReadHint } = exports;
const now = Date.parse("2026-12-09T10:00:00.000Z");
test("user: Given a model list read a while ago When the model row shows its age Then it says how many minutes, hours or days ago", () => {
  assert.equal(catalogReadHint("2026-12-09T09:59:30.000Z", now), "刚刚读取");
  assert.equal(catalogReadHint("2026-12-09T09:57:00.000Z", now), "3 分钟前读取");
  assert.equal(catalogReadHint("2026-12-09T08:00:00.000Z", now), "2 小时前读取");
  assert.equal(catalogReadHint("2026-12-06T10:00:00.000Z", now), "3 天前读取");
});
test("user: Given an older service that reports no read time When the model row shows its age Then it shows nothing rather than a made-up time", () => {
  assert.equal(catalogReadHint(undefined, now), undefined);
  assert.equal(catalogReadHint("not a date", now), undefined);
  assert.equal(catalogReadHint("2026-12-09T10:05:00.000Z", now), "刚刚读取");
});
