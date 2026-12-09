import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
const exports = {};
runInNewContext(ts.transpileModule(await readFile(new URL("../lib/effort-label.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports });
const { effortLabel } = exports;

test("user: Given a model's reasoning efforts, When settings show them, Then the known levels read in Chinese", () => {
  assert.deepEqual(["minimal", "low", "medium", "high", "xhigh"].map(effortLabel), ["最低", "低", "中", "高", "极高"]);
});

test("user: Given a CLI reports an effort Reframe does not know, When settings show it, Then its own name is shown unchanged", () => {
  assert.equal(effortLabel("ultra"), "ultra");
  assert.equal(effortLabel(""), "");
  assert.equal(effortLabel("constructor"), "constructor");
});
