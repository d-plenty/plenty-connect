// Plenty Connect: tidy away exact copies left by old installs (after the move to the new app IDs, 4 Dec 2026).
//
// Run inside the server's container:
//   docker exec -i <container> node --no-warnings --input-type=module - < tidy-duplicates.mjs          (lists only)
//   docker exec -i <container> node --no-warnings --input-type=module - apply < tidy-duplicates.mjs    (removes)
//
// Plenty Clock's timers and cities (random ids, not a device's) are matched by what they are: see below.
// A record goes only when ALL of these hold:
//   - it was sent by an install that's off the server (replaced, left or removed),
//   - its owner has a record in the same collection, from an install that's still on the server, with exactly the
//     same contents (each of those counts for one old copy only),
//   - nothing is still inside it (a calendar with events, a list with to-dos, a folder with notes).
// Removing it is a delete that every phone sees, and the removed copy is kept in the record's versions on the
// server for 30 days. Nothing else is touched.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const APP = process.env.PLENTY_APP_DIR ?? '/app';
const DATA = process.env.DATA_DIR ?? '/data';
const apply = process.argv[2] === 'apply';
const { openStore, prefixOf } = await import(join(APP, 'src/store.mjs'));

// the data key must be there as the server has it (keys.json, or the key file the server is given)
const keys = JSON.parse(readFileSync(join(DATA, 'keys.json'), 'utf8'));
if (!keys.dataKey && !process.env.PLENTY_DATA_KEY_FILE) {
  console.error('Stopped: no data key here. Run this with docker exec in the running server container.');
  process.exit(1);
}

const S = openStore(DATA);
const { DatabaseSync } = await import('node:sqlite');
const ro = new DatabaseSync(join(DATA, 'plenty.db'), { readOnly: true });

// what's the same: the contents without when they were last changed
const VOLATILE = new Set(['modified', 'updated', 'synced', 'sent']);
const canon = (v) => {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).filter((k) => !VOLATILE.has(k)).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
};
const nameOf = (d) => String(d?.name?.display || d?.name || d?.title || d?.label || d?.path ||
  (d?.kind === 'timer' ? `${d.seconds} second timer` : d?.kind === 'city' ? `${d.zone} clock` : '') || '?').slice(0, 50);

const devices = S.devices({ all: true });
const byPrefix = new Map(devices.map((d) => [prefixOf(d.id), d]));
const off = (id) => {
  const d = id[12] === '.' ? byPrefix.get(id.slice(0, 13)) : null;
  return d ? !!d.removed : null; // null: not from a phone
};
const people = new Map(S.people().map((p) => [p.id, p.name]));

const plan = [];
const skipped = [];
// every live record a person owns
const rows = ro.prepare("SELECT coll, id, owner FROM records WHERE deleted = 0 AND owner != 'household'").all();
const groups = new Map();
for (const r of rows) {
  const o = off(r.id);
  if (o === null) continue;
  const rec = S.getRecord(r.coll, r.id);
  if (!rec || rec.deleted) continue;
  const data = S.readData(rec);
  const k = `${r.owner}|${r.coll}`;
  if (!groups.has(k)) groups.set(k, { old: [], now: new Map() });
  const g = groups.get(k);
  const c = canon(data);
  if (o) g.old.push({ rec, data, c });
  else g.now.set(c, (g.now.get(c) ?? 0) + 1);
}
const kids = ro.prepare('SELECT COUNT(*) n FROM parents p JOIN records r ON r.coll = p.coll AND r.id = p.id WHERE p.parent = ? AND r.deleted = 0 AND NOT (p.coll = ? AND p.id = ?)');
for (const [k, g] of groups) {
  for (const x of g.old) {
    const left = g.now.get(x.c) ?? 0;
    const who = people.get(x.rec.owner) ?? x.rec.owner;
    if (!left) {
      skipped.push(`${who} | ${x.rec.coll} | "${nameOf(x.data)}" | no exact copy on a current install: kept`);
      continue;
    }
    const n = kids.get(x.rec.id, x.rec.coll, x.rec.id).n;
    if (n) {
      skipped.push(`${who} | ${x.rec.coll} | "${nameOf(x.data)}" | still holds ${n} ${n === 1 ? "thing" : "things"}: kept`);
      continue;
    }
    g.now.set(x.c, left - 1);
    plan.push({ who, x });
  }
}

if (apply && plan.length) {
  S.tx(() => {
    for (const { x } of plan) {
      S.putRecord({ coll: x.rec.coll, id: x.rec.id, owner: x.rec.owner, share: x.rec.share, deleted: true, data: null, by: x.rec.by, keep: true });
    }
  });
  S.note?.('tidied-duplicates', { removed: plan.length });
}

// Plenty Clock names its things with random ids (not the device's), so its doubles are found by what they are:
// timers with the same length and label, and world clock cities with the same time zone, for each owner. The
// oldest of each stays. Alarms are left alone: two the same can be on purpose.
{
  const clock = ro.prepare("SELECT id, owner, rev FROM records WHERE coll = 'alarms' AND deleted = 0 AND owner != 'household' ORDER BY rev").all();
  const firstOf = new Map();
  for (const r of clock) {
    const rec = S.getRecord('alarms', r.id);
    if (!rec || rec.deleted) continue;
    const d = S.readData(rec);
    let key = null;
    if (d?.kind === 'timer') key = `${r.owner}|timer|${Number(d.seconds)}|${String(d.label ?? '').trim().toLowerCase()}`;
    else if (d?.kind === 'city' && d.zone) key = `${r.owner}|city|${d.zone}`;
    if (!key) continue;
    if (!firstOf.has(key)) {
      firstOf.set(key, r.id);
      continue;
    }
    plan.push({ who: people.get(r.owner) ?? r.owner, x: { rec, data: d } });
  }
}

const tally = {};
for (const { who, x } of plan) tally[`${who} | ${x.rec.coll}`] = (tally[`${who} | ${x.rec.coll}`] ?? 0) + 1;
console.log(`# Copies to tidy away (old installs' exact copies, Clock's doubled timers and cities): ${plan.length} ${apply ? 'REMOVED (copies kept 30 days)' : 'would be removed (nothing changed: run with apply)'}`);
for (const [k, n] of Object.entries(tally)) console.log(`- ${k}: ${n}`);
for (const { who, x } of plan.slice(0, 400)) console.log(`  - ${who} | ${x.rec.coll} | "${nameOf(x.data)}" | ${x.rec.id}`);
console.log(`\n# Kept (${skipped.length})`);
for (const s of skipped.slice(0, 100)) console.log(`- ${s}`);

if (apply && plan.length) console.log(`\nDone: ${plan.length} removed. Phones see them go at their next sync.`);
ro.close();
S.close();
