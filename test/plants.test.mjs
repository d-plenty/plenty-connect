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
const calls = [];
const STATES = [
  { entity_id: 'todo.shopping', state: '2', attributes: { friendly_name: 'Shopping' } },
  { entity_id: 'sensor.monstera_soil_moisture', state: '31', attributes: { friendly_name: 'Monstera soil', device_class: 'moisture', unit_of_measurement: '%' } },
  { entity_id: 'sensor.fern_soil', state: 'unavailable', attributes: { friendly_name: 'Fern soil', device_class: 'moisture', unit_of_measurement: '%' } },
  { entity_id: 'sensor.bathroom_humidity', state: '70', attributes: { friendly_name: 'Bathroom', device_class: 'humidity', unit_of_measurement: '%' } },
  { entity_id: 'binary_sensor.leak', state: 'off', attributes: { friendly_name: 'Leak', device_class: 'moisture' } },
];
let plantnetStatus = 200;
const fakeFetch = async (url, opts = {}) => {
  const u = String(url);
  calls.push({ url: u, method: opts.method ?? 'GET', auth: opts.headers?.Authorization, body: opts.body });
  if (u.startsWith('http://ha.test')) return new Response(JSON.stringify(STATES), { status: 200 });
  if (u.startsWith('https://my-api.plantnet.org/')) {
    if (plantnetStatus !== 200) return new Response('{}', { status: plantnetStatus });
    return new Response(JSON.stringify({ results: [
      { score: 0.91, species: { scientificNameWithoutAuthor: 'Monstera deliciosa', commonNames: ['Monstera', 'Swiss cheese plant'], family: { scientificNameWithoutAuthor: 'Araceae' } } },
      { score: 0.03, species: { scientificNameWithoutAuthor: 'Philodendron bipinnatifidum', commonNames: [], family: { scientificNameWithoutAuthor: 'Araceae' } } },
    ] }), { status: 200 });
  }
  if (u === 'http://ai.test:11434/api/tags') return new Response(JSON.stringify({ models: [{ name: 'llava:latest' }, { name: 'gemma3:4b' }] }), { status: 200 });
  if (u === 'http://ai.test:11434/api/generate') return new Response(JSON.stringify({ response: ' Water it when the top few centimetres are dry. ' }), { status: 200 });
  return new Response('nope', { status: 404 });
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
  dir = mkdtempSync(join(tmpdir(), 'pc-plants-'));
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

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(200)]).toString('base64');

test('the server lists the plant collections, so Plenty Plants syncs', async () => {
  const sam = await member('Sam');
  const hello = await sam.call('GET', '/api/v1/hello');
  assert.equal(hello.status, 200);
  const colls = JSON.stringify(hello.json.collections ?? hello.json);
  assert.ok(colls.includes('planthomes') && colls.includes('"plants"'), colls.slice(0, 400));
});

test('a home and a plant with its journal photo sync to the household, and download as a zip with the photos', async () => {
  const sam = await member('Sam2');
  const jo = await member('Jo');
  const photo = await sam.call('PUT', '/api/v1/files', null, Buffer.from(JPEG, 'base64'), { 'Content-Type': 'image/jpeg' });
  assert.equal(photo.status, 200, JSON.stringify(photo.json));
  const home = await sync(sam, { c: 'planthomes', id: 'phone1.h1', base: 0, share: 'household', data: { name: 'Home', place: 'Bohle Plains, Queensland', lat: -19.31, lon: 146.69, climate: 'tropical', spots: [{ id: 's1', name: 'Lounge', light: 'medium', outdoors: false }], created: clock } });
  assert.equal(home.ok, true, JSON.stringify(home));
  const plant = {
    name: 'Monstera', scientific: 'Monstera deliciosa', family: 'Araceae', homeId: 'phone1.h1', spotId: 's1', status: 'growing', careKey: 'monstera',
    every: { water: 7 }, last: { water: clock }, photos: [photo.json.hash], log: [{ id: 'l1', kind: 'water', at: clock, by: 'Sam', text: '', photo: photo.json.hash }],
    created: clock, changed: clock,
  };
  const p = await sync(sam, { c: 'plants', id: 'phone1.p1', base: 0, share: 'household', data: plant });
  assert.equal(p.ok, true, JSON.stringify(p));
  const seen = (await jo.call('GET', '/api/v1/sync?c=plants&since=0')).json.changes.find((c) => c.id === 'phone1.p1');
  assert.equal(seen.data.scientific, 'Monstera deliciosa');
  assert.equal((await jo.call('GET', `/api/v1/files/${photo.json.hash}`)).status, 200, 'Jo can see the plant, so its photo too');
  // Jo waters it: last change wins, Sam's phone gets her journal entry
  const w = await sync(jo, { c: 'plants', id: 'phone1.p1', base: seen.rev, data: { ...plant, log: [...plant.log, { id: 'l2', kind: 'water', at: clock + 1, by: 'Jo', text: '' }] } });
  assert.equal(w.ok, true, JSON.stringify(w));
  const back = (await sam.call('GET', '/api/v1/sync?c=plants&since=0')).json.changes.find((c) => c.id === 'phone1.p1');
  assert.equal(back.data.log.length, 2);
  // a private plant stays with Sam
  await sync(sam, { c: 'plants', id: 'phone1.p2', base: 0, share: 'private', data: { name: 'Secret cactus', scientific: 'Echinopsis' } });
  assert.equal((await jo.call('GET', '/api/v1/sync?c=plants&since=0')).json.changes.some((c) => c.id === 'phone1.p2'), false);

  // the web page: the name with the scientific name under it, and the home with where it is
  const list = (await web('GET', '/api/v1/web/list/plants')).json.items.find((i) => i.id === 'phone1.p1');
  assert.equal(list.label, 'Monstera');
  assert.equal(list.sub, 'Monstera deliciosa');
  const h = (await web('GET', '/api/v1/web/list/planthomes')).json.items.find((i) => i.id === 'phone1.h1');
  assert.equal(h.sub, 'Bohle Plains, Queensland · 1 spot');
  const dl = await web('GET', '/api/v1/web/download/plants');
  assert.equal(dl.status, 200);
  assert.equal(dl.buf.subarray(0, 2).toString(), 'PK');
  for (const name of ['plants.json', 'photos/Monstera.jpg', 'photos/Monstera water.jpg']) assert.ok(dl.buf.includes(Buffer.from(name)), name);
});

test('soil sensors: only moisture sensors in %, for people allowed Home Assistant, and an empty list without it', async () => {
  const kim = await member('Kim');
  // no Home Assistant yet: an empty list, not an error
  const none = await kim.call('GET', '/api/v1/plants/sensors');
  assert.equal(none.status, 200);
  assert.deepEqual(none.json.sensors, []);
  const c = await web('PUT', '/api/v1/web/ha', { url: 'http://ha.test:8123', token: 'a-long-lived-token' });
  assert.equal(c.status, 200, JSON.stringify(c.json));
  const r = await kim.call('GET', '/api/v1/plants/sensors');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.sensors, [
    { entity: 'sensor.fern_soil', name: 'Fern soil', value: null },
    { entity: 'sensor.monstera_soil_moisture', name: 'Monstera soil', value: 31 },
  ]);
  // the token went to Home Assistant, never to the phone
  assert.ok(calls.some((x) => x.url === 'http://ha.test:8123/api/states' && x.auth === 'Bearer a-long-lived-token'));
  assert.ok(!JSON.stringify(r.json).includes('a-long-lived-token'));
  // an admin takes Home Assistant off Kim
  await web('PATCH', '/api/v1/web/ha', { access: { everyone: false, people: [], newUsers: false } });
  const no = await kim.call('GET', '/api/v1/plants/sensors');
  assert.equal(no.status, 403);
  assert.equal(no.json.error, 'ha-access');
  await web('PATCH', '/api/v1/web/ha', { access: { everyone: true, people: [], newUsers: true } });
});

test('identify: 404 until an admin sets a Pl@ntNet key, then the server asks Pl@ntNet and never shows the key', async () => {
  const lee = await member('Lee');
  const off = await lee.call('POST', '/api/v1/plants/identify', { images: [JPEG], organs: ['leaf'] });
  assert.equal(off.status, 404, 'an app reads 404 as "not on this server" and leaves the source out');
  assert.equal((await web('PUT', '/api/v1/web/plants/identify', { plantnetKey: 'not a key!' })).status, 400);
  const set = await web('PUT', '/api/v1/web/plants/identify', { plantnetKey: '2b10abcdefghijklmnopqrstu' });
  assert.equal(set.status, 200, JSON.stringify(set.json));
  assert.equal(set.json.identify.set, true);
  assert.ok(!JSON.stringify(set.json).includes('2b10abcdefghijklmnopqrstu'));
  assert.ok(!JSON.stringify((await web('GET', '/api/v1/web/plants')).json).includes('2b10abc'));
  const r = await lee.call('POST', '/api/v1/plants/identify', { images: [JPEG, JPEG], organs: ['leaf', 'nonsense'] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.results[0], { scientific: 'Monstera deliciosa', common: 'Monstera', family: 'Araceae', score: 0.91 });
  assert.equal(r.json.results[1].common, '');
  const sent = calls.filter((x) => x.url.startsWith('https://my-api.plantnet.org/')).pop();
  assert.ok(sent.url.includes('api-key=2b10abcdefghijklmnopqrstu'));
  assert.deepEqual(sent.body.getAll('organs'), ['leaf', 'auto'], 'an organ Pl@ntNet doesn\'t know goes as auto');
  assert.equal(sent.body.getAll('images').length, 2);
  // bad photos, too many photos, Pl@ntNet's daily limit
  assert.equal((await lee.call('POST', '/api/v1/plants/identify', { images: [Buffer.from('not a jpeg').toString('base64')] })).status, 400);
  assert.equal((await lee.call('POST', '/api/v1/plants/identify', { images: Array(6).fill(JPEG) })).status, 400);
  plantnetStatus = 429;
  assert.equal((await lee.call('POST', '/api/v1/plants/identify', { images: [JPEG] })).status, 503);
  plantnetStatus = 404;
  assert.deepEqual((await lee.call('POST', '/api/v1/plants/identify', { images: [JPEG] })).json, { results: [] });
  plantnetStatus = 200;
  // an admin takes the key off
  await web('PUT', '/api/v1/web/plants/identify', { plantnetKey: '' });
  assert.equal((await lee.call('POST', '/api/v1/plants/identify', { images: [JPEG] })).status, 404);
});

test('household AI: checked when it\'s set up, then phones ask it, with a photo if they send one', async () => {
  const ana = await member('Ana');
  assert.equal((await ana.call('POST', '/api/v1/plants/ai', { prompt: 'Why are the leaves yellow?' })).status, 404);
  const missing = await web('PUT', '/api/v1/web/plants/ai', { url: 'http://ai.test:11434', model: 'mistral' });
  assert.equal(missing.status, 400);
  assert.match(missing.json.message, /llava:latest, gemma3:4b/);
  const set = await web('PUT', '/api/v1/web/plants/ai', { url: 'http://ai.test:11434/', model: 'llava' });
  assert.equal(set.status, 200, JSON.stringify(set.json));
  assert.deepEqual(set.json.ai, { set: true, url: 'http://ai.test:11434', model: 'llava', key: false });
  const r = await ana.call('POST', '/api/v1/plants/ai', { prompt: 'How often should I water a monstera?', image: JPEG });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.text, 'Water it when the top few centimetres are dry.');
  const sent = JSON.parse(calls.filter((x) => x.url.endsWith('/api/generate')).pop().body);
  assert.equal(sent.model, 'llava');
  assert.equal(sent.stream, false);
  assert.equal(sent.images.length, 1);
  assert.equal((await ana.call('POST', '/api/v1/plants/ai', { prompt: '   ' })).status, 400);
  // only admins set it up
  assert.equal((await ana.call('PUT', '/api/v1/web/plants/ai', { url: '' })).status, 403);
  await web('PUT', '/api/v1/web/plants/ai', { url: '' });
  assert.equal((await ana.call('POST', '/api/v1/plants/ai', { prompt: 'Hello' })).status, 404);
});
