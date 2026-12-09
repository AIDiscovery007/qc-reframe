import test from "node:test";
import assert from "node:assert/strict";
import { accountSummary, agentSetupStep, loginPrompt } from "../lib/agent-login.ts";

const installed = { installed: true, version: "0.176.0", latestVersion: "0.176.0", source: "standalone", updateAvailable: false };
const signedIn = { methods: [], account: { signedIn: true, email: "user@example.com" } };

test("user: Given an Agent CLI's install and sign-in state, When the Models page opens, Then it asks for exactly the next missing step", () => {
  assert.equal(agentSetupStep(undefined, undefined), "checking");
  assert.equal(agentSetupStep({ ...installed, installed: false, version: null, source: "missing" }, undefined), "install");
  assert.equal(agentSetupStep({ ...installed, installed: false, version: null, source: "missing", operation: { status: "running", stage: "正在安装", startedAt: "" } }, signedIn), "install",
    "the install card stays while the install runs");
  assert.equal(agentSetupStep(installed, undefined), "checking");
  assert.equal(agentSetupStep(installed, { methods: [], account: { signedIn: false } }), "login");
  assert.equal(agentSetupStep(installed, { ...signedIn, login: { id: "1", method: "chatgpt", status: "waiting", startedAt: "" } }), "login", "a running sign-in keeps its card");
  assert.equal(agentSetupStep(installed, signedIn), "ready");
});

test("user: Given the account cannot be read or the service predates in-app login, Then models stay usable and nothing pretends the user is signed out", () => {
  assert.equal(agentSetupStep(installed, null), "ready", "no login route: the old terminal path still applies");
  assert.equal(agentSetupStep(installed, { methods: [], account: null, accountError: "读取账号失败" }), "ready");
});

test("user: Given a signed-in account, Then its row names the email, the account label or the signed-in providers", () => {
  assert.equal(accountSummary(signedIn), "user@example.com");
  assert.equal(accountSummary({ methods: [], account: { signedIn: true, label: "API Key" } }), "API Key");
  assert.equal(accountSummary({ methods: [], providers: [{ id: "anthropic", label: "Anthropic" }, { id: "openai-codex", label: "OpenAI Codex" }], account: { signedIn: true, providers: ["openai-codex", "anthropic"] } }), "OpenAI Codex、Anthropic");
  assert.equal(accountSummary({ methods: [], account: { signedIn: true } }), "已登录");
});

test("user: Given a waiting sign-in, Then the card shows only an https link or a well-formed code, never anything else the service returned", () => {
  assert.deepEqual(loginPrompt({ id: "1", method: "chatgpt", status: "waiting", startedAt: "", authUrl: "https://auth.example.com/x" }), { link: "https://auth.example.com/x", code: undefined, acceptsCode: false });
  assert.deepEqual(loginPrompt({ id: "1", method: "device", status: "waiting", startedAt: "", userCode: "K7QF-29XD", verificationUrl: "https://auth.example.com/device" }), { link: "https://auth.example.com/device", code: "K7QF-29XD", acceptsCode: false });
  assert.deepEqual(loginPrompt({ id: "1", method: "chatgpt", status: "waiting", startedAt: "", authUrl: "javascript:alert(1)", userCode: "<b>" }), { link: undefined, code: undefined, acceptsCode: false });
  assert.deepEqual(loginPrompt({ id: "1", method: "claudeai", status: "waiting", startedAt: "", authUrl: "https://claude.ai/oauth", acceptsCode: true }), { link: "https://claude.ai/oauth", code: undefined, acceptsCode: true });
});
