// 0.13: two-step sign-in for the web page (a yes in the Plenty Connect app), and the recovery code for when
// nobody can sign in.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto';
import { makeServer } from '../src/server.mjs';
import { signingString } from '../src/auth.mjs';

let dir, app, base, logs = [];
const PASS = 'bin night kettle reef';
const AWAY = { 'X-Forwarded-For': '203.0.113.9' };
const req = async (method, path, { body, headers = {} } = {}) => {
  const r = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const type = r.headers.get('content-type') ?? '';
  return { status: r.status, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0], json: type.includes('json') ? await r.json() : null };
};
const as = (cookie) => (method, path, body, headers = {}) => req(method, path, { body, headers: { Cookie: cookie, ...headers } });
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
let admin, adminId, connectPhone, notesPhone, samId;
const joinAs = async (person, app) => {
  const inv = await admin('POST', '/api/v1/web/invite', { person });
  const p = phone();
  const j = await req('POST', '/api/v1/join', { body: { code: inv.json.code, name: 'Declan', device: { name: `phone (${app})`, pub: p.pub, app } } });
  assert.equal(j.status, 200, JSON.stringify(j.json));
  p.id = j.json.deviceId;
  return p;
};
const login = (headers = {}) => req('POST', '/api/v1/web/login', { body: { name: 'Declan', passphrase: PASS }, headers });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pc-2step-'));
  app = makeServer({ dataDir: dir, env: { PLENTY_SETUP_CODE: 'ABCD-EFGH-IJKL', PLENTY_TRUST_PROXY: '1' }, log: (...a) => logs.push(a.join(' ')), timers: false });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const s = await req('POST', '/api/v1/setup', { body: { setupCode: 'ABCD-EFGH-IJKL', houseName: 'Home', yourName: 'Declan', passphrase: PASS } });
  admin = as(s.cookie);
  adminId = s.json.person.id;
  await admin('PUT', '/api/v1/web/addresses', { home: '192.168.1.20:8787', away: 'https://connect.example.com' });
  notesPhone = await joinAs(adminId, 'notes');
});
after(async () => {
  await new Promise((r) => app.server.close(r));
  app.store.close();
  rmSync(dir, { recursive: true, force: true });
});

test('two-step is off to begin with, and turning it on needs a Plenty Connect app of your own', async () => {
  const o = await admin('GET', '/api/v1/web/overview');
  assert.deepEqual({ on: o.json.twoStep.on, home: o.json.twoStep.home, away: o.json.twoStep.away }, { on: false, home: false, away: true });
  assert.equal(o.json.twoStep.yours, false);
  // a Notes app on the phone isn't enough: the yes is said in the Plenty Connect app
  const r = await admin('PUT', '/api/v1/web/two-step', { on: true });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'no-phone');
  connectPhone = await joinAs(adminId, 'connect');
  const ok = await admin('PUT', '/api/v1/web/two-step', { on: true });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.twoStep, { on: true, home: false, away: true });
});

test('at home (http) the passphrase alone still signs in; away it waits for the phone', async () => {
  const home = await login();
  assert.equal(home.status, 200);
  assert.ok(home.json.ok && home.cookie, 'signed in at home');
  const away = await login(AWAY);
  assert.equal(away.status, 200);
  assert.ok(!away.cookie, 'no session yet');
  const t = away.json.twoStep;
  assert.match(t.number, /^\d{2}$/);
  assert.deepEqual(t.phones, ['phone (connect)']);
  const wait = await req('POST', '/api/v1/web/login/wait', { body: { id: t.id, poll: t.poll }, headers: AWAY });
  assert.deepEqual(wait.json, { waiting: true });
  // only the Plenty Connect app sees it: three numbers, one of them the page's
  const notes = await notesPhone.call('GET', '/api/v1/two-step');
  assert.deepEqual(notes.json.waiting, []);
  const l = await connectPhone.call('GET', '/api/v1/two-step');
  assert.equal(l.json.waiting.length, 1);
  const w = l.json.waiting[0];
  assert.equal(w.choices.length, 3);
  assert.ok(w.choices.includes(t.number));
  assert.equal(w.home, false);
  assert.equal(w.address, '203.0.113.9');
  // the wrong poll key can't take the session
  const thief = await req('POST', '/api/v1/web/login/wait', { body: { id: t.id, poll: 'x'.repeat(32) }, headers: AWAY });
  assert.equal(thief.status, 410);
  const yes = await connectPhone.call('POST', `/api/v1/two-step/${w.id}`, { number: Number(t.number) });
  assert.equal(yes.status, 200, JSON.stringify(yes.json));
  const done = await req('POST', '/api/v1/web/login/wait', { body: { id: t.id, poll: t.poll }, headers: AWAY });
  assert.equal(done.status, 200);
  assert.ok(done.json.ok && done.cookie);
  const o = await as(done.cookie)('GET', '/api/v1/web/overview');
  assert.equal(o.status, 200);
  // used up
  const again = await req('POST', '/api/v1/web/login/wait', { body: { id: t.id, poll: t.poll }, headers: AWAY });
  assert.equal(again.status, 410);
});

test('picking another number, or No, blocks the sign-in', async () => {
  for (const how of ['wrong', 'no']) {
    const away = await login(AWAY);
    const t = away.json.twoStep;
    const w = (await connectPhone.call('GET', '/api/v1/two-step')).json.waiting.find((x) => x.id === t.id);
    const r = how === 'no' ? await connectPhone.call('POST', `/api/v1/two-step/${w.id}`, { no: true })
      : await connectPhone.call('POST', `/api/v1/two-step/${w.id}`, { number: Number(w.choices.find((c) => c !== t.number)) });
    assert.equal(r.status, how === 'no' ? 200 : 403);
    const done = await req('POST', '/api/v1/web/login/wait', { body: { id: t.id, poll: t.poll }, headers: AWAY });
    assert.equal(done.status, 403);
    assert.ok(!done.cookie);
    // and it can't be answered again
    const twice = await connectPhone.call('POST', `/api/v1/two-step/${w.id}`, { number: Number(t.number) });
    assert.equal(twice.status, 410);
  }
});

test('asking at home too, when ticked; an admin without the app is told what to do', async () => {
  await admin('PUT', '/api/v1/web/two-step', { home: true });
  const home = await login();
  assert.ok(home.json.twoStep, 'at home it asks too');
  // Sam is made an admin, with a passphrase but no Plenty Connect app
  const sam = await admin('POST', '/api/v1/web/people', { name: 'Sam' });
  samId = sam.json.person.id;
  await admin('PATCH', `/api/v1/web/people/${samId}`, { admin: true, passphrase: 'kettle reef bin night' });
  const o = await admin('GET', '/api/v1/web/overview');
  assert.deepEqual(o.json.twoStep.adminsWithout, ['Sam']);
  const s = await req('POST', '/api/v1/web/login', { body: { name: 'Sam', passphrase: 'kettle reef bin night' } });
  assert.equal(s.status, 403);
  assert.match(JSON.stringify(s.json), /Plenty Connect app/);
  const none = await admin('PUT', '/api/v1/web/two-step', { home: false, away: false });
  assert.equal(none.status, 400);
  await admin('PUT', '/api/v1/web/two-step', { home: false });
});

test('the recovery code: touch reset-passphrase, then a new passphrase (and two-step off) from the sign-in page', async () => {
  const about = await req('GET', '/api/v1/about');
  assert.equal(about.json.recovering, false);
  const early = await req('POST', '/api/v1/recover', { body: { recoveryCode: 'AAAA-BBBB-CCCC', name: 'Declan', passphrase: 'a brand new passphrase' } });
  assert.equal(early.status, 409);
  writeFileSync(join(dir, 'reset-passphrase'), '');
  // the minute tick picks it up (timers are off in tests, so ask for it as the tick would)
  const code = app.handle.startRecovery();
  assert.match(code, /^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
  assert.equal((await req('GET', '/api/v1/about')).json.recovering, true);
  const wrong = await req('POST', '/api/v1/recover', { body: { recoveryCode: 'AAAA-BBBB-CCCC', name: 'Declan', passphrase: 'a brand new passphrase' } });
  assert.equal(wrong.status, 403);
  const nobody = await req('POST', '/api/v1/recover', { body: { recoveryCode: code, name: 'Nobody', passphrase: 'a brand new passphrase' } });
  assert.equal(nobody.status, 404);
  const ok = await req('POST', '/api/v1/recover', { body: { recoveryCode: code.toLowerCase().replace(/-/g, ' '), name: 'Declan', passphrase: 'a brand new passphrase', twoStepOff: true }, headers: AWAY });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.ok(ok.cookie);
  // the old passphrase is gone, the new one signs in (from away, with two-step now off), the code is used up
  assert.equal((await login(AWAY)).status, 401);
  const n = await req('POST', '/api/v1/web/login', { body: { name: 'Declan', passphrase: 'a brand new passphrase' }, headers: AWAY });
  assert.ok(n.json.ok && n.cookie);
  const twice = await req('POST', '/api/v1/recover', { body: { recoveryCode: code, name: 'Declan', passphrase: 'another new passphrase' } });
  assert.equal(twice.status, 409);
  const o = await as(n.cookie)('GET', '/api/v1/web/overview');
  assert.equal(o.json.twoStep.on, false);
});

test('the reset file is picked up by the server and removed', async () => {
  writeFileSync(join(dir, 'reset-passphrase'), '');
  app.checkReset();
  assert.equal(existsSync(join(dir, 'reset-passphrase')), false);
  assert.ok(logs.some((l) => /RECOVERY CODE [0-9A-F]{4}-/.test(l)));
});
