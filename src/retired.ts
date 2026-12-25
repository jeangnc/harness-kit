import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { errnoCode, pathExists } from "./fs.js";

const MARKER = ".orphaned_at";
const EPOCH_MILLISECONDS = /^\d{13}$/;
const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

export async function retire(versionDir: string, now: Date): Promise<void> {
  if ((await retiredAt(versionDir)) !== null) return;
  await writeFile(join(versionDir, MARKER), String(now.getTime()), "utf8");
}

export async function isRetired(versionDir: string): Promise<boolean> {
  return pathExists(join(versionDir, MARKER));
}

export async function isPastRetention(versionDir: string, now: Date): Promise<boolean> {
  const since = await retiredAt(versionDir);
  return since !== null && now.getTime() - since.getTime() > RETENTION_MS;
}

async function retiredAt(versionDir: string): Promise<Date | null> {
  let marker: string;
  try {
    marker = await readFile(join(versionDir, MARKER), "utf8");
  } catch (cause) {
    if (errnoCode(cause) === "ENOENT") return null;
    throw new Error(`cannot read when the plugin version at ${versionDir} was retired`, { cause });
  }
  return EPOCH_MILLISECONDS.test(marker.trim()) ? new Date(Number(marker)) : null;
}
