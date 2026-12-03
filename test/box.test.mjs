import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign, randomBytes, createHash, createPublicKey, diffieHellman, hkdfSync, createCipheriv, createDecipheriv } from 'node:crypto';
import { makeServer } from '../src/server.mjs';
import { signingString } from '../src/auth.mjs';

let dir, server, base, cookie, serverKey;

const plain = async (method, path, { body, headers = {} } = {}) => {
  const r = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, headers: r.headers, json: await r.json().catch(() => null) };
};

// What the Plenty apps do: a new key per request, ECDH with the server's key, HKDF, AES-GCM both ways.
function boxed(method, path, bodyObj, { headers = {}, key = serverKey, tamper = false } = {}) {
  const eph = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const ephPub = eph.publicKey.export({ type: 'spki', format: 'der' });
  const secret = diffieHellman({ privateKey: eph.privateKey, publicKey: createPublicKey({ key: Buffer.from(key, 'base64url'), format: 'der', type: 'spki' }) });
  const salt = Buffer.concat([ephPub, Buffer.from(key, 'base64url')]);
  const reqKey = Buffer.from(hkdfSync('sha256', secret, salt, 'plenty-connect-box-v1 request', 32));
  const resKey = Buffer.from(hkdfSync('sha256', secret, salt, 'plenty-connect-box-v1 answer', 32));
  const bytes = bodyObj ? Buffer.from(JSON.stringify(bodyObj)) : Buffer.alloc(0);
  let sent = Buffer.alloc(0);
  if (bytes.length) {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', reqKey, iv);
    const ct = Buffer.concat([c.update(bytes), c.final()]);
    sent = Buffer.concat([iv, c.getAuthTag(), ct]);
    if (tamper) sent[sent.length - 1] ^= 1;
  }
  return fetch(base + path, { method, headers: { 'X-Plenty-Box': `v1 ${ephPub.toString('base64url')}`, 'Content-Type': 'application/octet-stream', ...headers }, body: sent.length ? sent : undefined }).then(async (r) => {
    const blob = Buffer.from(await r.arrayBuffer());
    let json = null;
    if (r.headers.get('x-plenty-box') === 'v1') {
      try {
        const d = createDecipheriv('aes-256-gcm', resKey, blob.subarray(0, 12));
        d.setAuthTag(blob.subarray(12, 28));
        json = JSON.parse(Buffer.concat([d.update(blob.subarray(28)), d.final()]).toString());
      } catch {
        json = null; // not for us
      }
    }
    return { status: r.status, headers: r.headers, json, blob, bytes };
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pcbox-'));
  ({ server } = makeServer({ dataDir: dir, env: { PLENTY_SETUP_CODE: 'ABCD-EFGH-IJKL' }, log: () => {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await plain('POST', '/api/v1/setup', { body: { setupCode: 'abcd efgh ijkl', houseName: 'Home', yourName: 'Declan', passphrase: 'bin night kettle reef' } });
  cookie = r.headers.get('set-cookie').split(';')[0];
});
after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

test('the QR code carries the fingerprint of the server key', async () => {
  const box = await plain('GET', '/api/v1/box');
  serverKey = box.json.key;
  assert.equal(box.json.fingerprint, createHash('sha256').update(Buffer.from(serverKey, 'base64url')).digest('base64url'));
  const inv = await plain('POST', '/api/v1/web/invite', { body: {}, headers: { Cookie: cookie } });
  const link = new URL(inv.json.link.replace('plentyconnect://', 'http://'));
  assert.equal(link.searchParams.get('k'), box.json.fingerprint);
});

test('a phone joins and syncs over the encrypted link', async () => {
  const inv = await plain('POST', '/api/v1/web/invite', { body: {}, headers: { Cookie: cookie } });
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const j = await boxed('POST', '/api/v1/join', { code: inv.json.code, name: 'Jess', device: { name: 'Pixel', pub, app: 'todo', version: '0.2.0' } });
  assert.equal(j.status, 200);
  assert.equal(j.headers.get('x-plenty-box'), 'v1');
  assert.ok(!j.blob.toString('latin1').includes('Jess'), 'the answer is not readable on the wire');
  assert.equal(j.json.box, serverKey);
  const id = j.json.deviceId;
  const signed = (method, path, body) => {
    const bytes = body ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0);
    const t = String(Date.now());
    const n = randomBytes(18).toString('base64url');
    const s = sign('sha256', Buffer.from(signingString(method, path, t, n, bytes)), privateKey).toString('base64url');
    return boxed(method, path, body, { headers: { Authorization: `PlentyConnect1 d=${id}, t=${t}, n=${n}, s=${s}` } });
  };
  const hello = await signed('GET', '/api/v1/hello');
  assert.equal(hello.status, 200);
  assert.equal(hello.json.house, 'Home');
  const put = await signed('POST', '/api/v1/sync', { changes: [{ c: 'todo', id: 't_secret', data: { title: 'Buy a ring' } }] });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  assert.ok(!put.blob.toString('latin1').includes('t_secret'));
  const got = await signed('GET', '/api/v1/sync?c=todo&since=0');
  assert.equal(got.json.changes.find((c) => c.id === 't_secret').data.title, 'Buy a ring');
  // errors come back encrypted too
  const bad = await boxed('GET', '/api/v1/hello');
  assert.equal(bad.status, 401);
  assert.equal(bad.json.error, 'auth');
});

test('a changed or wrong-key request is refused', async () => {
  const t = await boxed('POST', '/api/v1/join', { code: 'x'.repeat(20), device: {} }, { tamper: true });
  assert.equal(t.status, 400);
  assert.equal(t.json.error, 'box');
  const bad = await fetch(base + '/api/v1/hello', { headers: { 'X-Plenty-Box': 'v1 nope' } });
  assert.equal(bad.status, 400);
  const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const wrong = await boxed('POST', '/api/v1/join', { code: 'y'.repeat(20) }, { key: other });
  assert.equal(wrong.status, 400, 'encrypted for some other server');
  assert.equal(wrong.json, null, 'and the answer is no use to whoever sent it');
});

test('the server key stays the same after a restart', async () => {
  server.close();
  ({ server } = makeServer({ dataDir: dir, env: { PLENTY_SETUP_CODE: 'ABCD-EFGH-IJKL' }, log: () => {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await plain('GET', '/api/v1/box')).json.key, serverKey);
});
