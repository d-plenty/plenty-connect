// 0.4: everyone has their own passphrase; admins sign in to the web page with their name and passphrase, or by
// scanning a QR code with their phone; an admin's phone (the Plenty Connect app) can do what the page does;
// join once gives a phone's other Plenty apps their own codes. Plus moving an old household passphrase over.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { makeServer } from '../src/server.mjs';
import { openStore } from '../src/store.mjs';
import { signingString, hashPassphrase } from '../src/auth.mjs';

let dir, server, base;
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
const PASS = 'bin night kettle reef';
let declan, dad, sarah, declanPhone, sarahPhone;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pc-people-'));
  ({ server } = makeServer({ dataDir: dir, env: { PLENTY_SETUP_CODE: 'ABCD-EFGH-IJKL' }, log: () => {}, timers: false }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const joinAs = async (web, person, name) => {
  const inv = await web('POST', '/api/v1/web/invite', { person });
  const p = phone();
  const j = await req('POST', '/api/v1/join', { body: { code: inv.json.code, name, device: { name: `${name}'s phone`, pub: p.pub, app: 'connect' } } });
  assert.equal(j.status, 200, JSON.stringify(j.json));
  p.id = j.json.deviceId;
  return p;
};

test('whoever sets up is an admin with their own passphrase', async () => {
  const s = await req('POST', '/api/v1/setup', { body: { setupCode: 'ABCD-EFGH-IJKL', houseName: 'Home', yourName: 'Declan', passphrase: PASS } });
  assert.equal(s.status, 200);
  assert.equal(s.json.person.admin, true);
  declan = as(s.cookie);
  await declan('PUT', '/api/v1/web/addresses', { home: '192.168.1.20:8787' });
  const ov = await declan('GET', '/api/v1/web/overview');
  assert.equal(ov.json.me.name, 'Declan');
  assert.equal(ov.json.me.hasPassphrase, true);
});

test('admins sign in with name and passphrase; the same answer for any wrong part', async () => {
  const wrongPass = await req('POST', '/api/v1/web/login', { body: { name: 'Declan', passphrase: 'wrong wrong wrong' } });
  const wrongName = await req('POST', '/api/v1/web/login', { body: { name: 'Nobody', passphrase: PASS } });
  assert.equal(wrongPass.status, 401);
  assert.equal(wrongName.status, 401);
  assert.equal(wrongPass.json.message, wrongName.json.message, "doesn't say which part was wrong");
  const ok = await req('POST', '/api/v1/web/login', { body: { name: 'DECLAN', passphrase: PASS } });
  assert.equal(ok.status, 200);
});

test('someone who isn\'t an admin can\'t use the web page, even with a passphrase', async () => {
  const p = await declan('POST', '/api/v1/web/people', { name: 'Sarah' });
  sarah = p.json.person.id;
  assert.equal((await declan('PATCH', `/api/v1/web/people/${sarah}`, { passphrase: 'short' })).status, 400, 'passphrase rules apply');
  assert.equal((await declan('PATCH', `/api/v1/web/people/${sarah}`, { passphrase: 'sarah has a long one' })).status, 200);
  const s = await req('POST', '/api/v1/web/login', { body: { name: 'Sarah', passphrase: 'sarah has a long one' } });
  assert.equal(s.status, 401);
});

test('an admin makes another admin, who can sign in; taking it away signs them out', async () => {
  const p = await declan('POST', '/api/v1/web/people', { name: 'Dad' });
  dad = p.json.person.id;
  await declan('PATCH', `/api/v1/web/people/${dad}`, { passphrase: 'dads own passphrase', admin: true });
  const s = await req('POST', '/api/v1/web/login', { body: { name: 'Dad', passphrase: 'dads own passphrase' } });
  assert.equal(s.status, 200);
  const dadWeb = as(s.cookie);
  assert.equal((await dadWeb('GET', '/api/v1/web/overview')).status, 200);
  await declan('PATCH', `/api/v1/web/people/${dad}`, { admin: false });
  assert.equal((await dadWeb('GET', '/api/v1/web/overview')).status, 401, 'signed out straight away');
});

test('the last admin can\'t stop being one', async () => {
  const ov = await declan('GET', '/api/v1/web/overview');
  const r = await declan('PATCH', `/api/v1/web/people/${ov.json.me.id}`, { admin: false });
  assert.equal(r.status, 409);
});

test('changing your passphrase needs the current one and signs you out', async () => {
  assert.equal((await declan('POST', '/api/v1/web/passphrase', { current: 'wrong wrong wrong', passphrase: 'a brand new passphrase' })).status, 401);
  const r = await declan('POST', '/api/v1/web/passphrase', { current: PASS, passphrase: 'a brand new passphrase' });
  assert.equal(r.status, 200);
  assert.equal((await declan('GET', '/api/v1/web/overview')).status, 401);
  const s = await req('POST', '/api/v1/web/login', { body: { name: 'Declan', passphrase: 'a brand new passphrase' } });
  declan = as(s.cookie);
});

test('an admin\'s phone does what the web page does; anyone else\'s phone can\'t', async () => {
  const ov = await declan('GET', '/api/v1/web/overview');
  declanPhone = await joinAs(declan, ov.json.me.id, 'Declan');
  sarahPhone = await joinAs(declan, sarah, 'Sarah');
  const a = await declanPhone.call('GET', '/api/v1/web/overview');
  assert.equal(a.status, 200);
  assert.equal(a.json.me.name, 'Declan');
  const b = await sarahPhone.call('GET', '/api/v1/web/overview');
  assert.equal(b.status, 403);
  assert.equal((await sarahPhone.call('POST', '/api/v1/web/invite', {})).status, 403);
});

test('QR sign-in: the page shows a code, an admin\'s phone says yes, only that page gets in', async () => {
  const q = await req('POST', '/api/v1/web/qr');
  assert.equal(q.status, 200);
  assert.match(q.json.link, /^plentyconnect:\/\/signin\?s=srv_.+&q=/);
  const code = new URL(q.json.link.replace('plentyconnect://', 'https://x/')).searchParams.get('q');
  const waiting = await req('POST', `/api/v1/web/qr/${q.json.id}`, { body: { poll: q.json.poll } });
  assert.equal(waiting.json.waiting, true);
  assert.equal((await sarahPhone.call('POST', '/api/v1/qr/approve', { code })).status, 403, 'not an admin');
  assert.equal((await req('POST', `/api/v1/web/qr/${q.json.id}`, { body: { poll: 'guess' } })).status, 404, 'the poll key is needed');
  assert.equal((await declanPhone.call('POST', '/api/v1/qr/approve', { code })).status, 200);
  assert.equal((await declanPhone.call('POST', '/api/v1/qr/approve', { code })).status, 404, 'once');
  const done = await req('POST', `/api/v1/web/qr/${q.json.id}`, { body: { poll: q.json.poll } });
  assert.equal(done.status, 200);
  assert.equal(done.json.person.name, 'Declan');
  assert.equal((await as(done.cookie)('GET', '/api/v1/web/overview')).status, 200);
  assert.equal((await req('POST', `/api/v1/web/qr/${q.json.id}`, { body: { poll: q.json.poll } })).status, 404, 'used up');
  assert.equal((await req('POST', '/api/v1/web/qr', { headers: { Origin: 'https://evil.example.com' } })).status, 403);
});

test('join once: codes for the phone\'s other apps join them as the same person', async () => {
  const r = await sarahPhone.call('POST', '/api/v1/join-codes', { apps: ['org.plentysoftware.todo', 'org.plentysoftware.notes', 'bad app!'] });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json.codes).sort(), ['org.plentysoftware.notes', 'org.plentysoftware.todo']);
  const c = new URL(r.json.codes['org.plentysoftware.todo'].replace('plentyconnect://', 'https://x/')).searchParams.get('c');
  const todo = phone();
  const j = await req('POST', '/api/v1/join', { body: { code: c, name: 'Someone else', device: { name: "Sarah's phone", pub: todo.pub, app: 'todo' } } });
  assert.equal(j.status, 200);
  assert.equal(j.json.person.id, sarah, 'joins as Sarah, whatever name it sends');
});

test('an old household passphrase becomes the first admin\'s', () => {
  const d = mkdtempSync(join(tmpdir(), 'pc-old-'));
  try {
    const S = openStore(d, { env: {} });
    const old = hashPassphrase('the old household one');
    const p = S.addPerson('Declan', true);
    S.addPerson('Sarah');
    S.setHouse({ name: 'Home', pass: old });
    assert.equal(S.migratePassphrase(), true);
    assert.equal(S.house().pass, undefined, 'household passphrase dropped');
    assert.deepEqual(S.passOf(p.id), old);
    assert.equal(S.migratePassphrase(), false, 'only once');
    S.db.close();
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
