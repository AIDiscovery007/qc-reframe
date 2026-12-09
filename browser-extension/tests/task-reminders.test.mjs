import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const code = ts.transpileModule(await readFile(new URL("../lib/task-reminders.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const exports = {};
runInNewContext(code, { exports });
const { reminderPreferences, parseReminderPreferences, reminderBadge, notifiesDesktop } = exports;
const plain = value => JSON.parse(JSON.stringify(value));
const notice = (id, status = "completed") => ({ id, jobId: id, projectId: "p", mode: "reverse", status, createdAt: "2026-01-01T00:00:00Z", hidden: false });
const base = { sound: true, volume: 30, desktop: true, badge: true };

test("user: Given reminder settings saved before the desktop and unread switches When they are read Then both stay on", () => {
  assert.deepEqual(plain(reminderPreferences({ sound: true, tone: "soft", volume: 60 })), { sound: true, volume: 60, desktop: true, badge: true });
  assert.deepEqual(plain(reminderPreferences(undefined)), { sound: false, volume: 30, desktop: true, badge: true });
});

test("user: Given a tone chosen before there was one completion sound When reminders are read or saved Then the tone is dropped and sound and volume stay", () => {
  assert.deepEqual(plain(reminderPreferences({ sound: true, tone: "koto", volume: 15, desktop: false, badge: true })), { sound: true, volume: 15, desktop: false, badge: true });
  // A page opened before the upgrade still sends its tone; the save keeps every other choice.
  assert.deepEqual(plain(parseReminderPreferences({ ...base, tone: "glisten", volume: 60 })), { ...base, volume: 60 });
});

test("user: Given the general page When desktop reminders or the unread mark are switched off Then the choice is kept", () => {
  assert.deepEqual(plain(parseReminderPreferences({ ...base, desktop: false, badge: false })), { ...base, desktop: false, badge: false });
});

test("user: Given a malformed reminder setting When it is saved Then it is refused, not guessed", () => {
  assert.throws(() => parseReminderPreferences({ ...base, desktop: "no" }), /无效提醒设置/);
  assert.throws(() => parseReminderPreferences({ ...base, badge: undefined }), /无效提醒设置/);
  assert.throws(() => parseReminderPreferences({ ...base, volume: 101 }), /无效提醒设置/);
  assert.throws(() => parseReminderPreferences({ ...base, sound: "on" }), /无效提醒设置/);
});

test("user: Given unread results When the unread mark is off Then the toolbar shows no count, but a new release still shows", () => {
  const unread = [notice("a"), notice("b", "failed")];
  assert.equal(reminderBadge(unread, "", base).text, "2");
  assert.equal(reminderBadge(unread, "", { ...base, badge: false }).text, "");
  assert.equal(reminderBadge(unread, "", { ...base, badge: false }).title, "打开 QC-Reframe");
  assert.equal(reminderBadge(unread, "0.12.0", { ...base, badge: false }).text, "NEW");
  assert.equal(reminderBadge([], "0.12.0", base).text, "NEW");
});

test("user: Given a finished task and no open Reframe page When desktop reminders are off or not permitted Then no desktop notification is shown", () => {
  assert.equal(notifiesDesktop(base, "granted"), true);
  assert.equal(notifiesDesktop({ ...base, desktop: false }, "granted"), false);
  assert.equal(notifiesDesktop(base, "denied"), false);
});
