import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { errnoCode, pathExists } from "./fs.js";

const MARKER = ".orphaned_at";

export async function isRetired(versionDir: string): Promise<boolean> {
  return pathExists(join(versionDir, MARKER));
}

export async function retire(versionDir: string, now: Date): Promise<Date> {
  const marker = join(versionDir, MARKER);
  try {
    await writeFile(marker, String(now.getTime()), { encoding: "utf8", flag: "wx" });
    return now;
  } catch (cause) {
    if (errnoCode(cause) !== "EEXIST") {
      throw new Error(`cannot mark the plugin version at ${versionDir} as retired`, { cause });
    }
    return new Date(Number(await readFile(marker, "utf8")));
  }
}
