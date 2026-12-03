// Put a server backup back by hand. Stop Plenty Connect first, then (in the container or the app folder):
//   node scripts/restore.mjs 2026-12-01
// (Or use Server backups on the web page or in the Plenty Connect app, which does this for you.)
// The current plenty.db and files/ are moved to DATA_DIR/before-restore-<time>/ first, so nothing is lost.
// keys.json must be the same one the backup was made with.
import { restoreBackup, DATE } from '../src/restore.mjs';

const dataDir = process.env.DATA_DIR ?? '/data';
const date = process.argv[2];
if (!DATE.test(date ?? '')) {
  console.error('Say which backup, like: node scripts/restore.mjs 2026-12-01');
  process.exit(1);
}
try {
  const keep = restoreBackup(dataDir, date);
  console.log(`Restored the backup from ${date}. The data from before is in ${keep}. Start Plenty Connect again.`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
