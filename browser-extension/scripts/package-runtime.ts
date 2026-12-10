// Builds the release runtime package: the built extension, local service, skill and installer,
// without sources or dev tools. `setup` recognises it by runtime-package.json and skips the build.
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EXTENSION_PUBLIC_KEY } from "../lib/extension-identity.ts";
import { errorMessage } from "../bridge/errors.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const runtimeArchive = "qc-reframe-runtime.tar.gz";
// Everything `npm start`, setup and the launcher read at run time; the package test checks imports resolve.
export const runtimeEntries = ["package.json", "package-lock.json", "bridge", "scripts/manage.ts", "scripts/native-host.ts", "scripts/service-control.ts",
  "scripts/install.sh", ".agents/skills/alchemy", ".agents/skills/sprite", ".output/chrome-mv3", "docs/INSTALL_WITH_CODEX.md"];

const relativeImport = /(?:\bfrom\s*|\bimport\s*\(\s*)["'](\.{1,2}\/[^"']+\.ts)["']/g;

async function runtimeSources(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  return entries.filter(entry => entry.isFile() && entry.name.endsWith(".ts")).map(entry => join(entry.parentPath, entry.name));
}

/**
 * The extension's lib/ also holds browser-only modules; the package carries just the shared rules the runtime
 * imports, followed through their own imports. Returns paths relative to the package root.
 */
export async function sharedLibFiles(top: string): Promise<string[]> {
  const found = new Set<string>();
  const pending = await runtimeSources(top);
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    const inPackage = file.startsWith(top + "/");
    const source = await readFile(inPackage ? file : join(root, file), "utf8");
    const from = dirname(inPackage ? relative(top, file) : file);
    for (const [, specifier] of source.matchAll(relativeImport)) {
      const target = join(from, specifier!);
      if (target.startsWith("lib/") && !found.has(target)) { found.add(target); pending.push(target); }
    }
  }
  return [...found].sort();
}

export async function packageRuntime(outputDir = join(root, ".output")) {
  const packageJson = parseJson(await readFile(join(root, "package.json"), "utf8"));
  const manifest = parseJson(await readFile(join(root, ".output/chrome-mv3/manifest.json"), "utf8"));
  const version = isRecord(packageJson) ? packageJson.version : undefined;
  const manifestVersion = isRecord(manifest) ? manifest.version : undefined;
  if (manifestVersion !== version) throw new Error(`扩展构建版本 ${String(manifestVersion)} 与 package.json ${String(version)} 不同，请先运行 npm run build。`);
  if (!isRecord(manifest) || manifest.key !== EXTENSION_PUBLIC_KEY) throw new Error("扩展构建缺少固定 key，请先运行 npm run build。");
  const stage = await mkdtemp(join(tmpdir(), "qc-reframe-runtime-"));
  try {
    const top = join(stage, "qc-reframe");
    for (const entry of runtimeEntries) await cp(join(root, entry), join(top, entry), { recursive: true });
    await mkdir(join(top, "lib"));
    for (const file of await sharedLibFiles(top)) await cp(join(root, file), join(top, file));
    await writeFile(join(top, "runtime-package.json"), JSON.stringify({ version }, null, 2) + "\n");
    await mkdir(outputDir, { recursive: true });
    const archive = join(resolve(outputDir), runtimeArchive);
    // COPYFILE_DISABLE keeps macOS metadata files out of the archive.
    const tar = spawnSync("tar", ["-czf", archive, "-C", stage, "qc-reframe"], { env: { ...process.env, COPYFILE_DISABLE: "1" }, stdio: "inherit" });
    if (tar.status !== 0) throw new Error("运行包打包失败。");
    return archive;
  } finally { await rm(stage, { recursive: true, force: true }); }
}

if (resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  try { console.log(await packageRuntime(process.argv[2])); }
  catch (error) { console.error(`QC-Reframe：${errorMessage(error)}`); process.exitCode = 1; }
}
