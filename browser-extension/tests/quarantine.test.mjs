import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearInstallationQuarantine, clearQuarantine } from "../bridge/quarantine.ts";

const exec = promisify(execFile);
const CHROME_TAG = "0081;6b1a2219;Chrome;";
const tag = async path => (await exec("/usr/bin/xattr", ["-p", "com.apple.quarantine", path]).catch(() => ({ stdout: "" }))).stdout.trim();

async function installation(t) {
  const root = await mkdtemp(join(tmpdir(), "qc-reframe quarantine "));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ["node_modules/@img/sharp-darwin-arm64/lib", "node_modules/.bin", "bridge", ".local/images"]) await mkdir(join(root, dir), { recursive: true });
  await writeFile(join(root, "node_modules/@img/sharp-darwin-arm64/lib/sharp.node"), "native");
  await writeFile(join(root, "bridge/server.ts"), "");
  await writeFile(join(root, ".local/images/photo.png"), "");
  await symlink("/nonexistent/semver", join(root, "node_modules/.bin/semver"));
  return root;
}

test("user upgrading in the extension on macOS gets the new package's native modules loadable while the data folder keeps its tags", async t => {
  // Given a release installation that a Chrome-started installer wrote, with its data folder inside it.
  const root = await installation(t);
  const calls = [];
  // When setup releases the installation's program files from quarantine.
  await clearInstallationQuarantine({ root, dataDir: join(root, ".local"), platform: "darwin", run: async (file, args) => { calls.push([file, ...args]); } });
  // Then every program entry is cleared without following links, and the data folder is left alone.
  assert.deepEqual(calls, [["/usr/bin/xattr", "-s", "-d", "-r", "com.apple.quarantine", join(root, "bridge"), join(root, "node_modules")]]);
});

test("user installing on Linux runs no quarantine step", async t => {
  const root = await installation(t);
  const calls = [];
  const run = async (...call) => { calls.push(call); };
  await clearInstallationQuarantine({ root, dataDir: join(root, ".local"), platform: "linux", run });
  await clearQuarantine([root], { platform: "linux", run });
  assert.deepEqual(calls, []);
});

test("user's install fails explicitly when macOS refuses to clear quarantine, naming what is left blocked", async t => {
  // Given xattr cannot change the installed files.
  const root = await installation(t);
  const run = async () => { throw Object.assign(new Error("Command failed"), { stderr: "xattr: [Errno 1] Operation not permitted: node_modules\n" }); };
  // When the files are released, Then it stops with the reason instead of leaving a program macOS will block.
  await assert.rejects(clearInstallationQuarantine({ root, dataDir: join(root, ".local"), platform: "darwin", run }),
    error => /无法解除 macOS 隔离标记/.test(error.message) && /Operation not permitted/.test(error.message) && error.message.includes(join(root, "node_modules")));
});

test("user's quarantined installation is really cleared by macOS xattr, dangling links included, and the data folder keeps its tag", { skip: process.platform !== "darwin" && "needs macOS xattr" }, async t => {
  // Given files tagged the way a Chrome-started process tags what it writes.
  const root = await installation(t);
  const native = join(root, "node_modules/@img/sharp-darwin-arm64/lib/sharp.node"), photo = join(root, ".local/images/photo.png");
  for (const path of [native, photo]) await exec("/usr/bin/xattr", ["-w", "com.apple.quarantine", CHROME_TAG, path]);
  // When the installation is released with the real xattr.
  await clearInstallationQuarantine({ root, dataDir: join(root, ".local"), platform: "darwin" });
  // Then the program files carry no tag and the user's data is untouched.
  assert.equal(await tag(native), "");
  assert.equal(await tag(photo), CHROME_TAG);
});

test("user installing from a terminal, where nothing is tagged, gets through the quarantine step unchanged", { skip: process.platform !== "darwin" && "needs macOS xattr" }, async t => {
  // Given an installation no Chrome-started process wrote, When it is released with the real xattr, Then it succeeds.
  const root = await installation(t);
  await clearInstallationQuarantine({ root, dataDir: join(root, ".local"), platform: "darwin" });
  await clearQuarantine([join(root, "bridge")], { platform: "darwin" });
});
