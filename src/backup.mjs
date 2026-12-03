// Server backups: a copy of the whole server every night (after 3 am, server time), kept for as long as the
// household chooses on the web page (1, 3, 6 or 12 months, or until deleted). A backup is one folder:
//   DATA_DIR/backups/<date>/plenty.db  (a consistent copy made with VACUUM INTO; record data is still sealed)
//   DATA_DIR/backups/<date>/files/      (hard links to the sealed files, so no extra space is used)
// keys.json is NOT copied into backups: keep it somewhere safe yourself. Without it a backup can't be read.
// Restore from the web page or the app (the server restarts to do it), or by hand: node scripts/restore.mjs <date>
// Also prunes old note versions (kept 30 days) and files no record uses any more (after 2 days).

import { mkdirSync, readdirSync, rmSync, existsSync, linkSync, copyFileSync, statSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const DAY = 24 * 3600 * 1000;
export const KEEP_CHOICES = [1, 3, 6, 12, 0]; // months; 0 = until deleted
const stamp = (ms) => new Date(ms).toISOString().slice(0, 10);

export function makeBackups(S, { now = () => Date.now(), log = () => {} } = {}) {
  const dir = join(S.dataDir, 'backups');
  mkdirSync(dir, { recursive: true });

  const list = () => readdirSync(dir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse().map((d) => {
    const db = join(dir, d, 'plenty.db');
    let size = 0;
    try {
      size = statSync(db).size;
      for (const f of readdirSync(join(dir, d, 'files'))) size += statSync(join(dir, d, 'files', f)).size;
    } catch {
      /* a half-made one is cleaned up on the next run */
    }
    return { date: d, size, ok: existsSync(db) };
  });

  function backUp() {
    const date = stamp(now());
    const target = join(dir, date);
    const tmp = join(dir, `.${date}.tmp`);
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(join(tmp, 'files'), { recursive: true });
    S.db.exec(`VACUUM INTO '${join(tmp, 'plenty.db').replace(/'/g, "''")}'`);
    const files = join(S.dataDir, 'files');
    for (const f of readdirSync(files)) {
      try {
        linkSync(join(files, f), join(tmp, 'files', f));
      } catch {
        copyFileSync(join(files, f), join(tmp, 'files', f)); // a filesystem without hard links
      }
    }
    // A second backup the same day replaces the first; the rename is atomic on the same filesystem.
    rmSync(target, { recursive: true, force: true });
    renameSync(tmp, target);
    const h = S.house();
    h.backups = { ...h.backups, last: now() };
    S.setHouse(h);
    S.note('backed-up', { date });
    prune();
    return date;
  }
  function prune() {
    const months = S.house()?.backups?.keepMonths ?? 3;
    if (months) {
      const cutoff = stamp(now() - months * 31 * DAY);
      for (const b of list()) if (b.date < cutoff) rmSync(join(dir, b.date), { recursive: true, force: true });
    }
    for (const d of readdirSync(dir)) if (d.endsWith('.tmp')) rmSync(join(dir, d), { recursive: true, force: true });
    S.pruneVersions(now() - 30 * DAY);
    // files nothing points at any more (deleted recordings, a removed person's pictures): gone after 2 days
    // a file nothing has used for 30 days (as long as the phones' recycle bins keep things)
    const dropped = S.dropUnusedFiles?.(now() - 30 * DAY) ?? 0;
    if (dropped) S.note('files-dropped', { files: dropped });
  }
  /** Run from a timer: backs up once a day, any time after 3 am. */
  function tick() {
    const h = S.house();
    if (!h) return null;
    const d = new Date(now());
    const last = h.backups?.last ? stamp(h.backups.last) : null;
    if (d.getHours() >= 3 && last !== stamp(now())) {
      try {
        return backUp();
      } catch (e) {
        log('plenty-connect: backup failed', e);
        S.note('backup-failed', { message: String(e?.message ?? e) });
      }
    }
    return null;
  }
  return { list, backUp, prune, tick, dir };
}
