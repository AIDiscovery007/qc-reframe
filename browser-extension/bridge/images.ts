import { createHash, randomUUID } from "node:crypto";
import { mkdir, lstat, readFile, writeFile, rename, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { recordFilePattern } from "./storage.ts";
import { bad, checkImage } from "./http.ts";
import { errorCode } from "./errors.ts";
import type { ImageBytes, LoadedImage, LoadedSubject, SavedSubject } from "./types.ts";
import type { Fields } from "../lib/creation-modes.ts";
import { isRecord, parseJson } from "../lib/unknown-value.ts";

/** An image slot of a stored record: the object, its asset field, and the legacy file prefix it may migrate from. */
type Slot = [owner: Fields, key: string, prefix?: string];
export type ImageStore = Awaited<ReturnType<typeof createImageStore>>;

const assetPattern = /^[a-f0-9]{64}\.(png|jpeg|webp)$/;
const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

const fields = (value: unknown): Fields => value as Fields;

// Records are untrusted JSON: each field is checked before it is followed.
function slots(record: Fields | null, file: string): Slot[] {
  const project = file.startsWith("project-");
  const id = file.slice(project ? 8 : 0, -5);
  if (!record || record.id !== id || typeof record.createdAt !== "string" ||
    (record.generations !== undefined && !Array.isArray(record.generations))) throw new Error("图片记录无效");
  const entries: Slot[] = [[record, "imageAsset", file.slice(0, -5)]];
  for (const input of Object.values(fields(record.inputs || {})) as Fields[]) {
    if (!input || typeof input !== "object") throw new Error("项目输入记录无效");
    entries.push([input, "subjectAsset"]);
    if (input.subjects !== undefined) {
      if (!Array.isArray(input.subjects) || input.subjects.some((subject: Fields) => !subject || typeof subject.subjectAsset !== "string")) throw new Error("项目主体记录无效");
      for (const subject of input.subjects) entries.push([subject, "subjectAsset"]);
    }
  }
  if (!project) {
    entries.push([record, "subjectAsset", `${id}-subject`]);
    const generations = (record.generations || []) as Fields[];
    const subjects = [fields(record.reenact)?.subjects, ...generations.map((generation) => generation?.subjects)];
    for (const list of subjects) {
      if (list === undefined) continue;
      if (!Array.isArray(list) || list.length < 2 || list.some((subject: Fields) => !subject || typeof subject.subjectAsset !== "string"))
        throw new Error("多图主体记录无效");
      for (const subject of list) entries.push([subject, "subjectAsset"]);
    }
    for (const generation of generations) {
      const generationId = generation?.id;
      if (typeof generationId !== "string" || !/^[\w-]+$/.test(generationId)) throw new Error("生图记录无效");
      // A 互动精灵 image drawn over a template keeps that template as long as the record lives.
      entries.push([generation, "imageAsset", `${generationId}-generated`],
        [generation, "subjectAsset", `${generationId}-subject`], [generation, "spriteTemplateAsset"]);
    }
  }
  return entries;
}

// Call migration/collection only before serving requests or while all image tasks are idle.
export async function createImageStore(dataDir: string, recordsDir = dataDir) {
  const directory = join(dataDir, "images");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error("图片目录无效");
  const pending = new Map<string, Promise<string>>();
  const checkedAsset = (asset: unknown): string => {
    if (typeof asset !== "string" || !assetPattern.test(asset)) throw new Error("图片引用无效");
    return asset;
  };
  const path = (asset: unknown): string => join(directory, checkedAsset(asset));
  const generationPath = ({ id, imageAsset, extension }: { id?: unknown; imageAsset?: unknown; extension?: unknown }): string => {
    if (imageAsset !== undefined) return path(imageAsset);
    if (typeof id !== "string" || !/^[\da-f-]{36}$/.test(id) || !["png", "jpeg", "webp"].includes(String(extension))) throw new Error("生成图片引用无效");
    return join(dataDir, `${id}-generated.${String(extension)}`);
  };
  async function read(asset: string): Promise<Buffer> {
    const file = path(asset);
    if (!(await lstat(file)).isFile()) throw new Error("图片文件无效");
    const bytes = await readFile(file);
    if (hash(bytes) !== asset.slice(0, 64)) throw new Error("图片校验失败");
    return bytes;
  }
  const assetFor = ({ bytes, extension }: ImageBytes): string => {
    const asset = `${hash(bytes)}.${extension}`;
    path(asset);
    return asset;
  };
  async function put(output: ImageBytes): Promise<string> {
    const { bytes } = output;
    const asset = assetFor(output);
    const file = path(asset);
    const running = pending.get(asset);
    if (running) return running;
    const operation = (async () => {
      try { await read(asset); return asset; }
      catch (error) { if (errorCode(error) !== "ENOENT") throw error; }
      const temporary = join(directory, `.${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
        await rename(temporary, file);
      } finally { await rm(temporary, { force: true }); }
      return asset;
    })();
    pending.set(asset, operation);
    try { return await operation; } finally { pending.delete(asset); }
  }
  async function legacy(prefix: string): Promise<(ImageBytes & { file: string }) | undefined> {
    if (!/^[\w-]+$/.test(prefix)) throw new Error("旧图片路径无效");
    for (const extension of ["png", "jpeg", "webp"] as const) {
      const file = join(dataDir, `${prefix}.${extension}`);
      try {
        if (!(await lstat(file)).isFile()) throw new Error("旧图片文件无效");
        return { bytes: await readFile(file), extension, file };
      } catch (error) { if (errorCode(error) !== "ENOENT") throw error; }
    }
    return undefined;
  }
  async function records() {
    const entries: { file: string; record: Fields; entries: Slot[] }[] = [];
    for (const file of await readdir(recordsDir)) {
      if (!recordFilePattern.test(file)) continue;
      if (!(await lstat(join(recordsDir, file))).isFile()) throw new Error("图片记录文件无效");
      const record = parseJson(await readFile(join(recordsDir, file), "utf8"));
      if (!isRecord(record)) throw new Error("图片记录无效");
      entries.push({ file, record, entries: slots(record, file) });
    }
    return entries;
  }
  /**
   * A record's reference (or subject) image, checked like an upload: `{ bytes, extension, path, asset? }`.
   * Records from before content addressing keep their file under their own id and have no asset. A missing image is a 404 the user can act on.
   */
  async function load(record: { id?: string; imageAsset?: string; subjectAsset?: string }, subject = false): Promise<LoadedImage> {
    const asset = record[subject ? "subjectAsset" : "imageAsset"];
    if (asset !== undefined) {
      try { return { ...checkImage(await read(asset), asset.split(".")[1]), path: path(asset), asset }; }
      catch (error) { if (errorCode(error) !== "ENOENT") throw error; }
    } else {
      const old = await legacy(`${record.id}${subject ? "-subject" : ""}`);
      if (old) return { ...checkImage(old.bytes, old.extension), path: old.file };
    }
    throw bad(subject ? "这条记录的主体图已不存在，请重新上传主体图。" : "这条历史记录的原图已不存在，请回到网页重新选择图片。", 404);
  }
  /** A record's stored subject list, each entry checked like `load`; a record that kept fewer than two kept no list (404). */
  async function loadSubjects(subjects: SavedSubject[] | undefined): Promise<(LoadedSubject & { asset: string })[]> {
    if (!Array.isArray(subjects) || subjects.length < 2) throw bad("此记录没有保存多图主体快照", 404);
    // load() answers an asset with that same asset, so each entry keeps the asset it was saved with.
    return Promise.all(subjects.map(async ({ id, role, detail, subjectAsset }) => ({ id, role, detail, ...await load({ subjectAsset }, true), asset: subjectAsset })));
  }
  const dataUrl = ({ bytes, extension }: ImageBytes) => `data:image/${extension};base64,${bytes.toString("base64")}`;
  return {
    put, read, path, assetFor, generationPath, legacy, load, loadSubjects,
    /** A record's reference (or subject) image as a data URL for the extension. */
    stored: async (record: { id?: string; imageAsset?: string; subjectAsset?: string }, subject = false) => dataUrl(await load(record, subject)),
    /** A stored subject list as the extension sends it: `{ id, role, detail, subjectImage }`. */
    storedSubjects: async (subjects: SavedSubject[] | undefined) => (await loadSubjects(subjects)).map(({ id, role, detail, ...image }) => ({ id, role, detail, subjectImage: dataUrl(image) })),
    /** Keep subjects for a record: stored ones by their asset, decoded ones stored now. */
    putSubjects: (subjects: (Omit<SavedSubject, "subjectAsset"> & ({ subjectAsset: string } | ImageBytes))[]): Promise<SavedSubject[]> =>
      Promise.all(subjects.map(async ({ id, role, detail, ...image }) => ({
        id, role, detail, subjectAsset: "subjectAsset" in image ? image.subjectAsset : await put(image),
      }))),
    async migrate() {
      // A damaged record may still own images. Leave all legacy files intact in that case.
      let all;
      try { all = await records(); } catch { return; }
      const obsolete = new Set<string>();
      for (const { file, record, entries } of all) {
        let changed = false;
        for (const [owner, key, prefix] of entries) {
          const old = prefix ? await legacy(prefix) : undefined;
          const current = owner[key];
          if (current !== undefined) {
            const asset = checkedAsset(current);
            if (old && (await read(asset)).equals(old.bytes)) obsolete.add(old.file);
          } else if (old) {
            const asset = await put(old);
            owner[key] = asset;
            await read(asset);
            changed = true;
            obsolete.add(old.file);
          }
        }
        if (changed) {
          const temporary = join(recordsDir, `${file}.${randomUUID()}.tmp`);
          await writeFile(temporary, JSON.stringify(record), { mode: 0o600 });
          await rename(temporary, join(recordsDir, file));
        }
      }
      // All referencing records are committed before removing any old image.
      for (const file of obsolete) await rm(file, { force: true });
    },
    async collect(extraAssets: Iterable<string> = []) {
      const used = new Set(extraAssets);
      for (const asset of used) path(asset);
      try {
        for (const { entries } of await records()) {
          for (const [owner, key, prefix] of entries) {
            const current = owner[key];
            if (current !== undefined) used.add(checkedAsset(current));
            // Failed/partial migrations keep both forms recoverable.
            else if (prefix && await legacy(prefix)) return;
          }
        }
      } catch { return; }
      for (const file of await readdir(directory)) {
        if (assetPattern.test(file) && !used.has(file) && (await lstat(path(file))).isFile())
          await rm(path(file));
      }
    },
  };
}
