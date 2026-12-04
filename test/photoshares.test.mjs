// 0.15.0: Plenty Gallery's photo sharing (photos sent to family through the server, until they have them).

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
  dir = mkdtempSync(join(tmpdir(), 'pc-photoshares-'));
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




test('photos sent to one person reach only them, they tick themselves off, and the sender takes them away', async () => {
  const sam = await member('Sam');
  const jo = await member('Jo');
  const kim = await member('Kim');
  const photo = await sam.call('PUT', '/api/v1/files', null, Buffer.from('a full-size jpeg'), { 'Content-Type': 'image/jpeg' });
  assert.equal(photo.status, 200, JSON.stringify(photo.json));
  const data = { kind: 'photos', name: '1 photo from Sam', files: [{ id: 'f1', name: 'IMG_1.jpg', mime: 'image/jpeg', size: 16, hash: photo.json.hash }], to: [jo.person], got: [], sent: clock };
  const r = await sync(sam, { c: 'photoshares', id: 'phone1.ps-1', base: 0, share: `people:${jo.person}=edit`, data });
  assert.equal(r.ok, true, JSON.stringify(r));
  // Jo sees it and can fetch the photo; Kim can't do either
  const seen = (await jo.call('GET', '/api/v1/sync?c=photoshares&since=0')).json.changes.find((c) => c.id === 'phone1.ps-1');
  assert.equal(seen.data.files[0].hash, photo.json.hash);
  const got = await jo.call('GET', `/api/v1/files/${photo.json.hash}`);
  assert.equal(got.status, 200);
  assert.equal(got.buf.toString(), 'a full-size jpeg');
  assert.equal((await kim.call('GET', '/api/v1/sync?c=photoshares&since=0')).json.changes.some((c) => c.id === 'phone1.ps-1'), false);
  assert.notEqual((await kim.call('GET', `/api/v1/files/${photo.json.hash}`)).status, 200);
  // Jo ticks herself off (she can change it, not delete it or share it on)
  const tick = await sync(jo, { c: 'photoshares', id: 'phone1.ps-1', base: seen.rev, data: { ...data, got: [jo.person] } });
  assert.equal(tick.ok, true, JSON.stringify(tick));
  assert.equal((await sync(jo, { c: 'photoshares', id: 'phone1.ps-1', base: tick.rev, deleted: true })).error, 'not-owner');
  assert.equal((await sync(jo, { c: 'photoshares', id: 'phone1.ps-1', base: tick.rev, share: 'household', data: { ...data, got: [jo.person] } })).error, 'not-owner');
  // Sam sees everyone has them, and deletes it
  const back = (await sam.call('GET', '/api/v1/sync?c=photoshares&since=0')).json.changes.find((c) => c.id === 'phone1.ps-1');
  assert.deepEqual(back.data.got, [jo.person]);
  assert.equal((await sync(sam, { c: 'photoshares', id: 'phone1.ps-1', base: back.rev, deleted: true })).ok, true);
  const gone = (await jo.call('GET', '/api/v1/sync?c=photoshares&since=0')).json.changes.find((c) => c.id === 'phone1.ps-1');
  assert.equal(gone.deleted, true);
});

test('photos sent to everyone reach the whole household', async () => {
  const ann = await member('Ann');
  const ben = await member('Ben');
  const photo = await ann.call('PUT', '/api/v1/files', null, Buffer.from('another jpeg'), { 'Content-Type': 'image/jpeg' });
  await sync(ann, { c: 'photoshares', id: 'phone2.ps-2', base: 0, share: 'household', data: { kind: 'photos', files: [{ id: 'f', name: 'a.jpg', hash: photo.json.hash }], to: [ben.person], got: [], sent: clock } });
  assert.ok((await ben.call('GET', '/api/v1/sync?c=photoshares&since=0')).json.changes.some((c) => c.id === 'phone2.ps-2'));
  assert.equal((await ben.call('GET', `/api/v1/files/${photo.json.hash}`)).status, 200);
});
