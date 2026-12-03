// 0.9.3: downloads with a password, signing in with a phone from away, Home Assistant's token and a new
// address, each person's room on the server, and re-sharing a calendar's events.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign, randomBytes, createHash, pbkdf2Sync, createCipheriv, createHmac } from 'node:crypto';
import { makeServer } from '../src/server.mjs';
import { signingString } from '../src/auth.mjs';

let dir, app, base, cookie;
let clock = Date.now();
const env = { PLENTY_SETUP_CODE: 'ABCD-EFGH-IJKL', PLENTY_TRUST_PROXY: '1', PLENTY_STORAGE_PER_PERSON_GB: String(4096 / 1024 ** 3) };
const haCalls = [];
const fakeFetch = async (url, opts = {}) => {
  haCalls.push({ url: String(url), auth: opts.headers?.Authorization });
  return new Response(JSON.stringify([{ entity_id: 'todo.shopping', attributes: { friendly_name: 'Shopping' } }]), { status: 200 });
};

const req = async (method, path, { body, headers = {}, raw } = {}) => {
  const r = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  const buf = Buffer.from(await r.arrayBuffer());
  let json = null;
  try {
    json = JSON.parse(buf.toString('utf8'));
  } catch {
    /* not JSON */
  }
  return { status: r.status, headers: r.headers, json, buf };
};
const web = (method, path, body) => req(method, path, { body, headers: { Cookie: cookie, Origin: base } });

function phone() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const p = { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url') };
  p.call = (method, path, body, rawBytes, extra = {}, hashHeader) => {
    const bytes = rawBytes ?? (body ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0));
    const t = String(clock);
    const n = randomBytes(18).toString('base64url');
    const s = sign('sha256', Buffer.from(signingString(method, path, t, n, bytes, hashHeader)), privateKey).toString('base64url');
    return req(method, path, { raw: bytes.length ? bytes : undefined, headers: { Authorization: `PlentyConnect1 d=${p.id}, t=${t}, n=${n}, s=${s}`, 'Content-Type': 'application/json', ...extra } });
  };
  return p;
}
async function member(name) {
  const inv = await web('POST', '/api/v1/web/invite', {});
  const p = phone();
  const r = await req('POST', '/api/v1/join', { body: { code: inv.json.code, name, device: { pub: p.pub, name: `${name}'s phone`, app: 'notes' } } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  p.id = r.json.deviceId;
  p.person = r.json.person.id;
  return p;
}
const sync = async (p, change) => (await p.call('POST', '/api/v1/sync', { changes: [change] })).json.results[0];

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pc-fixes2-'));
  app = makeServer({ dataDir: dir, env, log: () => {}, timers: false, now: () => clock, fetchFn: fakeFetch });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const r = await req('POST', '/api/v1/setup', { body: { setupCode: env.PLENTY_SETUP_CODE, houseName: 'Home', yourName: 'Admin', passphrase: 'bin night kettle reef' } });
  cookie = r.headers.get('set-cookie').split(';')[0];
  await web('PUT', '/api/v1/web/addresses', { home: 'http://192.168.1.5:8787' });
});
after(async () => {
  await new Promise((resolve) => app.server.close(resolve));
  app.store.close();
  rmSync(dir, { recursive: true, force: true });
});


/** Reads a zip made by zip() with a password (AES-256, AE-2): name -> bytes. Throws on a wrong password. */
function openAesZip(buf, password) {
  const out = {};
  let at = 0;
  while (buf.readUInt32LE(at) === 0x04034b50) {
    assert.equal(buf.readUInt16LE(at + 8), 99, 'AES method');
    assert.equal(buf.readUInt16LE(at + 6) & 1, 1, 'encrypted flag');
    const size = buf.readUInt32LE(at + 18);
    const nameLen = buf.readUInt16LE(at + 26);
    const extraLen = buf.readUInt16LE(at + 28);
    const name = buf.subarray(at + 30, at + 30 + nameLen).toString('utf8');
    const data = buf.subarray(at + 30 + nameLen + extraLen, at + 30 + nameLen + extraLen + size);
    const salt = data.subarray(0, 16);
    const k = pbkdf2Sync(Buffer.from(password), salt, 1000, 66, 'sha1');
    if (!k.subarray(64, 66).equals(data.subarray(16, 18))) throw new Error('wrong password');
    const ct = data.subarray(18, data.length - 10);
    assert.ok(createHmac('sha1', k.subarray(32, 64)).update(ct).digest().subarray(0, 10).equals(data.subarray(data.length - 10)), 'mac');
    const ecb = createCipheriv('aes-256-ecb', k.subarray(0, 32), null);
    ecb.setAutoPadding(false);
    const plain = Buffer.alloc(ct.length);
    for (let i = 0; i < ct.length; i += 16) {
      const ctr = Buffer.alloc(16);
      ctr.writeUInt32LE(i / 16 + 1, 0);
      const ks = ecb.update(ctr);
      for (let j = 0; j < 16 && i + j < ct.length; j++) plain[i + j] = ct[i + j] ^ ks[j];
    }
    out[name] = plain;
    at += 30 + nameLen + extraLen + size;
  }
  return out;
}

let alice, bob;
test('people join', async () => {
  alice = await member('Alice');
  bob = await member('Bob');
});

test('a download with a password is an AES-256 zip that only that password opens', async () => {
  await sync(alice, { c: 'contacts', id: 'c1', base: 0, data: { name: 'Nan', phones: ['0400 000 000'] } });
  const r = await req('POST', '/api/v1/web/download/contacts', { body: { person: '*', password: 'kettle reef 42' }, headers: { Cookie: cookie, Origin: base } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /\.vcf\.zip"/);
  const files = openAesZip(r.buf, 'kettle reef 42');
  const [only] = Object.values(files);
  assert.match(only.toString(), /BEGIN:VCARD[\s\S]*Nan/);
  assert.throws(() => openAesZip(r.buf, 'wrong password'));
  assert.ok(!r.buf.includes(Buffer.from('Nan')), 'nothing readable without the password');
  // a .zip already (notes): its files encrypted, not a zip in a zip
  await sync(alice, { c: 'notes', id: 'n1', base: 0, data: { title: 'Shopping', path: 'Shopping.md', text: 'milk' } });
  const notes = await req('POST', '/api/v1/web/download/notes', { body: { person: '*', password: 'kettle reef 42' }, headers: { Cookie: cookie, Origin: base } });
  assert.equal(openAesZip(notes.buf, 'kettle reef 42')['Shopping.md'].toString(), 'milk');
  const short = await req('POST', '/api/v1/web/download/notes', { body: { person: '*', password: 'short' }, headers: { Cookie: cookie, Origin: base } });
  assert.equal(short.status, 400);
  // without one: as before
  const plain = await req('GET', '/api/v1/web/download/contacts', { headers: { Cookie: cookie } });
  assert.match(plain.buf.toString(), /BEGIN:VCARD/);
});

test('signing in with a phone: refused from away unless turned on, and the phone sees what is asking first', async () => {
  const away = { Origin: base, 'X-Forwarded-For': '203.0.113.9', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Firefox/140.0' };
  const refused = await req('POST', '/api/v1/web/qr', { headers: away });
  assert.equal(refused.status, 403);
  assert.equal((await req('PUT', '/api/v1/web/signin-away', { body: { on: true }, headers: { Cookie: cookie, Origin: base } })).status, 200);
  const q = await req('POST', '/api/v1/web/qr', { headers: away });
  assert.equal(q.status, 200);
  const code = new URL(q.json.link).searchParams.get('q');
  // make Bob an admin so his phone can approve
  await web('PATCH', `/api/v1/web/people/${bob.person}`, { admin: true });
  const peek = await bob.call('POST', '/api/v1/qr/peek', { code });
  assert.equal(peek.status, 200);
  assert.equal(peek.json.browser, 'Firefox on Windows');
  assert.equal(peek.json.home, false);
  assert.equal((await bob.call('POST', '/api/v1/qr/approve', { code })).status, 200);
  // at home it always works
  await req('PUT', '/api/v1/web/signin-away', { body: { on: false }, headers: { Cookie: cookie, Origin: base } });
  assert.equal((await req('POST', '/api/v1/web/qr', { headers: { Origin: base, 'X-Forwarded-For': '192.168.1.40' } })).status, 200);
});

test("Home Assistant's saved token is never sent to a new address", async () => {
  const c1 = await web('PUT', '/api/v1/web/ha', { url: 'http://homeassistant.local:8123', token: 'secret-ha-token' });
  assert.equal(c1.status, 200, JSON.stringify(c1.json));
  haCalls.length = 0;
  const moved = await web('PUT', '/api/v1/web/ha', { url: 'https://evil.example.com' });
  assert.equal(moved.status, 400);
  assert.ok(!haCalls.some((c) => c.url.startsWith('https://evil.example.com')), 'nothing sent to the new address');
  // the same address keeps working without pasting it again
  assert.equal((await web('PUT', '/api/v1/web/ha', { url: 'http://homeassistant.local:8123' })).status, 200);
});

test("each person's room on the server: a file past it is turned down", async () => {
  const ok = await alice.call('PUT', '/api/v1/files', null, randomBytes(3000));
  assert.equal(ok.status, 200);
  const full = await alice.call('PUT', '/api/v1/files', null, randomBytes(3000));
  assert.equal(full.status, 507);
  assert.match(full.json.message, /full/);
  // someone else still has their own room
  assert.equal((await bob.call('PUT', '/api/v1/files', null, randomBytes(3000))).status, 200);
});

test("re-sharing a calendar re-shares its events (found without opening every record)", async () => {
  const cal = await sync(alice, { c: 'calendars', id: 'cal_a', base: 0, data: { name: 'Footy' } });
  const ev = await sync(alice, { c: 'events', id: 'ev_a', base: 0, data: { calendar: 'cal_a', title: 'Training', start: 1 } });
  assert.ok(ev.ok);
  assert.equal((await bob.call('GET', '/api/v1/sync?c=events&since=0')).json.changes.filter((c) => c.id === 'ev_a').length, 0);
  await sync(alice, { c: 'calendars', id: 'cal_a', base: cal.rev, share: 'household:view', data: { name: 'Footy' } });
  const seen = (await bob.call('GET', '/api/v1/sync?c=events&since=0')).json.changes.filter((c) => c.id === 'ev_a');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].share, 'household:view');
});

test('a family contact reads the same on the web page and the phones, whoever changed it last', async () => {
  const made = await web('POST', '/api/v1/web/items/contacts', { name: 'Aunty May', phones: ['0400 111 222'], emails: ['may@example.com'] });
  assert.equal(made.status, 200);
  const onPhone = (await alice.call('GET', '/api/v1/sync?c=contacts&since=0')).json.changes.find((c) => c.id === made.json.id);
  assert.deepEqual(onPhone.data.name, { display: 'Aunty May', given: 'Aunty', family: 'May' });
  assert.deepEqual(onPhone.data.phones, [{ type: 'mobile', number: '0400 111 222' }]);
  // a phone writes it back in its own shape (FamilyContacts): the web page still shows words
  const r = await sync(alice, { c: 'contacts', id: made.json.id, base: onPhone.rev, data: { ...onPhone.data, name: { given: 'May', family: 'Smith' }, phones: [{ type: 'mobile', number: '0400 333 444' }] } });
  assert.ok(r.ok, JSON.stringify(r));
  const form = await web('GET', `/api/v1/web/items/contacts/${made.json.id}`);
  assert.equal(form.json.data.name, 'May Smith');
  assert.deepEqual(form.json.data.phones, ['0400 333 444']);
  const list = await web('GET', '/api/v1/web/list/contacts');
  assert.ok(list.json.items.some((i) => i.label === 'May Smith'));
  assert.ok(!JSON.stringify(list.json).includes('[object Object]'));
  const vcf = await req('GET', '/api/v1/web/download/contacts', { headers: { Cookie: cookie } });
  assert.match(vcf.buf.toString(), /FN:May Smith/);
  assert.match(vcf.buf.toString(), /TEL;TYPE=MOBILE:0400 333 444/);
});

test('moving the data key into PLENTY_DATA_KEY_FILE takes it out of keys.json, and a different key is refused', async () => {
  const { openStore } = await import('../src/store.mjs');
  const { readFileSync, writeFileSync } = await import('node:fs');
  const d = mkdtempSync(join(tmpdir(), 'pc-key-'));
  const S1 = openStore(d, { env: {} });
  const id = 'n_key';
  S1.putRecord({ coll: 'notes', id, owner: 'x', share: 'private', deleted: false, data: { text: 'still readable' }, by: 't' });
  S1.close();
  const k = JSON.parse(readFileSync(join(d, 'keys.json'), 'utf8')).dataKey;
  const wrong = join(d, '..', `wrong-${randomBytes(4).toString('hex')}`);
  writeFileSync(wrong, randomBytes(32).toString('base64url'));
  assert.throws(() => openStore(d, { env: { PLENTY_DATA_KEY_FILE: wrong } }), /different key/);
  const right = join(d, '..', `right-${randomBytes(4).toString('hex')}`);
  writeFileSync(right, k);
  const S2 = openStore(d, { env: { PLENTY_DATA_KEY_FILE: right } });
  assert.equal(S2.readData(S2.getRecord('notes', id)).text, 'still readable');
  S2.close();
  assert.equal(JSON.parse(readFileSync(join(d, 'keys.json'), 'utf8')).dataKey, undefined);
  rmSync(d, { recursive: true, force: true });
  rmSync(wrong, { force: true });
  rmSync(right, { force: true });
});
