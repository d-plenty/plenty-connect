// The HTTP API: /api/v1/... (docs/protocol.md has the full list).
//   Anyone:  health, about, setup (only before there's a household), web login, join (with a code)
//   Phones:  hello, sync (get and send), files, leave
//   Admins: everything on the web page (a browser signed in with name and passphrase or a phone QR code, or an
//   admin's phone sending signed requests to the same routes)

import { fingerprint } from './box.mjs';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { HttpError, makePhoneAuth, checkPublicKey, hashPassphrase, checkPassphrase, passphraseProblem } from './auth.mjs';
import { COLLECTIONS, isCollection, parseShare, formatShare, rightOf, parentRef, viewOnlyShare, b64u, sha256, HOUSEHOLD, prefixOf, PIECE } from './store.mjs';
import { cleanAddress, placeOf } from './addr.mjs';
import { isHomeAddress } from './net.mjs';
import { toDownload, ics, zip, unzipStored } from './download.mjs';
import { KEEP_CHOICES } from './backup.mjs';
import { makeTwoStep, twoStepOf } from './twostep.mjs';

export const VERSION = '0.16.0';
const INVITE_TTL = 15 * 60 * 1000;
const SESSION_TTL = 30 * 24 * 3600 * 1000;
const COOKIE = 'plenty_session';
// Checked against when the name isn't known, so a wrong name takes as long as a wrong passphrase.
const DUMMY_HASH = hashPassphrase('not-a-real-passphrase-0000');
const NAME_MAX = 60;

/** A contact's name in words, whether it's plain words or the phones' { display, given, family }. */
export const nameText = (n) => (n && typeof n === 'object' ? String(n.display || [n.given, n.family].filter(Boolean).join(' ') || '') : String(n ?? ''));
/** Phone numbers or emails as words, whether plain words or the phones' { number } / { address }. */
const textsOf = (v, key) => (Array.isArray(v) ? v.map((x) => (x && typeof x === 'object' ? x[key] : x)).filter((x) => x != null && x !== '').map(String) : []);

const cleanName = (n, what = 'name') => {
  const s = String(n ?? '').replace(/\s+/g, ' ').trim();
  if (!s) throw new HttpError(400, 'name', `Give it a ${what}.`);
  if (s.length > NAME_MAX) throw new HttpError(400, 'name', `Keep the ${what} under ${NAME_MAX} characters.`);
  return s;
};

/** Big files: pieces of 4 MiB (store.PIECE); a phone may ask for up to 8 MiB at a time; whole files up to 48 MiB. */
const BIG_PIECE_MAX = 8 * 1024 * 1024;
const WHOLE_MAX = 48 * 1024 * 1024;
const UPLOAD_MAX = 4 * 1024 ** 3;

export function makeApi(S, { now = () => Date.now(), log = () => {}, ha, music, plants, links, backups, maps, restoreLater = null, trustProxy = false, updater = null, storageLimit = 0 } = {}) {
  const phoneAuth = makePhoneAuth(S, { now });
  /**
   * Who is asking. Proxy headers are only believed with PLENTY_TRUST_PROXY, and only when the connection itself
   * comes from home (the tunnel or proxy runs in the house or next to the server in Docker): someone reaching the
   * port directly can't make up their own address. PLENTY_TRUST_PROXY=cloudflare uses CF-Connecting-IP; otherwise
   * the last X-Forwarded-For address (the one the proxy added; anything before it the visitor could have written).
   * As restock-server does.
   */
  const clientIp = (req) => {
    const direct = String(req.socket?.remoteAddress ?? '').replace(/^::ffff:/, '');
    if (!trustProxy || !isHomeAddress(direct)) return direct;
    if (trustProxy === 'cloudflare' && req.headers['cf-connecting-ip']) return String(req.headers['cf-connecting-ip']).trim();
    const xff = String(req.headers['x-forwarded-for'] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    return xff.length ? xff[xff.length - 1] : direct;
  };
  const fails = new Map(); // ip -> { n, until }
  const two = makeTwoStep(S, { now, HttpError, isHomeAddress });

  const cookieOf = (req) => {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]+)`).exec(String(req.headers.cookie ?? ''));
    return m ? m[1] : null;
  };
  /** The web page is for admins: a session is theirs, and stops working the moment they're no longer an admin. */
  const needWeb = (req) => {
    const t = cookieOf(req);
    const s = t ? S.session(t) : null;
    const p = s?.person ? S.person(s.person) : null;
    if (!s || !p || !p.admin) throw new HttpError(401, 'signin', 'Sign in with your name and passphrase (admins only).');
    return { token: t, person: p };
  };
  const newSession = (res, req, person) => {
    const token = b64u(randomBytes(32));
    S.addSession(token, SESSION_TTL, String(req.headers['user-agent'] ?? '').slice(0, 120), person);
    const secure = req.socket?.encrypted || /https/i.test(String(req.headers['x-forwarded-proto'] ?? '')) ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL / 1000}${secure}`);
  };
  // Wrong passphrases and codes: 5 tries, then a wait that doubles each time (up to an hour), per address.
  // On top of that, more than 30 wrong tries in 10 minutes from anywhere slows everyone down for a while,
  // so guesses spread across many addresses (or hidden behind one proxy) don't get far either.
  const everyone = { n: 0, since: 0, until: 0 };
  const slowDown = (ip) => {
    const f = fails.get(ip);
    if (f && f.until > now()) throw new HttpError(429, 'slow', 'Too many wrong tries. Wait a minute and try again.');
    // the household-wide slow-down is for guesses from outside: it never locks out someone at home
    if (everyone.until > now() && !isHomeAddress(ip)) throw new HttpError(429, 'slow', 'Too many wrong tries lately. Wait a few minutes and try again.');
  };
  const failed = (ip) => {
    const f = fails.get(ip) ?? { n: 0, until: 0 };
    f.n += 1;
    if (f.n >= 5) f.until = now() + Math.min(60_000 * 2 ** (f.n - 5), 3600_000);
    fails.set(ip, f);
    if (fails.size > 10_000) for (const [k, v] of fails) if (v.until < now()) fails.delete(k);
    if (now() - everyone.since > 600_000) Object.assign(everyone, { n: 0, since: now() });
    if (isHomeAddress(ip)) return;
    everyone.n += 1;
    if (everyone.n > 30) everyone.until = now() + 300_000;
  };
  /** Web routes only answer requests from the server's own page: a page elsewhere can't use a signed-in browser. */
  const sameOrigin = (req) => {
    const origin = req.headers.origin;
    if (!origin) return;
    let o;
    try {
      o = new URL(origin).host.toLowerCase();
    } catch {
      o = null;
    }
    // The page's own address: as the browser asked for it, as a proxy passed it on, or a home/away address.
    const h = S.house() ?? {};
    const hostOf = (u) => {
      try {
        return new URL(u).host.toLowerCase();
      } catch {
        return null;
      }
    };
    const allowed = new Set([req.headers.host, req.headers['x-forwarded-host'], hostOf(h.home), hostOf(h.away)]
      .filter(Boolean).map((x) => String(x).split(',')[0].trim().toLowerCase()));
    if (!o || !allowed.has(o)) throw new HttpError(403, 'origin', 'That request came from another web page, so it was refused.');
  };
  const addresses = () => {
    const h = S.house() ?? {};
    return { home: h.home || null, away: h.away || null };
  };
  /** The link a phone gets from a QR code. */
  const joinLink = (code) => {
    const a = addresses();
    const q = new URLSearchParams({ s: S.serverId, c: code, k: fingerprint(S.boxKey.pub) });
    if (a.home) q.set('h', a.home);
    if (a.away) q.set('a', a.away);
    return `plentyconnect://join?${q}`;
  };
  /** Learn a home or away address from how the page was opened, if we don't have one. */
  const learnAddress = (req) => {
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    if (!host) return;
    const proto = /https/i.test(String(req.headers['x-forwarded-proto'] ?? '')) || req.socket?.encrypted ? 'https' : 'http';
    const p = placeOf(`${proto}://${host}`, isHomeAddress);
    const h = S.house();
    if (!p || !h) return;
    if (p.home && !p.loop && !h.home) h.home = p.home;
    else if (p.home && p.loop && !h.home) h.home = p.home;
    if (p.away && !h.away) h.away = p.away;
    S.setHouse(h);
  };

  const personOut = (p) => p && { id: p.id, name: p.name, admin: !!p.admin, hasPassphrase: !!p.hasPass, gone: p.gone ?? null, deleteAt: p.leaveAt ?? null };
  /** Everyone still on the server (not left or removed). */
  const active = () => S.people().filter((p) => !p.gone);
  /** The recycle bin: people who left or were removed, their data kept or waiting to be deleted. */
  const removedOut = () => S.people().filter((p) => p.gone).map((p) => ({ ...personOut(p), records: S.ownedCount(p.id) }));
  const LEAVE_DAYS = 30;
  const deviceOut = (d) => ({ id: d.id, name: d.name, person: d.person, app: d.app, version: d.version, apps: d.apps, added: d.added, seen: d.seen, synced: d.synced, removed: d.removed ?? null, device: d.grp ? `grp_${d.grp.slice(0, 12)}` : d.id });
  /** A phone's group: its Android ID (the same for every app signed with the Plenty key), hashed with this server's id. */
  const groupOf = (g) => {
    const x = String(g ?? '').trim();
    return /^[A-Za-z0-9_-]{8,128}$/.test(x) ? b64u(sha256(`${S.serverId}\n${x}`)).slice(0, 22) : null;
  };
  /** Which install of an app a phone is (0.11 apps make a random one, kept until the app is uninstalled). */
  const installOf = (x) => {
    const v = String(x ?? '').trim();
    return /^[A-Za-z0-9_-]{16,64}$/.test(v) ? v : null;
  };
  /** Where this app can take its things back from: its old installs on this phone, and the person's old phones. */
  const restoreOut = (deviceId) => S.restoreSources(deviceId).map((x) => ({ prefix: x.prefix, name: x.name, removed: x.removed, replaced: x.replaced, samePhone: x.samePhone, records: x.records }));
  /** Shown on phones and the web page: who something is shared with, in words. */
  const names = () => Object.fromEntries(S.people().map((p) => [p.id, p.name]));
  const listNames = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  const ownerName = (owner, n = names()) => (owner === HOUSEHOLD ? 'The household' : owner === 'ha' ? 'Home Assistant' : n[owner] ?? 'Someone');
  const shareLabel = (owner, share, n = names()) => {
    const s = parseShare(share);
    if (s.kind === 'household') {
      const base = `Everyone in the household (${s.view ? 'view only' : 'can edit'})`;
      const ex = s.people.filter((p) => s.rights[p] !== (s.view ? 'view' : 'edit'));
      return ex.length ? `${base}, ${listNames(ex.map((p) => n[p] ?? 'someone'))} ${s.view ? 'can edit' : 'view only'}` : base;
    }
    if (s.kind === 'people') {
      const edit = s.people.filter((p) => s.rights[p] === 'edit').map((p) => n[p] ?? 'someone');
      const view = s.people.filter((p) => s.rights[p] !== 'edit').map((p) => n[p] ?? 'someone');
      return [edit.length ? `${listNames(edit)} (can edit)` : '', view.length ? `${listNames(view)} (view only)` : ''].filter(Boolean).join(', ');
    }
    return owner === HOUSEHOLD ? 'Only admins' : owner === 'ha' ? 'Nobody (no one has Home Assistant)' : `Only ${n[owner] ?? 'them'}`;
  };
  /**
   * A to-do on one of the household's lists, or an event in one of its calendars, belongs to the household too when
   * whoever adds it can change that list or calendar (so anyone it's shared with "can change" can change or delete it).
   */
  const inHouseholdParent = (person, coll, data) => {
    const parent = coll === 'todo' ? ['todo', data?.listId] : coll === 'events' ? ['calendars', data?.calendar] : null;
    if (!parent || typeof parent[1] !== 'string') return false;
    const r = S.getRecord(parent[0], parent[1]);
    return !!r && !r.deleted && r.owner === HOUSEHOLD && S.canEdit(person, r.owner, r.share);
  };
  /** Deleting and re-sharing: the owner (every admin, for the household's things), or anyone who can change a household or Home Assistant thing. */
  const mayManage = (person, row) => S.owns(person, row.owner) || ((row.owner === HOUSEHOLD || row.owner === 'ha') && S.canEdit(person, row.owner, row.share));

  const checkShare = (share) => {
    const s = parseShare(share);
    if (s.kind === 'people' && !s.people.length) throw new HttpError(400, 'share', 'Pick at least one person to share with.');
    for (const id of s.people) if (!S.person(id)) throw new HttpError(400, 'share', "One of those people isn't on this server any more.");
    return formatShare(s);
  };

  // ---------------------------------------------------------------- routes
  const routes = [];
  const on = (method, pattern, kind, fn) => routes.push({ method, re: new RegExp(`^${pattern}$`), kind, fn });

  // ---- anyone ----
  on('GET', '/api/v1/health', 'open', () => ({ ok: true, version: VERSION }));
  // The server's key for the encrypted link (box.mjs). Phones check it against the fingerprint in the QR code.
  on('GET', '/api/v1/box', 'open', () => ({ serverId: S.serverId, key: S.boxKey.pub, fingerprint: fingerprint(S.boxKey.pub) }));
  on('GET', '/api/v1/about', 'open', () => {
    const h = S.house();
    return { name: 'Plenty Connect', version: VERSION, serverId: S.serverId, setUp: !!h, house: h ? h.name : null, recovering: two.recovering() };
  });

  on('POST', '/api/v1/setup', 'open', ({ body, req, res, ip }) => {
    if (S.house()) throw new HttpError(409, 'set-up', 'This server is already set up. Sign in with your name and passphrase.');
    // Whoever reaches a new server first could claim it, so setting up needs the code from the server's log.
    slowDown(ip);
    if (!S.checkSetupCode(body.setupCode)) {
      failed(ip);
      throw new HttpError(403, 'setup-code', "That setup code isn't right. It's in the server's log (in Dockge: the container's log), or set PLENTY_SETUP_CODE.");
    }
    const problem = passphraseProblem(body.passphrase);
    if (problem) throw new HttpError(400, 'passphrase', problem);
    const name = cleanName(body.houseName ?? 'Home', 'household name');
    const you = cleanName(body.yourName, 'name');
    S.setHouse({ name, home: null, away: null, made: now(), backups: { keepMonths: 3 }, ha: null });
    const p = S.addPerson(you, true);
    S.setPass(p.id, hashPassphrase(body.passphrase));
    learnAddress(req);
    S.note('set-up', { by: p.id });
    newSession(res, req, p.id);
    return { ok: true, house: name, person: personOut(p) };
  });

  on('POST', '/api/v1/web/login', 'open', ({ body, req, res, ip }) => {
    sameOrigin(req);
    const h = S.house();
    if (!h) throw new HttpError(409, 'not-set-up', 'This server isn\'t set up yet.');
    slowDown(ip);
    const who = S.personByName(body.name);
    // the same answer (and about the same time) whether the name, the passphrase or admin is what's wrong
    const ok = checkPassphrase(body.passphrase, who?.pass ?? DUMMY_HASH) && !!who?.pass && !!who?.admin;
    if (!ok) {
      failed(ip);
      S.note('sign-in-failed', { ip });
      throw new HttpError(401, 'passphrase', "That name and passphrase don't match an admin on this server.");
    }
    fails.delete(ip);
    learnAddress(req);
    // two-step sign-in: a yes in the Plenty Connect app first (the page waits on /web/login/wait)
    if (two.needed(ip)) return { twoStep: two.start(who, { browser: browserOf(req.headers['user-agent']), ip }) };
    newSession(res, req, who.id);
    S.note('signed-in', { ip, person: who.id });
    return { ok: true, person: personOut(S.person(who.id)) };
  });
  /** The web page, waiting for the yes on the phone (it alone has the poll key). */
  on('POST', '/api/v1/web/login/wait', 'open', ({ body, req, res, ip }) => {
    sameOrigin(req);
    const person = two.done(body.id, body.poll);
    if (!person) return { waiting: true };
    const who = S.person(person);
    if (!who?.admin || who.gone) throw new HttpError(403, 'admin', 'Only admins can sign in to the web page.');
    newSession(res, req, who.id);
    S.note('signed-in', { ip, person: who.id, by: 'two-step' });
    return { ok: true, person: personOut(who) };
  });
  on('POST', '/api/v1/web/login/cancel', 'open', ({ body, req }) => {
    sameOrigin(req);
    two.cancel(body.id, body.poll);
    return { ok: true };
  });
  /** The Plenty Connect app: sign-ins waiting for this person's yes, and the answer (the number picked, or no). */
  on('GET', '/api/v1/two-step', 'phone', ({ dev }) => ({ waiting: two.list(dev) }));
  on('POST', '/api/v1/two-step/([A-Za-z0-9_-]{16})', 'phone', ({ m, dev, body }) => two.answer(m[1], dev, { number: body.number, no: body.no === true }));

  /**
   * Locked out (the only admin forgot their passphrase, or has two-step on and lost their phone): someone with the
   * server itself runs `touch /data/reset-passphrase` in its container, and the server writes a one-time recovery code
   * to its log (good for an hour). With it, they set a new passphrase for someone on the server, who becomes an admin.
   */
  on('POST', '/api/v1/recover', 'open', ({ body, req, res, ip }) => {
    sameOrigin(req);
    if (!S.house()) throw new HttpError(409, 'not-set-up', 'This server isn\'t set up yet.');
    slowDown(ip);
    if (!two.recovering()) throw new HttpError(409, 'not-recovering', 'There\'s no recovery code waiting. Run: docker exec plenty-connect touch /data/reset-passphrase (the code appears in the log within a minute).');
    // the code first (without using it up), so a wrong guess learns nothing about who's on the server
    if (!two.useRecovery(body.recoveryCode, { peek: true })) {
      failed(ip);
      S.note('recovery-refused', { ip });
      throw new HttpError(403, 'recoveryCode', "That recovery code isn't right, or it was used already. It's in the server's log.");
    }
    const problem = passphraseProblem(body.passphrase);
    if (problem) throw new HttpError(400, 'passphrase', problem);
    const who = S.personByName(body.name);
    if (!who || who.gone) throw new HttpError(404, 'name', "There's nobody on this server with that name. Use the name on the web page's Users tab.");
    two.useRecovery(body.recoveryCode);
    S.setPass(who.id, hashPassphrase(body.passphrase));
    if (!who.admin) S.setAdmin(who.id, true);
    S.dropSessionsOf(who.id);
    if (body.twoStepOff === true) {
      const h = S.house();
      h.twoStep = { ...twoStepOf(h), on: false };
      S.setHouse(h);
    }
    fails.delete(ip);
    S.note('recovered', { person: who.id, ip, twoStepOff: body.twoStepOff === true });
    newSession(res, req, who.id);
    return { ok: true, person: personOut(S.person(who.id)) };
  });

  // ---- signing in with a phone (like WhatsApp Web) ----
  // The page asks for a sign-in QR code and shows it; an admin's phone scans it and says yes; the page (which
  // alone holds the second half, the poll key) then gets its session. A photo of the QR code is no use without
  // the page that asked for it, and only a phone of an admin can say yes.
  const qr = new Map(); // id -> { code hash, poll hash, expires, person, ip, home, browser }
  /** "Firefox on Windows": enough for someone to recognise their own computer. */
  const browserOf = (ua) => {
    const u = String(ua ?? '');
    const b = /Edg\//.test(u) ? 'Edge' : /OPR\/|Opera/.test(u) ? 'Opera' : /Firefox\//.test(u) ? 'Firefox' : /Chrome\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : 'A web browser';
    const os = /Windows/.test(u) ? 'Windows' : /Android/.test(u) ? 'Android' : /iPhone|iPad/.test(u) ? 'iPhone or iPad' : /Mac OS X|Macintosh/.test(u) ? 'a Mac' : /CrOS/.test(u) ? 'a Chromebook' : /Linux/.test(u) ? 'Linux' : null;
    return os ? `${b} on ${os}` : b;
  };
  const QR_TTL = 120_000;
  const hashOf = (x) => createHash('sha256').update(String(x)).digest();
  const sameHash = (a, b) => a.length === b.length && timingSafeEqual(a, b);
  on('POST', '/api/v1/web/qr', 'open', ({ req, ip }) => {
    sameOrigin(req);
    if (!S.house()) throw new HttpError(409, 'not-set-up', 'This server isn\'t set up yet.');
    slowDown(ip);
    for (const [k, v] of qr) if (v.expires < now()) qr.delete(k);
    if (qr.size > 200) throw new HttpError(429, 'slow', 'Too many sign-in codes at once. Wait a minute.');
    // Phishing: someone outside could open this page, and send an admin the code's link to tap. So from away
    // it only works if an admin turned it on, and the phone says where and what is asking before it says yes.
    const home = isHomeAddress(ip);
    if (!home && !S.house().signInAway) throw new HttpError(403, 'away', 'Signing in with a phone only works at home. Sign in with your name and passphrase, or an admin can allow it from away in Settings.');
    const id = b64u(randomBytes(9));
    const code = b64u(randomBytes(18));
    const poll = b64u(randomBytes(24));
    qr.set(id, { code: hashOf(code), poll: hashOf(poll), expires: now() + QR_TTL, person: null, ip, home, browser: browserOf(req.headers['user-agent']) });
    const link = `plentyconnect://signin?${new URLSearchParams({ s: S.serverId, q: `${id}.${code}` })}`;
    return { id, poll, link, expires: now() + QR_TTL };
  });
  on('POST', '/api/v1/web/qr/([A-Za-z0-9_-]{12})', 'open', ({ m, body, req, res }) => {
    sameOrigin(req);
    const p = qr.get(m[1]);
    if (!p || p.expires < now() || !sameHash(hashOf(body.poll ?? ''), p.poll)) throw new HttpError(404, 'qr', 'That sign-in code has run out. Show a new one.');
    if (!p.person) return { waiting: true, expires: p.expires };
    qr.delete(m[1]);
    const who = S.person(p.person);
    if (!who?.admin) throw new HttpError(403, 'admin', 'Only admins can sign in to the web page.');
    learnAddress(req);
    newSession(res, req, who.id);
    S.note('signed-in', { person: who.id, by: 'phone' });
    return { ok: true, person: personOut(who) };
  });
  /** What's asking to sign in, for the phone to show before it says yes (and nothing is used up). */
  on('POST', '/api/v1/qr/peek', 'phone', ({ dev, body, ip }) => {
    const who = S.person(dev.person);
    if (!who?.admin) throw new HttpError(403, 'admin', 'Only admins can sign in to the web page. An admin can make you one.');
    slowDown(ip);
    const [id, code] = String(body.code ?? '').split('.');
    const p = id ? qr.get(id) : null;
    if (!p || p.expires < now() || !sameHash(hashOf(code ?? ''), p.code) || p.person) {
      failed(ip);
      throw new HttpError(404, 'qr', 'That sign-in code has run out. Show a new one on the web page.');
    }
    return { browser: p.browser, home: p.home, address: p.ip, expires: p.expires };
  });
  /** An admin's phone says yes to a sign-in QR code it scanned. */
  on('POST', '/api/v1/qr/approve', 'phone', ({ dev, body, ip }) => {
    const who = S.person(dev.person);
    if (!who?.admin) throw new HttpError(403, 'admin', 'Only admins can sign in to the web page. An admin can make you one.');
    slowDown(ip);
    const [id, code] = String(body.code ?? '').split('.');
    const p = id ? qr.get(id) : null;
    if (!p || p.expires < now() || !sameHash(hashOf(code ?? ''), p.code) || p.person) {
      failed(ip);
      throw new HttpError(404, 'qr', 'That sign-in code has run out. Show a new one on the web page.');
    }
    p.person = who.id;
    S.note('qr-approved', { device: dev.id, person: who.id });
    return { ok: true, person: personOut(who) };
  });

  on('POST', '/api/v1/join', 'open', ({ body, ip }) => {
    const h = S.house();
    if (!h) throw new HttpError(409, 'not-set-up', 'This server isn\'t set up yet.');
    slowDown(ip);
    const inv = S.peekInvite(body.code);
    if (!inv) {
      failed(ip);
      throw new HttpError(403, 'code', 'That code has run out or was already used. Show a new QR code on the server\'s web page.');
    }
    const dev = body.device ?? {};
    checkPublicKey(dev.pub);
    const devName = cleanName(dev.name, 'phone name');
    // All or nothing: a code someone else used a moment ago leaves no half-made person or phone behind.
    const { person, d, back, isNew, replaced } = S.tx(() => {
      // A code made for someone joins as them; any other code always makes a new person. (A phone can't pick
      // an existing person itself, or anyone with a code could join as someone else and see their things.)
      let person = inv.person ? S.person(inv.person) : null;
      if (inv.person && !person) throw new HttpError(403, 'code', "The person that code was made for isn't on this server any more.");
      // someone in the recycle bin, given a QR code again: back on the server, their data kept
      if (person?.gone) {
        S.bringBack(person.id);
        S.note('person-back', { person: person.id, by: 'joined again' });
      }
      const isNew = !person;
      if (!person) person = S.addPerson(cleanName(body.name, 'name'));
      const app = String(dev.app ?? '').slice(0, 40) || null;
      const version = String(dev.version ?? '').slice(0, 20) || null;
      const install = installOf(dev.install);
      // the same install of the app on the same phone, back again (it left, or was removed): its old record (and
      // everything it put on the server) is its own again
      const back = S.reviveDevice({ person: person.id, app, grp: groupOf(dev.group), pub: dev.pub, install });
      const d = back ?? S.addDevice({ person: person.id, name: devName, pub: dev.pub, app, version, grp: groupOf(dev.group), install });
      if (back) S.touchDevice(d.id, { app, version });
      if (!S.useInvite(body.code, d.id)) throw new HttpError(403, 'code', 'That code was just used by another phone. Show a new QR code.');
      // 0.11: a new install (reinstalled, or the new app ID) takes over from the old one on this phone
      const replaced = !back && install ? S.replaceDevices(d.id) : [];
      return { person, d, back, isNew, replaced };
    });
    if (isNew) ha?.personAdded?.(person.id);
    S.note(back ? 'phone-rejoined' : 'phone-joined', { device: d.id, person: person.id, ip, ...(replaced.length ? { replaced } : {}) });
    return { ok: true, serverId: S.serverId, deviceId: d.id, deviceName: d.name, person: personOut(S.person(person.id)), house: h.name, addresses: addresses(), box: S.boxKey.pub, restore: restoreOut(d.id) };
  });
  /**
   * Before joining: what the code is for, so the join screen can say "Joining Home as Declan" with the name filled
   * in and locked (a code made for someone), or ask for a name (a code for someone new). Doesn't use the code up.
   */
  on('POST', '/api/v1/join/preview', 'open', ({ body, ip }) => {
    const h = S.house();
    if (!h) throw new HttpError(409, 'not-set-up', 'This server isn\'t set up yet.');
    slowDown(ip);
    const inv = S.peekInvite(body.code);
    if (!inv) {
      failed(ip);
      throw new HttpError(403, 'code', 'That code has run out or was already used. Show a new QR code on the server\'s web page.');
    }
    const p = inv.person ? S.person(inv.person) : null;
    return { house: h.name, person: p ? { name: p.name } : null, addresses: addresses(), expires: inv.expires };
  });

  // ---- phones ----
  on('GET', '/api/v1/hello', 'phone', ({ dev, query }) => {
    const h = S.house();
    S.touchDevice(dev.id, { app: query.get('app') || undefined, version: query.get('version') || undefined, grp: groupOf(query.get('group')) ?? undefined });
    // 0.11 apps say which install they are. One that joined before it said (a reinstall that joined on 0.10 as a
    // second device beside the old install) takes over from the old installs of the same app on this phone now.
    const install = installOf(query.get('install'));
    if (install && !dev.install) {
      S.setInstall(dev.id, install);
      const replaced = S.replaceDevices(dev.id);
      if (replaced.length) S.note('phone-replaced', { device: dev.id, replaced });
    }
    const me = S.device(dev.id);
    return {
      serverId: S.serverId,
      version: VERSION,
      box: S.boxKey.pub,
      house: h.name,
      you: { device: dev.id, prefix: prefixOf(dev.id), deviceName: me?.name ?? null, person: personOut(S.person(dev.person)), apps: S.sameDevice(dev.id).map((d) => ({ app: d.app, version: d.version, synced: d.synced })) },
      // 0.11: what this app can take over from its old installs and phones (ConnectRestore)
      restore: restoreOut(dev.id),
      people: active().map(personOut),
      addresses: addresses(),
      rev: S.rev(),
      collections: Object.keys(COLLECTIONS),
      backups: h.backups,
      homeAssistant: (() => {
        const st = ha?.status();
        return st?.connected && ha.canUse(dev.person) ? { connected: true, lists: st.lists.filter((l) => l.on).map((l) => ({ entity: l.entity, name: l.name })) } : { connected: false };
      })(),
      maps: { preferServer: maps?.info().preferServer ?? false },
    };
  });

  on('GET', '/api/v1/sync', 'phone', ({ dev, query }) => {
    const colls = String(query.get('c') ?? '').split(',').filter(Boolean);
    if (!colls.length || !colls.every(isCollection)) throw new HttpError(400, 'collections', 'Ask for at least one known collection.');
    const since = Number(query.get('since') ?? 0);
    if (!Number.isInteger(since) || since < 0) throw new HttpError(400, 'since', 'since must be a whole number.');
    const limit = Math.min(Math.max(Number(query.get('limit') ?? 500) || 500, 1), 2000);
    const out = S.changes(dev.person, colls, since, limit);
    // a calendar link's address can carry a private token: only admins (who add and change them) get it
    if (!S.isAdmin(dev.person)) {
      for (const ch of out.changes) {
        if (ch.c === 'calendars' && ch.data?.kind === 'link' && 'url' in ch.data) {
          const { url, ...rest } = ch.data;
          ch.data = rest;
        }
      }
    }
    S.touchDevice(dev.id, { synced: now() });
    return out;
  });

  on('POST', '/api/v1/sync', 'phone', ({ dev, body }) => {
    const list = Array.isArray(body.changes) ? body.changes : null;
    if (!list) throw new HttpError(400, 'changes', 'Send { changes: [...] }.');
    if (list.length > 1000) throw new HttpError(413, 'too-many', 'Send at most 1000 changes at a time.');
    // 0.6 apps: the last change wins; what it replaced is kept in the record's versions on the server
    const lastWins = body.lastWins === true;
    const admin = S.isAdmin(dev.person);
    const results = S.tx(() => list.map((change) => {
      let ch = change;
      const c = String(ch.c ?? '');
      const id = String(ch.id ?? '');
      if (!isCollection(c) || !/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) return { c, id, error: 'bad' };
      const cur = S.getRecord(c, id);
      const base = ch.base == null ? 0 : Number(ch.base);
      // a deleted record can be made again by anyone (it isn't anyone's any more)
      const live = cur && !cur.deleted ? cur : null;
      let won = false;
      if (cur && cur.rev !== base) {
        if (live && !S.canSee(dev.person, cur.owner, cur.share)) return { c, id, error: 'taken' };
        if (!lastWins || (live && !S.canEdit(dev.person, cur.owner, cur.share))) {
          return { c, id, conflict: true, current: { rev: cur.rev, deleted: !!cur.deleted, share: cur.share, owner: cur.owner, data: S.readData(cur) } };
        }
        won = !!live;
      }
      if (!cur && base !== 0 && !lastWins) return { c, id, conflict: true, current: null };
      if (live && !S.canEdit(dev.person, live.owner, live.share)) return { c, id, error: 'view-only' };
      // new: theirs, or the household's (an admin making a household calendar, list or contact on a phone)
      let owner = live ? live.owner : (cur && cur.owner === HOUSEHOLD) || ch.owner === HOUSEHOLD ? HOUSEHOLD : dev.person;
      if (!live && owner === HOUSEHOLD && !admin && !inHouseholdParent(dev.person, c, ch.data)) owner = dev.person;
      const manage = !live || mayManage(dev.person, live);
      let share = live ? live.share : cur && owner === HOUSEHOLD ? cur.share : 'private';
      // something inside something else (an event in a calendar, a to-do on a list): shared the way its parent is,
      // and when it's added to someone else's calendar or list by a person who can edit it, it's that owner's
      const pr = !ch.deleted ? parentRef(c, ch.data) : null;
      const parent = pr ? S.getRecord(pr[0], pr[1]) : null;
      if (parent && !parent.deleted && !(pr[0] === c && pr[1] === id)) {
        if (!S.owns(dev.person, parent.owner)) {
          if (!S.canEdit(dev.person, parent.owner, parent.share)) return { c, id, error: 'view-only' };
          if (!live) owner = parent.owner;
        }
        if (live ? live.owner === parent.owner : true) {
          share = parent.share;
          ch = { ...ch, share: null };
        }
      }
      if (ch.share != null && ch.share !== share) {
        if (!manage) return { c, id, error: 'not-owner' };
        try {
          share = checkShare(ch.share);
        } catch (e) {
          return { c, id, error: e.code };
        }
      }
      // deleting: the owner, or anyone who can edit what it's in (an event in a calendar, a note in a folder);
      // the calendar, list or folder itself, or a note shared on its own, only its owner
      if (ch.deleted && live && !manage) {
        const lp = parentRef(c, S.readData(live));
        const holder = lp && !(lp[0] === c && lp[1] === id) ? S.getRecord(lp[0], lp[1]) : null;
        if (!holder || holder.deleted || !S.canEdit(dev.person, holder.owner, holder.share)) return { c, id, error: 'not-owner' };
      }
      if (!ch.deleted && (ch.data == null || typeof ch.data !== 'object')) return { c, id, error: 'no-data' };
      // ID cards (a licence, a Medicare card) are only ever their owner's, whatever the phone asks for
      if (c === 'wallet' && ch.data?.kind === 'id') share = 'private';
      const rev = S.putRecord({ coll: c, id, owner, share, deleted: !!ch.deleted, data: ch.deleted ? null : ch.data, by: dev.id, keep: won });
      return { c, id, ok: true, rev, owner, share, ...(won ? { replaced: true } : {}) };
    }));
    S.touchDevice(dev.id, { synced: now() });
    return { results, rev: S.rev() };
  });

  /** Each person's room on the server (PLENTY_STORAGE_PER_PERSON_GB, 0 for no limit), so one phone can't fill the disk. */
  const roomFor = (person, more) => {
    if (!storageLimit) return;
    const used = S.usedBy(person);
    if (used + more > storageLimit) {
      const gb = (n) => `${Math.round((n / 1024 ** 3) * 10) / 10} GB`;
      throw new HttpError(507, 'full', `Your space on the server is full (${gb(used)} of ${gb(storageLimit)}). Delete some recordings or pictures, or ask an admin to give everyone more room.`);
    }
  };
  /**
   * Room for a phone's new backup. The oldest one it pushes out (10 are kept for each app) doesn't count, and if the
   * person's space is still short, this app's older backups on this phone make way, oldest first (the newest is always
   * kept), so a full space never stops the next backup.
   */
  const KEEP_BACKUPS = 10;
  const roomForBackup = (dev, app, size) => {
    if (!storageLimit) return;
    const mine = S.phoneBackups(dev.id).filter((b) => b.app === app);
    const pushedOut = mine.slice(KEEP_BACKUPS - 1).reduce((n, b) => n + b.size, 0);
    let short = S.usedBy(dev.person) - pushedOut + size - storageLimit;
    if (short <= 0) return;
    const older = mine.slice(1, KEEP_BACKUPS - 1).reverse();
    // not enough even with them gone: say the space is full, and delete nothing
    if (older.reduce((n, b) => n + b.size, 0) < short) return roomFor(dev.person, size - pushedOut);
    for (const b of older) {
      if (short <= 0) break;
      S.deletePhoneBackup(b.id);
      short -= b.size;
    }
  };
  on('PUT', '/api/v1/files', 'phone-raw', ({ dev, raw, req }) => {
    if (!raw.length) throw new HttpError(400, 'empty', 'That file is empty.');
    roomFor(dev.person, raw.length);
    const hash = S.putFile(raw, { type: String(req.headers['x-plenty-type'] ?? req.headers['content-type'] ?? 'application/octet-stream').slice(0, 100), owner: dev.person });
    return { hash, size: raw.length };
  });
  on('GET', '/api/v1/files/([A-Za-z0-9_-]{43})', 'phone', ({ m, dev, query }) => {
    // only whoever sent it, or someone who can see something that uses it (the same answer either way: no hint it exists)
    const info = S.canReadFile(dev.person, m[1]) ? S.fileInfo(m[1]) : null;
    if (!info) throw new HttpError(404, 'not-found', "That file isn't on the server.");
    // 0.12: part of it (?offset=&length=, up to 8 MiB): how big files come down, a piece at a time
    if (query.has('offset') || query.has('length')) {
      const offset = Math.max(0, Number(query.get('offset')) || 0);
      const length = Math.min(BIG_PIECE_MAX, Math.max(0, Number(query.get('length')) || PIECE));
      return { $file: S.readFilePart(m[1], offset, length), type: 'application/octet-stream' };
    }
    if (info.size > WHOLE_MAX) throw new HttpError(413, 'too-big', 'That file is big: ask for it in parts (offset and length), or update the app.');
    return { $file: S.getFile(m[1]).bytes, type: info.type || 'application/octet-stream' };
  });
  /** 0.12: a file's size and type, before getting it in parts. */
  on('GET', '/api/v1/files/([A-Za-z0-9_-]{43})/info', 'phone', ({ m, dev }) => {
    const info = S.canReadFile(dev.person, m[1]) ? S.fileInfo(m[1]) : null;
    if (!info) throw new HttpError(404, 'not-found', "That file isn't on the server.");
    return { hash: info.hash, size: info.size, type: info.type || 'application/octet-stream', piece: PIECE };
  });

  /**
   * 0.12, big files (a long recording): sent in pieces of 4 MiB, each a request of its own, so a dropped connection
   * loses at most one piece and the phone carries on from where it stopped. Start (or find where it got to) with
   * POST /api/v1/uploads { size, sha, type } -> { id, offset, piece } (or { done, hash } if the server has it already);
   * send each piece with PUT /api/v1/uploads/<id>?offset=<where it starts>; ask how far it got with GET.
   */
  on('POST', '/api/v1/uploads', 'phone', ({ dev, body }) => {
    const size = Number(body.size);
    const sha = String(body.sha ?? '');
    if (!Number.isSafeInteger(size) || size < 1 || size > UPLOAD_MAX) throw new HttpError(400, 'size', 'Say how big the file is (up to 4 GB).');
    if (!/^[A-Za-z0-9_-]{43}$/.test(sha)) throw new HttpError(400, 'sha', 'Say the file\'s SHA-256 (base64url).');
    const type = String(body.type ?? 'application/octet-stream').slice(0, 100);
    const u = S.startUpload({ device: dev.id, person: dev.person, sha, size, type });
    if (u.done) return { done: true, hash: sha, size };
    if (u.received === 0) {
      // room for it (and the person's other unfinished uploads) in their space on the server
      try {
        roomFor(dev.person, S.uploadingBy(dev.person));
      } catch (e) {
        S.dropUpload(u.id);
        throw e;
      }
    }
    return { id: u.id, offset: u.received, size: u.size, piece: PIECE };
  });
  const myUpload = (id, dev) => {
    const u = S.upload(id);
    if (!u || u.device !== dev.id) throw new HttpError(404, 'not-found', 'That upload isn\'t on the server any more. Start again.');
    return u;
  };
  on('GET', '/api/v1/uploads/(up_[A-Za-z0-9_-]{16})', 'phone', ({ m, dev }) => {
    const u = myUpload(m[1], dev);
    return { id: u.id, offset: u.received, size: u.size, piece: PIECE };
  });
  on('PUT', '/api/v1/uploads/(up_[A-Za-z0-9_-]{16})', 'phone-raw', ({ m, dev, raw, query }) => {
    myUpload(m[1], dev);
    const offset = Number(query.get('offset'));
    if (!Number.isSafeInteger(offset)) throw new HttpError(400, 'offset', 'Say where this piece starts (?offset=).');
    const r = S.uploadPiece(m[1], offset, raw);
    if (r.wrongOffset) throw new HttpError(409, 'offset', `The server has ${r.offset} bytes of this file: carry on from there.`, { offset: r.offset });
    if (r.wrongSize != null) throw new HttpError(400, 'piece', `Send pieces of ${r.wrongSize} bytes here.`, { offset: r.offset });
    if (r.damaged) throw new HttpError(400, 'checksum', 'The file arrived damaged (its SHA-256 doesn\'t match). Start again.');
    return r.done ? { offset: r.offset, done: true, hash: r.hash } : { offset: r.offset, done: false };
  });

  /**
   * 0.11, taking things over (ConnectRestore): a new install of an app moves what its old install (or an old phone of
   * the same person) sent onto its own name, once it has made each thing again on the phone. Only things the person
   * owns, only from their devices that are off the server (replaced, left or removed) or from this device itself, and
   * only to an id of this device's own. { moves: [{ c, from, to }] } -> { results: [{ ok, rev, merged } | { error }] }
   */
  on('POST', '/api/v1/move', 'phone', ({ dev, body }) => {
    const list = Array.isArray(body.moves) ? body.moves : null;
    if (!list) throw new HttpError(400, 'moves', 'Send { moves: [...] }.');
    if (list.length > 1000) throw new HttpError(413, 'too-many', 'Send at most 1000 moves at a time.');
    const own = prefixOf(dev.id);
    const mine = new Set(S.restoreSources(dev.id).map((x) => x.prefix));
    const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
    const results = S.tx(() => list.map((mv) => {
      const c = String(mv?.c ?? '');
      const from = String(mv?.from ?? '');
      const to = String(mv?.to ?? '');
      if (!isCollection(c) || !ID.test(from) || !ID.test(to) || !to.startsWith(own)) return { c, from, to, error: 'bad' };
      if (!(from.startsWith(own) || (from[12] === '.' && mine.has(prefixOf(from))))) return { c, from, to, error: 'not-yours' };
      const r = S.getRecord(c, from);
      if (!r || r.deleted) return { c, from, to, error: 'gone' };
      if (r.owner !== dev.person) return { c, from, to, error: 'not-yours' };
      if (from === to) return { c, from, to, ok: true, rev: r.rev, merged: false };
      const t = S.getRecord(c, to);
      if (t && !t.deleted && t.owner !== dev.person) return { c, from, to, error: 'taken' };
      const out = S.moveRecord(c, from, to, dev.id);
      return { c, from, to, ok: true, rev: out.rev, merged: out.merged };
    }));
    const moved = results.filter((x) => x.ok && x.from !== x.to).length;
    if (moved) S.note('records-moved', { device: dev.id, moved });
    S.touchDevice(dev.id, { synced: now() });
    return { results, rev: S.rev() };
  });

  /**
   * Join once: the Plenty Connect app asks for a code for each other Plenty app on the phone. Each app joins with
   * its own key, as the same person. Codes last 5 minutes and only make phones for this person.
   */
  on('POST', '/api/v1/join-codes', 'phone', ({ dev, body }) => {
    const apps = Array.isArray(body.apps) ? body.apps.map((a) => String(a)).filter((a) => /^[a-z][a-z0-9.]{2,80}$/.test(a)).slice(0, 12) : [];
    if (!apps.length) throw new HttpError(400, 'apps', 'Say which apps to make codes for.');
    const codes = {};
    for (const a of apps) {
      const code = b64u(randomBytes(18));
      S.addInvite(code, { person: dev.person, ttlMs: 5 * 60_000 });
      codes[a] = joinLink(code);
    }
    S.note('join-codes', { device: dev.id, apps: apps.length });
    return { codes };
  });

  /** Leave: this app, or (all: true) every Plenty app on this phone. */
  /**
   * Leaving. Just this app; every app on this phone (all); or the server altogether (everywhere: every phone of
   * yours, and you're off the server). Leaving altogether keeps your data on the server (an admin can bring you
   * back), or asks for it to go (deleteData): it's deleted in 30 days, or sooner by an admin, who can download it first.
   */
  on('POST', '/api/v1/leave', 'phone', ({ dev, body }) => {
    if (body.everywhere === true) {
      const person = S.person(dev.person);
      if (person?.admin && S.admins().length <= 1) {
        throw new HttpError(409, 'last-admin', "You're the only admin. Make someone else an admin first, so someone can still look after the server.");
      }
      const deleteAt = body.deleteData === true ? now() + LEAVE_DAYS * 86_400_000 : null;
      S.setGone(dev.person, deleteAt);
      ha?.personRemoved?.(dev.person);
      S.note('person-left', { person: dev.person, device: dev.id, deleteAt });
      return { ok: true, deleteAt };
    }
    const which = body.all === true ? S.sameDevice(dev.id) : [S.device(dev.id)];
    for (const d of which) S.removeDevice(d.id);
    S.note('phone-left', { device: dev.id, apps: which.length });
    return { ok: true, left: which.map((d) => d.app) };
  });

  // ---- the web page ----
  on('POST', '/api/v1/web/logout', 'web', ({ token, res }) => {
    if (token) S.dropSession(token);
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
    return { ok: true };
  });

  on('GET', '/api/v1/web/overview', 'web', ({ me, dev }) => {
    const h = S.house();
    const devices = S.devices();
    const lastSync = devices.reduce((m, d) => Math.max(m, d.synced ?? 0), 0) || null;
    const counts = {};
    for (const r of S.counts()) counts[r.coll] = (counts[r.coll] ?? 0) + r.n;
    return {
      house: h.name,
      me: personOut(me),
      version: VERSION,
      addresses: addresses(),
      phones: devices.map(deviceOut),
      people: active().map(personOut),
      users: active().map((p) => ({ ...personOut(p), devices: devicesOf(p.id, dev) })),
      removed: removedOut(),
      lastSync,
      storage: S.storage(),
      counts,
      collections: COLLECTIONS,
      backups: h.backups,
      signInAway: !!h.signInAway,
      twoStep: { ...twoStepOf(h), yours: two.phonesOf(me.id).length > 0, adminsWithout: active().filter((p) => p.admin && !two.phonesOf(p.id).length).map((p) => p.name) },
    };
  });

  on('POST', '/api/v1/web/invite', 'web', ({ body }) => {
    const person = body.person ? S.person(String(body.person)) : null;
    if (body.person && !person) throw new HttpError(400, 'person', "That person isn't on this server.");
    const a = addresses();
    if (!a.home && !a.away) throw new HttpError(409, 'address', 'Add the server\'s address at home or away from home first, so phones know where to find it.');
    const code = b64u(randomBytes(18));
    S.addInvite(code, { person: person?.id ?? null, ttlMs: INVITE_TTL });
    return { code, link: joinLink(code), expires: now() + INVITE_TTL, addresses: a, person: personOut(person) };
  });

  on('PUT', '/api/v1/web/addresses', 'web', ({ body }) => {
    const home = cleanAddress(body.home, 'home', isHomeAddress);
    const away = cleanAddress(body.away, 'away', isHomeAddress);
    if (home.error) throw new HttpError(400, 'home', home.error);
    if (away.error) throw new HttpError(400, 'away', away.error);
    const h = S.house();
    h.home = home.value;
    h.away = away.value;
    S.setHouse(h);
    return { ok: true, addresses: addresses() };
  });

  /**
   * Two-step sign-in (off until an admin turns it on): a yes in the Plenty Connect app for passphrase sign-ins, away
   * from home (on by default once it's on) and at home (off unless ticked). Turning it on needs a phone of your own
   * with the app, so you can't lock yourself out.
   */
  on('PUT', '/api/v1/web/two-step', 'web', ({ body, me }) => {
    const h = S.house();
    const cur = twoStepOf(h);
    const want = { on: body.on != null ? body.on === true : cur.on, home: body.home != null ? body.home === true : cur.home, away: body.away != null ? body.away === true : cur.away };
    if (want.on && !cur.on && !two.phonesOf(me.id).length) throw new HttpError(409, 'no-phone', 'Join the Plenty Connect app on your phone first: it\'s where you say yes.');
    if (want.on && !want.home && !want.away) throw new HttpError(400, 'where', 'Ask at least one of: away from home, or at home.');
    h.twoStep = want;
    S.setHouse(h);
    S.note('two-step', { ...want, by: me.id });
    return { ok: true, twoStep: want };
  });

  /** Signing in to this page with a phone from away from home (off unless an admin turns it on). */
  on('PUT', '/api/v1/web/signin-away', 'web', ({ body, me }) => {
    const h = S.house();
    h.signInAway = body.on === true;
    S.setHouse(h);
    S.note('signin-away', { on: h.signInAway, by: me.id });
    return { ok: true, on: h.signInAway };
  });

  on('PATCH', '/api/v1/web/phones/(dev_[A-Za-z0-9_-]{12})', 'web', ({ m, body }) => {
    if (!S.device(m[1])) throw new HttpError(404, 'not-found', "That phone isn't on this server.");
    S.renameDevice(m[1], cleanName(body.name, 'phone name'));
    return { ok: true };
  });
  on('DELETE', '/api/v1/web/phones/(dev_[A-Za-z0-9_-]{12})', 'web', ({ m }) => {
    if (!S.device(m[1])) throw new HttpError(404, 'not-found', "That phone isn't on this server.");
    S.removeDevice(m[1]);
    S.note('phone-removed', { device: m[1] });
    return { ok: true };
  });

  on('POST', '/api/v1/web/people', 'web', ({ body }) => {
    const p = S.addPerson(cleanName(body.name, 'name'));
    ha?.personAdded?.(p.id);
    return { person: personOut(p) };
  });

  /**
   * Everyone, with their devices: each phone (or tablet) once, with the Plenty apps on it, their versions and when
   * each last synced. Apps from before 0.6 don't say which phone they're on, so each shows as its own device
   * until it's updated.
   */
  const devicesOf = (person, here = null) => {
    const groups = new Map();
    const hereGrp = here ? S.device(here.id)?.grp ?? null : null;
    for (const d of S.devices().filter((x) => x.person === person)) {
      const k = d.grp ?? d.id;
      if (!groups.has(k)) groups.set(k, { id: d.id, name: d.name, added: d.added, seen: d.seen, synced: d.synced, here: false, apps: [] });
      const g = groups.get(k);
      // the phone this is being asked from (any of its apps), so it isn't offered for removing
      if (here && (d.id === here.id || (hereGrp && d.grp === hereGrp))) g.here = true;
      g.seen = Math.max(g.seen ?? 0, d.seen ?? 0) || null;
      g.synced = Math.max(g.synced ?? 0, d.synced ?? 0) || null;
      g.apps.push({ device: d.id, app: d.app, version: d.version, synced: d.synced, seen: d.seen, added: d.added });
    }
    return [...groups.values()];
  };
  on('GET', '/api/v1/web/users', 'web', ({ dev }) => {
    const st = ha?.status?.() ?? { connected: false };
    return {
      removed: removedOut(),
      users: active().map((p) => ({ ...personOut(p), added: p.added, devices: devicesOf(p.id, dev), homeAssistant: st.connected ? ha.canUse(p.id) : null })),
    };
  });
  /** Rename or remove a whole device (every Plenty app on it), by any of its apps' ids. */
  on('PATCH', '/api/v1/web/devices/(dev_[A-Za-z0-9_-]{12})', 'web', ({ m, body }) => {
    if (!S.device(m[1])) throw new HttpError(404, 'not-found', "That device isn't on this server.");
    const name = cleanName(body.name, 'device name');
    for (const d of S.sameDevice(m[1])) S.renameDevice(d.id, name);
    return { ok: true };
  });
  on('DELETE', '/api/v1/web/devices/(dev_[A-Za-z0-9_-]{12})', 'web', ({ m, me }) => {
    if (!S.device(m[1])) throw new HttpError(404, 'not-found', "That device isn't on this server.");
    const all = S.sameDevice(m[1]);
    for (const d of all) S.removeDevice(d.id);
    S.note('device-removed', { device: m[1], apps: all.length, by: me.id });
    return { ok: true, apps: all.length };
  });

  // ---- web: the household's own things (made here or by an admin; every admin can change them) ----
  const ITEM_KINDS = {
    calendars: { prefix: 'cal', make: (b, old) => ({ ...(old ?? {}), name: cleanName(b.name ?? old?.name, 'calendar name'), color: colorOf(b.color) ?? old?.color ?? '#3A8F5C', kind: 'household' }) },
    notes: {
      prefix: 'note',
      make: (b, old) => {
        const title = cleanName(b.title ?? b.name ?? old?.title, 'note title').replace(/[\\/:*?"<>|]/g, '-');
        const text = String(b.text ?? old?.text ?? '');
        if (text.length > 500_000) throw new HttpError(413, 'text', 'That note is too long.');
        return { ...(old ?? {}), title, path: `Household/${title}.md`, text, tags: Array.isArray(b.tags) ? b.tags.map(String).slice(0, 30) : old?.tags ?? [], household: true };
      },
    },
    todo: { prefix: 'list', make: (b, old) => ({ ...(old ?? {}), kind: 'list', name: cleanName(b.name ?? old?.name, 'list name'), list: cleanName(b.name ?? old?.name, 'list name'), color: colorOf(b.color) ?? old?.color ?? null }) },
    contacts: {
      prefix: 'fam',
      // the same shape the phones write (FamilyContacts), so a contact changed on either side reads the same on both
      make: (b, old) => {
        const strs = (v, max) => (Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 10).map((x) => x.slice(0, max)) : null);
        const display = cleanName(b.name ?? nameText(old?.name), 'name');
        const [given, ...rest] = display.split(' ');
        const phones = (strs(b.phones, 40) ?? textsOf(old?.phones, 'number')).map((number) => ({ type: 'mobile', number }));
        const emails = (strs(b.emails, 120) ?? textsOf(old?.emails, 'address')).map((address) => ({ type: 'home', address }));
        return { ...(old ?? {}), name: { display, given, family: rest.join(' ') }, phones, emails, notes: b.notes != null ? String(b.notes).slice(0, 5000) : old?.notes ?? '', family: true };
      },
    },
  };
  const colorOf = (c) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c.toUpperCase() : null);
  const kindOf = (coll) => {
    const k = ITEM_KINDS[coll];
    if (!k) throw new HttpError(404, 'not-found', 'The household can make calendars, notes, to-do lists and contacts.');
    return k;
  };
  const shareIn = (share, dflt) => (share == null ? dflt : checkShare(share));
  on('POST', '/api/v1/web/items/([a-z]+)', 'web', ({ m, body, me, dev }) => {
    const k = kindOf(m[1]);
    const data = k.make(body);
    const id = `${k.prefix}_${b64u(randomBytes(9))}`;
    const share = shareIn(body.share, 'household');
    const rev = S.putRecord({ coll: m[1], id, owner: HOUSEHOLD, share, deleted: false, data, by: dev?.id ?? 'web' });
    S.note('household-item', { coll: m[1], id, by: me.id });
    return { id, rev, share, label: shareLabel(HOUSEHOLD, share) };
  });
  const itemOf = (coll, id) => {
    const r = S.getRecord(coll, id);
    if (!r || r.deleted || r.owner !== HOUSEHOLD) throw new HttpError(404, 'not-found', "That isn't one of the household's things.");
    return r;
  };
  on('GET', '/api/v1/web/items/([a-z]+)/([A-Za-z0-9_.:-]{1,128})', 'web', ({ m }) => {
    kindOf(m[1]);
    const r = itemOf(m[1], m[2]);
    const d = S.readData(r);
    // the web page's form takes words: a contact's name, numbers and emails as the phones keep them, in words
    const data = m[1] === 'contacts' ? { ...d, name: nameText(d.name), phones: textsOf(d.phones, 'number'), emails: textsOf(d.emails, 'address') } : d;
    return { id: r.id, share: r.share, label: shareLabel(r.owner, r.share), data, updated: r.updated };
  });
  on('PATCH', '/api/v1/web/items/([a-z]+)/([A-Za-z0-9_.:-]{1,128})', 'web', ({ m, body, dev }) => {
    const k = kindOf(m[1]);
    const r = itemOf(m[1], m[2]);
    const data = k.make(body, S.readData(r));
    const share = shareIn(body.share, r.share);
    const rev = S.putRecord({ coll: m[1], id: r.id, owner: HOUSEHOLD, share, deleted: false, data, by: dev?.id ?? 'web' });
    return { ok: true, rev, share, label: shareLabel(HOUSEHOLD, share) };
  });
  on('DELETE', '/api/v1/web/items/([a-z]+)/([A-Za-z0-9_.:-]{1,128})', 'web', ({ m, dev }) => {
    kindOf(m[1]);
    const r = itemOf(m[1], m[2]);
    let n = 0;
    // a calendar takes its events with it; a list its to-dos
    if (m[1] === 'calendars') {
      for (const e of S.allVisible('*', 'events')) if (e.data?.calendar === r.id) {
        S.putRecord({ coll: 'events', id: e.id, owner: e.owner, share: e.share, deleted: true, data: null, by: dev?.id ?? 'web' });
        n++;
      }
    }
    if (m[1] === 'todo') {
      const d = S.readData(r);
      for (const t of S.allVisible('*', 'todo')) if (t.id !== r.id && t.data?.kind !== 'list' && (t.data?.listId === r.id || (t.owner === HOUSEHOLD && t.data?.list === d.name))) {
        S.putRecord({ coll: 'todo', id: t.id, owner: t.owner, share: t.share, deleted: true, data: null, by: dev?.id ?? 'web' });
        n++;
      }
    }
    S.putRecord({ coll: m[1], id: r.id, owner: HOUSEHOLD, share: r.share, deleted: true, data: null, by: dev?.id ?? 'web' });
    return { ok: true, removed: n };
  });
  // ---------------------------------------------------------------- Plenty Warranty: the household's reminder settings
  /**
   * When everyone's warranty reminders come, until each person picks their own: set by an admin here or in Plenty
   * Warranty. One record for the household (id below), everyone can see it, only admins change it.
   */
  const WARRANTY_DEFAULTS = 'household.warranty-defaults';
  const warrantyDefaults = (b = {}) => {
    const int = (v, lo, hi, d) => (Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : d);
    const remind = Array.isArray(b.remind) ? [...new Set(b.remind.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 365))].sort((x, y) => y - x).slice(0, 6) : [30, 7];
    return {
      kind: 'defaults', name: 'Reminder settings for everyone', remind,
      hour: int(b.hour, 0, 23, 9), soonDays: int(b.soonDays, 1, 365, 30), expired: b.expired !== false,
      claimDays: int(b.claimDays, 0, 365, 14), newPlace: b.newPlace === 'household' ? 'household' : 'private',
    };
  };
  on('GET', '/api/v1/web/warranty-defaults', 'web', () => {
    const r = S.getRecord('warranties', WARRANTY_DEFAULTS);
    return { defaults: warrantyDefaults(r && !r.deleted ? S.readData(r) : {}), set: !!(r && !r.deleted) };
  });
  on('PUT', '/api/v1/web/warranty-defaults', 'web', ({ body, dev }) => {
    const data = warrantyDefaults(body);
    const rev = S.putRecord({ coll: 'warranties', id: WARRANTY_DEFAULTS, owner: HOUSEHOLD, share: 'household:view', deleted: false, data, by: dev?.id ?? 'web' });
    return { defaults: data, rev };
  });

  /** Who can be picked to share with, and the words for each choice (the same everywhere). */
  on('GET', '/api/v1/web/shares', 'web', () => ({
    people: active().map(personOut),
    choices: [
      { share: 'private', label: 'Only admins' },
      { share: 'household:view', label: 'Everyone in the household (view only)' },
      { share: 'household', label: 'Everyone in the household (can change)' },
    ],
  }));
  /** Rename someone, make them an admin (or not), or set their passphrase (for signing in to this page). */
  on('PATCH', '/api/v1/web/people/(per_[A-Za-z0-9_-]{8})', 'web', ({ m, body, me }) => {
    const p = S.person(m[1]);
    if (!p) throw new HttpError(404, 'not-found', "That person isn't on this server.");
    if (body.name != null) S.renamePerson(p.id, cleanName(body.name, 'name'));
    if (body.passphrase != null) {
      const problem = passphraseProblem(body.passphrase);
      if (problem) throw new HttpError(400, 'passphrase', problem);
      S.setPass(p.id, hashPassphrase(body.passphrase));
      if (p.id !== me.id) S.dropSessionsOf(p.id);
      S.note('passphrase-set', { person: p.id, by: me.id });
    }
    if (body.admin != null) {
      const want = !!body.admin;
      if (!want && p.admin && S.admins().length <= 1) throw new HttpError(409, 'last-admin', 'Someone has to be an admin. Make someone else an admin first.');
      S.setAdmin(p.id, want);
      if (!want) S.dropSessionsOf(p.id);
      S.note(want ? 'admin-added' : 'admin-removed', { person: p.id, by: me.id });
    }
    return { ok: true, person: personOut(S.person(p.id)) };
  });

  /** Take someone off the server, with their phones and everything they own (download it first if wanted). */
  /**
   * Removing someone: off the server and into the recycle bin. Their data is kept (?data=keep, the default), or
   * deleted in 30 days (?data=delete). Someone already in the bin can be deleted for good now (?now=1).
   */
  on('DELETE', '/api/v1/web/people/(per_[A-Za-z0-9_-]{8})', 'web', ({ m, me, query }) => {
    const p = S.person(m[1]);
    if (!p) throw new HttpError(404, 'not-found', "That person isn't on this server.");
    if (p.id === me.id) throw new HttpError(409, 'yourself', "You can't remove yourself. Ask another admin.");
    if (query.get('now') === '1') {
      if (!p.gone) throw new HttpError(409, 'not-removed', 'Remove them first; then they can be deleted for good from the recycle bin.');
      const did = S.removePerson(p.id);
      music?.forgetPerson?.(p.id);
      S.note('person-deleted', { person: p.id, by: me.id, ...did });
      return { ok: true, ...did };
    }
    if (p.admin && S.admins().length <= 1) throw new HttpError(409, 'last-admin', 'Someone has to be an admin. Make someone else an admin first.');
    const deleteAt = query.get('data') === 'delete' ? now() + LEAVE_DAYS * 86_400_000 : null;
    S.setGone(p.id, deleteAt);
    ha?.personRemoved?.(p.id);
    S.note('person-removed', { person: p.id, by: me.id, deleteAt });
    return { ok: true, deleteAt };
  });
  /** The recycle bin: keep their data after all, have it deleted in 30 days, or bring them back onto the server. */
  on('POST', '/api/v1/web/people/(per_[A-Za-z0-9_-]{8})/(keep|back|delete-later)', 'web', ({ m, me }) => {
    const p = S.person(m[1]);
    if (!p?.gone) throw new HttpError(404, 'not-found', "That person isn't in the recycle bin.");
    if (m[2] === 'keep') S.setLeaving(p.id, null);
    else if (m[2] === 'delete-later') S.setLeaving(p.id, now() + LEAVE_DAYS * 86_400_000);
    else S.bringBack(p.id);
    S.note(`person-${m[2]}`, { person: p.id, by: me.id });
    return { ok: true, person: personOut(S.person(p.id)) };
  });

  /** Your own passphrase. Signs you out everywhere. (On a phone, an admin's phone proves it's them instead.) */
  on('POST', '/api/v1/web/passphrase', 'web', ({ body, me, dev }) => {
    if (!dev && !checkPassphrase(body.current, S.passOf(me.id) ?? DUMMY_HASH)) throw new HttpError(401, 'passphrase', "Your current passphrase isn't right.");
    const problem = passphraseProblem(body.passphrase);
    if (problem) throw new HttpError(400, 'passphrase', problem);
    S.setPass(me.id, hashPassphrase(body.passphrase));
    S.dropSessionsOf(me.id);
    S.note('passphrase-changed', { person: me.id });
    return { ok: true, signedOut: !dev };
  });

  // ---- phones: note history, their own backup files, maps, calendar links ----
  on('GET', '/api/v1/history/([a-z]+)/([A-Za-z0-9_.:-]{1,128})', 'phone', ({ dev, m }) => {
    const cur = S.getRecord(m[1], m[2]);
    if (!cur || !S.canSee(dev.person, cur.owner, cur.share)) throw new HttpError(404, 'not-found', "That isn't on the server.");
    return { versions: S.versions(m[1], m[2]) };
  });
  on('PUT', '/api/v1/backups', 'phone-raw', ({ dev, raw, query }) => {
    const app = String(query.get('app') ?? '');
    if (!/^[a-z]{2,20}$/.test(app)) throw new HttpError(400, 'app', 'Say which app the backup is from.');
    if (!raw.length) throw new HttpError(400, 'empty', 'That backup is empty.');
    roomForBackup(dev, app, raw.length);
    const id = S.putPhoneBackup(dev.id, app, raw, String(query.get('name') ?? '').slice(0, 120) || null, KEEP_BACKUPS);
    return { id };
  });
  on('GET', '/api/v1/backups', 'phone', ({ dev }) => ({ backups: S.phoneBackups(dev.id) }));
  on('GET', '/api/v1/backups/(bak_[A-Za-z0-9_-]{12})', 'phone', ({ dev, m }) => {
    const b = S.getPhoneBackup(m[1]);
    if (!b || b.device !== dev.id) throw new HttpError(404, 'not-found', "That backup isn't on the server.");
    return { $file: b.bytes, type: 'application/octet-stream', name: b.name || `${b.app}-backup` };
  });
  on('GET', '/api/v1/maps', 'phone', () => ({ regions: maps.list(), preferServer: maps.info().preferServer }));
  on('GET', '/api/v1/maps/([^/]+)', 'phone-out', ({ m, res }) => maps.send(res, decodeURIComponent(m[1])).then(() => ({ $handled: true })));
  on('PUT', '/api/v1/maps/([^/]+)', 'phone-stream', ({ m, req, dev, query, sha }) => {
    // every phone downloads these, so only an admin can replace one that's already here
    const name = decodeURIComponent(m[1]);
    if (!S.isAdmin(dev.person) && maps.list().some((r) => r.name === name)) throw new HttpError(409, 'map-exists', 'That map region is already on the server. An admin can replace it.');
    return maps.receive(req, name, sha, { version: query.get('version'), by: dev.id });
  });
  /** A phone adds, changes or deletes an event in a Home Assistant calendar (where Home Assistant allows it). */
  // ---- Plenty Music: requests to Lidarr, Music Assistant, link lookups, song finds (music.mjs) ----
  on('GET', '/api/v1/music/config', 'phone', () => music.phoneConfig());
  on('POST', '/api/v1/music/requests', 'phone', ({ body, dev }) => music.request(dev.person, body));
  on('GET', '/api/v1/music/requests', 'phone', ({ dev }) => music.myRequests(dev.person));
  on('POST', '/api/v1/music/links', 'phone', ({ body }) => music.links(body));
  on('POST', '/api/v1/music/finds', 'phone', ({ body, dev }) => music.addFind(dev.person, body));
  on('GET', '/api/v1/music/finds', 'phone', ({ dev }) => music.myFinds(dev.person));
  on('POST', '/api/v1/music/finds/remove', 'phone', ({ body, dev }) => music.removeFinds(dev.person, body));
  on('POST', '/api/v1/ha/calendar', 'phone', ({ body, dev }) => ha.editCalendarEvent({ op: String(body.op ?? ''), calendar: String(body.calendar ?? ''), id: body.id, event: body.event, person: dev.person }));
  on('POST', '/api/v1/links/refresh', 'phone', async ({ dev, body }) => {
    const row = S.getRecord('calendars', String(body.calendar ?? ''));
    if (!row || !S.canSee(dev.person, row.owner, row.share)) throw new HttpError(404, 'not-found', "That calendar isn't on the server.");
    return links.refresh(row.id);
  });

  // ---- web: backups ----
  on('GET', '/api/v1/web/backups', 'web', () => {
    const names = Object.fromEntries(S.devices({ all: true }).map((d) => [d.id, d.name]));
    return { server: backups.list(), keepMonths: S.house().backups?.keepMonths ?? 3, last: S.house().backups?.last ?? null, choices: KEEP_CHOICES, phones: S.phoneBackups().map((b) => ({ ...b, phone: names[b.device] ?? 'A removed phone' })) };
  });
  on('POST', '/api/v1/web/backups', 'web', () => ({ date: backups.backUp() }));
  /**
   * Put a server backup back: everything goes back to how it was that night (what's there now is kept aside in
   * before-restore-<time>). The server restarts to do it, so phones and this page reconnect a moment later.
   */
  on('POST', '/api/v1/web/backups/restore', 'web', ({ body, me }) => {
    const date = String(body.date ?? '');
    if (!backups.list().some((b) => b.date === date)) throw new HttpError(404, 'not-found', "There's no backup from that day.");
    if (body.confirm !== date) throw new HttpError(400, 'confirm', 'Say the same date in "confirm" to put it back.');
    if (!restoreLater) throw new HttpError(501, 'restore', 'This server can\'t restart itself. Stop it and run: node scripts/restore.mjs ' + date);
    S.note('restore-asked', { date, by: me.id });
    restoreLater(date);
    return { ok: true, restarting: true };
  });
  on('PUT', '/api/v1/web/backups', 'web', ({ body }) => {
    const months = Number(body.keepMonths);
    if (!KEEP_CHOICES.includes(months)) throw new HttpError(400, 'keepMonths', 'Pick 1, 3, 6 or 12 months, or until deleted.');
    const h = S.house();
    h.backups = { ...h.backups, keepMonths: months };
    S.setHouse(h);
    backups.prune();
    return { ok: true };
  });

  // ---- web: Home Assistant ----
  // ---- Plenty Plants: soil sensors from Home Assistant, the household's Pl@ntNet key and AI (plants.mjs) ----
  const plantsOn = () => {
    if (!plants) throw new HttpError(404, 'not-found', 'Not on this server.');
    return plants;
  };
  on('GET', '/api/v1/plants/sensors', 'phone', ({ dev }) => plantsOn().sensors(dev.person));
  on('POST', '/api/v1/plants/identify', 'phone', ({ body }) => plantsOn().identify(body));
  on('POST', '/api/v1/plants/ai', 'phone', ({ body }) => plantsOn().ai(body));
  on('GET', '/api/v1/web/plants', 'web', () => plantsOn().status());
  on('PUT', '/api/v1/web/plants/identify', 'web', ({ body }) => plantsOn().setIdentify(body));
  on('PUT', '/api/v1/web/plants/ai', 'web', ({ body }) => plantsOn().setAi(body));

  on('GET', '/api/v1/web/music', 'web', () => music.status());
  on('PUT', '/api/v1/web/music/lidarr', 'web', async ({ body }) => { await music.connectLidarr(body); return music.status(); });
  on('PUT', '/api/v1/web/music/assistant', 'web', ({ body }) => music.setMusicAssistant(body));
  on('PATCH', '/api/v1/web/music', 'web', ({ body }) => { music.setOptions(body); return music.status(); });
  on('DELETE', '/api/v1/web/music/(lidarr|assistant)', 'web', ({ m }) => { music.disconnect(m[1] === 'assistant' ? 'ma' : 'lidarr'); return music.status(); });
  on('POST', '/api/v1/web/music/requests/(req_[A-Za-z0-9_-]{8})/(approve|refuse)', 'web', ({ m }) => music.decide(m[1], m[2] === 'approve'));
  on('GET', '/api/v1/web/ha', 'web', () => ha.status());
  on('PUT', '/api/v1/web/ha', 'web', ({ body }) => ha.connect({ url: body.url, token: body.token, auto: body.auto ?? true }));
  on('PATCH', '/api/v1/web/ha', 'web', ({ body }) => {
    if (body.access) ha.setAccess(body.access);
    if (body.lists || body.auto != null || body.calendars || body.calendarSync != null) return ha.setLists({ lists: body.lists, auto: body.auto, calendars: body.calendars, calendarSync: body.calendarSync });
    return ha.status();
  });
  on('POST', '/api/v1/web/ha/sync', 'web', async () => ({ result: await ha.cycle(), status: ha.status() }));
  on('DELETE', '/api/v1/web/ha', 'web', () => {
    ha.disconnect();
    return { ok: true };
  });

  // ---- web: calendar links the server subscribes to (shared with the household) ----
  on('POST', '/api/v1/web/links', 'web', async ({ body }) => {
    const name = cleanName(body.name, 'calendar name');
    await links.fetchIcs(body.url); // check it works before saving
    const id = `cal_${b64u(randomBytes(9))}`;
    const owner = HOUSEHOLD;
    const color = typeof body.color === 'string' && /^#[0-9a-f]{6}$/i.test(body.color) ? body.color : '#F2B53A';
    const refresh = ['hourly', 'daily', 'weekly'].includes(body.refresh) ? body.refresh : 'daily';
    S.putRecord({ coll: 'calendars', id, owner, share: 'household:view', deleted: false, data: { name, color, kind: 'link', url: String(body.url).trim(), refresh }, by: 'web' });
    return { id, ...(await links.refresh(id)) };
  });
  on('GET', '/api/v1/web/links', 'web', () => ({ status: links.status() }));
  const linkOf = (id) => {
    const r = S.getRecord('calendars', id);
    const d = r && !r.deleted ? S.readData(r) : null;
    if (!d || d.kind !== 'link') throw new HttpError(404, 'not-found', "That calendar link isn't on this server.");
    return { r, d };
  };
  /** Check a calendar link now, or change how often it's checked. */
  on('POST', '/api/v1/web/links/(cal_[A-Za-z0-9_-]{12})/refresh', 'web', async ({ m }) => {
    linkOf(m[1]);
    return await links.refresh(m[1]);
  });
  on('PATCH', '/api/v1/web/links/(cal_[A-Za-z0-9_-]{12})', 'web', async ({ m, body }) => {
    const { r, d } = linkOf(m[1]);
    const next = { ...d };
    if (body.name != null) next.name = cleanName(body.name, 'calendar name');
    if (body.refresh != null) {
      if (!['hourly', 'daily', 'weekly'].includes(body.refresh)) throw new HttpError(400, 'refresh', 'Pick hourly, daily or weekly.');
      next.refresh = body.refresh;
    }
    // who sees it (everyone in the household by default): always view only, as its events come from the website
    const share = body.share != null ? viewOnlyShare(checkShare(body.share)) : r.share;
    S.putRecord({ coll: 'calendars', id: r.id, owner: r.owner, share, deleted: false, data: next, by: 'web' });
    return { ok: true, share };
  });
  /** Stop showing a calendar link: the calendar and its events go from every phone. */
  on('DELETE', '/api/v1/web/links/(cal_[A-Za-z0-9_-]{12})', 'web', ({ m }) => {
    const { r } = linkOf(m[1]);
    const prefix = `${m[1]}.`;
    let n = 0;
    for (const e of S.allVisible('*', 'events')) {
      if (e.data?.calendar === m[1] || e.id.startsWith(prefix)) {
        S.putRecord({ coll: 'events', id: e.id, owner: e.owner, share: e.share, deleted: true, data: null, by: 'web' });
        n++;
      }
    }
    S.putRecord({ coll: 'calendars', id: r.id, owner: r.owner, share: r.share, deleted: true, data: null, by: 'web' });
    links.forget?.(m[1]);
    return { ok: true, events: n };
  });

  // ---- web: maps ----
  on('GET', '/api/v1/web/maps', 'web', () => ({ regions: maps.list(), preferServer: maps.info().preferServer }));
  on('PUT', '/api/v1/web/maps', 'web', ({ body }) => {
    maps.setPrefer(body.preferServer);
    return { ok: true };
  });
  /** Add a map region from the web page or the app (a .mwm file from Plenty Maps or CoMaps). */
  on('PUT', '/api/v1/web/maps/([^/]+)', 'web-stream', ({ m, req, me, query, sha }) => maps.receive(req, decodeURIComponent(m[1]), sha, { version: query.get('version'), by: me.id }));
  on('DELETE', '/api/v1/web/maps/([^/]+)', 'web', ({ m }) => {
    maps.remove(decodeURIComponent(m[1]));
    return { ok: true };
  });

  /** A short list of one kind of data for the web page (names and who has them, never the contents). */
  /**
   * Recently deleted (0.11.1): everything deleted in the last 30 days that the server kept a copy of, newest first,
   * with a name to know it by. Put back with POST /api/v1/web/deleted/restore { c, id }.
   */
  on('GET', '/api/v1/web/deleted', 'web', () => {
    const n = names();
    const phones = new Map(S.devices({ all: true }).map((d) => [prefixOf(d.id), d]));
    const byWho = (by) => {
      if (!by) return null;
      const d = S.device(by);
      if (d) return `${d.name}${d.app ? ` (${d.app})` : ''}`;
      return by === 'web' ? 'the web page' : by === 'ha' ? 'Home Assistant' : null;
    };
    const items = S.recentlyDeleted(now() - 30 * 86_400_000).map((r) => {
      const d = r.data;
      const label = (nameText(d.name) || String(d.title ?? d.path ?? d.label ?? d.list ?? d.number ?? '') ||
        (Array.isArray(d.addresses) ? d.addresses.filter((a) => typeof a === 'string').join(', ') : '')).slice(0, 120);
      const ph = r.id[12] === '.' ? phones.get(r.id.slice(0, 13)) : null;
      return {
        c: r.coll, id: r.id, name: label || '(no name)', kind: COLLECTIONS[r.coll] ?? r.coll,
        owner: r.owner === HOUSEHOLD ? 'The household' : n[r.owner] ?? 'Someone',
        deleted: r.deleted, by: byWho(r.by), phone: ph?.name ?? null,
        // a copy an old install sent (replaced or off the server): putting it back can make a second one
        oldInstall: !!(ph && ph.removed),
      };
    });
    return { items, days: 30 };
  });
  on('POST', '/api/v1/web/deleted/restore', 'web', ({ body }) => {
    const c = String(body.c ?? '');
    const id = String(body.id ?? '');
    if (!isCollection(c) || !/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) throw new HttpError(400, 'bad', 'That isn\'t something that was deleted.');
    const back = S.tx(() => S.putBack(c, id, 'web'));
    if (back === null) throw new HttpError(404, 'not-kept', 'There\'s no copy of that to put back (copies are kept for 30 days).');
    if (back.length) S.note('put-back', { c, id, with: back.length - 1 });
    return { ok: true, back };
  });

  on('GET', '/api/v1/web/list/([a-z]+)', 'web', ({ m }) => {
    const coll = m[1];
    if (!isCollection(coll)) throw new HttpError(404, 'not-found', 'There is no data of that kind.');
    const n = names();
    // a text is listed by who it's with (never what it says)
    const label = (d) => (nameText(d.name) || String(d.title ?? d.path ?? d.list ?? d.number ?? '') ||
      (Array.isArray(d.addresses) ? d.addresses.filter((a) => typeof a === 'string').join(', ') : '')).slice(0, 120);
    // which phone sent it (records a phone sends are named "<its device id, 12 characters>.<its own id>"), so two
    // things with one name (a "Local calendar" on each phone, or an old install's that hasn't come back yet) can be told apart
    const phones = new Map(S.devices({ all: true }).map((d) => [prefixOf(d.id), d]));
    const phoneOf = (id) => (id[12] === '.' ? phones.get(id.slice(0, 13)) : null);
    const items = S.allVisible('*', coll).map((r) => {
      const s = parseShare(r.share);
      const ph = phoneOf(r.id);
      return {
        id: r.id,
        phone: ph ? ph.name : null,
        // from an install that was replaced (reinstalled, the new app ID) or a phone that's off the server
        phoneGone: ph ? (ph.replaced_by ? 'replaced' : ph.removed ? 'removed' : null) : null,
        label: label(r.data),
        group: String(r.data.list ?? r.data.calendar ?? (r.data.path ? String(r.data.path).split('/').slice(0, -1).join('/') : '') ?? '').slice(0, 120),
        color: typeof r.data.color === 'string' && /^#[0-9a-f]{6}$/i.test(r.data.color) ? r.data.color : null,
        kind: r.data.kind ?? null,
        refresh: r.data.kind === 'link' ? (r.data.refresh ?? 'daily') : undefined,
        locked: !!r.data.locked,
        owner: ownerName(r.owner, n),
        ownerId: r.owner,
        household: r.owner === HOUSEHOLD,
        share: shareLabel(r.owner, r.share, n),
        shareRaw: r.share,
        view: s.view,
        updated: r.updated,
        // a plant: its scientific name under its name; a plant home: where it is and how many spots
        ...(coll === 'plants' ? { sub: String(r.data.scientific ?? '').slice(0, 120), status: String(r.data.status ?? '').slice(0, 30) } : {}),
        ...(coll === 'planthomes' ? { sub: [String(r.data.place ?? '').slice(0, 120), Array.isArray(r.data.spots) && r.data.spots.length ? `${r.data.spots.length} spot${r.data.spots.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') } : {}),
        // a warranty: where it's from, when it ends, how many files and open claims (never what's in them)
        ...(coll === 'warranties' ? {
          vendor: String(r.data.vendor ?? '').slice(0, 120),
          ends: typeof r.data.expires === 'string' && /^(\d{4}-\d{2}-\d{2}|lifetime)$/.test(r.data.expires) ? r.data.expires : '',
          archived: !!r.data.archived,
          files: Array.isArray(r.data.files) ? r.data.files.length : 0,
          openClaims: Array.isArray(r.data.claims) ? r.data.claims.filter((c) => c && (c.status === 'Submitted' || c.status === 'In Progress')).length : 0,
        } : {}),
      };
    });
    return { items };
  });

  // ---------------------------------------------------------------- view-only calendar links
  /** Plenty Calendar's repeats (Fossify's interval in seconds, limit as a time or a count) as an iCalendar RRULE. */
  const rruleOf = (e) => {
    if (typeof e.rrule === 'string') return e.rrule;
    const iv = Number(e.repeatInterval ?? 0);
    if (!iv) return null;
    const day = 86400;
    let freq;
    let n;
    if (iv % (365 * day) === 0) [freq, n] = ['YEARLY', iv / (365 * day)];
    else if (iv % (30 * day) === 0) [freq, n] = ['MONTHLY', iv / (30 * day)];
    else if (iv % (7 * day) === 0) [freq, n] = ['WEEKLY', iv / (7 * day)];
    else if (iv % day === 0) [freq, n] = ['DAILY', iv / day];
    else return null;
    let r = `FREQ=${freq}${n > 1 ? `;INTERVAL=${n}` : ''}`;
    const lim = Number(e.repeatLimit ?? 0);
    if (lim > 0) r += `;UNTIL=${new Date(lim * 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`;
    else if (lim < 0) r += `;COUNT=${-lim}`;
    return r;
  };
  /** The address people outside the house use, for a link to work anywhere ("away"), else the home one. */
  const publicBase = () => {
    const a = addresses();
    const pick = a.away || a.home;
    if (!pick) return null;
    return /^https?:\/\//.test(pick) ? pick.replace(/\/+$/, '') : `${a.away ? 'https' : 'http'}://${pick}`;
  };
  const feedOut = (token) => {
    const b = publicBase();
    const url = b ? `${b}/api/v1/feed/${token}.ics` : null;
    return { token, url, webcal: url ? url.replace(/^https?:/, 'webcal:') : null, outside: !!addresses().away };
  };
  /** A calendar's view-only link: made (or the one it has) by its owner. */
  const feedOwner = (person, id) => {
    const r = S.getRecord('calendars', id);
    if (!r || r.deleted) throw new HttpError(404, 'not-found', "That calendar isn't on the server. Sync it first.");
    if (!S.owns(person, r.owner)) throw new HttpError(403, 'not-owner', 'Only whoever owns a calendar can make a link to it.');
    return r;
  };
  on('GET', '/api/v1/feeds/calendars/([A-Za-z0-9_.:-]{1,128})', 'phone', ({ dev, m }) => {
    feedOwner(dev.person, m[1]);
    const f = S.feedOf('calendars', m[1]);
    return f ? { ...feedOut(f.token), made: f.made, used: f.used ?? null } : { token: null };
  });
  on('POST', '/api/v1/feeds/calendars/([A-Za-z0-9_.:-]{1,128})', 'phone', ({ dev, m, body }) => {
    const r = feedOwner(dev.person, m[1]);
    // a new link: the old one stops working
    if (body?.renew) S.dropFeed('calendars', m[1]);
    const token = S.feedFor('calendars', m[1], r.owner);
    S.note(body?.renew ? 'feed-renewed' : 'feed-made', { calendar: m[1], by: dev.person });
    return feedOut(token);
  });
  on('DELETE', '/api/v1/feeds/calendars/([A-Za-z0-9_.:-]{1,128})', 'phone', ({ dev, m }) => {
    feedOwner(dev.person, m[1]);
    return { ok: S.dropFeed('calendars', m[1]) };
  });
  /** The link itself: anyone with it can see the calendar (only see), in any calendar app. */
  on('GET', '/api/v1/feed/([A-Za-z0-9_-]{32})\\.ics', 'open', ({ m }) => {
    const f = S.feed(m[1]);
    const cal = f ? S.getRecord(f.coll, f.id) : null;
    if (!f || !cal || cal.deleted) throw new HttpError(404, 'not-found', 'This calendar link has been turned off.');
    const name = S.readData(cal)?.name ?? 'Calendar';
    const rows = S.allVisible('*', 'events').filter((e) => e.data.calendar === f.id).map((e) => ({ id: e.id, data: { ...e.data, rrule: rruleOf(e.data) } }));
    return { $file: ics(rows, name).bytes, type: 'text/calendar; charset=utf-8' };
  });

  // ---------------------------------------------------------------- updating the server (the updater container)
  let latestCache = { at: 0, version: null };
  const latest = async () => {
    if (now() - latestCache.at < 60 * 60 * 1000 && latestCache.version) return latestCache.version;
    try {
      const r = await fetch('https://api.github.com/repos/plentysoftware/plenty-connect/releases/latest', { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'plenty-connect' }, signal: AbortSignal.timeout(6000) });
      if (r.ok) latestCache = { at: now(), version: String((await r.json()).tag_name ?? '').replace(/^v/, '') || null };
    } catch {
      // offline: no answer, try again next time
    }
    return latestCache.version;
  };
  const newer = (a, b) => {
    const x = String(a ?? '').split('.').map(Number);
    const y = String(b ?? '').split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
  };
  on('GET', '/api/v1/web/update', 'web', async () => {
    const v = await latest();
    return { version: VERSION, latest: v, available: !!v && newer(v, VERSION), canUpdate: !!updater?.ready, how: updater?.ready ? null : 'Add the updater to the stack (see the README) to update from here.' };
  });
  on('POST', '/api/v1/web/update', 'web', async ({ me }) => {
    if (!updater?.ready) throw new HttpError(409, 'no-updater', 'The updater isn\'t set up. Add it to the stack (see the README), then this button updates the server.');
    S.note('update', { by: me?.id ?? null, from: VERSION });
    await updater.start();
    return { started: true, version: VERSION };
  });

  /** Download one kind of data: everything on the server, or one person's. */
  const download = (coll, person, password, me) => {
    if (!isCollection(coll) && coll !== 'music') throw new HttpError(404, 'not-found', 'There is no data of that kind.');
    if (person !== '*' && !S.person(person)) throw new HttpError(404, 'not-found', "That person isn't on this server.");
    // Music keeps song finds and requests on the server, not as records
    const out = coll === 'music'
      ? { bytes: Buffer.from(JSON.stringify(music?.personData?.(person) ?? {}, null, 2)), type: 'application/json', ext: 'json' }
      : toDownload(coll, S.allVisible(person === '*' ? '*' : person, coll).filter((r) => person === '*' || r.owner === person), (h) => S.getFile(h), (o) => ownerName(o));
    const name = `plenty-${coll}-${new Date(now()).toISOString().slice(0, 10)}.${out.ext}`;
    S.note('downloaded', { coll, person, by: me?.id ?? null, password: !!password });
    if (!password) return { $file: out.bytes, type: out.type, name };
    // with a password: the same file inside a .zip encrypted with AES-256 (a .zip already: its files encrypted instead)
    const files = out.ext === 'zip' ? unzipStored(out.bytes) : [{ name, bytes: out.bytes }];
    return { $file: zip(files, { password }), type: 'application/zip', name: out.ext === 'zip' ? name : `${name}.zip` };
  };
  on('GET', '/api/v1/web/download/([a-z]+)', 'web', ({ m, query, me }) => download(m[1], query.get('person') || '*', null, me));
  /** The same, with a password (sent in the body, so it isn't in the address or the server's log). */
  on('POST', '/api/v1/web/download/([a-z]+)', 'web', ({ m, body, me }) => {
    const password = body.password == null || body.password === '' ? null : String(body.password);
    if (password != null && password.length < 8) throw new HttpError(400, 'password', 'Use at least 8 characters for the password.');
    if (password != null && password.length > 200) throw new HttpError(400, 'password', 'Keep the password under 200 characters.');
    return download(m[1], String(body.person ?? '*') || '*', password, me);
  });

  // ---------------------------------------------------------------- dispatch
  handle.startRecovery = () => two.startRecovery();
  return handle;
  async function handle(req, res, url, readBody, { boxed = false, requireBox = false } = {}) {
    const route = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
    if (!route) {
      const known = routes.some((r) => r.re.test(url.pathname));
      throw new HttpError(known ? 405 : 404, known ? 'method' : 'not-found', known ? 'Not allowed.' : 'Nothing here.');
    }
    const m = route.re.exec(url.pathname);
    const ip = clientIp(req);
    const streaming = route.kind.endsWith('-stream');
    const raw = streaming ? Buffer.alloc(0) : await readBody(route.kind === 'phone-raw' ? 50 * 1024 * 1024 : 8 * 1024 * 1024);
    let body = {};
    if (route.kind !== 'phone-raw' && !streaming && raw.length) {
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        throw new HttpError(400, 'json', "That isn't valid JSON.");
      }
    }
    if (streaming && boxed) throw new HttpError(400, 'box', 'Send big files without the encrypted link: they are checked by their sha256.');
    const ctx = { req, res, m, body, raw, query: url.searchParams, ip, boxed };
    if (route.kind.startsWith('phone')) {
      if (!S.house()) throw new HttpError(409, 'not-set-up', 'This server isn\'t set up yet.');
      if (streaming) {
        ctx.sha = String(req.headers['x-content-sha256'] ?? '');
        if (!/^[A-Za-z0-9_-]{43}$/.test(ctx.sha)) throw new HttpError(400, 'checksum', 'Send the file\'s sha256 in X-Content-SHA256.');
      }
      if (requireBox && !boxed && !streaming) throw new HttpError(400, 'box', 'This server only takes encrypted requests. Update the app.');
      ctx.dev = phoneAuth(req, url.pathname + url.search, raw, streaming ? ctx.sha : undefined);
      S.touchDevice(ctx.dev.id, { ip });
    } else if (route.kind === 'web' || route.kind === 'web-stream') {
      sameOrigin(req);
      if (!S.house()) throw new HttpError(409, 'not-set-up', 'This server isn\'t set up yet.');
      if (streaming) {
        // a big upload (a map): checked by its sha256 when one is sent (the app always sends it)
        ctx.sha = String(req.headers['x-content-sha256'] ?? '') || null;
        if (ctx.sha && !/^[A-Za-z0-9_-]{43}$/.test(ctx.sha)) throw new HttpError(400, 'checksum', 'That X-Content-SHA256 isn\'t a sha256.');
      }
      if (req.headers.authorization) {
        // An admin's phone (the Plenty Connect app) does everything the web page does, with its signed requests.
        if (requireBox && !boxed && !streaming) throw new HttpError(400, 'box', 'This server only takes encrypted requests. Update the app.');
        if (streaming && !ctx.sha) throw new HttpError(400, 'checksum', 'Send the file\'s sha256 in X-Content-SHA256.');
        ctx.dev = phoneAuth(req, url.pathname + url.search, raw, streaming ? ctx.sha : undefined);
        const p = S.person(ctx.dev.person);
        if (!p?.admin) throw new HttpError(403, 'admin', 'Only admins can do that. An admin can make you one.');
        S.touchDevice(ctx.dev.id, { ip });
        ctx.me = p;
      } else {
        const w = needWeb(req);
        ctx.token = w.token;
        ctx.me = w.person;
      }
    }
    return route.fn(ctx);
  };
}
