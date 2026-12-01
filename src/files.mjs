// Writing files safely: a crash leaves either the old file or the new one, never half of each.
// From restock-server (src/state.mjs).

import { promises as fs, readFileSync, existsSync, openSync, writeSync, fsyncSync, closeSync, renameSync, rmSync } from 'node:fs';
import { join, basename } from 'node:path';
import { randomBytes } from 'node:crypto';

/** Writes a file so a crash leaves either the old one or the new one, never half of each. */
export async function atomicWrite(path, data, tmpDir) {
  const tmp = join(tmpDir, basename(path) + '.' + randomBytes(6).toString('hex') + '.tmp');
  const fh = await fs.open(tmp, 'wx', 0o600);
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await fs.rename(tmp, path);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

/** The same, synchronously (keys.json, and the handover's steps, whose order must hold through a crash). */
export function atomicWriteSync(path, data, tmpDir) {
  const tmp = join(tmpDir, basename(path) + '.' + randomBytes(6).toString('hex') + '.tmp');
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeSync(fd, typeof data === 'string' ? Buffer.from(data) : data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
