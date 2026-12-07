import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isRecord, parseJson } from "../lib/unknown-value.ts";

// One service per data folder: the running service records where it listens, so a manager about to start another
// channel or port on the same folder can find it and refuse. A stale record (crash) is harmless: nothing answers there.
export type ServiceRecord = { port: number; channel: "release" | "dev" };

const recordPath = (runtimeDir: string) => join(runtimeDir, "service.json");

/** Records this process as the service of the data folder. Written atomically, so a reader sees a whole record or none. */
export function writeServiceRecord(runtimeDir: string, { port, channel }: ServiceRecord): void {
  const path = recordPath(runtimeDir);
  writeFileSync(`${path}.tmp`, JSON.stringify({ port, channel, pid: process.pid }), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

/** Removes the record when it is still this process's own, never one a newer service wrote. */
export function removeServiceRecord(runtimeDir: string): void {
  try {
    const record = parseJson(readFileSync(recordPath(runtimeDir), "utf8"));
    if (isRecord(record) && record.pid === process.pid) rmSync(recordPath(runtimeDir), { force: true });
  } catch { /* Best effort on exit: a missing or unreadable record is harmless, as a stale one is. */ }
}

/** The recorded service of a data folder, or null when there is none or it cannot be read. */
export async function readServiceRecord(runtimeDir: string): Promise<ServiceRecord | null> {
  try {
    const record = parseJson(await readFile(recordPath(runtimeDir), "utf8"));
    if (!isRecord(record)) return null;
    const { port, channel } = record;
    return typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536 && (channel === "release" || channel === "dev") ? { port, channel } : null;
  } catch { return null; }
}
