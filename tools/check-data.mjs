// Plenty Connect data check: READ ONLY. Changes nothing on the server.
//
// Run inside the server's container (it reads /data the way the server does):
//   curl -fsSL https://raw.githubusercontent.com/plentysoftware/plenty-connect/main/tools/check-data.mjs \
//     | docker exec -i <container> node --input-type=module - [days]
//
// Shows, for the last [days] days (default 3):
//   1. every phone app on the server (which person, which phone, when it joined, whether it's off the server),
//   2. how many things each person owns in each collection, by the phone app that sent them,
//   3. every thing whose copy was replaced by another (the old copy is kept for 30 days), old name -> new name,
//   4. every thing deleted, and whether a copy of it is kept.
// Only names and titles are shown, never what's in a note, an event's details or a contact's numbers.
import { DatabaseSync } from 'node:sqlite';
import { createDecipheriv } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const DATA = process.env.DATA_DIR ?? '/data';
const days = Number(process.argv[2] ?? 3) || 3;
const since = Date.now() - days * 86400_000;

const keys = JSON.parse(readFileSync(join(DATA, 'keys.json'), 'utf8'));
const key = process.env.PLENTY_DATA_KEY_FILE ? Buffer.from(readFileSync(process.env.PLENTY_DATA_KEY_FILE, 'utf8').trim(), 'base64url') : Buffer.from(keys.dataKey, 'base64url');
const db = new DatabaseSync(join(DATA, 'plenty.db'), { readOnly: true });

// as the server opens a sealed blob (store.mjs open): iv (12) | tag (16) | ciphertext, tied to "<coll>/<id>"
function unseal(blob, aad) {
  try {
    const b = Buffer.from(blob);
    const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
  } catch {
    return null;
  }
}
const nameOf = (d) => {
  if (!d || typeof d !== 'object') return '?';
  const n = d.name?.display ?? d.name ?? d.title ?? d.label ?? d.path ?? d.number ?? d.kind ?? '?';
  return String(typeof n === 'object' ? JSON.stringify(n) : n).slice(0, 60);
};
const when = (t) => (t ? new Date(t).toLocaleString('en-AU', { timeZone: 'Australia/Brisbane', hour12: false }) : '-');

const people = new Map(db.prepare('SELECT id, name FROM people').all().map((p) => [p.id, p.name]));
const who = (id) => (id === 'household' ? 'Household' : people.get(id) ?? id);
const cols = db.prepare('PRAGMA table_info(devices)').all().map((c) => c.name);
const devices = db.prepare('SELECT * FROM devices ORDER BY person, app, added').all();
const byPrefix = new Map(devices.map((d) => [`${d.id.slice(0, 12)}.`, d]));
const label = (id) => {
  const d = id[12] === '.' ? byPrefix.get(id.slice(0, 13)) : null;
  if (!d) return id[12] === '.' ? `unknown phone ${id.slice(0, 13)}` : 'not from a phone';
  return `${d.app ?? '?'} on ${d.name} (${d.id.slice(0, 12)}${d.replaced_by ? ', replaced' : d.removed ? ', off the server' : ''})`;
};

const out = [];
const p = (s = '') => out.push(s);
p(`# Plenty Connect data check (read only), last ${days} days, ${when(Date.now())}`);
p(`records ${db.prepare('SELECT COUNT(*) n FROM records WHERE deleted = 0').get().n}, kept copies ${db.prepare('SELECT COUNT(*) n FROM versions').get().n}, devices columns: ${cols.includes('install') ? '0.11' : 'pre-0.11'}`);

p('\n## 1. Phone apps on the server (newest last)');
for (const d of devices) {
  p(`- ${who(d.person)} | ${d.app ?? '?'} ${d.version ?? ''} | ${d.name} | ${d.id.slice(0, 12)} | joined ${when(d.added)} | seen ${when(d.seen ?? d.synced)}` +
    `${d.removed ? ` | OFF ${when(d.removed)}` : ''}${d.replaced_by ? ` | replaced by ${d.replaced_by.slice(0, 12)}` : ''}${d.install ? ' | install known' : ''}`);
}

p('\n## 2. What each person owns, by the phone app that sent it');
const owned = db.prepare('SELECT coll, owner, id FROM records WHERE deleted = 0 AND owner != ? ORDER BY coll').all('household');
const tally = {};
for (const r of owned) {
  const k = `${who(r.owner)} | ${r.coll}`;
  tally[k] ??= {};
  const l = label(r.id);
  tally[k][l] = (tally[k][l] ?? 0) + 1;
}
for (const [k, v] of Object.entries(tally)) p(`- ${k}: ${Object.entries(v).map(([l, n]) => `${n} from ${l}`).join('; ')}`);

p(`\n## 3. Copies replaced since ${when(since)} (old copy kept)`);
// the same thing sent again (a reinstall sending everything once more) is only counted; one thing written over a
// different thing is listed, with its old and new name
const vers = db.prepare('SELECT coll, id, rev, saved, by, data FROM versions WHERE saved >= ? ORDER BY saved').all(since);
const same = {};
let n3 = 0;
for (const v of vers) {
  const old = unseal(v.data, `${v.coll}/${v.id}`);
  const cur = db.prepare('SELECT * FROM records WHERE coll = ? AND id = ?').get(v.coll, v.id);
  const now = cur && !cur.deleted ? unseal(cur.data, `${v.coll}/${v.id}`) : null;
  if (nameOf(old) === nameOf(now)) {
    const k = `${v.coll} from ${label(v.id)}`;
    same[k] = (same[k] ?? 0) + 1;
    continue;
  }
  n3++;
  p(`- DIFFERENT THING ${when(v.saved)} | ${who(cur?.owner)} | ${v.coll} ${v.id} | ${label(v.id)} | WAS "${nameOf(old)}" -> NOW ${cur?.deleted ? 'deleted' : `"${nameOf(now)}"`} | rev ${v.rev}`);
}
if (!n3) p('- nothing was written over by a different thing');
for (const [k, n] of Object.entries(same)) p(`- same thing sent again: ${n} ${k}`);

p(`\n## 4. Deleted since ${when(since)}`);
// calendar links' events come and go each refresh: counted, not listed
const dels = db.prepare('SELECT coll, id, owner, by, updated FROM records WHERE deleted = 1 AND updated >= ? ORDER BY updated').all(since);
const kept = db.prepare('SELECT COUNT(*) n FROM versions WHERE coll = ? AND id = ?');
let links = 0;
for (const d of dels) {
  if (d.id.startsWith('link_')) {
    links++;
    continue;
  }
  p(`- ${when(d.updated)} | ${who(d.owner)} | ${d.coll} ${d.id} | ${label(d.id)} | by ${label(`${String(d.by ?? '').slice(0, 12)}.`)} | copy kept: ${kept.get(d.coll, d.id).n ? 'yes' : 'NO'}`);
}
if (links) p(`- and ${links} calendar link events (they're fetched again from the link)`);
if (dels.length === links) p('- nothing else');

// "compare": the detail behind section 2, for what a person owns from both an old install and a new one
if (process.argv[3] === 'compare') {
  p('\n## 5. Compare old and new installs (names only)');
  const rows = db.prepare("SELECT coll, id, owner, updated, data FROM records WHERE deleted = 0 AND owner != 'household' ORDER BY coll, updated").all();
  const groups = {};
  for (const r of rows) {
    const d = r.id[12] === '.' ? byPrefix.get(r.id.slice(0, 13)) : null;
    const k = `${who(r.owner)} | ${r.coll}`;
    groups[k] ??= { old: [], now: [], other: [] };
    const item = { id: r.id, name: nameOf(unseal(r.data, `${r.coll}/${r.id}`)), updated: r.updated, from: label(r.id) };
    (d ? (d.removed ? groups[k].old : groups[k].now) : groups[k].other).push(item);
  }
  for (const [k, g] of Object.entries(groups)) {
    if (k.endsWith('| notes')) {
      p(`\n### ${k}: every note`);
      for (const x of [...g.old, ...g.now, ...g.other]) p(`- "${x.name}" | ${x.id} | ${x.from} | changed ${when(x.updated)}`);
      continue;
    }
    if (!g.old.length) continue;
    const count = (list) => list.reduce((m, x) => m.set(x.name, (m.get(x.name) ?? 0) + 1), new Map());
    const o = count(g.old);
    const n = count([...g.now, ...g.other]);
    const missing = [...o].filter(([name, c]) => (n.get(name) ?? 0) < c);
    const extra = [...n].filter(([name, c]) => (o.get(name) ?? 0) < c);
    p(`\n### ${k}: old installs ${g.old.length}, now ${g.now.length + g.other.length}`);
    p(`- on the old install only (didn't come across): ${missing.length ? missing.map(([name, c]) => `"${name}"${c > 1 ? ` x${c - (n.get(name) ?? 0)}` : ''}`).join(', ') : 'none'}`);
    p(`- on the new install only (new since): ${extra.length ? extra.map(([name]) => `"${name}"`).join(', ') : 'none'}`);
  }
}

// "gone": everything deleted in the last days (calendar link events left out), and for each whether the same thing (same
// kind, owner and name) is still on the server. Only "NOT HERE" lines are worth a look; each says if a copy was kept.
if (process.argv[3] === 'gone') {
  out.length = 0;
  p(`# Deleted in the last ${days} days, and whether the same thing is still here (read only), ${when(Date.now())}`);
  const latest = db.prepare('SELECT data FROM versions WHERE coll = ? AND id = ? ORDER BY saved DESC LIMIT 1');
  const live = db.prepare('SELECT id, data FROM records WHERE deleted = 0 AND coll = ? AND owner = ?');
  const liveNames = new Map();
  const namesOf = (coll, owner) => {
    const k = `${coll}|${owner}`;
    if (!liveNames.has(k)) liveNames.set(k, new Set(live.all(coll, owner).map((r) => nameOf(unseal(r.data, `${coll}/${r.id}`)))));
    return liveNames.get(k);
  };
  const dels = db.prepare('SELECT coll, id, owner, updated FROM records WHERE deleted = 1 AND updated >= ? ORDER BY coll, updated').all(since);
  const tally = {};
  const missing = [];
  for (const d of dels) {
    if (d.id.startsWith('link_')) continue;
    const v = latest.get(d.coll, d.id);
    const name = v ? nameOf(unseal(v.data, `${d.coll}/${d.id}`)) : '(no copy)';
    const k = `${who(d.owner)} | ${d.coll}`;
    tally[k] ??= { gone: 0, here: 0 };
    tally[k].gone++;
    if (v && namesOf(d.coll, d.owner).has(name)) tally[k].here++;
    else missing.push(`- NOT HERE | ${k} | "${name}" | ${d.id} | sent by ${label(d.id)}, deleted ${when(d.updated)} | copy kept: ${v ? 'yes' : 'NO'}`);
  }
  p('\n## Deleted, and still here under the same name');
  for (const [k, t] of Object.entries(tally)) p(`- ${k}: ${t.gone} deleted, ${t.here} still here by name, ${t.gone - t.here} not`);
  if (!Object.keys(tally).length) p('- nothing deleted');
  p('\n## Deleted and not here any more (worth a look)');
  for (const line of missing.slice(0, 60)) p(line);
  if (missing.length > 60) p(`- and ${missing.length - 60} more`);
  if (!missing.length) p('- none: everything deleted is still here under the same name');
}

console.log(out.join('\n'));
