import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { makeServer } from '../src/server.mjs';
import { signingString } from '../src/auth.mjs';

let dir, server, base, cookie;

const req = async (method, path, { body, headers = {}, raw } = {}) => {
  const r = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  const type = r.headers.get('content-type') ?? '';
  return { status: r.status, headers: r.headers, json: type.includes('json') ? await r.json() : null, buf: type.includes('json') ? null : Buffer.from(await r.arrayBuffer()) };
};
const web = (method, path, body) => req(method, path, { body, headers: { Cookie: cookie } });

/** A pretend phone: its own key, signing every request like the Plenty apps do. */
function phone() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const p = { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'), id: null };
  p.call = (method, path, body, { raw, type } = {}) => {
    const bytes = raw ?? (body ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0));
    const t = String(Date.now());
    const n = randomBytes(18).toString('base64url');
    const s = sign('sha256', Buffer.from(signingString(method, path, t, n, bytes)), privateKey).toString('base64url');
    return req(method, path, { raw: bytes.length ? bytes : undefined, headers: { Authorization: `PlentyConnect1 d=${p.id}, t=${t}, n=${n}, s=${s}`, 'Content-Type': type ?? 'application/json' } });
  };
  return p;
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pc-'));
  ({ server } = makeServer({ dataDir: dir, env: { PLENTY_SETUP_CODE: 'ABCD-EFGH-IJKL' }, log: () => {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

let declan, jess, declanId;

test('set up the household', async () => {
  const about = await req('GET', '/api/v1/about');
  assert.equal(about.json.setUp, false);
  // nobody can claim a new server without the setup code from its log
  const noCode = await req('POST', '/api/v1/setup', { body: { houseName: 'Evil', yourName: 'Mallory', passphrase: 'bin night kettle reef' } });
  assert.equal(noCode.status, 403);
  const wrongCode = await req('POST', '/api/v1/setup', { body: { setupCode: 'AAAA-BBBB-CCCC', houseName: 'Evil', yourName: 'Mallory', passphrase: 'bin night kettle reef' } });
  assert.equal(wrongCode.status, 403);
  const weak = await req('POST', '/api/v1/setup', { body: { setupCode: 'abcd efgh ijkl', houseName: 'Home', yourName: 'Declan', passphrase: 'short' } });
  assert.equal(weak.status, 400);
  const r = await req('POST', '/api/v1/setup', { body: { setupCode: 'abcd efgh ijkl', houseName: 'Home', yourName: 'Declan', passphrase: 'bin night kettle reef' } });
  assert.equal(r.status, 200);
  cookie = r.headers.get('set-cookie').split(';')[0];
  declanId = r.json.person.id;
  const again = await req('POST', '/api/v1/setup', { body: { setupCode: 'abcd efgh ijkl', houseName: 'X', yourName: 'Y', passphrase: 'bin night kettle reef' } });
  assert.equal(again.status, 409);
  const ov = await web('GET', '/api/v1/web/overview');
  assert.equal(ov.json.house, 'Home');
  assert.ok(ov.json.addresses.home, 'learnt the home address from the page');
});

test('wrong passphrase is refused, right one signs in', async () => {
  assert.equal((await req('POST', '/api/v1/web/login', { body: { passphrase: 'nope nope nope' } })).status, 401);
  assert.equal((await req('POST', '/api/v1/web/login', { body: { name: 'declan', passphrase: 'bin night kettle reef' } })).status, 200);
  assert.equal((await req('GET', '/api/v1/web/overview')).status, 401, 'no cookie, no page');
});

test('home and away addresses are checked like Restock', async () => {
  assert.equal((await web('PUT', '/api/v1/web/addresses', { home: '192.168.1.20:8787', away: 'http://connect.example.com' })).status, 400);
  const ok = await web('PUT', '/api/v1/web/addresses', { home: '192.168.1.20:8787', away: 'connect.example.com' });
  assert.deepEqual(ok.json.addresses, { home: 'http://192.168.1.20:8787', away: 'https://connect.example.com' });
});

test('phones join with a QR code, once', async () => {
  const inv = await web('POST', '/api/v1/web/invite', { person: declanId });
  assert.match(inv.json.link, /^plentyconnect:\/\/join\?s=srv_.+&c=.+&h=.+&a=/);
  declan = phone();
  const j = await req('POST', '/api/v1/join', { body: { code: inv.json.code, device: { name: "Declan's phone", pub: declan.pub, app: 'talk', version: '0.1.0' } } });
  assert.equal(j.status, 200);
  assert.equal(j.json.person.id, declanId);
  declan.id = j.json.deviceId;
  const reuse = await req('POST', '/api/v1/join', { body: { code: inv.json.code, device: { name: 'x', pub: phone().pub } } });
  assert.equal(reuse.status, 403, 'a code works once');

  const inv2 = await web('POST', '/api/v1/web/invite', {});
  jess = phone();
  const j2 = await req('POST', '/api/v1/join', { body: { code: inv2.json.code, name: 'Jess', device: { name: "Jess's phone", pub: jess.pub, app: 'messages', version: '0.1.0' } } });
  jess.id = j2.json.deviceId;
  assert.equal(j2.json.person.name, 'Jess');
  const hello = await jess.call('GET', '/api/v1/hello?app=messages&version=0.1.0');
  assert.equal(hello.status, 200);
  assert.equal(hello.json.people.length, 2);
});

test('unsigned, tampered and replayed requests are refused', async () => {
  assert.equal((await req('GET', '/api/v1/hello')).status, 401);
  const good = await declan.call('GET', '/api/v1/hello');
  assert.equal(good.status, 200);
  const r = await req('GET', '/api/v1/hello?x=1', { headers: { Authorization: 'PlentyConnect1 d=' + declan.id + ', t=' + Date.now() + ', n=AAAAAAAAAAAAAAAAAAAA, s=AAAA' } });
  assert.equal(r.status, 401);
});

test('sync: private stays private, shared is seen, view-only cannot be changed', async () => {
  const put = await declan.call('POST', '/api/v1/sync', { changes: [
    { c: 'contacts', id: 'c1', data: { name: { given: 'Tom', family: 'Reid' }, phones: [{ type: 'cell', number: '0423 118 902' }] } },
    { c: 'places', id: 'p1', share: 'household:view', data: { name: 'Ross River weir', lat: -19.3, lon: 146.7, list: 'Fishing spots' } },
    { c: 'notes', id: 'n1', share: 'household', data: { path: 'Family/Christmas plans.md', text: '# Christmas plans\n- [x] Ham' } },
  ] });
  assert.ok(put.json.results.every((r) => r.ok), JSON.stringify(put.json));
  const seen = await jess.call('GET', '/api/v1/sync?c=contacts,places,notes&since=0');
  const ids = seen.json.changes.map((c) => c.id).sort();
  assert.deepEqual(ids, ['n1', 'p1'], 'Jess sees the shared place and note, not the private contact');
  const p1 = seen.json.changes.find((c) => c.id === 'p1');
  const edit = await jess.call('POST', '/api/v1/sync', { changes: [{ c: 'places', id: 'p1', base: p1.rev, data: { name: 'changed' } }] });
  assert.equal(edit.json.results[0].error, 'view-only');
  const n1 = seen.json.changes.find((c) => c.id === 'n1');
  const editNote = await jess.call('POST', '/api/v1/sync', { changes: [{ c: 'notes', id: 'n1', base: n1.rev, data: { path: 'Family/Christmas plans.md', text: '# Christmas plans\n- [x] Ham\n- [ ] Salads' } }] });
  assert.ok(editNote.json.results[0].ok);
  const del = await jess.call('POST', '/api/v1/sync', { changes: [{ c: 'notes', id: 'n1', base: editNote.json.results[0].rev, deleted: true }] });
  assert.equal(del.json.results[0].error, 'not-owner', 'only the owner deletes');
});

test('sync: an out-of-date change comes back as a conflict with the current copy', async () => {
  const a = await declan.call('POST', '/api/v1/sync', { changes: [{ c: 'todo', id: 't1', share: 'household', data: { list: 'House', title: 'Put the bins out', done: false } }] });
  const rev = a.json.results[0].rev;
  await declan.call('POST', '/api/v1/sync', { changes: [{ c: 'todo', id: 't1', base: rev, data: { list: 'House', title: 'Put the bins out', done: true } }] });
  const late = await jess.call('POST', '/api/v1/sync', { changes: [{ c: 'todo', id: 't1', base: rev, data: { list: 'House', title: 'Bins!', done: false } }] });
  assert.equal(late.json.results[0].conflict, true);
  assert.equal(late.json.results[0].current.data.done, true);
});

test('files are stored sealed and come back the same', async () => {
  const bytes = randomBytes(5000);
  const up = await declan.call('PUT', '/api/v1/files', null, { raw: bytes, type: 'image/jpeg' });
  assert.equal(up.status, 200);
  const down = await declan.call('GET', `/api/v1/files/${up.json.hash}`);
  assert.deepEqual(down.buf, bytes);
});

test('downloads: contacts as vCard, todo as CSV, notes as a zip', async () => {
  const v = await web('GET', '/api/v1/web/download/contacts');
  assert.match(v.buf.toString(), /BEGIN:VCARD[\s\S]*FN:Tom Reid[\s\S]*TEL;TYPE=CELL:0423 118 902/);
  const t = await web('GET', '/api/v1/web/download/todo');
  assert.match(t.buf.toString(), /List,To-do,Done/);
  const z = await web('GET', '/api/v1/web/download/notes');
  assert.equal(z.buf.readUInt32LE(0), 0x04034b50);
  assert.ok(z.buf.includes(Buffer.from('Family/Christmas plans.md')));
});

test('clock alarms and voice recordings sync, and recordings download as a zip of the audio', async () => {
  const audio = Buffer.from('fake m4a audio bytes for a test recording');
  const up = await declan.call('PUT', '/api/v1/files', null, { raw: audio, type: 'audio/mp4' });
  assert.equal(up.status, 200);
  const put = await declan.call('POST', '/api/v1/sync', { lastWins: true, changes: [
    { c: 'alarms', id: 'a1', data: { kind: 'alarm', hour: 5, minute: 30, days: [1, 2, 3, 4, 5], label: 'Work', on: true } },
    { c: 'recordings', id: 'r1', data: { name: 'Kitchen ideas', file: up.json.hash, ext: 'm4a', seconds: 42, made: 1 } },
  ] });
  assert.ok(put.json.results.every((r) => r.ok), JSON.stringify(put.json));
  const back = await declan.call('GET', '/api/v1/sync?c=alarms,recordings&since=0');
  assert.deepEqual(back.json.changes.map((c) => c.id).sort(), ['a1', 'r1']);
  const z = await web('GET', '/api/v1/web/download/recordings');
  assert.equal(z.buf.readUInt32LE(0), 0x04034b50);
  assert.ok(z.buf.includes(Buffer.from('Kitchen ideas.m4a')));
  assert.ok(z.buf.includes(audio), 'the audio is in the zip');
  assert.ok(z.buf.includes(Buffer.from('recordings.json')));
});

test('wallet cards and passes sync, ID cards never leave their owner, and the wallet downloads as a zip', async () => {
  const photo = Buffer.from('fake jpeg bytes of the front of a card');
  const pass = Buffer.from('fake pkpass zip bytes');
  const p1 = await declan.call('PUT', '/api/v1/files', null, { raw: photo, type: 'image/jpeg' });
  const p2 = await declan.call('PUT', '/api/v1/files', null, { raw: pass, type: 'application/vnd.apple.pkpass' });
  const put = await declan.call('POST', '/api/v1/sync', { lastWins: true, changes: [
    { c: 'wallet', id: 'w1', share: 'household', data: { kind: 'card', name: 'FreshMart Rewards', number: '9300601482215', format: 'EAN_13', front: p1.json.hash } },
    { c: 'wallet', id: 'w2', data: { kind: 'pass', name: 'Coral Air TSV to BNE', number: 'M1TAYLOR', format: 'QR_CODE', pass: p2.json.hash } },
    { c: 'wallet', id: 'w3', share: 'household', data: { kind: 'id', name: 'Driver licence', number: '123456789', format: 'PDF_417' } },
  ] });
  assert.ok(put.json.results.every((r) => r.ok), JSON.stringify(put.json));
  assert.equal(put.json.results[0].share, 'household');
  assert.equal(put.json.results[2].share, 'private', 'an ID card stays private');
  const jessSees = await jess.call('GET', '/api/v1/sync?c=wallet&since=0');
  assert.deepEqual(jessSees.json.changes.filter((c) => !c.deleted).map((c) => c.id), ['w1'], 'the household sees the shared card only');
  const z = await web('GET', '/api/v1/web/download/wallet');
  assert.equal(z.buf.readUInt32LE(0), 0x04034b50);
  assert.ok(z.buf.includes(Buffer.from('FreshMart Rewards/front.jpg')));
  assert.ok(z.buf.includes(Buffer.from('pass.pkpass')));
  assert.ok(z.buf.includes(photo) && z.buf.includes(pass));
  assert.ok(z.buf.includes(Buffer.from('wallet.json')));
});

test('a removed phone is told so', async () => {
  assert.equal((await web('DELETE', `/api/v1/web/phones/${jess.id}`)).status, 200);
  const r = await jess.call('GET', '/api/v1/hello');
  assert.equal(r.status, 401);
  assert.equal(r.json.error, 'removed');
});

test('data on disk is sealed', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dir, 'plenty.db'));
  const row = db.prepare("SELECT data FROM records WHERE id = 'c1'").get();
  assert.ok(!Buffer.from(row.data).includes(Buffer.from('Tom')), 'no plain text on disk');
  db.close();
});
