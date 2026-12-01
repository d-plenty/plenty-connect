// Put a server backup back. Stop Plenty Connect first, then (in the container or the app folder):
//   node scripts/restore.mjs 2026-12-01
// The current plenty.db and files/ are moved to DATA_DIR/before-restore-<time>/ first, so nothing is lost.
// keys.json must be the same one the backup was made with.
import { existsSync, renameSync, mkdirSync, cpSync } from 'node:fs';
import { join } from 'node:path';

const dataDir = process.env.DATA_DIR ?? '/data';
const date = process.argv[2];
if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) {
  console.error('Say which backup, like: node scripts/restore.mjs 2026-12-01');
  process.exit(1);
}
const from = join(dataDir, 'backups', date);
if (!existsSync(join(from, 'plenty.db'))) {
  console.error(`There's no backup from ${date} in ${join(dataDir, 'backups')}.`);
  process.exit(1);
}
const keep = join(dataDir, `before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`);
mkdirSync(keep, { recursive: true });
for (const f of ['plenty.db', 'plenty.db-wal', 'plenty.db-shm', 'files']) if (existsSync(join(dataDir, f))) renameSync(join(dataDir, f), join(keep, f));
cpSync(join(from, 'plenty.db'), join(dataDir, 'plenty.db'));
cpSync(join(from, 'files'), join(dataDir, 'files'), { recursive: true });
console.log(`Restored the backup from ${date}. The data from before is in ${keep}. Start Plenty Connect again.`);
