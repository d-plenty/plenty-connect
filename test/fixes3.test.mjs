// 0.9.4: a calendar link's address only reaches admins.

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
  dir = mkdtempSync(join(tmpdir(), 'pc-fixes3-'));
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


test("a calendar link's address (it can hold a private token) only goes to admins' phones", async () => {
  const sam = await member('Sam');
  // the admin's own phone
  const inv = await web('POST', '/api/v1/web/invite', { person: (await web('GET', '/api/v1/web/users')).json.users.find((p) => p.admin).id });
  const mine = phone();
  const j = await req('POST', '/api/v1/join', { body: { code: inv.json.code, device: { pub: mine.pub, name: 'Admin phone', app: 'calendar' } } });
  assert.equal(j.status, 200, JSON.stringify(j.json));
  mine.id = j.json.deviceId;
  app.store.putRecord({ coll: 'calendars', id: 'cal_school', owner: 'household', share: 'household:view', deleted: false,
    data: { name: 'School terms', color: '#F2B53A', kind: 'link', url: 'https://example.com/cal.ics?token=secret', refresh: 'daily' }, by: 'web' });
  const seen = async (p) => (await p.call('GET', '/api/v1/sync?c=calendars&since=0')).json.changes.find((c) => c.id === 'cal_school');
  const forSam = await seen(sam);
  assert.equal(forSam.data.name, 'School terms');
  assert.equal(forSam.data.kind, 'link');
  assert.equal('url' in forSam.data, false);
  assert.equal((await seen(mine)).data.url, 'https://example.com/cal.ics?token=secret');
});

test("a full space never stops a phone's next backup: its own older backups make way", async () => {
  // this server gives each person 4096 bytes (see env)
  const p = await member('Kim');
  const put = (n) => p.call('PUT', '/api/v1/backups?app=notes', null, Buffer.alloc(n, 7), { 'Content-Type': 'application/octet-stream' });
  for (let i = 0; i < 3; i++) assert.equal((await put(1200)).status, 200);
  // 3600 used: a fourth 1200 only fits if the oldest goes
  assert.equal((await put(1200)).status, 200);
  const left = (await p.call('GET', '/api/v1/backups')).json.backups;
  assert.equal(left.length, 3);
  // bigger than the whole space: refused, and nothing deleted
  assert.equal((await put(5000)).status, 507);
  assert.equal((await p.call('GET', '/api/v1/backups')).json.backups.length, 3);
});

test("files of someone taken off for good go at the next tidy-up, without the 30 days' wait", async () => {
  const hash = app.store.putFile(Buffer.from(`theirs ${randomBytes(8).toString('hex')}`), { type: 'image/jpeg', owner: 'per_long_gone' });
  const kept = app.store.putFile(Buffer.from(`mine ${randomBytes(8).toString('hex')}`), { type: 'image/jpeg', owner: (await web('GET', '/api/v1/web/users')).json.users[0].id });
  app.backups.prune();
  assert.equal(app.store.getFile(hash), null);
  assert.ok(app.store.getFile(kept), 'a member\'s new file waits for its record');
});

test("the web page lists a text by who it's with, not \"(no name)\", and never by what it says", async () => {
  const p = await member('Robin');
  await sync(p, { c: 'messages', id: `${p.id.slice(0, 12)}.sms1`, base: 0, data: { thread: '1', addresses: ['0400 999 000'], type: 'in', body: 'secret words', date: clock, read: true, sim: '1', parts: [] } });
  const items = (await web('GET', '/api/v1/web/list/messages')).json.items;
  const it = items.find((i) => i.id.endsWith('.sms1'));
  assert.equal(it.label, '0400 999 000');
  assert.ok(!JSON.stringify(items).includes('secret words'));
});
