// 0.13: two-step sign-in for the web page, like GitHub's. With it on, an admin who signs in with their name and
// passphrase also says yes in the Plenty Connect app on their phone: the web page shows a two-digit number, and the
// app shows three numbers to pick from. Picking the right one signs the page in; picking another, or No, blocks it.
// It's only for the web page (it can change everything on the server): phones sync with their own keys as before.
//
// Off until an admin turns it on (Settings, Sign-in and security). Turned on, it asks away from home (https) and not
// at home (http on your own network) unless the admin ticks that too. Signing in by scanning the page's code with the
// app is already a phone saying yes, so it needs no second step.
//
// Locked out (no phone, forgot the passphrase)? Recovery: `docker exec plenty-connect touch /data/reset-passphrase`
// puts a one-time recovery code in the server's log, which lets someone on the server set a new passphrase.

import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto';

const MIN = 60_000;
export const TWO_STEP = { waitMs: 5 * MIN, max: 50, perPerson: 3 };
export const RECOVERY_MS = 60 * MIN;
const b64u = (b) => Buffer.from(b).toString('base64url');
const hashOf = (x) => createHash('sha256').update(String(x)).digest();
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);

/** What the household chose: { on, home, away }. Off until someone turns it on; on asks away from home only. */
export function twoStepOf(house) {
  const t = house?.twoStep ?? {};
  return { on: !!t.on, home: !!t.home, away: t.away !== false };
}

export function makeTwoStep(S, { now = () => Date.now(), HttpError, isHomeAddress }) {
  const waiting = new Map(); // id -> { person, poll (hash), number, choices, browser, ip, home, made, expires, answer, by }

  const prune = () => {
    const t = now();
    for (const [k, v] of waiting) if (v.expires < t) waiting.delete(k);
  };
  /** The phones that can say yes for someone: their Plenty Connect apps still on the server. */
  const phonesOf = (person) => S.devices().filter((d) => d.person === person && d.app === 'connect');
  /** Does a passphrase sign-in from [ip] need a yes? */
  const needed = (ip) => {
    const t = twoStepOf(S.house());
    return t.on && (isHomeAddress(ip) ? t.home : t.away);
  };

  /** A passphrase sign-in that needs a yes: what the web page shows, and its poll key (only the page has it). */
  function start(person, { browser, ip }) {
    prune();
    const phones = phonesOf(person.id);
    if (!phones.length) {
      throw new HttpError(403, 'two-step', 'Two-step sign-in is on, and you have no phone with the Plenty Connect app joined to say yes. ' +
        'Sign in by scanning the code below with the app, sign in at home, or ask another admin. Locked out? See "Forgot your passphrase?".');
    }
    let mine = 0;
    for (const v of waiting.values()) if (v.person === person.id && !v.answer) mine++;
    if (mine >= TWO_STEP.perPerson || waiting.size >= TWO_STEP.max) throw new HttpError(429, 'slow', 'Too many sign-ins waiting for a phone. Wait a few minutes and try again.');
    const id = b64u(randomBytes(12));
    const poll = b64u(randomBytes(24));
    const number = randomInt(10, 100);
    const others = new Set([number]);
    while (others.size < 3) others.add(randomInt(10, 100));
    const choices = [...others];
    for (let i = choices.length - 1; i > 0; i--) {
      const j = randomInt(0, i + 1);
      [choices[i], choices[j]] = [choices[j], choices[i]];
    }
    waiting.set(id, { person: person.id, poll: hashOf(poll), number, choices, browser, ip, home: isHomeAddress(ip), made: now(), expires: now() + TWO_STEP.waitMs, answer: null, by: null });
    S.note('two-step-asked', { person: person.id, ip });
    return { id, poll, number: String(number), phones: phones.map((d) => d.name), expires: now() + TWO_STEP.waitMs };
  }

  /** The web page asks how its sign-in is going. Returns the person once a phone said yes; null while it waits. */
  function done(id, poll) {
    const r = waiting.get(String(id));
    if (!r || !same(hashOf(poll ?? ''), r.poll)) throw new HttpError(410, 'expired', 'That sign-in has run out. Sign in again.');
    if (r.answer === 'no') {
      waiting.delete(String(id));
      throw new HttpError(403, 'blocked', 'Your phone said no (or a different number was picked), so this sign-in was blocked. Sign in again if that was you.');
    }
    if (r.answer !== 'yes') {
      if (r.expires < now()) {
        waiting.delete(String(id));
        throw new HttpError(410, 'expired', 'No phone said yes in time. Sign in again.');
      }
      return null;
    }
    waiting.delete(String(id));
    return r.person;
  }

  function cancel(id, poll) {
    const r = waiting.get(String(id));
    if (r && same(hashOf(poll ?? ''), r.poll)) waiting.delete(String(id));
  }

  /** What a person's Plenty Connect app shows: their sign-ins waiting for a yes. */
  function list(dev) {
    prune();
    if (dev.app !== 'connect') return [];
    return [...waiting.entries()].filter(([, r]) => r.person === dev.person && !r.answer)
      .map(([id, r]) => ({ id, choices: r.choices.map(String), browser: r.browser, home: r.home, address: r.ip, asked: r.made, expires: r.expires }));
  }

  /** The app answers: the number picked (the right one says yes), or no. */
  function answer(id, dev, { number, no }) {
    const r = waiting.get(String(id));
    if (dev.app !== 'connect') throw new HttpError(403, 'app', 'Say yes in the Plenty Connect app.');
    if (!r || r.person !== dev.person || r.expires < now()) throw new HttpError(410, 'expired', 'That sign-in has run out. Sign in again on the web page.');
    if (r.answer) throw new HttpError(409, 'answered', 'That sign-in was already answered.');
    const right = !no && Number(number) === r.number;
    r.answer = right ? 'yes' : 'no';
    r.by = dev.id;
    S.note(right ? 'two-step-yes' : 'two-step-no', { person: r.person, device: dev.id, wrongNumber: !no && !right });
    if (!no && !right) throw new HttpError(403, 'wrong-number', "That isn't the number on the web page, so the sign-in was blocked. If it was you, sign in again.");
    return { ok: true, signedIn: right };
  }

  // ---- recovery: a one-time code in the server's log, for when nobody can sign in ----
  let recovery = null; // { code (hash), expires }
  function startRecovery() {
    const words = randomBytes(6).toString('hex').toUpperCase();
    const code = `${words.slice(0, 4)}-${words.slice(4, 8)}-${words.slice(8, 12)}`;
    recovery = { code: hashOf(code), expires: now() + RECOVERY_MS };
    S.note('recovery-started', {});
    return code;
  }
  const recovering = () => !!recovery && recovery.expires > now();
  /** True when [code] is the recovery code; used up unless [peek]. */
  function useRecovery(code, { peek = false } = {}) {
    if (!recovering()) return false;
    const ok = same(hashOf(String(code ?? '').replace(/[^A-Z0-9]/gi, '').toUpperCase().replace(/^(.{4})(.{4})(.{4})$/, '$1-$2-$3')), recovery.code);
    if (ok && !peek) recovery = null;
    return ok;
  }

  return { needed, phonesOf, start, done, cancel, list, answer, startRecovery, recovering, useRecovery, prune };
}
