import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { endianness, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createBridge } from "../bridge/server.ts";
import { connectionOrigins } from "../bridge/connection.ts";
import { buildChannel, channels, serviceChannel } from "../lib/channel.ts";
import { startCommand } from "../lib/start-command.ts";
import wxtConfig from "../wxt.config.ts";
import { servicePort } from "./support/service-port.mjs";

const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const idFromKey = key => createHash("sha256").update(Buffer.from(key, "base64"))
  .digest("hex").slice(0, 32).replace(/[0-9a-f]/g, value => String.fromCharCode(97 + parseInt(value, 16)));
const origin = id => `chrome-extension://${id}`;


// One Native Messaging exchange with a registered launcher, as the browser performs it for the given extension.
async function launch(path, id) {
  const child = spawn(path, [`${origin(id)}/`], { cwd: tmpdir(), stdio: ["pipe", "pipe", "ignore"] });
  const output = [];
  child.stdout.on("data", data => output.push(data));
  child.stdin.on("error", () => {});
  const body = Buffer.from(JSON.stringify({ action: "ensure-start" }));
  const size = Buffer.alloc(4);
  size[endianness() === "LE" ? "writeUInt32LE" : "writeUInt32BE"](body.length);
  child.stdin.end(Buffer.concat([size, body]));
  await once(child, "close");
  return JSON.parse(Buffer.concat(output).subarray(4).toString());
}

// Stand-ins for the icon script and WXT in a copied checkout: each records how it ran; WXT writes the dev manifest
// for the checkout's current version, and fails like a broken source when `build-fails` exists.
const iconsStub = `import { appendFileSync } from "node:fs";\nappendFileSync("build-calls.log", "icons\\n");\n`;
const wxtStub = `import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
appendFileSync("build-calls.log", \`wxt \${process.argv.slice(2).join(" ")}\\n\`);
if (existsSync("build-fails")) { console.error("stub build: syntax error in source"); process.exit(1); }
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
mkdirSync(".output/chrome-mv3-dev", { recursive: true });
writeFileSync(".output/chrome-mv3-dev/manifest.json", JSON.stringify({ version }));
`;

// A copied installation with both builds' manifests, a fake Codex CLI and isolated launcher folders.
// With `stubBuild`, node_modules links every real package except WXT, which is the stand-in above.
async function checkout(t, { runtimePackage = false, stubBuild = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "reframe dev channel "));
  const installRoot = join(dir, "installation");
  for (const path of ["package.json", "scripts", "bridge", "lib", ".agents"])
    await cp(join(root, path), join(installRoot, path), { recursive: true });
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  for (const channel of Object.values(channels)) {
    await mkdir(join(installRoot, channel.outputDir), { recursive: true });
    await writeFile(join(installRoot, channel.outputDir, "manifest.json"), JSON.stringify({ version, key: channel.publicKey }));
  }
  if (runtimePackage) await writeFile(join(installRoot, "runtime-package.json"), JSON.stringify({ version }));
  if (!stubBuild) await symlink(join(root, "node_modules"), join(installRoot, "node_modules"), "dir");
  else {
    await mkdir(join(installRoot, "node_modules/wxt/bin"), { recursive: true });
    for (const name of await readdir(join(root, "node_modules")))
      if (name !== "wxt") await symlink(join(root, "node_modules", name), join(installRoot, "node_modules", name));
    await writeFile(join(installRoot, "node_modules/wxt/bin/wxt.mjs"), wxtStub);
    await writeFile(join(installRoot, "scripts/icons.ts"), iconsStub);
  }
  const codex = join(dir, "codex-test");
  await writeFile(codex, '#!/usr/bin/env node\nconsole.log("codex-cli test");\n', { mode: 0o700 });
  const env = { ...process.env, ALCHEMY_DATA_DIR: join(dir, "data"), ALCHEMY_APP_SUPPORT_DIR: join(dir, "app support"),
    CODEX_BIN: codex, CODEX_HOME: join(dir, "codex-home") };
  for (const key of ["ALCHEMY_SKILL_PATH", "ALCHEMY_EXTENSION_ID", "ALCHEMY_CHANNEL", "ALCHEMY_PORT"]) delete env[key];
  const ports = { release: await servicePort(), dev: await servicePort() };
  const manage = (channel, command, ...args) => exec(process.execPath,
    [join(installRoot, "scripts/manage.ts"), ...(channel === "dev" ? ["--dev"] : []), command, ...args],
    { env: { ...env, ALCHEMY_PORT: String(ports[channel]) }, timeout: 15000 });
  // The service answering on a channel's port with this data folder's token, or null when none does.
  const health = async channel => {
    try {
      const token = (await readFile(join(env.ALCHEMY_DATA_DIR, "config/token"), "utf8")).trim();
      return await (await fetch(`http://127.0.0.1:${ports[channel]}/health`, { headers: { Authorization: `Bearer ${token}` } })).json();
    } catch { return null; }
  };
  t.after(async () => {
    for (const channel of ["dev", "release"]) await manage(channel, "stop").catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, env, installRoot, ports, manage, health };
}

test("user runs the dev service from a source checkout and its health and start command say dev", { skip: process.platform === "win32" }, async t => {
  // Given a source checkout with a dev build.
  const f = await checkout(t);
  // When the dev service is started.
  await f.manage("dev", "start");
  // Then it reports the dev channel on its own port, and the offline hint restarts the dev service, not the release one.
  const health = await f.health("dev");
  assert.equal(health.channel, "dev");
  assert.equal(health.ready, true);
  assert.equal(await f.health("release"), null);
  assert.equal(startCommand({ installDir: "/Users/me/qc-reframe" }, "dev"), "cd '/Users/me/qc-reframe' && npm run dev:start");
  assert.equal(startCommand({ installDir: "/Users/me/qc-reframe" }), "cd '/Users/me/qc-reframe' && npm start");
  // And dev:status and dev:stop manage that same service.
  assert.match((await f.manage("dev", "status")).stdout, /"channel": "dev"/);
  await f.manage("dev", "stop");
  assert.equal(await f.health("dev"), null);
});
