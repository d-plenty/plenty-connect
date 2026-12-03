// The encrypted link between phones and the server ("box").
//
// At home the server is often reached over plain http://, so on top of each request being signed, everything
// a phone sends and gets back is encrypted. The server has a long-term P-256 key (made on first start, kept in
// keys.json). Its fingerprint is in every QR code, so a phone knows it's talking to this server and not to
// something pretending to be it.
//
// For each request the phone makes a new P-256 key, and both sides work out the same secret (ECDH). From it,
// HKDF-SHA256 makes two AES-256-GCM keys: one for the request, one for the answer.
//   Request header:  X-Plenty-Box: v1 <phone's new public key, SPKI, base64url>
//   Request body:    iv (12) | tag (16) | ciphertext   (or empty)
//   Answer header:   X-Plenty-Box: v1
//   Answer body:     iv (12) | tag (16) | ciphertext
// The path is not hidden; bodies (and so every piece of household data) are.

import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, createHash } from 'node:crypto';
import { seal, open } from './store.mjs';

export const BOX_HEADER = 'x-plenty-box';
const INFO_REQ = 'plenty-connect-box-v1 request';
const INFO_RES = 'plenty-connect-box-v1 answer';

/** A new server key: { priv: pkcs8 b64u, pub: spki b64u }. */
export function newBoxKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    priv: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
    pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
  };
}

/** What a QR code carries: base64url(sha256(spki)). */
export function fingerprint(pubB64u) {
  return createHash('sha256').update(Buffer.from(pubB64u, 'base64url')).digest('base64url');
}

/** The two keys for one request, from the phone's new public key. */
export function boxKeys(serverPriv, serverPub, phonePubB64u) {
  const priv = createPrivateKey({ key: Buffer.from(serverPriv, 'base64url'), format: 'der', type: 'pkcs8' });
  const phonePub = Buffer.from(phonePubB64u, 'base64url');
  const pub = createPublicKey({ key: phonePub, format: 'der', type: 'spki' });
  if (pub.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('not P-256');
  const secret = diffieHellman({ privateKey: priv, publicKey: pub });
  const salt = Buffer.concat([phonePub, Buffer.from(serverPub, 'base64url')]);
  return {
    req: Buffer.from(hkdfSync('sha256', secret, salt, INFO_REQ, 32)),
    res: Buffer.from(hkdfSync('sha256', secret, salt, INFO_RES, 32)),
  };
}

/** Reads the header: the phone's key, or null if the request isn't boxed. Throws on a bad header. */
export function parseBoxHeader(value) {
  if (value === undefined || value === null || value === '') return null;
  const m = /^v1 ([A-Za-z0-9_-]{60,200})$/.exec(String(value).trim());
  if (!m) throw new Error('bad box header');
  return m[1];
}

export const sealBox = (key, plain) => seal(key, plain);
export const openBox = (key, blob) => open(key, blob);
