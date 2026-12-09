import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
const exports = {};
runInNewContext(ts.transpileModule(await readFile(new URL("../lib/agent-cli.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports });
const { cliLabel, compatibilityMessage, installHint } = exports;
const installed = { installed: true, version: "0.100.0", latestVersion: "0.100.0", checkedAt: "2026-10-05", source: "npm" };
test("CLI labels distinguish offline, unknown, reference and completed checks", () => {
  assert.equal(cliLabel({ ...installed, checkError: "offline" }), "暂时无法检查更新");
  assert.equal(cliLabel({ ...installed, version: null }), "需要检查安装");
  assert.equal(cliLabel({ ...installed, installed: false }), "需要安装 CLI");
  assert.equal(cliLabel({ ...installed, checkedAt: null }), "已安装");
  assert.equal(cliLabel({ ...installed, comparisonReference: "npm-stable", updateAvailable: true }), "有新版可供参考");
  assert.equal(cliLabel(installed), "当前渠道无更新");
});
test("capability summaries do not promise model/image access or block unknown checks", () => {
  assert.match(compatibilityMessage({ features: { reverse: { status: "unknown" } } }), /仍可尝试/);
  assert.match(compatibilityMessage({ features: { reverse: { status: "supported" } } }), /账户权限/);
  assert.match(compatibilityMessage({ features: { sessions: { status: "unsupported" }, reverse: { status: "supported" } } }), /会话创作.*其他功能可继续使用/);
});

test("user: Given a missing CLI When the install card says where it goes Then it names the installer that actually runs", () => {
  assert.equal(installHint("pi"), "装在 Reframe 自己的目录，不改动系统环境");
  assert.equal(installHint("codex"), "使用 OpenAI 官方安装脚本");
  assert.equal(installHint("claude"), "使用 Anthropic 官方安装脚本");
});
