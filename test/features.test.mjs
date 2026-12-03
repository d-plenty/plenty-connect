// Home Assistant (two-way to-do lists), calendar links, backups, note history, phone backups and maps,
// against a pretend Home Assistant and a pretend calendar website.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign, randomBytes, createHash } from 'node:crypto';
import { makeServer } from '../src/server.mjs';
import { signingString } from '../src/auth.mjs';
import { parseIcs } from '../src/links.mjs';

let dir, app, base, cookie, fake, fakeBase;
let clock = Date.UTC(2026, 11, 1, 5, 0, 0); // 3 pm in Brisbane, so a backup is due

// ---- pretend Home Assistant + calendar website ----
const ha = { calendars: { 'calendar.family': { name: 'Family', events: [
  { uid: 'e1', summary: 'Dentist', start: { dateTime: '2026-12-10T09:00:00+10:00' }, end: { dateTime: '2026-12-10T10:00:00+10:00' }, location: 'Town' },
  { uid: 'e2', summary: 'Holiday', start: { date: '2026-12-24' }, end: { date: '2026-12-27' } },
] }, 'calendar.home': { name: 'Home', features: 7, events: [
  { uid: 'h1', summary: 'Bins', start: { dateTime: '2026-12-08T18:00:00+10:00' }, end: { dateTime: '2026-12-08T18:30:00+10:00' } },
] } }, token: 'secret-token', lists: { 'todo.house': { name: 'House', items: [{ uid: 'u1', summary: 'Put the bins out', status: 'needs_action' }] }, 'todo.jess': { name: 'Jess', items: [] } }, next: 2 };
const ICS = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:term1', 'SUMMARY:Term 1 starts', 'DTSTART;VALUE=DATE:20270127', 'DTEND;VALUE=DATE:20270128', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:mtg', 'SUMMARY:Parent\\, teacher night', 'DTSTART;TZID=Australia/Brisbane:20270210T180000', 'DTEND;TZID=Australia/Brisbane:20270210T193000',
  'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT30M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
// Home Assistant's WebSocket API, just enough for calendar/event/update and /delete
function wsFrame(text) {
  const p = Buffer.from(text);
  const head = p.length < 126 ? Buffer.from([0x81, p.length]) : Buffer.from([0x81, 126, p.length >> 8, p.length & 255]);
  return Buffer.concat([head, p]);
}
function wsRead(buf) {
  let len = buf[1] & 127;
  let at = 2;
  if (len === 126) [len, at] = [buf.readUInt16BE(2), 4];
  const mask = buf.subarray(at, at + 4);
  const out = Buffer.alloc(len);
  for (let i = 0; i < len; i++) out[i] = buf[at + 4 + i] ^ mask[i % 4];
  return { op: buf[0] & 15, text: out.toString() };
}
function haSocket(req, sock) {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  sock.write(wsFrame(JSON.stringify({ type: 'auth_required' })));
  sock.on('data', (buf) => {
    const f = wsRead(buf);
    if (f.op === 8) return sock.end();
    const m = JSON.parse(f.text);
    const send = (o) => sock.write(wsFrame(JSON.stringify(o)));
    if (m.type === 'auth') return send({ type: m.access_token === ha.token ? 'auth_ok' : 'auth_invalid' });
    const c = ha.calendars[m.entity_id];
    const i = c?.events.findIndex((e) => e.uid === m.uid) ?? -1;
    if (i < 0) return send({ id: m.id, type: 'result', success: false, error: { message: 'Event not found' } });
    if (m.type === 'calendar/event/delete') c.events.splice(i, 1);
    if (m.type === 'calendar/event/update') {
      const e = m.event;
      const t = (v) => (v.length === 10 ? { date: v } : { dateTime: v });
      c.events[i] = { uid: m.uid, summary: e.summary, start: t(e.dtstart), end: t(e.dtend), description: e.description, location: e.location };
    }
    send({ id: m.id, type: 'result', success: true, result: null });
  });
}
function fakeServer() {
  return createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const json = (o, st = 200) => {
        res.writeHead(st, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(o));
      };
      if (req.url === '/school.ics') {
        res.writeHead(200, { 'Content-Type': 'text/calendar' });
        return res.end(ICS);
      }
      if (req.headers.authorization !== `Bearer ${ha.token}`) return json({ message: 'no' }, 401);
      const b = body ? JSON.parse(body) : {};
      if (req.url === '/api/calendars') return json(Object.entries(ha.calendars).map(([e, c]) => ({ entity_id: e, name: c.name })));
      if (req.url.startsWith('/api/calendars/')) return json(ha.calendars[decodeURIComponent(req.url.slice(15).split('?')[0])]?.events ?? []);
      if (req.url === '/api/states') return json(Object.entries(ha.lists).map(([e, l]) => ({ entity_id: e, attributes: { friendly_name: l.name } }))
        .concat(Object.entries(ha.calendars).map(([e, c]) => ({ entity_id: e, attributes: { friendly_name: c.name, supported_features: c.features ?? 0 } })))
        .concat([{ entity_id: 'light.kitchen', attributes: {} }]));
      if (req.url === '/api/services/calendar/create_event') {
        const c = ha.calendars[b.entity_id];
        if (!(c.features & 1)) return json({ message: 'not supported' }, 400);
        c.events.push({ uid: `h${ha.next++}`, summary: b.summary, start: b.start_date ? { date: b.start_date } : { dateTime: b.start_date_time }, end: b.end_date ? { date: b.end_date } : { dateTime: b.end_date_time }, description: b.description, location: b.location });
        return json([]);
      }
      const l = ha.lists[b.entity_id];
      if (req.url.startsWith('/api/services/todo/get_items')) return json({ changed_states: [], service_response: { [b.entity_id]: { items: l.items } } });
      if (req.url === '/api/services/todo/add_item') {
        l.items.push({ uid: `u${ha.next++}`, summary: b.item, status: 'needs_action', ...(b.due_date ? { due: b.due_date } : {}) });
        return json([]);
      }
      if (req.url === '/api/services/todo/update_item') {
        const it = l.items.find((x) => x.uid === b.item);
        if (b.rename) it.summary = b.rename;
        if (b.status) it.status = b.status;
        return json([]);
      }
      if (req.url === '/api/services/todo/remove_item') {
        l.items = l.items.filter((x) => !b.item.includes(x.uid));
        return json([]);
      }
      json({}, 404);
    });
  });
}

const req = async (method, path, { body, headers = {}, raw } = {}) => {
  const r = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined), duplex: 'half' });
  const type = r.headers.get('content-type') ?? '';
  return { status: r.status, json: type.includes('json') ? await r.json() : null, buf: type.includes('json') ? null : Buffer.from(await r.arrayBuffer()) };
};
const web = (method, path, body) => req(method, path, { body, headers: { Cookie: cookie } });
function phone() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const p = { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url') };
  p.call = (method, path, body, { raw, sha } = {}) => {
    const bytes = raw ?? (body ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0));
    const t = String(clock);
    const n = randomBytes(18).toString('base64url');
    const s = sign('sha256', Buffer.from(signingString(method, path, t, n, bytes, sha)), privateKey).toString('base64url');
    const headers = { Authorization: `PlentyConnect1 d=${p.id}, t=${t}, n=${n}, s=${s}`, 'Content-Type': 'application/octet-stream' };
    if (sha) headers['X-Content-SHA256'] = sha;
    return req(method, path, { raw: bytes.length ? bytes : undefined, headers });
  };
  return p;
}
let me;

before(async () => {
  fake = fakeServer();
  fake.on('upgrade', haSocket);
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakeBase = `http://127.0.0.1:${fake.address().port}`;
  dir = mkdtempSync(join(tmpdir(), 'pcf-'));
  app = makeServer({ dataDir: dir, env: { PLENTY_SETUP_CODE: 'ABCD-EFGH-IJKL' }, log: () => {}, now: () => clock, timers: false });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await req('POST', '/api/v1/setup', { body: { setupCode: 'abcd efgh ijkl', houseName: 'Home', yourName: 'Declan', passphrase: 'bin night kettle reef' } });
  const r = await fetch(base + '/api/v1/web/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Declan', passphrase: 'bin night kettle reef' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
  const inv = await web('POST', '/api/v1/web/invite', { person: s.json.person.id });
  me = phone();
  me.id = (await req('POST', '/api/v1/join', { body: { code: inv.json.code, device: { name: 'Phone', pub: me.pub, app: 'todo', version: '0.1.0' } } })).json.deviceId;
});
after(() => {
  app.server.close();
  fake.close();
  rmSync(dir, { recursive: true, force: true });
});

test('Home Assistant: a wrong token is refused in plain words', async () => {
  const r = await web('PUT', '/api/v1/web/ha', { url: fakeBase, token: 'wrong' });
  assert.equal(r.status, 400);
  assert.match(r.json.message, /long-lived access token/);
});

test('Home Assistant: connects, finds only to-do lists, and keeps the token sealed', async () => {
  const r = await web('PUT', '/api/v1/web/ha', { url: fakeBase + '/', token: ha.token });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.lists.map((l) => l.entity).sort(), ['todo.house', 'todo.jess']);
  assert.equal(JSON.stringify(app.store.house()).includes(ha.token), false, 'token never stored in plain text');
  const hello = await me.call('GET', '/api/v1/hello');
  assert.equal(hello.json.homeAssistant.connected, true);
});

test('Home Assistant: calendars, when turned on, come to phones view-only and follow changes', async () => {
  await app.ha.cycle();
  let got = (await me.call('GET', '/api/v1/sync?c=calendars,events&since=0')).json.changes;
  assert.ok(!got.some((c) => c.owner === 'ha'), 'off by default');
  await web('PATCH', '/api/v1/web/ha', { calendarSync: true });
  await app.ha.cycle();
  got = (await me.call('GET', '/api/v1/sync?c=calendars,events&since=0')).json.changes;
  const cal = got.find((c) => c.c === 'calendars' && c.owner === 'ha' && c.data.name === 'Family');
  assert.equal(cal.data.canChange, false, 'Home Assistant can only read this one');
  assert.equal(cal.data.kind, 'ha');
  assert.equal(cal.share, 'household:view');
  const events = got.filter((c) => c.c === 'events' && c.owner === 'ha' && !c.deleted && c.id.split('.')[0] + '.' + c.data.calendar === cal.id);
  assert.equal(events.length, 2);
  // the phone finds the calendar as "<before the dot>.<data.calendar>"
  for (const e of events) assert.equal(e.id.split('.')[0] + '.' + e.data.calendar, cal.id);
  const dentist = events.find((e) => e.data.title === 'Dentist');
  assert.equal(dentist.data.start, Date.parse('2026-12-10T09:00:00+10:00'));
  assert.equal(dentist.data.readOnly, true);
  const hol = events.find((e) => e.data.title === 'Holiday');
  assert.equal(hol.data.allDay, true);
  assert.equal(hol.data.end - hol.data.start, 2 * 86_400_000, 'last day kept, not the day after');
  // view-only: a phone can't change it
  const r = await me.call('POST', '/api/v1/sync', { changes: [{ c: 'events', id: dentist.id, base: dentist.rev, data: { ...dentist.data, title: 'Mine now' } }] });
  assert.ok(JSON.stringify(r.json).match(/conflict|refused|view|denied|rejected/i) || r.status >= 400, 'refused');
  // gone in Home Assistant -> gone on phones
  ha.calendars['calendar.family'].events = ha.calendars['calendar.family'].events.filter((e) => e.uid !== 'e1');
  await app.ha.cycle();
  got = (await me.call('GET', '/api/v1/sync?c=events&since=0')).json.changes;
  assert.ok(got.find((c) => c.id === dentist.id).deleted);
  // turned off -> the calendar goes from phones
  await web('PATCH', '/api/v1/web/ha', { calendarSync: false });
  got = (await me.call('GET', '/api/v1/sync?c=calendars&since=0')).json.changes;
  assert.ok(got.find((c) => c.id === cal.id).deleted);
});

test('Home Assistant: calendars it can change can be changed from a phone too', async () => {
  await web('PATCH', '/api/v1/web/ha', { calendarSync: true });
  await app.ha.cycle();
  let got = (await me.call('GET', '/api/v1/sync?c=calendars,events&since=0')).json.changes;
  const home = got.find((c) => c.c === 'calendars' && c.owner === 'ha' && c.data.name === 'Home' && !c.deleted);
  const family = got.find((c) => c.c === 'calendars' && c.owner === 'ha' && c.data.name === 'Family' && !c.deleted);
  assert.deepEqual([home.data.canAdd, home.data.canChange, home.data.canDelete], [true, true, true]);
  const inHome = () => got.filter((c) => c.c === 'events' && !c.deleted && c.id.split('.')[0] + '.' + c.data.calendar === home.id);
  const bins = inHome().find((e) => e.data.title === 'Bins');
  assert.equal(bins.data.readOnly, false);
  // add
  const start = Date.parse('2026-12-20T00:00:00Z');
  let r = await me.call('POST', '/api/v1/ha/calendar', { op: 'create', calendar: home.id, event: { title: 'Christmas lunch', start, end: start, allDay: true, location: 'Mum\'s' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(ha.calendars['calendar.home'].events.at(-1).start, { date: '2026-12-20' });
  assert.deepEqual(ha.calendars['calendar.home'].events.at(-1).end, { date: '2026-12-21' }, 'Home Assistant ends all-day events the day after');
  got = (await me.call('GET', '/api/v1/sync?c=calendars,events&since=0')).json.changes;
  const lunch = inHome().find((e) => e.data.title === 'Christmas lunch');
  assert.ok(lunch && lunch.data.allDay);
  // change
  const at = Date.parse('2026-12-08T09:00:00Z');
  r = await me.call('POST', '/api/v1/ha/calendar', { op: 'update', calendar: home.id, id: bins.id, event: { title: 'Bins out', start: at, end: at + 1_800_000, allDay: false } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(ha.calendars['calendar.home'].events.find((e) => e.uid === 'h1').summary, 'Bins out');
  got = (await me.call('GET', '/api/v1/sync?c=calendars,events&since=0')).json.changes;
  assert.ok(inHome().some((e) => e.data.title === 'Bins out' && e.data.start === at));
  // delete
  r = await me.call('POST', '/api/v1/ha/calendar', { op: 'delete', calendar: home.id, id: lunch.id });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(!ha.calendars['calendar.home'].events.some((e) => e.summary === 'Christmas lunch'));
  got = (await me.call('GET', '/api/v1/sync?c=calendars,events&since=0')).json.changes;
  assert.ok(!inHome().some((e) => e.data.title === 'Christmas lunch'));
  // a calendar Home Assistant can only read stays read-only
  r = await me.call('POST', '/api/v1/ha/calendar', { op: 'create', calendar: family.id, event: { title: 'x', start, end: start, allDay: true } });
  assert.equal(r.status, 403);
  // and nothing else can be reached this way
  r = await me.call('POST', '/api/v1/ha/calendar', { op: 'delete', calendar: home.id, id: 'events.someone-else' });
  assert.equal(r.status, 404);
  r = await me.call('POST', '/api/v1/ha/calendar', { op: 'create', calendar: 'cal.mine', event: { title: 'x', start, end: start } });
  assert.equal(r.status, 404);
  await web('PATCH', '/api/v1/web/ha', { calendarSync: false });
});

test('Home Assistant: its items come to phones, phone changes go back, both ways', async () => {
  await app.ha.cycle();
  let got = (await me.call('GET', '/api/v1/sync?c=todo&since=0')).json.changes;
  const bins = got.find((c) => c.data.title === 'Put the bins out');
  assert.ok(bins, 'HA item synced to the phone');
  assert.equal(bins.share, 'household');
  // phone ticks it off and adds one to Jess's list
  const put = await me.call('POST', '/api/v1/sync', { changes: [
    { c: 'todo', id: bins.id, base: bins.rev, data: { ...bins.data, done: true } },
    { c: 'todo', id: 'phone-1', share: 'household', data: { list: 'Jess', title: 'Pick up parcel', done: false, dueDate: '2026-12-02' } },
  ] });
  assert.ok(put.json.results.every((r) => r.ok));
  await app.ha.cycle();
  assert.equal(ha.lists['todo.house'].items[0].status, 'completed');
  const parcel = ha.lists['todo.jess'].items.find((x) => x.summary === 'Pick up parcel');
  assert.ok(parcel, 'added in Home Assistant');
  assert.equal(parcel.due, '2026-12-02');
  // changed in Home Assistant (by voice, say) -> comes back to the phone, same record
  parcel.summary = 'Pick up the parcel';
  ha.lists['todo.house'].items.push({ uid: 'u99', summary: 'Water the garden', status: 'needs_action' });
  await app.ha.cycle();
  got = (await me.call('GET', '/api/v1/sync?c=todo&since=0')).json.changes;
  assert.equal(got.find((c) => c.id === 'phone-1').data.title, 'Pick up the parcel');
  assert.ok(got.find((c) => c.data?.title === 'Water the garden'));
  // removed in Home Assistant -> removed on phones
  ha.lists['todo.house'].items = ha.lists['todo.house'].items.filter((x) => x.uid !== 'u99');
  await app.ha.cycle();
  got = (await me.call('GET', '/api/v1/sync?c=todo&since=0')).json.changes;
  assert.ok(!got.some((c) => c.data?.title === 'Water the garden'));
  // deleted on the phone -> removed in Home Assistant
  const cur = got.find((c) => c.id === 'phone-1');
  await me.call('POST', '/api/v1/sync', { changes: [{ c: 'todo', id: 'phone-1', base: cur.rev, deleted: true }] });
  await app.ha.cycle();
  assert.ok(!ha.lists['todo.jess'].items.some((x) => x.summary === 'Pick up the parcel'));
});

test('Home Assistant: a list can be turned off', async () => {
  const r = await web('PATCH', '/api/v1/web/ha', { lists: { 'todo.jess': false } });
  assert.equal(r.json.lists.find((l) => l.entity === 'todo.jess').on, false);
});

test('Home Assistant: only the people picked get it; new people get it when that is on', async () => {
  await app.ha.cycle();
  const p = (await web('POST', '/api/v1/web/people', { name: 'Lodger' })).json.person;
  const inv = await web('POST', '/api/v1/web/invite', { person: p.id });
  const them = phone();
  them.id = (await req('POST', '/api/v1/join', { body: { code: inv.json.code, device: { name: 'Lodger phone', pub: them.pub, app: 'todo', version: '0.6.0' } } })).json.deviceId;
  let got = (await them.call('GET', '/api/v1/sync?c=todo&since=0')).json;
  const item = got.changes.find((c) => c.data?.title === 'Put the bins out');
  assert.ok(item, 'everyone has it to start with');
  assert.equal(item.owner, 'ha', "Home Assistant's to-dos are Home Assistant's");
  const until = got.until;
  const self = (await web('GET', '/api/v1/web/overview')).json.me.id;
  const st = await web('PATCH', '/api/v1/web/ha', { access: { everyone: false, people: [self], newUsers: false } });
  assert.equal(st.json.access.everyone, false);
  got = (await them.call('GET', `/api/v1/sync?c=todo,calendars,events&since=${until}`)).json;
  assert.ok(got.changes.some((c) => c.id === item.id && c.deleted), 'taken off their phone');
  assert.equal((await them.call('GET', '/api/v1/hello')).json.homeAssistant.connected, false);
  assert.equal((await me.call('GET', '/api/v1/hello')).json.homeAssistant.connected, true);
  const u = (await web('GET', '/api/v1/web/users')).json.users;
  assert.equal(u.find((x) => x.id === p.id).homeAssistant, false);
  // new people get it when "new users get access" is on
  await web('PATCH', '/api/v1/web/ha', { access: { newUsers: true } });
  const n = (await web('POST', '/api/v1/web/people', { name: 'Newbie' })).json.person;
  assert.ok((await web('GET', '/api/v1/web/ha')).json.access.people.includes(n.id));
  await web('PATCH', '/api/v1/web/ha', { access: { everyone: true } });
  got = (await them.call('GET', '/api/v1/sync?c=todo&since=0')).json;
  assert.ok(got.changes.some((c) => c.id === item.id && !c.deleted), 'and back again');
  await web('DELETE', `/api/v1/web/people/${p.id}`);
  await web('DELETE', `/api/v1/web/people/${n.id}`);
});

test('calendar links: reads .ics properly (dates, time zones, escapes, alarms skipped)', () => {
  const ev = parseIcs(ICS);
  assert.equal(ev.length, 2);
  assert.equal(ev[0].allDay, true);
  assert.equal(new Date(ev[0].start).toISOString(), '2027-01-27T00:00:00.000Z');
  assert.equal(ev[1].title, 'Parent, teacher night');
  assert.equal(new Date(ev[1].start).toISOString(), '2027-02-10T08:00:00.000Z', '6 pm Brisbane is 8 am UTC');
});

test('calendar links: added on the web page, fetched by the server, shared view-only', async () => {
  const bad = await web('POST', '/api/v1/web/links', { name: 'Nope', url: fakeBase + '/missing.ics' });
  assert.ok(bad.status >= 400);
  const r = await web('POST', '/api/v1/web/links', { name: 'School terms (Qld)', url: fakeBase.replace('http', 'http') + '/school.ics', refresh: 'weekly' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.count, 2);
  const got = (await me.call('GET', '/api/v1/sync?c=calendars,events&since=0')).json.changes;
  const ev = got.filter((c) => c.c === 'events' && c.owner !== 'ha');
  assert.equal(ev.length, 2);
  assert.ok(ev.every((e) => e.share === 'household:view' && e.data.readOnly));
  // a one-day all-day event (DTEND the next day) ends on the day it starts, as phones keep them
  const term = ev.find((e) => e.data.title === 'Term 1 starts');
  assert.equal(term.data.allDay, true);
  assert.equal(term.data.end, term.data.start);
  const edit = await me.call('POST', '/api/v1/sync', { changes: [{ c: 'events', id: ev[0].id, base: ev[0].rev, data: { title: 'x' } }] });
  assert.equal(edit.json.results[0].ok, true, 'the owner (who added it) can still edit; others are view-only');
});

test('note history: old versions are kept and can be read back', async () => {
  const a = await me.call('POST', '/api/v1/sync', { changes: [{ c: 'notes', id: 'n1', data: { path: 'Shopping.md', text: 'one' } }] });
  await me.call('POST', '/api/v1/sync', { changes: [{ c: 'notes', id: 'n1', base: a.json.results[0].rev, data: { path: 'Shopping.md', text: 'two' } }] });
  const h = await me.call('GET', '/api/v1/history/notes/n1');
  assert.equal(h.json.versions.length, 1);
  assert.equal(h.json.versions[0].data.text, 'one');
});

test('backups: one a day after 3 am, kept as long as chosen, restorable', async () => {
  const d = app.backups.tick();
  assert.equal(d, '2026-12-01');
  assert.equal(app.backups.tick(), null, 'only once a day');
  assert.ok(existsSync(join(dir, 'backups', '2026-12-01', 'plenty.db')));
  assert.equal((await web('PUT', '/api/v1/web/backups', { keepMonths: 5 })).status, 400);
  assert.equal((await web('PUT', '/api/v1/web/backups', { keepMonths: 1 })).status, 200);
  clock += 40 * 86400_000;
  app.backups.tick();
  assert.equal((await web('GET', '/api/v1/web/backups')).status, 401, 'a sign-in lasts 30 days');
  const r = await fetch(base + '/api/v1/web/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Declan', passphrase: 'bin night kettle reef' }) });
  cookie = r.headers.get('set-cookie').split(';')[0];
  const list = (await web('GET', '/api/v1/web/backups')).json.server.map((b) => b.date);
  assert.deepEqual(list, [new Date(clock).toISOString().slice(0, 10)], 'the 40-day-old one is gone with 1 month kept');
});

test('phone backups: a phone keeps its own backup files on the server', async () => {
  const bytes = randomBytes(2000);
  const up = await me.call('PUT', '/api/v1/backups?app=todo&name=plenty-to-do-backup.zip', null, { raw: bytes });
  assert.equal(up.status, 200);
  const list = (await me.call('GET', '/api/v1/backups')).json.backups;
  assert.equal(list.length, 1);
  const down = await me.call('GET', `/api/v1/backups/${up.json.id}`);
  assert.deepEqual(down.buf, bytes);
});

test('maps: a region streams up (checksum checked) and back down', async () => {
  const bytes = randomBytes(300_000);
  const sha = createHash('sha256').update(bytes).digest('base64url');
  const bad = await me.call('PUT', '/api/v1/maps/Australia_Queensland.mwm', null, { raw: bytes, sha: createHash('sha256').update('x').digest('base64url') });
  assert.equal(bad.status, 400);
  const up = await me.call('PUT', '/api/v1/maps/Australia_Queensland.mwm?version=261201', null, { raw: bytes, sha });
  assert.equal(up.status, 200, JSON.stringify(up.json));
  const list = (await me.call('GET', '/api/v1/maps')).json.regions;
  assert.equal(list[0].name, 'Australia_Queensland.mwm');
  assert.equal(list[0].version, '261201');
  const down = await me.call('GET', '/api/v1/maps/Australia_Queensland.mwm');
  assert.deepEqual(down.buf, bytes);
  assert.equal((await me.call('GET', '/api/v1/maps/..%2F..%2Fkeys.json')).status, 400, 'no paths outside the maps folder');
  assert.equal(readdirSync(join(dir, 'tmp')).filter((f) => f.startsWith('map-')).length, 0, 'no half files left behind');
});

test('people: removing someone keeps their data (recycle bin); deleting it waits 30 days or an admin', async () => {
  const p = (await web('POST', '/api/v1/web/people', { name: 'Visitor' })).json.person;
  const inv = await web('POST', '/api/v1/web/invite', { person: p.id });
  const them = phone();
  them.id = (await req('POST', '/api/v1/join', { body: { code: inv.json.code, device: { name: 'Their phone', pub: them.pub, app: 'notes', version: '0.1.0', group: 'their-phone-android-id' } } })).json.deviceId;
  await them.call('POST', '/api/v1/sync', { changes: [{ c: 'notes', id: 'v1', share: 'household', data: { path: 'Mine.md', text: 'hello' } }] });
  let seen = (await me.call('GET', '/api/v1/sync?c=notes&since=0')).json.changes;
  assert.ok(seen.some((c) => c.id.endsWith('v1') && !c.deleted));
  const self = (await web('GET', '/api/v1/web/overview')).json.people.find((x) => x.name === 'Declan');
  assert.equal((await web('DELETE', `/api/v1/web/people/${self.id}`)).status, 409, "can't remove yourself");

  // removed, data kept: off the server, in the recycle bin, what they shared still there
  let r = await web('DELETE', `/api/v1/web/people/${p.id}?data=keep`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.deleteAt, null);
  assert.equal((await them.call('GET', '/api/v1/hello')).status, 401, 'their phone is off the server');
  let ov = (await web('GET', '/api/v1/web/overview')).json;
  assert.ok(!ov.people.some((x) => x.id === p.id), 'not among the people any more');
  assert.equal(ov.removed.find((x) => x.id === p.id).records, 1, 'in the recycle bin, with their things');
  seen = (await me.call('GET', '/api/v1/sync?c=notes&since=0')).json.changes;
  assert.ok(seen.some((c) => c.id.endsWith('v1') && !c.deleted), 'what they shared is kept');
  assert.equal((await web('DELETE', `/api/v1/web/people/${self.id}?now=1`)).status, 409);

  // brought back with a QR code: the same phone's app joins as its old self (no copies of anything)
  const inv2 = await web('POST', '/api/v1/web/invite', { person: p.id });
  const again = phone();
  const back = await req('POST', '/api/v1/join', { body: { code: inv2.json.code, device: { name: 'Their phone', pub: again.pub, app: 'notes', version: '0.2.0', group: 'their-phone-android-id' } } });
  assert.equal(back.json.deviceId, them.id, 'the same record');
  again.id = back.json.deviceId;
  assert.equal((await again.call('GET', '/api/v1/hello')).status, 200);
  assert.equal((await them.call('GET', '/api/v1/hello')).status, 401, 'the old key stays shut out');
  ov = (await web('GET', '/api/v1/web/overview')).json;
  assert.ok(ov.people.some((x) => x.id === p.id) && !ov.removed.some((x) => x.id === p.id), 'back on the server');

  // they leave and ask for their data to go: 30 days, then it's deleted (an admin can keep it, or delete it now)
  const left = await again.call('POST', '/api/v1/leave', { everywhere: true, deleteData: true });
  assert.equal(left.status, 200, JSON.stringify(left.json));
  assert.equal(left.json.deleteAt, clock + 30 * 86_400_000);
  assert.equal((await again.call('GET', '/api/v1/hello')).status, 401);
  assert.equal((await web('POST', `/api/v1/web/people/${p.id}/keep`)).json.person.deleteAt, null, 'an admin can keep it');
  assert.ok((await web('POST', `/api/v1/web/people/${p.id}/delete-later`)).json.person.deleteAt > clock);
  await app.work();
  assert.ok((await web('GET', '/api/v1/web/overview')).json.removed.some((x) => x.id === p.id), 'still there before the 30 days are up');
  app.store.setLeaving(p.id, clock - 1); // (the 30 days, without moving the clock past everyone's sign-ins)
  await app.work();
  assert.ok(!(await web('GET', '/api/v1/web/overview')).json.removed.some((x) => x.id === p.id), 'gone after 30');
  seen = (await me.call('GET', '/api/v1/sync?c=notes&since=0')).json.changes;
  assert.ok(seen.filter((c) => c.id.endsWith('v1')).every((c) => c.deleted), 'and so is what they owned');
});

test('people: deleting for good from the recycle bin, and the last admin can\'t leave', async () => {
  const p = (await web('POST', '/api/v1/web/people', { name: 'Guest' })).json.person;
  assert.equal((await web('DELETE', `/api/v1/web/people/${p.id}?data=delete`)).json.deleteAt > clock, true);
  const r = await web('DELETE', `/api/v1/web/people/${p.id}?now=1`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(!(await web('GET', '/api/v1/web/overview')).json.removed.some((x) => x.id === p.id));
  const out = await me.call('POST', '/api/v1/leave', { everywhere: true, deleteData: true });
  assert.equal(out.status, 409, 'the only admin');
  assert.equal(out.json.error, 'last-admin');
  // asked from a phone: its own entry is marked, so the app doesn't offer to remove the phone you're holding
  const users = (await me.call('GET', '/api/v1/web/users')).json.users;
  assert.equal(users.flatMap((u) => u.devices).filter((d) => d.here).length, 1);
});

test('calendar links: can be renamed, checked now and removed (with their events)', async () => {
  const items = (await web('GET', '/api/v1/web/list/calendars')).json.items.filter((c) => c.kind === 'link');
  const id = items[0].id;
  assert.equal((await web('PATCH', `/api/v1/web/links/${id}`, { refresh: 'yearly' })).status, 400);
  assert.equal((await web('PATCH', `/api/v1/web/links/${id}`, { name: 'School', refresh: 'hourly' })).status, 200);
  // who sees it: anyone picked, but always view only (its events come from the website)
  assert.equal((await web('PATCH', `/api/v1/web/links/${id}`, { share: 'household' })).json.share, 'household:view');
  const self = (await web('GET', '/api/v1/web/overview')).json.people[0].id;
  assert.equal((await web('PATCH', `/api/v1/web/links/${id}`, { share: `people:${self}=edit` })).json.share, `people:${self}=view`);
  await web('PATCH', `/api/v1/web/links/${id}`, { share: 'household:view' });
  const now = await web('POST', `/api/v1/web/links/${id}/refresh`);
  assert.equal(now.json.ok, true);
  const del = await web('DELETE', `/api/v1/web/links/${id}`);
  assert.equal(del.status, 200);
  assert.equal(del.json.events, 2);
  const got = (await me.call('GET', '/api/v1/sync?c=calendars,events&since=0')).json.changes;
  assert.ok(got.find((c) => c.id.endsWith(id)).deleted);
  assert.ok(!got.some((c) => c.c === 'events' && !c.deleted && c.data.calendar === id));
  assert.equal((await web('DELETE', `/api/v1/web/links/${id}`)).status, 404);
});

test('maps: a region can be added from the web page too', async () => {
  const bytes = randomBytes(50_000);
  const r = await req('PUT', '/api/v1/web/maps/Australia_Victoria.mwm', { raw: bytes, headers: { Cookie: cookie, 'Content-Type': 'application/octet-stream' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok((await web('GET', '/api/v1/web/maps')).json.regions.some((x) => x.name === 'Australia_Victoria.mwm'));
  assert.equal((await req('PUT', '/api/v1/web/maps/x.mwm', { raw: bytes })).status, 401, 'signed in only');
  assert.equal((await req('PUT', '/api/v1/web/maps/..%2Fkeys.json', { raw: bytes, headers: { Cookie: cookie } })).status, 400);
});

test('backups: putting one back from the web page restarts the server into it', async () => {
  const d2 = mkdtempSync(join(tmpdir(), 'pcr-'));
  let restarted = 0;
  const open = () => makeServer({ dataDir: d2, env: { PLENTY_SETUP_CODE: 'ABCD-EFGH-IJKL' }, log: () => {}, now: () => clock, timers: false, restart: () => restarted++ });
  let a = open();
  await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
  const b2 = `http://127.0.0.1:${a.server.address().port}`;
  const call = async (method, path, body, ck) => {
    const r = await fetch(b2 + path, { method, headers: { 'Content-Type': 'application/json', ...(ck ? { Cookie: ck } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json().catch(() => null), cookie: r.headers.get('set-cookie')?.split(';')[0] };
  };
  await call('POST', '/api/v1/setup', { setupCode: 'abcd efgh ijkl', houseName: 'Home', yourName: 'Declan', passphrase: 'bin night kettle reef' });
  const ck = (await call('POST', '/api/v1/web/login', { name: 'Declan', passphrase: 'bin night kettle reef' })).cookie;
  const date = a.backups.backUp();
  await call('POST', '/api/v1/web/people', { name: 'After the backup' }, ck);
  assert.equal((await call('POST', '/api/v1/web/backups/restore', { date }, ck)).status, 400, 'has to be confirmed');
  assert.equal((await call('POST', '/api/v1/web/backups/restore', { date: '2001-01-01', confirm: '2001-01-01' }, ck)).status, 404);
  const r = await call('POST', '/api/v1/web/backups/restore', { date, confirm: date }, ck);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  await new Promise((res) => setTimeout(res, 400));
  assert.equal(restarted, 1);
  a.server.close();
  a.store.close();
  a = open(); // what Docker does
  assert.ok(!a.store.people().some((p) => p.name === 'After the backup'), 'back to how it was');
  assert.ok(readdirSync(d2).some((f) => f.startsWith('before-restore-')), 'what was there is kept aside');
  assert.ok(!existsSync(join(d2, 'restore-pending.json')), 'only once');
  a.store.close();
  rmSync(d2, { recursive: true, force: true });
});
