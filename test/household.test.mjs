// 0.6: a phone's apps are one device; the join screen knows who a code is for; the household owns what's made on
// the web page (every admin can change it, others what the share says); taking something away from someone takes
// it off their phones; the last change wins (and what it replaced is kept); leave on every app at once.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { makeServer } from '../src/server.mjs';
import { signingString } from '../src/auth.mjs';

let dir, server, base, declan, sarah, jess;
const req = async (method, path, { body, headers = {} } = {}) => {
  const r = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const type = r.headers.get('content-type') ?? '';
  return { status: r.status, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0], json: type.includes('json') ? await r.json() : null };
};
const as = (cookie) => (method, path, body) => req(method, path, { body, headers: { Cookie: cookie } });
function phone() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const p = { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'), id: null };
  p.call = (method, path, body) => {
    const bytes = body ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0);
    const t = String(Date.now());
    const n = randomBytes(18).toString('base64url');
    const s = sign('sha256', Buffer.from(signingString(method, path, t, n, bytes)), privateKey).toString('base64url');
    return fetch(base + path, { method, body: bytes.length ? bytes : undefined, headers: { Authorization: `PlentyConnect1 d=${p.id}, t=${t}, n=${n}, s=${s}`, 'Content-Type': 'application/json' } })
      .then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
  };
  return p;
}
const joinWith = async (code, { name, app, group, devName = 'Pixel 9' }) => {
  const p = phone();
  const j = await req('POST', '/api/v1/join', { body: { code, name, device: { name: devName, pub: p.pub, app, version: '0.6.0', group } } });
  assert.equal(j.status, 200, JSON.stringify(j.json));
  p.id = j.json.deviceId;
  p.join = j.json;
  return p;
};
const invite = async (person) => (await declan('POST', '/api/v1/web/invite', { person })).json.code;

let dTalk, dCal, sTodo, sNotes, jPhone;
const GROUP_D = 'a1b2c3d4e5f60718';
const GROUP_S = 'ffee00112233aabb';

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pc-house-'));
  ({ server } = makeServer({ dataDir: dir, env: { PLENTY_SETUP_CODE: 'ABCD-EFGH-IJKL' }, log: () => {}, timers: false }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const s = await req('POST', '/api/v1/setup', { body: { setupCode: 'ABCD-EFGH-IJKL', houseName: 'Plenty House', yourName: 'Declan', passphrase: 'bin night kettle reef' } });
  declan = as(s.cookie);
  await declan('PUT', '/api/v1/web/addresses', { home: '192.168.1.20:8787' });
  sarah = (await declan('POST', '/api/v1/web/people', { name: 'Sarah' })).json.person.id;
});
after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

test('the join screen learns who a code is for, without using it up', async () => {
  const code = await invite(sarah);
  const pv = await req('POST', '/api/v1/join/preview', { body: { code } });
  assert.equal(pv.status, 200);
  assert.equal(pv.json.house, 'Plenty House');
  assert.equal(pv.json.person.name, 'Sarah');
  assert.equal(pv.json.addresses.home, 'http://192.168.1.20:8787');
  assert.equal(pv.json.addresses.away, null);
  const open = await invite(null);
  assert.equal((await req('POST', '/api/v1/join/preview', { body: { code: open } })).json.person, null, 'a code for someone new asks for a name');
  assert.equal((await req('POST', '/api/v1/join/preview', { body: { code: 'nope' } })).status, 403);
  // still works afterwards
  sTodo = await joinWith(code, { app: 'todo', group: GROUP_S, devName: "Sarah's Galaxy" });
  assert.equal(sTodo.join.person.name, 'Sarah');
});

test("a phone's apps are one device, with the name it already has", async () => {
  dTalk = await joinWith(await invite((await declan('GET', '/api/v1/web/overview')).json.me.id), { app: 'talk', group: GROUP_D, devName: "Declan's Pixel" });
  // another app on the same phone joins with a join-once code
  const codes = await dTalk.call('POST', '/api/v1/join-codes', { apps: ['org.plentysoftware.calendar'] });
  const code = new URL(codes.json.codes['org.plentysoftware.calendar'].replace('plentyconnect://', 'http://x/')).searchParams.get('c');
  dCal = await joinWith(code, { app: 'calendar', group: GROUP_D, devName: 'Pixel 9' });
  assert.equal(dCal.join.deviceName, "Declan's Pixel", 'takes the name the phone already has');
  // the same phone ID on another server would group differently; on this one it's hashed, never stored as is
  const sNotesCode = (await sTodo.call('POST', '/api/v1/join-codes', { apps: ['org.plentysoftware.notes'] })).json.codes['org.plentysoftware.notes'];
  sNotes = await joinWith(new URL(sNotesCode.replace('plentyconnect://', 'http://x/')).searchParams.get('c'), { app: 'notes', group: GROUP_S });
  const u = await declan('GET', '/api/v1/web/users');
  assert.equal(u.status, 200);
  const d = u.json.users.find((x) => x.name === 'Declan');
  assert.equal(d.devices.length, 1, 'one device, two apps');
  assert.deepEqual(d.devices[0].apps.map((a) => a.app).sort(), ['calendar', 'talk']);
  assert.equal(d.devices[0].name, "Declan's Pixel");
  const s = u.json.users.find((x) => x.name === 'Sarah');
  assert.equal(s.devices.length, 1);
  assert.equal(s.devices[0].apps.length, 2);
  assert.ok(!JSON.stringify(u.json).includes(GROUP_D), "the phone's ID isn't shown");
  // hello says which apps are on this phone
  const h = await dCal.call('GET', `/api/v1/hello?app=calendar&version=0.6.0&group=${GROUP_D}`);
  assert.deepEqual(h.json.you.apps.map((a) => a.app).sort(), ['calendar', 'talk']);
  assert.equal(h.json.you.deviceName, "Declan's Pixel");
  // renaming the device renames every app on it
  await declan('PATCH', `/api/v1/web/devices/${dCal.id}`, { name: 'Work phone' });
  const u2 = await declan('GET', '/api/v1/web/users');
  assert.equal(u2.json.users.find((x) => x.name === 'Declan').devices[0].name, 'Work phone');
});

test('an older app without a group still shows, as its own device, until it says hello with one', async () => {
  const old = await joinWith(await invite(sarah), { app: 'calendar', devName: 'Old tablet' });
  let s = (await declan('GET', '/api/v1/web/users')).json.users.find((x) => x.name === 'Sarah');
  assert.equal(s.devices.length, 2);
  await old.call('GET', `/api/v1/hello?app=calendar&version=0.6.0&group=${GROUP_S}`);
  s = (await declan('GET', '/api/v1/web/users')).json.users.find((x) => x.name === 'Sarah');
  assert.equal(s.devices.length, 1, 'grouped once it says which phone it is');
  assert.equal(s.devices[0].apps.length, 3);
});

test('the household owns what admins make; every admin can change it, others what the share says', async () => {
  const cal = await declan('POST', '/api/v1/web/items/calendars', { name: 'Family', color: '#3a8f5c', share: 'household:view' });
  assert.equal(cal.status, 200, JSON.stringify(cal.json));
  assert.equal(cal.json.label, 'Everyone in the household (view only)');
  const list = await declan('POST', '/api/v1/web/items/todo', { name: 'Groceries', share: 'household' });
  const note = await declan('POST', '/api/v1/web/items/notes', { title: 'Wi-Fi', text: 'Network: plenty' });
  const fam = await declan('POST', '/api/v1/web/items/contacts', { name: 'Grandma', phones: ['0400 000 000'], share: 'household:view' });
  assert.equal(note.json.label, 'Everyone in the household (can edit)');
  // Sarah's phone sees them, with "household" as the owner
  const got = await sTodo.call('GET', '/api/v1/sync?c=calendars,todo,notes,contacts&since=0');
  const byId = Object.fromEntries(got.json.changes.map((c) => [c.id, c]));
  assert.equal(byId[cal.json.id].owner, 'household');
  assert.equal(byId[list.json.id].data.kind, 'list');
  assert.equal(byId[note.json.id].data.path, 'Household/Wi-Fi.md');
  assert.equal(byId[fam.json.id].data.family, true);
  // view-only: Sarah can't change the calendar or Grandma; she can change the list and the note
  const r1 = await sTodo.call('POST', '/api/v1/sync', { changes: [{ c: 'calendars', id: cal.json.id, base: byId[cal.json.id].rev, data: { name: 'Mine now' } }] });
  assert.equal(r1.json.results[0].error, 'view-only');
  const r2 = await sTodo.call('POST', '/api/v1/sync', { changes: [{ c: 'notes', id: note.json.id, base: byId[note.json.id].rev, data: { ...byId[note.json.id].data, text: 'Network: plenty, password on the fridge' } }] });
  assert.equal(r2.json.results[0].ok, true);
  // ...and, as it's the household's and shared "can change", delete a list but not re-share the calendar
  const r3 = await sTodo.call('POST', '/api/v1/sync', { changes: [{ c: 'calendars', id: cal.json.id, base: byId[cal.json.id].rev, share: 'private', data: { name: 'Family' } }] });
  assert.ok(r3.json.results[0].error);
  // an admin's phone can change and re-share it, and make household things itself
  const r4 = await dTalk.call('POST', '/api/v1/sync', { changes: [{ c: 'calendars', id: cal.json.id, base: byId[cal.json.id].rev, share: 'household', data: { name: 'Family', color: '#3A8F5C', kind: 'household' } }] });
  assert.equal(r4.json.results[0].ok, true, JSON.stringify(r4.json));
  const r5 = await dTalk.call('POST', '/api/v1/sync', { changes: [{ c: 'calendars', id: 'cal_madeonphone', owner: 'household', share: 'household:view', data: { name: 'Bins', color: '#112233', kind: 'household' } }] });
  assert.equal(r5.json.results[0].owner, 'household');
  // someone who isn't an admin asking for "household" just gets their own
  const r6 = await sTodo.call('POST', '/api/v1/sync', { changes: [{ c: 'calendars', id: 'cal_sarahs', owner: 'household', data: { name: 'Sarah' } }] });
  assert.equal(r6.json.results[0].owner, sarah);
  // a to-do on the household's can-change list, or an event in its calendar (once it can change), is the household's too
  const t = await sTodo.call('POST', '/api/v1/sync', { changes: [{ c: 'todo', id: 'item_on_groceries', owner: 'household', share: 'household', data: { list: 'Groceries', listId: list.json.id, title: 'Milk' } }] });
  assert.equal(t.json.results[0].owner, 'household');
  const ro = (await declan('POST', '/api/v1/web/items/calendars', { name: 'School', share: 'household:view' })).json.id;
  const t2 = await sTodo.call('POST', '/api/v1/sync', { changes: [{ c: 'events', id: 'ev_school', owner: 'household', share: 'household:view', data: { calendar: ro, title: 'Sneaky' } }] });
  assert.equal(t2.json.results[0].error, 'view-only', "School is view-only to her: she can't add to it");
  const t3 = await sTodo.call('POST', '/api/v1/sync', { changes: [{ c: 'events', id: 'ev_family', owner: 'household', share: 'household', data: { calendar: cal.json.id, title: 'Picnic' } }] });
  assert.equal(t3.json.results[0].owner, 'household', 'Family is "can change" now');
  // the web page can edit and lists them
  const pt = await declan('PATCH', `/api/v1/web/items/notes/${note.json.id}`, { text: 'changed on the web' });
  assert.equal(pt.status, 200);
  const l = await declan('GET', '/api/v1/web/list/notes');
  const it = l.json.items.find((x) => x.id === note.json.id);
  assert.equal(it.owner, 'The household');
  assert.equal(it.household, true);
});

test('household things stay when an admin is taken off', async () => {
  const dad = (await declan('POST', '/api/v1/web/people', { name: 'Dad' })).json.person.id;
  await declan('PATCH', `/api/v1/web/people/${dad}`, { admin: true, passphrase: 'dads own passphrase' });
  const dadWeb = as((await req('POST', '/api/v1/web/login', { body: { name: 'Dad', passphrase: 'dads own passphrase' } })).cookie);
  const made = await dadWeb('POST', '/api/v1/web/items/todo', { name: 'Shed', share: 'household' });
  assert.equal(made.status, 200);
  assert.equal((await declan('DELETE', `/api/v1/web/people/${dad}`)).status, 200);
  const g = await declan('GET', `/api/v1/web/items/todo/${made.json.id}`);
  assert.equal(g.status, 200);
  assert.equal(g.json.data.name, 'Shed');
});

test('taking a share away takes it off their phone', async () => {
  const made = await declan('POST', '/api/v1/web/items/notes', { title: 'Presents', text: 'For Sarah', share: 'household' });
  const before = await sTodo.call('GET', '/api/v1/sync?c=notes&since=0');
  const until = before.json.until;
  assert.ok(before.json.changes.some((c) => c.id === made.json.id));
  await declan('PATCH', `/api/v1/web/items/notes/${made.json.id}`, { share: 'private' });
  const after1 = await sTodo.call('GET', `/api/v1/sync?c=notes&since=${until}`);
  const gone = after1.json.changes.find((c) => c.id === made.json.id);
  assert.ok(gone, 'Sarah hears about it');
  assert.equal(gone.deleted, true);
  assert.equal(gone.data, null, 'and not what it says now');
  // a later change still doesn't show her, and a phone that missed the first one still hears
  await declan('PATCH', `/api/v1/web/items/notes/${made.json.id}`, { text: 'For Sarah: a kayak' });
  const missed = await sTodo.call('GET', `/api/v1/sync?c=notes&since=${until}`);
  const g2 = missed.json.changes.filter((c) => c.id === made.json.id);
  assert.equal(g2.length, 1);
  assert.equal(g2[0].deleted, true);
  assert.ok(!JSON.stringify(missed.json).includes('kayak'));
  // an admin still sees it (it's the household's)
  const d = await dTalk.call('GET', `/api/v1/sync?c=notes&since=${until}`);
  assert.equal(d.json.changes.find((c) => c.id === made.json.id).data.text, 'For Sarah: a kayak');
});

test('the last change wins, and what it replaced is kept', async () => {
  const id = 'note_lww_1';
  const a = await dTalk.call('POST', '/api/v1/sync', { changes: [{ c: 'todo', id, share: 'household', data: { list: 'House', title: 'Paint' } }] });
  const rev = a.json.results[0].rev;
  await sTodo.call('POST', '/api/v1/sync', { changes: [{ c: 'todo', id, base: rev, data: { list: 'House', title: 'Paint the fence' } }] });
  // an old app still gets told about the conflict
  const old = await dTalk.call('POST', '/api/v1/sync', { changes: [{ c: 'todo', id, base: rev, data: { list: 'House', title: 'Paint the shed' } }] });
  assert.equal(old.json.results[0].conflict, true);
  // a 0.6 app wins
  const now = await dTalk.call('POST', '/api/v1/sync', { lastWins: true, changes: [{ c: 'todo', id, base: rev, data: { list: 'House', title: 'Paint the shed' } }] });
  assert.equal(now.json.results[0].ok, true);
  assert.equal(now.json.results[0].replaced, true);
  const h = await dTalk.call('GET', `/api/v1/history/todo/${id}`);
  assert.equal(h.json.versions[0].data.title, 'Paint the fence', 'the change it replaced is in its versions');
  // view-only still can't win
  const cal = (await declan('POST', '/api/v1/web/items/calendars', { name: 'Locked', share: 'household:view' })).json.id;
  const v = await sTodo.call('POST', '/api/v1/sync', { lastWins: true, changes: [{ c: 'calendars', id: cal, base: 1, data: { name: 'x' } }] });
  assert.ok(v.json.results[0].conflict || v.json.results[0].error);
});

test('share words are the same everywhere', async () => {
  const s = await declan('GET', '/api/v1/web/shares');
  assert.deepEqual(s.json.choices.map((c) => c.label), ['Only admins', 'Everyone in the household (view only)', 'Everyone in the household (can change)']);
  await sTodo.call('POST', '/api/v1/sync', { changes: [{ c: 'notes', id: 'sarah_private', data: { path: 'a.txt', text: 'x' } }] });
  await sTodo.call('POST', '/api/v1/sync', { changes: [{ c: 'notes', id: 'sarah_shared', share: `people:${(await declan('GET', '/api/v1/web/overview')).json.me.id}:view`, data: { path: 'b.txt', text: 'x' } }] });
  const l = (await declan('GET', '/api/v1/web/list/notes')).json.items;
  assert.equal(l.find((x) => x.id === 'sarah_private').share, 'Only Sarah');
  assert.equal(l.find((x) => x.id === 'sarah_shared').share, 'Declan (view only)');
});

test('leave on all apps takes the whole phone off', async () => {
  jPhone = await joinWith(await invite(null), { name: 'Jess', app: 'talk', group: 'jessphone0001' });
  const c = (await jPhone.call('POST', '/api/v1/join-codes', { apps: ['org.plentysoftware.notes'] })).json.codes['org.plentysoftware.notes'];
  const j2 = await joinWith(new URL(c.replace('plentyconnect://', 'http://x/')).searchParams.get('c'), { app: 'notes', group: 'jessphone0001' });
  jess = jPhone.join.person.id;
  const l = await j2.call('POST', '/api/v1/leave', { all: true });
  assert.deepEqual(l.json.left.sort(), ['notes', 'talk']);
  assert.equal((await jPhone.call('GET', '/api/v1/hello')).status, 401);
  const u = (await declan('GET', '/api/v1/web/users')).json.users.find((x) => x.id === jess);
  assert.equal(u.devices.length, 0);
});

test('removing a device from the web page removes every app on it', async () => {
  const r = await declan('DELETE', `/api/v1/web/devices/${sNotes.id}`);
  assert.equal(r.json.apps, 3);
  assert.equal((await sTodo.call('GET', '/api/v1/hello')).status, 401);
});
