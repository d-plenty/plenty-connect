// 0.14.0: Plenty Warranty (warranties with their receipts and claims, and the household's reminder settings).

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
  dir = mkdtempSync(join(tmpdir(), 'pc-warranty-'));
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



test('a warranty and its receipt sync, a household one reaches everyone, and someone who can only see it can\'t change it', async () => {
  const sam = await member('Sam');
  const jo = await member('Jo');
  const receipt = await sam.call('PUT', '/api/v1/files', null, Buffer.from('%PDF-1.4 a receipt'), { 'Content-Type': 'application/pdf' });
  assert.equal(receipt.status, 200, JSON.stringify(receipt.json));
  const w = {
    kind: 'warranty', name: 'Dishwasher', brand: 'Bosch', vendor: 'Harvey Norman', purchaseDate: '2026-03-01', years: 2, expires: '2028-03-01',
    price: 899.5, currency: 'AUD', serials: ['S1', 'S,2'], tags: ['kitchen'],
    files: [{ id: 'aaaaaaaa-1111-2222-3333-444444444444', name: 'receipt.pdf', kind: 'receipt', mime: 'application/pdf', size: 18, hash: receipt.json.hash }],
    claims: [{ id: 'c1', date: '2026-09-01', status: 'In Progress', number: 'HN-7', description: 'Leaks', files: [] }],
  };
  const r = await sync(sam, { c: 'warranties', id: 'phone1.w1', base: 0, share: 'household:view', data: w });
  assert.equal(r.ok, true, JSON.stringify(r));
  const seen = (await jo.call('GET', '/api/v1/sync?c=warranties&since=0')).json.changes.find((c) => c.id === 'phone1.w1');
  assert.equal(seen.data.name, 'Dishwasher');
  assert.equal(seen.share, 'household:view');
  // Jo can fetch the receipt, because she can see the warranty it's on
  assert.equal((await jo.call('GET', `/api/v1/files/${receipt.json.hash}`)).status, 200);
  // but can't change it
  const no = await sync(jo, { c: 'warranties', id: 'phone1.w1', base: seen.rev, data: { ...w, name: 'Mine now' } });
  assert.equal(no.error, 'view-only');
  // a private one stays with Sam, and its receipt with it
  const secret = await sam.call('PUT', '/api/v1/files', null, Buffer.from('another receipt'), { 'Content-Type': 'image/jpeg' });
  await sync(sam, { c: 'warranties', id: 'phone1.w2', base: 0, data: { kind: 'warranty', name: 'Ring', files: [{ id: 'b', name: 'r.jpg', mime: 'image/jpeg', hash: secret.json.hash }] } });
  assert.equal((await jo.call('GET', '/api/v1/sync?c=warranties&since=0')).json.changes.some((c) => c.id === 'phone1.w2'), false);
  assert.notEqual((await jo.call('GET', `/api/v1/files/${secret.json.hash}`)).status, 200);
  // shared "can edit": Jo's change goes in, and Sam's phone gets it
  await sync(sam, { c: 'warranties', id: 'phone1.w1', base: r.rev, share: 'household', data: w });
  const cur = (await jo.call('GET', '/api/v1/sync?c=warranties&since=0')).json.changes.find((c) => c.id === 'phone1.w1');
  const yes = await sync(jo, { c: 'warranties', id: 'phone1.w1', base: cur.rev, data: { ...w, claims: [{ ...w.claims[0], status: 'Resolved' }] } });
  assert.equal(yes.ok, true, JSON.stringify(yes));
  const back = (await sam.call('GET', '/api/v1/sync?c=warranties&since=0')).json.changes.find((c) => c.id === 'phone1.w1');
  assert.equal(back.data.claims[0].status, 'Resolved');
  assert.equal(back.owner, sam.person);

  // the web page lists them with when they end, and Download data zips them with the receipt and a Warracker spreadsheet
  const list = await web('GET', '/api/v1/web/list/warranties');
  const it = list.json.items.find((i) => i.label === 'Dishwasher');
  assert.equal(it.ends, '2028-03-01');
  assert.equal(it.vendor, 'Harvey Norman');
  assert.equal(it.files, 1);
  assert.equal(it.openClaims, 0);
  const dl = await web('GET', '/api/v1/web/download/warranties');
  assert.equal(dl.status, 200);
  assert.equal(dl.buf.subarray(0, 2).toString(), 'PK');
  for (const name of ['warranties.json', 'warranties.csv', 'files/aaaaaaaa-1111-2222-3333-444444444444.pdf']) assert.ok(dl.buf.includes(Buffer.from(name)), name);
  assert.ok(dl.buf.includes(Buffer.from('ProductName,PurchaseDate,WarrantyDurationYears')));
  assert.ok(dl.buf.includes(Buffer.from('"[""S1"",""S,2""]"')), 'serials with a comma go as JSON, as Warracker writes them');
});

test('the household\'s reminder settings: admins set them, everyone sees them, only admins change them', async () => {
  const kim = await member('Kim');
  // nothing set: the usual ones
  const first = await web('GET', '/api/v1/web/warranty-defaults');
  assert.deepEqual(first.json.defaults.remind, [30, 7]);
  assert.equal(first.json.set, false);
  // set on the web page (odd values tamed)
  const put = await web('PUT', '/api/v1/web/warranty-defaults', { remind: [7, 90, 7, -3, 500, 0], hour: 30, soonDays: 45, expired: false, claimDays: 7, newPlace: 'household' });
  assert.equal(put.status, 200);
  assert.deepEqual(put.json.defaults.remind, [90, 7, 0]);
  assert.equal(put.json.defaults.hour, 9);
  assert.equal(put.json.defaults.newPlace, 'household');
  // everyone's phone gets it, as the household's, view only
  const seen = (await kim.call('GET', '/api/v1/sync?c=warranties&since=0')).json.changes.find((c) => c.id === 'household.warranty-defaults');
  assert.equal(seen.owner, 'household');
  assert.equal(seen.share, 'household:view');
  assert.equal(seen.data.kind, 'defaults');
  assert.equal(seen.data.soonDays, 45);
  // someone who isn't an admin can't change it from their phone
  const no = await sync(kim, { c: 'warranties', id: 'household.warranty-defaults', base: seen.rev, data: { ...seen.data, remind: [1] } });
  assert.equal(no.error, 'view-only');
  // and the web page needs an admin anyway (no cookie: no)
  assert.equal((await req('PUT', '/api/v1/web/warranty-defaults', { body: { remind: [1] }, headers: { Origin: base } })).status, 401);
  // it isn't listed as a warranty, or in the download
  const dl = await web('GET', '/api/v1/web/download/warranties');
  assert.ok(!dl.buf.includes(Buffer.from('Reminder settings for everyone')));
});

test('a person\'s own reminder settings stay theirs', async () => {
  const lee = await member('Lee');
  const max = await member('Max');
  const r = await sync(lee, { c: 'warranties', id: `${lee.id.slice(0, 12)}.reminders`, base: 0, share: 'private', data: { kind: 'prefs', own: true, remind: [14], updated: 5 } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await max.call('GET', '/api/v1/sync?c=warranties&since=0')).json.changes.some((c) => c.data?.kind === 'prefs'), false);
});
