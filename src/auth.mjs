// Who is asking.
//
// Phones: every request is signed with the phone's own P-256 key (made on the phone when it joined, the
// private half never leaves it). Header:
//   Authorization: PlentyConnect1 d=<device id>, t=<unix ms>, n=<random nonce>, s=<signature>
// The signature (ECDSA P-256 with SHA-256, DER, base64url) covers:
//   "plenty-connect-v1\n" + METHOD + "\n" + path-with-query + "\n" + t + "\n" + n + "\n" + base64url(sha256(body))
// A request more than 10 minutes off the server's clock, or a nonce seen before (kept on disk, so also
// across restarts), is refused.
//
// Browsers: an admin's own passphrase (scrypt, only the hash is kept) gives a session cookie.

import { createPublicKey, verify, scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { b64u, sha256 } from './store.mjs';

export class HttpError extends Error {
  /** [extra]: more for the phone in the answer, beside error and message ({ offset } for an upload). */
  constructor(status, code, message, extra = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const SKEW_MS = 10 * 60 * 1000;
const DEVICE = /^dev_[A-Za-z0-9_-]{12}$/;

export function parseAuthorization(h) {
  const m = /^PlentyConnect1\s+(.+)$/.exec(String(h ?? '').trim());
  if (!m) return null;
  const f = {};
  for (const part of m[1].split(',')) {
    const i = part.indexOf('=');
    if (i > 0) f[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return f;
}

export function signingString(method, path, t, n, body, bodyHash) {
  return `plenty-connect-v1\n${method.toUpperCase()}\n${path}\n${t}\n${n}\n${bodyHash ?? b64u(sha256(body ?? Buffer.alloc(0)))}`;
}

/** Checks a phone's signed request. Returns the device row, or throws HttpError(401). */
export function makePhoneAuth(S, { now = () => Date.now() } = {}) {
  const seen = new Map(); // nonce -> expiry
  const sweep = () => {
    const t = now();
    for (const [k, v] of seen) if (v < t) seen.delete(k);
  };
  /** `bodyHash`: for big uploads streamed to disk, the phone signs the X-Content-SHA256 header instead (checked after). */
  return function check(req, path, body, bodyHash) {
    const f = parseAuthorization(req.headers.authorization);
    if (!f) throw new HttpError(401, 'auth', 'This needs a phone that has joined the server.');
    if (!DEVICE.test(f.d || '') || !/^\d{10,16}$/.test(f.t || '') || !/^[A-Za-z0-9_-]{16,48}$/.test(f.n || '') || !f.s) {
      throw new HttpError(401, 'auth', "That request isn't signed properly.");
    }
    const t = Number(f.t);
    if (Math.abs(now() - t) > SKEW_MS) throw new HttpError(401, 'clock', "This phone's clock is more than 10 minutes out. Check its date and time.");
    const d = S.device(f.d);
    // a newer install of this app on the same phone took over (reinstalled, or the new app ID)
    if (d?.replaced_by) throw new HttpError(401, 'replaced', 'A newer copy of this app on this phone took over from this one. Use the newer one, or join this one again.');
    if (!d || d.removed) throw new HttpError(401, 'removed', 'This phone was removed from the server. Join it again to keep syncing.');
    let ok = false;
    try {
      const key = createPublicKey({ key: Buffer.from(d.pub, 'base64url'), format: 'der', type: 'spki' });
      ok = verify('sha256', Buffer.from(signingString(req.method, path, f.t, f.n, body, bodyHash)), key, Buffer.from(f.s, 'base64url'));
    } catch {
      ok = false;
    }
    if (!ok) throw new HttpError(401, 'auth', "That request isn't signed properly.");
    sweep();
    const nk = `${d.id}:${f.n}`;
    // Seen in memory, or on disk (so a request copied before a restart can't be sent again after it).
    if (seen.has(nk) || (S.useNonce && !S.useNonce(nk, t + SKEW_MS * 2))) throw new HttpError(401, 'replay', 'That request was already used.');
    seen.set(nk, t + SKEW_MS * 2);
    return d;
  };
}

/** A phone's public key as it joins: P-256 SPKI, base64url. Throws HttpError(400) if it isn't one. */
export function checkPublicKey(pub) {
  try {
    const k = createPublicKey({ key: Buffer.from(String(pub), 'base64url'), format: 'der', type: 'spki' });
    if (k.asymmetricKeyType !== 'ec' || k.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('curve');
    return true;
  } catch {
    throw new HttpError(400, 'key', "That phone's key isn't one Plenty Connect can use.");
  }
}

// ---- passphrases (each person's own) ----
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export function hashPassphrase(pass) {
  const salt = randomBytes(16);
  return { salt: b64u(salt), hash: b64u(scryptSync(String(pass).normalize('NFKC'), salt, 32, SCRYPT)) };
}
export function checkPassphrase(pass, stored) {
  if (!stored?.salt || !stored?.hash) return false;
  const h = scryptSync(String(pass).normalize('NFKC'), Buffer.from(stored.salt, 'base64url'), 32, SCRYPT);
  const want = Buffer.from(stored.hash, 'base64url');
  return h.length === want.length && timingSafeEqual(h, want);
}
/** Passphrase rules: at least 12 characters (a few words is best). */
export function passphraseProblem(pass) {
  const p = String(pass ?? '');
  if (p.trim().length < 12) return 'Use at least 12 characters. A few random words works well, like "bin night kettle reef".';
  if (p.length > 200) return "That's too long. Keep it under 200 characters.";
  return null;
}
