// Putting a server backup back. The current plenty.db and files/ are moved to DATA_DIR/before-restore-<time>/
// first, so nothing is lost. keys.json must be the same one the backup was made with (it is, on the same server).
// From the web page or the app the server can't swap its own database while it's open, so it notes the backup
// (restore-pending.json), restarts, and puts it back as it starts up (Docker brings it back straight away).
import { existsSync, renameSync, mkdirSync, cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PENDING = 'restore-pending.json';
export const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function hasBackup(dataDir, date) {
  return DATE.test(String(date ?? '')) && existsSync(join(dataDir, 'backups', date, 'plenty.db'));
}

/** Puts the backup from [date] back now (the server must not have the database open). Returns where the old data went. */
export function restoreBackup(dataDir, date, at = new Date()) {
  if (!hasBackup(dataDir, date)) throw new Error(`There's no backup from ${date} in ${join(dataDir, 'backups')}.`);
  const from = join(dataDir, 'backups', date);
  const keep = join(dataDir, `before-restore-${at.toISOString().replace(/[:.]/g, '-')}`);
  mkdirSync(keep, { recursive: true });
  for (const f of ['plenty.db', 'plenty.db-wal', 'plenty.db-shm', 'files']) if (existsSync(join(dataDir, f))) renameSync(join(dataDir, f), join(keep, f));
  cpSync(join(from, 'plenty.db'), join(dataDir, 'plenty.db'));
  if (existsSync(join(from, 'files'))) cpSync(join(from, 'files'), join(dataDir, 'files'), { recursive: true });
  else mkdirSync(join(dataDir, 'files'), { recursive: true });
  return keep;
}

/** Asks for the backup from [date] to be put back when the server next starts. */
export function askRestore(dataDir, date) {
  if (!hasBackup(dataDir, date)) throw new Error(`There's no backup from ${date}.`);
  writeFileSync(join(dataDir, PENDING), JSON.stringify({ date }), { mode: 0o600 });
}

/** At start-up: puts back a backup that was asked for. Returns { date, keep } or null. */
export function restorePending(dataDir, log = () => {}) {
  const p = join(dataDir, PENDING);
  if (!existsSync(p)) return null;
  let date = null;
  try {
    date = JSON.parse(readFileSync(p, 'utf8')).date;
  } catch {
    /* unreadable: dropped below */
  }
  rmSync(p, { force: true }); // once only, even if it fails, so a bad backup can't stop the server starting
  if (!hasBackup(dataDir, date)) return null;
  const keep = restoreBackup(dataDir, date);
  log(`plenty-connect: put back the backup from ${date}; the data from before is in ${keep}`);
  return { date, keep };
}
