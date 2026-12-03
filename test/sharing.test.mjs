import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { makeServer } from '../src/server.mjs';
import { signingString } from '../src/auth.mjs';

let dir, server, base, declan, sarah, dad, mum, fetched = [];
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


let d, s, da, mu;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pc-share-'));
  const fetchFn = async (url, opts) => {
    fetched.push({ url, opts });
    return new Response('{"status":"started"}', { status: 200 });
  };
  ({ server } = makeServer({ dataDir: dir, env: { PLENTY_SETUP_CODE: 'ABCD-EFGH-IJKL', PLENTY_UPDATE_TOKEN: 'a-long-enough-update-token-1234' }, log: () => {}, timers: false, fetchFn }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const st = await req('POST', '/api/v1/setup', { body: { setupCode: 'ABCD-EFGH-IJKL', houseName: 'Plenty House', yourName: 'Declan', passphrase: 'bin night kettle reef' } });
  declan = as(st.cookie);
  await declan('PUT', '/api/v1/web/addresses', { home: '192.168.1.20:8787', away: 'connect.example.com' });
  sarah = (await declan('POST', '/api/v1/web/people', { name: 'Sarah' })).json.person.id;
  dad = (await declan('POST', '/api/v1/web/people', { name: 'Dad' })).json.person.id;
  mum = (await declan('POST', '/api/v1/web/people', { name: 'Mum' })).json.person.id;
  const me = (await declan('GET', '/api/v1/web/overview')).json.me.id;
  d = await joinWith(await invite(me), { app: 'calendar', group: 'aaaabbbbccccdddd' });
  s = await joinWith(await invite(sarah), { app: 'calendar', group: 'bbbbccccddddeeee' });
  da = await joinWith(await invite(dad), { app: 'calendar', group: 'ccccddddeeeeffff' });
  mu = await joinWith(await invite(mum), { app: 'calendar', group: 'ddddeeeeffff0000' });
});
after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const sync = (p, changes) => p.call('POST', '/api/v1/sync', { lastWins: true, changes });
const seen = async (p, colls) => {
  const r = await p.call('GET', `/api/v1/sync?c=${colls}&since=0`);
  const live = {};
  for (const c of r.json.changes) {
    if (c.deleted) delete live[c.id];
    else live[c.id] = c;
  }
  return live;
};

test('a calendar shared with some people, each with their own rights', async () => {
  const share = `people:${sarah}=edit,${dad}=view`;
  const r = await sync(d, [
    { c: 'calendars', id: 'cal_work', share, data: { name: 'Work', color: '#123456', kind: 'own' } },
    { c: 'events', id: 'ev_shift', share: 'private', data: { calendar: 'cal_work', title: 'Night shift', start: 1764900000000, end: 1764930000000 } },
  ]);
  assert.ok(r.json.results.every((x) => x.ok), JSON.stringify(r.json));
  assert.equal(r.json.results[0].share, share);
  assert.equal(r.json.results[1].share, share, 'an event is shared the way its calendar is, whatever the phone said');
  // Sarah and Dad see it, Mum doesn't
  assert.ok((await seen(s, 'calendars,events')).ev_shift);
  assert.ok((await seen(da, 'calendars,events')).ev_shift);
  const m = await seen(mu, 'calendars,events');
  assert.equal(m.cal_work, undefined);
  assert.equal(m.ev_shift, undefined);
  // Sarah can edit: her new event is Declan's (it's in his calendar), shared the same way
  const add = await sync(s, [{ c: 'events', id: 'ev_dinner', share: 'private', data: { calendar: 'cal_work', title: 'Dinner after', start: 1764930000000 } }]);
  assert.equal(add.json.results[0].ok, true, JSON.stringify(add.json));
  const me = (await declan('GET', '/api/v1/web/overview')).json.me.id;
  assert.equal(add.json.results[0].owner, me);
  assert.equal(add.json.results[0].share, share);
  assert.ok((await seen(d, 'events')).ev_dinner, "it comes to Declan's phone");
  const ch = await sync(s, [{ c: 'events', id: 'ev_shift', data: { calendar: 'cal_work', title: 'Night shift (swapped)', start: 1764900000000 } }]);
  assert.equal(ch.json.results[0].ok, true);
  // Dad can only view: no adding, changing or deleting
  assert.equal((await sync(da, [{ c: 'events', id: 'ev_dad', data: { calendar: 'cal_work', title: 'Dad was here' } }])).json.results[0].error, 'view-only');
  const dadChange = (await sync(da, [{ c: 'events', id: 'ev_shift', data: { calendar: 'cal_work', title: 'Changed by Dad' } }])).json.results[0];
  assert.notEqual(dadChange.ok, true, 'his change is turned down (he gets the current one back)');
  assert.notEqual((await sync(da, [{ c: 'events', id: 'ev_shift', deleted: true }])).json.results[0].ok, true);
  assert.equal((await seen(d, 'events')).ev_shift.data.title, 'Night shift (swapped)');
  // Sarah can edit, so she can delete what's in it too (not the calendar itself)
  const tmp = await sync(d, [{ c: 'events', id: 'ev_tmp', data: { calendar: 'cal_work', title: 'Maybe', start: 1764940000000 } }]);
  const gone = await sync(s, [{ c: 'events', id: 'ev_tmp', base: tmp.json.results[0].rev, deleted: true }]);
  assert.equal(gone.json.results[0].ok, true, JSON.stringify(gone.json));
  // nobody but Declan changes who it's shared with, or deletes the calendar
  assert.equal((await sync(s, [{ c: 'calendars', id: 'cal_work', share: 'household', data: { name: 'Work' } }])).json.results[0].error, 'not-owner');
  assert.equal((await sync(s, [{ c: 'calendars', id: 'cal_work', deleted: true }])).json.results[0].error, 'not-owner');
  // Mum can't touch it
  assert.ok((await sync(mu, [{ c: 'events', id: 'ev_shift', data: { calendar: 'cal_work', title: 'x' } }])).json.results[0].error);
  // the web page says who in words
  const l = await declan('GET', '/api/v1/web/list/calendars');
  assert.equal(l.json.items.find((x) => x.id === 'cal_work').share, 'Sarah (can edit), Dad (view only)');
});

test('re-sharing a calendar re-shares its events: everyone can see, Sarah can still edit', async () => {
  const r = await sync(d, [{ c: 'calendars', id: 'cal_work', share: `household:view;${sarah}=edit`, data: { name: 'Work', color: '#123456', kind: 'own' } }]);
  assert.equal(r.json.results[0].ok, true, JSON.stringify(r.json));
  const m = await seen(mu, 'calendars,events');
  assert.ok(m.cal_work && m.ev_shift && m.ev_dinner, 'Mum sees the calendar and its events now');
  assert.equal((await sync(mu, [{ c: 'events', id: 'ev_mum', data: { calendar: 'cal_work', title: 'Mum' } }])).json.results[0].error, 'view-only');
  assert.equal((await sync(s, [{ c: 'events', id: 'ev_sarah2', data: { calendar: 'cal_work', title: 'Sarah again' } }])).json.results[0].ok, true);
  // back to just Declan: everyone else's phones drop it
  await sync(d, [{ c: 'calendars', id: 'cal_work', share: 'private', data: { name: 'Work', color: '#123456', kind: 'own' } }]);
  const sx = await seen(s, 'calendars,events');
  assert.equal(sx.cal_work, undefined);
  assert.equal(sx.ev_shift, undefined);
  assert.equal(sx.ev_sarah2, undefined);
});

test('the old way of writing shares still works, and is tidied', async () => {
  const r = await sync(d, [{ c: 'todo', id: 'list_shop', share: `people:${sarah},${dad}:view`, data: { kind: 'list', name: 'Shopping' } }]);
  assert.equal(r.json.results[0].share, `people:${sarah}=view,${dad}=view`);
  const r2 = await sync(d, [{ c: 'todo', id: 'list_shop', share: `people:${sarah}=edit,${dad}=view`, data: { kind: 'list', name: 'Shopping' } }]);
  assert.equal(r2.json.results[0].share, `people:${sarah}=edit,${dad}=view`);
  // a to-do on it from Sarah: Declan's, shared like the list; Dad can't add
  assert.equal((await sync(s, [{ c: 'todo', id: 'item_milk', data: { listId: 'list_shop', title: 'Milk' } }])).json.results[0].share, `people:${sarah}=edit,${dad}=view`);
  assert.equal((await sync(da, [{ c: 'todo', id: 'item_beer', data: { listId: 'list_shop', title: 'Beer' } }])).json.results[0].error, 'view-only');
  // someone who isn't on the server can't be shared with
  assert.equal((await sync(d, [{ c: 'todo', id: 'list_x', share: 'people:nobody=edit', data: { kind: 'list', name: 'X' } }])).json.results[0].error, 'share');
});

test('a note on its own, and a folder of notes, each shared their own way', async () => {
  const r = await sync(d, [
    { c: 'notes', id: 'note_wifi', share: `people:${sarah}=view`, data: { path: 'Home/Wi-Fi.md', text: 'plenty' } },
    { c: 'notes', id: 'fold_baby', share: `people:${sarah}=edit,${mum}=view`, data: { kind: 'folder', name: 'Baby' } },
    { c: 'notes', id: 'note_names', data: { folder: 'fold_baby', path: 'Baby/Names.md', text: 'Ideas' } },
  ]);
  assert.ok(r.json.results.every((x) => x.ok), JSON.stringify(r.json));
  assert.equal(r.json.results[2].share, `people:${sarah}=edit,${mum}=view`, 'a note in a shared folder is shared like the folder');
  const m = await seen(mu, 'notes');
  assert.ok(m.note_names && m.fold_baby);
  assert.equal(m.note_wifi, undefined);
  assert.notEqual((await sync(s, [{ c: 'notes', id: 'note_wifi', data: { path: 'Home/Wi-Fi.md', text: 'changed' } }])).json.results[0].ok, true);
  assert.equal((await sync(s, [{ c: 'notes', id: 'note_names', data: { folder: 'fold_baby', path: 'Baby/Names.md', text: 'Ideas, and more' } }])).json.results[0].ok, true);
});

test('a calendar link anyone can subscribe to: view only, and it can be turned off', async () => {
  await sync(d, [
    { c: 'calendars', id: 'cal_roster', data: { name: 'Roster', color: '#334455', kind: 'own' } },
    { c: 'events', id: 'ev_r1', data: { calendar: 'cal_roster', title: 'Day shift', start: Date.UTC(2026, 11, 7, 22), end: Date.UTC(2026, 11, 8, 6), repeatInterval: 604800, repeatLimit: -4 } },
  ]);
  // only the owner can make it
  assert.equal((await s.call('POST', '/api/v1/feeds/calendars/cal_roster', {})).status, 403);
  const f = await d.call('POST', '/api/v1/feeds/calendars/cal_roster', {});
  assert.equal(f.status, 200, JSON.stringify(f.json));
  assert.match(f.json.url, /^https:\/\/connect\.example\.com\/api\/v1\/feed\/[A-Za-z0-9_-]{32}\.ics$/);
  assert.match(f.json.webcal, /^webcal:/);
  const path = new URL(f.json.url).pathname;
  const got = await fetch(base + path);
  assert.equal(got.status, 200);
  assert.match(got.headers.get('content-type'), /text\/calendar/);
  const body = await got.text();
  assert.match(body, /X-WR-CALNAME:Roster/);
  assert.match(body, /SUMMARY:Day shift/);
  assert.match(body, /RRULE:FREQ=WEEKLY;COUNT=4/);
  // asking again gives the same link; a new one turns the old one off
  assert.equal((await d.call('POST', '/api/v1/feeds/calendars/cal_roster', {})).json.token, f.json.token);
  const renewed = await d.call('POST', '/api/v1/feeds/calendars/cal_roster', { renew: true });
  assert.notEqual(renewed.json.token, f.json.token);
  assert.equal((await fetch(base + path)).status, 404);
  assert.equal((await d.call('DELETE', '/api/v1/feeds/calendars/cal_roster')).json.ok, true);
  assert.equal((await fetch(base + new URL(renewed.json.url).pathname)).status, 404);
  assert.equal((await fetch(base + '/api/v1/feed/' + 'x'.repeat(32) + '.ics')).status, 404);
});

test('ID cards stay private even inside the new sharing', async () => {
  const r = await sync(d, [{ c: 'wallet', id: 'w_lic', share: `people:${sarah}=edit`, data: { kind: 'id', name: 'Licence' } }]);
  assert.equal(r.json.results[0].share, 'private');
});

test('the update button asks the updater, with its token, to update just this container', async () => {
  const st = await declan('GET', '/api/v1/web/update');
  assert.equal(st.status, 200);
  assert.equal(st.json.canUpdate, true);
  const go = await declan('POST', '/api/v1/web/update', {});
  assert.equal(go.status, 200, JSON.stringify(go.json));
  const call = fetched.find((f) => String(f.url).includes('/v1/update'));
  assert.ok(call, 'the updater was asked');
  assert.match(call.url, /^http:\/\/plenty-updater:8080\/v1\/update\?container=plenty-connect&async=true$/);
  assert.equal(call.opts.headers.Authorization, 'Bearer a-long-enough-update-token-1234');
  // a phone that isn't an admin's can't
  assert.equal((await s.call('POST', '/api/v1/web/update', {})).status, 403);
});
