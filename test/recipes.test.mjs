// 0.9.5: Plenty Recipes (recipes with their photos, and the meal plan).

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
  dir = mkdtempSync(join(tmpdir(), 'pc-recipes-'));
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


test('a recipe and its photo sync, a household one reaches everyone, and Download data zips them with the photos', async () => {
  const sam = await member('Sam');
  const jo = await member('Jo');
  const photo = await sam.call('PUT', '/api/v1/files', null, Buffer.from('a jpeg, honest'), { 'Content-Type': 'image/jpeg' });
  assert.equal(photo.status, 200, JSON.stringify(photo.json));
  const r = await sync(sam, { c: 'recipes', id: 'phone1.r1', base: 0, share: 'household', data: { name: 'Tomato and basil pasta', ingredients: ['400 g spaghetti'], steps: ['Cook.'], photoFile: photo.json.hash } });
  assert.equal(r.ok, true, JSON.stringify(r));
  const seen = (await jo.call('GET', '/api/v1/sync?c=recipes&since=0')).json.changes.find((c) => c.id === 'phone1.r1');
  assert.equal(seen.data.name, 'Tomato and basil pasta');
  // Jo can fetch the photo, because she can see the recipe that uses it
  assert.equal((await jo.call('GET', `/api/v1/files/${photo.json.hash}`)).status, 200);
  // a private one stays with Sam
  await sync(sam, { c: 'recipes', id: 'phone1.r2', base: 0, data: { name: 'Secret sauce' } });
  assert.equal((await jo.call('GET', '/api/v1/sync?c=recipes&since=0')).json.changes.some((c) => c.id === 'phone1.r2'), false);
  // the meal plan
  assert.equal((await sync(sam, { c: 'mealplan', id: 'phone1.m1', base: 0, share: 'household', data: { day: '2026-12-03', slot: 'dinner', text: 'Pasta', recipe: 'phone1.r1' } })).ok, true);
  assert.equal((await jo.call('GET', '/api/v1/sync?c=mealplan&since=0')).json.changes[0].data.text, 'Pasta');
  // the web page lists them, and downloads them as a .zip with the photo inside
  const list = await web('GET', '/api/v1/web/list/recipes');
  assert.ok(list.json.items.some((i) => i.label === 'Tomato and basil pasta'));
  const dl = await web('GET', '/api/v1/web/download/recipes');
  assert.equal(dl.status, 200);
  assert.equal(dl.buf.subarray(0, 2).toString(), 'PK');
  assert.ok(dl.buf.includes(Buffer.from('recipes.json')));
  assert.ok(dl.buf.includes(Buffer.from('photos/Tomato and basil pasta.jpg')));
});
