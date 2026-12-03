// 0.9.3 security fixes: who may download a file, files nobody uses any more, a deleted note's history, the
// visitor's address behind a proxy, the household-wide slow-down, and replacing map regions.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign, randomBytes, createHash } from 'node:crypto';
import { makeServer } from '../src/server.mjs';
import { signingString } from '../src/auth.mjs';

let dir, app, base, cookie;
let clock = Date.now();
const env = { PLENTY_SETUP_CODE: 'ABCD-EFGH-IJKL', PLENTY_TRUST_PROXY: '1' };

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
  dir = mkdtempSync(join(tmpdir(), 'pc-fixes-'));
  app = makeServer({ dataDir: dir, env, log: () => {}, timers: false, now: () => clock });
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

let alice, bob, carol;
test('people join', async () => {
  alice = await member('Alice');
  bob = await member('Bob');
  carol = await member('Carol');
});

test('a file: its sender and people who can see what uses it can download it; nobody else can', async () => {
  const bytes = Buffer.from(`Alice's recording ${randomBytes(8).toString('hex')}`);
  const up = await alice.call('PUT', '/api/v1/files', null, bytes, { 'X-Plenty-Type': 'audio/mp4' });
  assert.equal(up.status, 200);
  const hash = up.json.hash;
  // before anything uses it: only Alice
  assert.equal((await alice.call('GET', `/api/v1/files/${hash}`)).status, 200);
  assert.equal((await bob.call('GET', `/api/v1/files/${hash}`)).status, 404);
  // a private recording that uses it: still only Alice
  const r1 = await sync(alice, { c: 'recordings', id: 'rec_a1', base: 0, data: { name: 'Memo', file: hash } });
  assert.ok(r1.ok);
  assert.equal((await bob.call('GET', `/api/v1/files/${hash}`)).status, 404);
  // shared with Bob: Bob can, Carol can't
  const r2 = await sync(alice, { c: 'recordings', id: 'rec_a1', base: r1.rev, share: `people:${bob.person}=view`, data: { name: 'Memo', file: hash } });
  assert.ok(r2.ok);
  const got = await bob.call('GET', `/api/v1/files/${hash}`);
  assert.equal(got.status, 200);
  assert.equal(got.buf.toString(), bytes.toString());
  assert.equal((await carol.call('GET', `/api/v1/files/${hash}`)).status, 404);
  // no longer shared: Bob can't again
  const r3 = await sync(alice, { c: 'recordings', id: 'rec_a1', base: r2.rev, share: 'private', data: { name: 'Memo', file: hash } });
  assert.ok(r3.ok);
  assert.equal((await bob.call('GET', `/api/v1/files/${hash}`)).status, 404);
});

test('files nothing uses go at the tidy-up once nothing has used them for 30 days; a fresh upload waits for its record', async () => {
  const old = Buffer.from(`old ${randomBytes(8).toString('hex')}`);
  const oldHash = (await alice.call('PUT', '/api/v1/files', null, old)).json.hash;
  const r = await sync(alice, { c: 'wallet', id: 'card_2', base: 0, data: { name: 'Gym card', front: oldHash } });
  clock += 40 * 86_400_000;
  app.backups.prune();
  assert.ok(existsSync(join(dir, 'files', oldHash)), 'used by a card: kept, however old');
  const del = await sync(alice, { c: 'wallet', id: 'card_2', base: r.rev, deleted: true });
  clock += 20 * 86_400_000;
  app.backups.prune();
  assert.ok(existsSync(join(dir, 'files', oldHash)), 'card deleted 20 days ago: still kept (it could come back from a bin)');
  // put back from the phone's recycle bin: its photo is still there
  const back = await sync(alice, { c: 'wallet', id: 'card_2', base: del.rev, data: { name: 'Gym card', front: oldHash } });
  assert.ok(back.ok);
  clock += 40 * 86_400_000;
  app.backups.prune();
  assert.ok(existsSync(join(dir, 'files', oldHash)), 'back in use: kept');
  await sync(alice, { c: 'wallet', id: 'card_2', base: back.rev, deleted: true });
  const fresh = Buffer.from(`fresh ${randomBytes(8).toString('hex')}`);
  const freshHash = (await alice.call('PUT', '/api/v1/files', null, fresh)).json.hash;
  clock += 31 * 86_400_000;
  const fresher = Buffer.from(`fresher ${randomBytes(8).toString('hex')}`);
  const fresherHash = (await alice.call('PUT', '/api/v1/files', null, fresher)).json.hash;
  app.backups.prune();
  assert.ok(!existsSync(join(dir, 'files', oldHash)), 'nothing has used it for 31 days: gone');
  assert.equal(app.store.getFile(oldHash), null);
  assert.ok(!existsSync(join(dir, 'files', freshHash)), 'sent 31 days ago and never used: gone');
  assert.ok(existsSync(join(dir, 'files', fresherHash)), 'just sent, no record yet: kept for now');
});

test("someone making a deleted note again doesn't get its old owner's history", async () => {
  const n1 = await sync(carol, { c: 'notes', id: 'note_c1', base: 0, data: { title: 'Diary', text: 'private, before sharing' } });
  const n2 = await sync(carol, { c: 'notes', id: 'note_c1', base: n1.rev, share: `people:${bob.person}=view`, data: { title: 'Diary', text: 'shared' } });
  const gone = await sync(carol, { c: 'notes', id: 'note_c1', base: n2.rev, deleted: true });
  const mine = await sync(bob, { c: 'notes', id: 'note_c1', base: gone.rev, data: { title: 'Mine now', text: '' } });
  assert.ok(mine.ok);
  const h = await bob.call('GET', '/api/v1/history/notes/note_c1');
  assert.equal(h.status, 200);
  assert.ok(!JSON.stringify(h.json).includes('private, before sharing'));
  assert.equal(h.json.versions.length, 0);
});

test('the owner deleting and making their own note again keeps its history (undo still works)', async () => {
  const n1 = await sync(carol, { c: 'notes', id: 'note_c2', base: 0, data: { title: 'List', text: 'v1' } });
  const n2 = await sync(carol, { c: 'notes', id: 'note_c2', base: n1.rev, data: { title: 'List', text: 'v2' } });
  const gone = await sync(carol, { c: 'notes', id: 'note_c2', base: n2.rev, deleted: true });
  await sync(carol, { c: 'notes', id: 'note_c2', base: gone.rev, data: { title: 'List', text: 'v3' } });
  const h = await carol.call('GET', '/api/v1/history/notes/note_c2');
  assert.ok(JSON.stringify(h.json).includes('v1'));
});

test('a made-up X-Forwarded-For address doesn\'t get around the wrong-passphrase limit', async () => {
  let slowed = 0;
  for (let i = 0; i < 10; i++) {
    const r = await req('POST', '/api/v1/web/login', { body: { name: 'Admin', passphrase: `wrong ${i}` }, headers: { Origin: base, 'X-Forwarded-For': `203.0.113.${i}, 198.51.100.7` } });
    if (r.status === 429) slowed++;
  }
  assert.ok(slowed >= 4, `slowed ${slowed} of 10`);
});

test("guesses from outside don't lock out an admin at home", async () => {
  for (let i = 0; i < 40; i++) await req('POST', '/api/v1/web/login', { body: { name: 'x', passphrase: 'y' }, headers: { Origin: base, 'X-Forwarded-For': `198.51.100.${i + 20}` } });
  const outside = await req('POST', '/api/v1/web/login', { body: { name: 'Admin', passphrase: 'bin night kettle reef' }, headers: { Origin: base, 'X-Forwarded-For': '192.0.2.99' } });
  assert.equal(outside.status, 429, 'from outside: slowed down');
  const home = await req('POST', '/api/v1/web/login', { body: { name: 'Admin', passphrase: 'bin night kettle reef' }, headers: { Origin: base, 'X-Forwarded-For': '192.168.1.50' } });
  assert.equal(home.status, 200, 'at home: still gets in');
});

test('a phone that isn\'t an admin can add a map region but not replace one', async () => {
  const body = Buffer.from('a map region');
  const sha = createHash('sha256').update(body).digest('base64url');
  const path = '/api/v1/maps/Test_Region.mwm';
  const first = await bob.call('PUT', path, null, body, { 'X-Content-SHA256': sha, 'Content-Type': 'application/octet-stream' }, sha);
  assert.equal(first.status, 200, JSON.stringify(first.json));
  const again = await carol.call('PUT', path, null, body, { 'X-Content-SHA256': sha, 'Content-Type': 'application/octet-stream' }, sha);
  assert.equal(again.status, 409);
});
