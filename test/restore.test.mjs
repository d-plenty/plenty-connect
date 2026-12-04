// 0.11: your own things come back after a reinstall or the new app ID (ConnectRestore).
//
// Before 0.11 a reinstalled app on the same phone was given its old device back, so it thought the old install's
// calendars were "made here", skipped them, and its own new ones (numbered from 1 again) wrote over them. Now each
// install says which it is: a new install gets a device of its own, the old one is marked replaced, and the new one
// moves the old one's things onto its own name with POST /api/v1/move.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pjoin } from 'node:path';
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { makeServer } from '../src/server.mjs';
import { signingString } from '../src/auth.mjs';

let dir, app, base, cookie, adminId;
const clock = Date.now();
const env = { PLENTY_SETUP_CODE: 'ABCD-EFGH-IJKL' };

const req = async (method, path, { body, headers = {}, raw } = {}) => {
  const r = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  const buf = Buffer.from(await r.arrayBuffer());
  let json = null;
  try {
    json = JSON.parse(buf.toString('utf8'));
  } catch {
    /* not JSON */
  }
  return { status: r.status, headers: r.headers, json, raw: buf };
};
const web = (method, path, body) => req(method, path, { body, headers: { Cookie: cookie, Origin: base } });

function phone() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const p = { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url') };
  p.call = (method, path, body) => {
    const bytes = body ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0);
    const t = String(clock);
    const n = randomBytes(18).toString('base64url');
    const s = sign('sha256', Buffer.from(signingString(method, path, t, n, bytes)), privateKey).toString('base64url');
    return req(method, path, { raw: bytes.length ? bytes : undefined, headers: { Authorization: `PlentyConnect1 d=${p.id}, t=${t}, n=${n}, s=${s}`, 'Content-Type': 'application/json' } });
  };
  p.callRaw = (method, path, bytes) => {
    const t = String(clock);
    const n = randomBytes(18).toString('base64url');
    const s = sign('sha256', Buffer.from(signingString(method, path, t, n, bytes)), privateKey).toString('base64url');
    return req(method, path, { raw: bytes.length ? bytes : undefined, headers: { Authorization: `PlentyConnect1 d=${p.id}, t=${t}, n=${n}, s=${s}`, 'Content-Type': 'audio/mp4' } });
  };
  p.pre = () => `${p.id.slice(0, 12)}.`;
  return p;
}
const newInstall = () => randomBytes(16).toString('base64url');

/** An app joining as [person] (null: someone new called [name]). */
async function join({ person = adminId, name, app: appKey = 'calendar', group = 'android-id-of-phone-1', install = newInstall() } = {}) {
  const inv = await web('POST', '/api/v1/web/invite', person ? { person } : {});
  const p = phone();
  const device = { pub: p.pub, name: 'Pixel 8', app: appKey, version: '0.11.0', group };
  if (install) device.install = install;
  const r = await req('POST', '/api/v1/join', { body: { code: inv.json.code, name, device } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  p.id = r.json.deviceId;
  p.person = r.json.person.id;
  p.install = install;
  p.joined = r.json;
  return p;
}
const send = async (p, changes) => (await p.call('POST', '/api/v1/sync', { lastWins: true, changes })).json.results;
const pull = async (p, c = 'calendars,events') => (await p.call('GET', `/api/v1/sync?c=${c}&since=0&limit=2000`)).json.changes;
const live = (changes) => changes.filter((c) => !c.deleted);
const move = async (p, moves) => p.call('POST', '/api/v1/move', { moves });

before(async () => {
  dir = mkdtempSync(pjoin(tmpdir(), 'pc-restore-'));
  app = makeServer({ dataDir: dir, env, log: process.env.DEBUG_LOG ? console.error : () => {}, timers: false, now: () => clock });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const r = await req('POST', '/api/v1/setup', { body: { setupCode: env.PLENTY_SETUP_CODE, houseName: 'Home', yourName: 'Sam', passphrase: 'bin night kettle reef' } });
  cookie = r.headers.get('set-cookie').split(';')[0];
  adminId = r.json.person.id;
  await web('PUT', '/api/v1/web/addresses', { home: 'http://192.168.1.5:8787' });
});
after(async () => {
  await new Promise((resolve) => app.server.close(resolve));
  app.store.close();
  rmSync(dir, { recursive: true, force: true });
});

/** The old install's calendars and events, as Plenty Calendar sends them (local ids from 1). */
async function oldCalendars(p) {
  const pre = p.pre();
  const res = await send(p, [
    { c: 'calendars', id: `${pre}1`, base: 0, data: { name: 'Local calendar', color: '#2E7D32', kind: 'own' } },
    { c: 'calendars', id: `${pre}2`, base: 0, data: { name: 'Work', color: '#1565C0', kind: 'own' } },
    { c: 'calendars', id: `${pre}3`, base: 0, data: { name: 'Medical', color: '#C62828', kind: 'own' } },
    { c: 'events', id: `${pre}10`, base: 0, data: { calendar: `${pre}2`, title: 'Night shift', start: clock, end: clock + 3600_000 } },
    { c: 'events', id: `${pre}11`, base: 0, data: { calendar: `${pre}3`, title: 'Check-up', start: clock, end: clock + 3600_000 } },
  ]);
  assert.ok(res.every((r) => r.ok), JSON.stringify(res));
}

test('a reinstall on the same phone gets a device of its own, and the old install is replaced, not "your other phone"', async () => {
  const old = await join();
  await oldCalendars(old);
  // uninstalled (nothing tells the server), installed again: a new install id, the same phone
  const fresh = await join();
  assert.notEqual(fresh.id, old.id, 'a reinstall never gets the old install\'s device (it would write over its things)');
  // the old install's key stops working, with words that say why
  const r = await old.call('GET', '/api/v1/hello?app=calendar');
  assert.equal(r.status, 401);
  assert.equal(r.json.error, 'replaced');
  // it isn't one of the phone's apps any more, and isn't in the web page's phones
  const hello = (await fresh.call('GET', '/api/v1/hello?app=calendar')).json;
  assert.equal(hello.you.prefix, fresh.pre());
  assert.equal(hello.you.apps.filter((a) => a.app === 'calendar').length, 1);
  const ov = (await web('GET', '/api/v1/web/overview')).json;
  assert.ok(!ov.phones.some((d) => d.id === old.id));
  // and the new install is told where its things are
  assert.equal(fresh.joined.restore.length, 1);
  assert.deepEqual(
    { prefix: fresh.joined.restore[0].prefix, replaced: fresh.joined.restore[0].replaced, samePhone: fresh.joined.restore[0].samePhone, records: fresh.joined.restore[0].records },
    { prefix: old.pre(), replaced: true, samePhone: true, records: 5 },
  );
  assert.deepEqual(hello.restore.map((x) => x.prefix), [old.pre()]);
});

test('moving takes the old install\'s things over: events follow their calendar, and the same calendar made again merges', async () => {
  const old = await join({ group: 'android-id-2-xyz' });
  await oldCalendars(old);
  const fresh = await join({ group: 'android-id-2-xyz' });
  const op = old.pre();
  const np = fresh.pre();
  // the new install made its own "Local calendar" (local id 1) before it restored
  await send(fresh, [{ c: 'calendars', id: `${np}1`, base: 0, data: { name: 'Local calendar', color: '#2E7D32', kind: 'own' } }]);
  // ConnectRestore: parents first. The app made Work and Medical again as local 2 and 3, and says its Local calendar is the same one
  const r = await move(fresh, [
    { c: 'calendars', from: `${op}1`, to: `${np}1` },
    { c: 'calendars', from: `${op}2`, to: `${np}2` },
    { c: 'calendars', from: `${op}3`, to: `${np}7` },
  ]);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.results.map((x) => [x.ok, x.merged]), [[true, true], [true, false], [true, false]]);
  // the events inside now name the new calendars, before the app moves them too
  let all = live(await pull(fresh));
  assert.equal(all.find((c) => c.id === `${op}10`).data.calendar, `${np}2`);
  assert.equal(all.find((c) => c.id === `${op}11`).data.calendar, `${np}7`);
  const r2 = await move(fresh, [
    { c: 'events', from: `${op}10`, to: `${np}100` },
    { c: 'events', from: `${op}11`, to: `${np}101` },
  ]);
  assert.ok(r2.json.results.every((x) => x.ok));
  all = live(await pull(fresh)).filter((c) => c.id.startsWith(np) || c.id.startsWith(op));
  // one of everything, all on the new install's name: no duplicate "Local calendar"
  assert.deepEqual(all.filter((c) => c.c === 'calendars').map((c) => c.data.name).sort(), ['Local calendar', 'Medical', 'Work']);
  assert.ok(all.every((c) => c.id.startsWith(np)), JSON.stringify(all.map((c) => c.id)));
  assert.equal(all.find((c) => c.id === `${np}100`).data.calendar, `${np}2`);
  // the old ones are gone for every phone that had them
  const gone = (await pull(fresh)).filter((c) => c.deleted).map((c) => c.id);
  for (const id of [`${op}1`, `${op}2`, `${op}3`, `${op}10`, `${op}11`]) assert.ok(gone.includes(id), id);
  // nothing left to take over from that install (the first test's old install, on another phone, still is)
  const left = (await fresh.call('GET', '/api/v1/hello?app=calendar')).json.restore;
  assert.ok(!left.some((x) => x.prefix === op), JSON.stringify(left));
  assert.ok(left.every((x) => !x.samePhone));
});

test('a moved note keeps its history; sharing, calendar links and meals that use a recipe come along', async () => {
  const old = await join({ app: 'notes', group: 'android-id-3-xyz' });
  const op = old.pre();
  await send(old, [{ c: 'notes', id: `${op}5`, base: 0, data: { path: 'This is a test.md', text: 'one' } }]);
  const res = await send(old, [{ c: 'notes', id: `${op}5`, base: 0, data: { path: 'This is a test.md', text: 'two' } }]);
  assert.ok(res[0].ok);
  const fresh = await join({ app: 'notes', group: 'android-id-3-xyz' });
  const np = fresh.pre();
  const r = await move(fresh, [{ c: 'notes', from: `${op}5`, to: `${np}1` }]);
  assert.ok(r.json.results[0].ok, JSON.stringify(r.json));
  const note = live(await pull(fresh, 'notes')).find((c) => c.id === `${np}1`);
  assert.equal(note.data.text, 'two');
  const hist = (await fresh.call('GET', `/api/v1/history/notes/${np}1`)).json;
  assert.ok(JSON.stringify(hist).includes('"one"'), JSON.stringify(hist));

  // recipes: the meal plan follows
  const rold = await join({ app: 'recipes', group: 'android-id-3-xyz' });
  const rp = rold.pre();
  await send(rold, [
    { c: 'recipes', id: `${rp}9`, base: 0, share: 'household', data: { name: 'Pumpkin soup' } },
    { c: 'mealplan', id: `${rp}m1`, base: 0, share: 'household', data: { day: '2026-12-05', slot: 'dinner', recipe: `${rp}9` } },
  ]);
  const rnew = await join({ app: 'recipes', group: 'android-id-3-xyz' });
  await move(rnew, [{ c: 'recipes', from: `${rp}9`, to: `${rnew.pre()}1` }]);
  const meals = live(await pull(rnew, 'mealplan,recipes'));
  assert.equal(meals.find((c) => c.id === `${rp}m1`).data.recipe, `${rnew.pre()}1`);
  assert.equal(meals.find((c) => c.id === `${rnew.pre()}1`).share, 'household', 'sharing comes along');
});

test('moving is only for your own things, from your old installs and phones, onto your own name', async () => {
  const mine = await join({ app: 'places', group: 'android-id-4-xyz' });
  await send(mine, [{ c: 'places', id: `${mine.pre()}1`, base: 0, share: 'household', data: { name: 'Home' } }]);
  const other = await join({ person: null, name: 'Robin', app: 'places', group: 'android-id-robin' });
  await send(other, [{ c: 'places', id: `${other.pre()}1`, base: 0, share: 'household', data: { name: 'Robin\'s work' } }]);
  const fresh = await join({ app: 'places', group: 'android-id-4-xyz' });
  const np = fresh.pre();
  const results = (await move(fresh, [
    // someone else's, shared with you: not yours to take
    { c: 'places', from: `${other.pre()}1`, to: `${np}50` },
    // onto someone else's name
    { c: 'places', from: `${mine.pre()}1`, to: `${other.pre()}9` },
    // not there
    { c: 'places', from: `${mine.pre()}404`, to: `${np}51` },
    { c: 'nope', from: `${mine.pre()}1`, to: `${np}52` },
  ])).json.results;
  assert.deepEqual(results.map((x) => x.error), ['not-yours', 'bad', 'gone', 'bad']);

  // a phone of yours that's still on the server is a phone of its own: its things stay its own
  const second = await join({ app: 'places', group: 'android-id-5-xyz' });
  await send(second, [{ c: 'places', id: `${second.pre()}1`, base: 0, data: { name: 'Gym' } }]);
  assert.equal((await move(fresh, [{ c: 'places', from: `${second.pre()}1`, to: `${np}53` }])).json.results[0].error, 'not-yours');
  // once that phone is removed, a new phone can take its things over (the person's old phone)
  await web('DELETE', `/api/v1/web/phones/${second.id}`);
  const h = (await fresh.call('GET', '/api/v1/hello?app=places')).json;
  const src = h.restore.find((x) => x.prefix === second.pre());
  assert.ok(src, JSON.stringify(h.restore));
  assert.equal(src.samePhone, false);
  assert.ok((await move(fresh, [{ c: 'places', from: `${second.pre()}1`, to: `${np}53` }])).json.results[0].ok);
});

test('the same install joining again (it left) gets its old device back; a phone from before 0.11 is treated as before', async () => {
  const install = newInstall();
  const a = await join({ app: 'wallet', group: 'android-id-6-xyz', install });
  assert.equal((await a.call('POST', '/api/v1/leave', {})).status, 200);
  const b = await join({ app: 'wallet', group: 'android-id-6-xyz', install });
  assert.equal(b.id, a.id, 'the same install keeps its name: what it sent is still its own');
  assert.deepEqual(b.joined.restore, []);

  // an app from before 0.11 doesn't say which install it is: it gets its old device back as in 0.9.1
  const c = await join({ app: 'clock', group: 'android-id-7-xyz', install: null });
  await c.call('POST', '/api/v1/leave', {});
  const d = await join({ app: 'clock', group: 'android-id-7-xyz', install: null });
  assert.equal(d.id, c.id);
});

test('a reinstall that joined on 0.10 (two devices for one app on one phone) is sorted out when the 0.11 app says hello', async () => {
  const old = await join({ app: 'maps', group: 'android-id-8-xyz', install: null });
  await send(old, [{ c: 'places', id: `${old.pre()}1`, base: 0, data: { name: 'Home' } }]);
  // 0.10: the reinstall joined as a second device, both still on the server
  const fresh = await join({ app: 'maps', group: 'android-id-8-xyz', install: null });
  assert.notEqual(fresh.id, old.id);
  assert.equal((await old.call('GET', '/api/v1/hello?app=maps')).status, 200);
  // the updated app says which install it is: the older device is replaced
  const h = (await fresh.call('GET', `/api/v1/hello?app=maps&install=${newInstall()}`)).json;
  assert.deepEqual(h.restore.map((x) => [x.prefix, x.replaced, x.samePhone]), [[old.pre(), true, true]]);
  assert.equal((await old.call('GET', '/api/v1/hello?app=maps')).json.error, 'replaced');
});

test('0.11.1: anything deleted is kept for 30 days and can be put back from the web page', async () => {
  const ph = await join({ app: 'clock', group: 'android-id-kept-xyz' });
  const pre = ph.pre();
  // an alarm (no history of its own), a calendar with an event, and a calendar link event (not kept)
  await send(ph, [
    { c: 'alarms', id: 'alarm-uuid-1', base: 0, data: { kind: 'alarm', hour: 5, minute: 45, label: 'Work' } },
    { c: 'calendars', id: `${pre}c1`, base: 0, data: { name: 'Leave', kind: 'own' } },
    { c: 'events', id: `${pre}e1`, base: 0, data: { calendar: `${pre}c1`, title: 'Holidays' } },
  ]);
  const cur = live(await pull(ph, 'alarms,calendars,events'));
  const rev = (id) => cur.find((c) => c.id === id).rev;
  // deleted by the phone, the ordinary way (base = its rev, no conflict)
  const res = await send(ph, [
    { c: 'events', id: `${pre}e1`, base: rev(`${pre}e1`), deleted: true },
    { c: 'calendars', id: `${pre}c1`, base: rev(`${pre}c1`), deleted: true },
    { c: 'alarms', id: 'alarm-uuid-1', base: rev('alarm-uuid-1'), deleted: true },
  ]);
  assert.ok(res.every((r) => r.ok), JSON.stringify(res));
  const list = (await web('GET', '/api/v1/web/deleted')).json;
  assert.equal(list.days, 30);
  const names = list.items.map((i) => `${i.c}:${i.name}`);
  for (const n of ['alarms:Work', 'calendars:Leave', 'events:Holidays']) assert.ok(names.includes(n), `${n} in ${names}`);
  assert.equal(list.items.find((i) => i.c === 'alarms').by, 'Pixel 8 (clock)');
  // putting the event back brings its calendar back too
  const back = (await web('POST', '/api/v1/web/deleted/restore', { c: 'events', id: `${pre}e1` })).json;
  assert.deepEqual(back.back.map((b) => b.c), ['calendars', 'events']);
  const after = live(await pull(ph, 'alarms,calendars,events'));
  assert.equal(after.find((c) => c.id === `${pre}e1`).data.title, 'Holidays');
  assert.equal(after.find((c) => c.id === `${pre}c1`).data.name, 'Leave');
  assert.ok((await web('POST', '/api/v1/web/deleted/restore', { c: 'alarms', id: 'alarm-uuid-1' })).json.ok);
  assert.equal(live(await pull(ph, 'alarms')).find((c) => c.id === 'alarm-uuid-1').data.label, 'Work');
  // gone from the list once back; something never kept says so
  assert.ok(!(await web('GET', '/api/v1/web/deleted')).json.items.some((i) => i.id === 'alarm-uuid-1'));
  assert.equal((await web('POST', '/api/v1/web/deleted/restore', { c: 'alarms', id: 'never-was' })).status, 404);
});

test('0.11.1: written over by another phone keeps the old copy; ordinary edits from the same phone don\'t pile up', async () => {
  const a = await join({ app: 'todo', group: 'android-id-over-a' });
  const b = await join({ app: 'todo', group: 'android-id-over-b' });
  await send(a, [{ c: 'todo', id: 'item-1', base: 0, data: { title: 'Milk' } }]);
  let r = live(await pull(a, 'todo')).find((c) => c.id === 'item-1').rev;
  await send(a, [{ c: 'todo', id: 'item-1', base: r, data: { title: 'Milk x2' } }]);
  r = live(await pull(a, 'todo')).find((c) => c.id === 'item-1').rev;
  // another phone's copy goes over it
  await send(b, [{ c: 'todo', id: 'item-1', base: r, data: { title: 'Bread' } }]);
  const h = (await a.call('GET', '/api/v1/history/todo/item-1')).json;
  const kept = JSON.stringify(h);
  assert.ok(kept.includes('Milk x2'), kept);
  assert.ok(!kept.includes('"Milk"'), 'the same phone changing its own thing keeps no copy');
});

test('0.11.1: putting back a list brings back the to-dos that were deleted with it', async () => {
  const ph = await join({ app: 'todo', group: 'android-id-list-back' });
  const pre = ph.pre();
  await send(ph, [
    { c: 'todo', id: `${pre}L`, base: 0, data: { kind: 'list', name: 'Hardware' } },
    { c: 'todo', id: `${pre}1`, base: 0, data: { listId: `${pre}L`, title: 'Screws' } },
    { c: 'todo', id: `${pre}2`, base: 0, data: { listId: `${pre}L`, title: 'Paint' } },
  ]);
  const cur = live(await pull(ph, 'todo'));
  const rev = (id) => cur.find((c) => c.id === id).rev;
  await send(ph, [`${pre}1`, `${pre}2`, `${pre}L`].map((id) => ({ c: 'todo', id, base: rev(id), deleted: true })));
  const back = (await web('POST', '/api/v1/web/deleted/restore', { c: 'todo', id: `${pre}L` })).json.back;
  assert.deepEqual(back.map((b) => b.id).sort(), [`${pre}1`, `${pre}2`, `${pre}L`].sort());
  assert.deepEqual(live(await pull(ph, 'todo')).filter((c) => c.id.startsWith(pre)).map((c) => c.data.title ?? c.data.name).sort(), ['Hardware', 'Paint', 'Screws']);
});

test('Music: song finds come back on a new install, can be removed, and go with the person', async () => {
  const a = await join({ app: 'music', group: 'android-id-music-1' });
  for (const f of [
    { title: 'Flame Trees', artist: 'Cold Chisel', at: 1000, by: 'listen', cover: 'https://coverartarchive.org/x.jpg' },
    { title: 'Khe Sanh', artist: 'Cold Chisel', at: 2000, by: 'listen', cover: 'javascript:alert(1)' },
  ]) assert.equal((await a.call('POST', '/api/v1/music/finds', f)).status, 200);
  const b = await join({ app: 'music', group: 'android-id-music-2' });
  const finds = (await b.call('GET', '/api/v1/music/finds')).json.finds;
  assert.deepEqual(finds.map((f) => f.title), ['Khe Sanh', 'Flame Trees']);
  assert.equal(finds.find((f) => f.title === 'Flame Trees').cover, 'https://coverartarchive.org/x.jpg');
  assert.equal(finds.find((f) => f.title === 'Khe Sanh').cover, '', 'only http and https covers are kept');
  assert.equal((await b.call('POST', '/api/v1/music/finds/remove', { finds: [{ at: 2000, title: 'Khe Sanh' }] })).json.removed, 1);
  assert.deepEqual((await a.call('GET', '/api/v1/music/finds')).json.finds.map((f) => f.title), ['Flame Trees']);
  // someone else's finds are their own
  const robin = await join({ person: null, name: 'Robin M', app: 'music', group: 'android-id-music-robin' });
  assert.deepEqual((await robin.call('GET', '/api/v1/music/finds')).json.finds, []);
  await robin.call('POST', '/api/v1/music/finds', { title: 'Their song', artist: 'Them', at: 5 });
  // the admin's download has them; deleting Robin for good takes them away
  const dl = await fetch(`${base}/api/v1/web/download/music?person=${robin.person}`, { headers: { Cookie: cookie, Origin: base } });
  assert.ok((await dl.text()).includes('Their song'));
  await web('DELETE', `/api/v1/web/people/${robin.person}`);
  assert.equal((await web('DELETE', `/api/v1/web/people/${robin.person}?now=1`)).status, 200);
  const all = await (await fetch(`${base}/api/v1/web/download/music`, { headers: { Cookie: cookie, Origin: base } })).json();
  assert.ok(!JSON.stringify(all).includes('Their song'));
});

test('a file over the limit is answered 413 too-big, not a dropped connection', async () => {
  const ph = await join({ app: 'recorder', group: 'android-id-too-big' });
  const big = Buffer.alloc(51 * 1024 * 1024, 7);
  const r = await ph.callRaw('PUT', '/api/v1/files', big);
  assert.equal(r.status, 413);
  assert.equal(r.json.error, 'too-big');
});

test('0.12: a big file goes up in pieces, carries on after a dropped connection, and comes down in parts', async () => {
  const { createHash } = await import('node:crypto');
  const ph = await join({ app: 'recorder', group: 'android-id-big-file' });
  const P = 4 * 1024 * 1024;
  const file = randomBytes(2 * P + 12345);
  const sha = createHash('sha256').update(file).digest('base64url');
  let st = (await ph.call('POST', '/api/v1/uploads', { size: file.length, sha, type: 'audio/mp4' })).json;
  assert.equal(st.offset, 0);
  assert.equal(st.piece, P);
  // first piece goes up, then the connection drops
  assert.deepEqual((await ph.callRaw('PUT', `/api/v1/uploads/${st.id}?offset=0`, file.subarray(0, P))).json, { offset: P, done: false });
  // later (or after a restart of the app): where did it get to? the same upload, carrying on
  st = (await ph.call('POST', '/api/v1/uploads', { size: file.length, sha, type: 'audio/mp4' })).json;
  assert.equal(st.offset, P);
  assert.equal((await ph.call('GET', `/api/v1/uploads/${st.id}`)).json.offset, P);
  // a piece sent again, or out of order, says where to carry on from
  const again = await ph.callRaw('PUT', `/api/v1/uploads/${st.id}?offset=0`, file.subarray(0, P));
  assert.equal(again.status, 409);
  assert.equal(again.json.offset, P);
  // someone else's phone can't add to it
  const other = await join({ person: null, name: 'Robin B', app: 'recorder', group: 'android-id-big-other' });
  assert.equal((await other.callRaw('PUT', `/api/v1/uploads/${st.id}?offset=${P}`, file.subarray(P, 2 * P))).status, 404);
  await ph.callRaw('PUT', `/api/v1/uploads/${st.id}?offset=${P}`, file.subarray(P, 2 * P));
  const last = (await ph.callRaw('PUT', `/api/v1/uploads/${st.id}?offset=${2 * P}`, file.subarray(2 * P))).json;
  assert.deepEqual(last, { offset: file.length, done: true, hash: sha });
  // sending it again: the server has it already
  assert.equal((await ph.call('POST', '/api/v1/uploads', { size: file.length, sha })).json.done, true);
  // a recording that uses it, then it comes down in parts (and whole, being under 48 MB)
  await send(ph, [{ c: 'recordings', id: 'rec-big-1', base: 0, data: { name: 'Long one', file: sha, ext: 'm4a', size: file.length } }]);
  const info = (await ph.call('GET', `/api/v1/files/${sha}/info`)).json;
  assert.equal(info.size, file.length);
  const parts = [];
  for (let off = 0; off < file.length; off += 3_000_000) parts.push(Buffer.from((await ph.callRaw('GET', `/api/v1/files/${sha}?offset=${off}&length=3000000`, Buffer.alloc(0))).raw));
  assert.ok(Buffer.concat(parts).equals(file), 'the parts make the same file');
  assert.ok(Buffer.from((await ph.callRaw('GET', `/api/v1/files/${sha}`, Buffer.alloc(0))).raw).equals(file));
  // and someone else's phone can't, until something they can see uses it
  assert.equal((await other.call('GET', `/api/v1/files/${sha}/info`)).status, 404);
});

test('0.12: an upload whose pieces don\'t match its SHA-256 is refused and starts again', async () => {
  const ph = await join({ app: 'recorder', group: 'android-id-big-bad' });
  const size = 5 * 1024 * 1024;
  const st = (await ph.call('POST', '/api/v1/uploads', { size, sha: 'A'.repeat(43) })).json;
  await ph.callRaw('PUT', `/api/v1/uploads/${st.id}?offset=0`, randomBytes(4 * 1024 * 1024));
  const r = await ph.callRaw('PUT', `/api/v1/uploads/${st.id}?offset=${4 * 1024 * 1024}`, randomBytes(1024 * 1024));
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'checksum');
  assert.equal((await ph.call('GET', `/api/v1/uploads/${st.id}`)).status, 404);
});
