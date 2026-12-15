import fs from "node:fs";
import path from "node:path";

/**
 * Writes a file without ever leaving it half-written: the content goes to a
 * temporary file next to it first, then replaces the original in one step.
 * If jot or the computer stops mid-save, the old version is still there.
 */
export function writeFileAtomic(filePath: string, data: string | Buffer, encoding: BufferEncoding = "utf8"): void {
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    const fd = fs.openSync(tmp, "w");
    try {
      if (typeof data === "string") fs.writeSync(fd, data, null, encoding);
      else fs.writeSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw err;
  }
}
