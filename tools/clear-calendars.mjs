// Plenty Connect: clear one person's own calendars from the server, to start them again from a backup.
//
// Run inside the server's container:
//   docker exec -i <container> node --no-warnings --input-type=module - "Declan" < clear-calendars.mjs          (lists only)
//   docker exec -i <container> node --no-warnings --input-type=module - "Declan" apply < clear-calendars.mjs    (removes)
//
// Removes the person's own calendars (the ones their phones made) and every event in them, and any event of theirs
// whose calendar isn't on the server any more. Left alone: calendar links and their events, the household's
// calendars, Home Assistant's, other people's, and the person's events in calendars shared with them.
// Each removal is a delete every phone sees, with a copy kept on the server for 30 days (Recently deleted).
// Disconnect Calendar on the person's phones first, or a phone would send its calendars straight back.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const APP = process.env.PLENTY_APP_DIR ?? '/app';
const DATA = process.env.DATA_DIR ?? '/data';
const who = process.argv[2];
const apply = process.argv[3] === 'apply';
if (!who) {
  console.error('Say whose calendars, for example: ... - "Declan" < clear-calendars.mjs');
  process.exit(1);
}
const { openStore } = await import(join(APP, 'src/store.mjs'));
const keys = JSON.parse(readFileSync(join(DATA, 'keys.json'), 'utf8'));
if (!keys.dataKey && !process.env.PLENTY_DATA_KEY_FILE) {
  console.error('Stopped: no data key here. Run this with docker exec in the running server container.');
  process.exit(1);
}
const S = openStore(DATA);
const { DatabaseSync } = await import('node:sqlite');
const ro = new DatabaseSync(join(DATA, 'plenty.db'), { readOnly: true });
const people = ro.prepare('SELECT id, name FROM people').all().filter((p) => p.name.toLowerCase() === who.toLowerCase());
if (people.length !== 1) {
  console.error(people.length ? `More than one person is called ${who}: stopped.` : `Nobody called ${who} is on the server.`);
  process.exit(1);
}
const person = people[0].id;
const byId = (coll) => new Map(S.allVisible('*', coll).map((r) => [r.id, r]));
const cals = byId('calendars');
const kindOf = (r) => r.data?.kind ?? 'own';
const own = [...cals.values()].filter((c) => c.owner === person && !c.id.startsWith('link_') && !['link', 'ha'].includes(kindOf(c)));
const ownIds = new Set(own.map((c) => c.id));
const events = [...byId('events').values()].filter((e) => !e.id.startsWith('link_') && e.owner === person
  && (ownIds.has(e.data?.calendar) || !cals.has(e.data?.calendar)));

console.log(`# ${people[0].name}'s own calendars on the server (${apply ? 'REMOVING' : 'list only'})`);
for (const c of own) console.log(`- "${c.data?.name ?? '?'}" | ${c.id} | events: ${events.filter((e) => e.data?.calendar === c.id).length}`);
const loose = events.filter((e) => !cals.has(e.data?.calendar)).length;
if (loose) console.log(`- and ${loose} events of theirs whose calendar isn't on the server`);
const keep = [...cals.values()].filter((c) => !ownIds.has(c.id));
console.log(`\nLeft alone: ${keep.length} calendars (links, the household's, Home Assistant's, other people's): ${keep.map((c) => `"${c.data?.name ?? '?'}"`).join(', ') || 'none'}`);
console.log(`\n${own.length} calendars and ${events.length} events ${apply ? 'removed' : 'would be removed'}. Copies are kept for 30 days.`);

if (apply) {
  const rec = ro.prepare('SELECT by FROM records WHERE coll = ? AND id = ?');
  // events first, then their calendars
  for (const e of events) S.putRecord({ coll: 'events', id: e.id, owner: e.owner, share: e.share, deleted: true, data: null, by: rec.get('events', e.id)?.by ?? null, keep: true });
  for (const c of own) S.putRecord({ coll: 'calendars', id: c.id, owner: c.owner, share: c.share, deleted: true, data: null, by: rec.get('calendars', c.id)?.by ?? null, keep: true });
} else {
  console.log('Nothing changed. Add apply (see the top of this file) to remove them.');
}
S.close();
