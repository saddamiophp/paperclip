import { promises as fs } from "node:fs";

/**
 * Flush a regular file's bytes to disk. POSIX allows this through a read-only
 * handle. Windows requires write access to the handle, and refuses to open a
 * file with the read-only attribute for writing, so that attribute is lifted
 * for the duration of the flush.
 */
export async function flushFile(file: string): Promise<void> {
  if (process.platform !== "win32") return syncHandle(file, "r");
  const { mode } = await fs.stat(file);
  const readOnly = (mode & 0o200) === 0;
  if (readOnly) await fs.chmod(file, mode | 0o200);
  try {
    await syncHandle(file, "r+");
  } finally {
    if (readOnly) await fs.chmod(file, mode);
  }
}

async function syncHandle(file: string, flags: "r" | "r+"): Promise<void> {
  const handle = await fs.open(file, flags);
  try { await handle.sync(); } finally { await handle.close(); }
}
