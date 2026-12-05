// Plenty Connect: the household server for the Plenty apps. Runs with Node 22.13+ and nothing else.
//   PORT (8787)  DATA_DIR (/data)  PLENTY_DATA_KEY_FILE (optional, keeps the data key off the data disk)

import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, unlinkSync } from 'node:fs';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './store.mjs';
import { restorePending, askRestore } from './restore.mjs';
import { makeApi, VERSION } from './api.mjs';
import { HttpError } from './auth.mjs';
import { makeHA } from './ha.mjs';
import { makeMusic } from './music.mjs';
import { makePlants } from './plants.mjs';
import { makeLinks } from './links.mjs';
import { makeBackups } from './backup.mjs';
import { makeMaps } from './maps.mjs';
import { BOX_HEADER, parseBoxHeader, boxKeys, sealBox, openBox } from './box.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(HERE, '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

/** Over https (directly or behind a proxy that says so), browsers are told to stay on https. */
const hsts = (req) => (req?.socket?.encrypted || /^https$/i.test(String(req?.headers?.['x-forwarded-proto'] ?? '')) ? { 'Strict-Transport-Security': 'max-age=31536000' } : {});

export function makeServer({ dataDir, env = process.env, now = () => Date.now(), log = (...a) => console.error(...a), fetchFn = fetch, timers = true, restart = () => {} } = {}) {
  // a backup asked for from the web page or the app goes back before the database opens
  restorePending(dataDir, log);
  const S = openStore(dataDir, { env, now });
  S.migratePassphrase();
  const ha = makeHA(S, { now, log, fetchFn });
  const music = makeMusic(S, { now, log, fetchFn });
  const plants = makePlants(S, { ha, log, fetchFn });
  const links = makeLinks(S, { now, log, fetchFn });
  const backups = makeBackups(S, { now, log });
  const maps = makeMaps(S, { now });
  const restoreLater = (date) => {
    askRestore(dataDir, date);
    setTimeout(restart, 300);
  };
  // Updating from the web page: the updater container (Watchtower) pulls the new image and restarts this one.
  // This container never touches Docker itself.
  const updateToken = String(env.PLENTY_UPDATE_TOKEN ?? '').trim();
  const updateUrl = String(env.PLENTY_UPDATE_URL ?? 'http://plenty-updater:8080').replace(/\/+$/, '');
  const updater = {
    ready: updateToken.length >= 16,
    async start() {
      const u = `${updateUrl}/v1/update?container=${encodeURIComponent(env.PLENTY_CONTAINER_NAME ?? 'plenty-connect')}&async=true`;
      // the updater answers straight away (async); it then stops and replaces this container
      const r = await fetchFn(u, { method: 'POST', headers: { Authorization: `Bearer ${updateToken}` }, signal: AbortSignal.timeout(15000) }).catch((e) => {
        throw new HttpError(502, 'updater', `The updater didn't answer (${e.message}). Is it running in the same stack?`);
      });
      if (r.status === 401 || r.status === 403) throw new HttpError(502, 'updater', "The updater turned the request down: its token doesn't match PLENTY_UPDATE_TOKEN.");
      if (!r.ok) throw new HttpError(502, 'updater', `The updater answered ${r.status}.`);
    },
  };
  // PLENTY_STORAGE_PER_PERSON_GB: how much each person's phones can put on the server (pictures, recordings, backups). 0: no limit.
  const perPerson = Number(env.PLENTY_STORAGE_PER_PERSON_GB ?? 20);
  const storageLimit = Number.isFinite(perPerson) && perPerson > 0 ? Math.round(perPerson * 1024 ** 3) : 0;
  const handle = makeApi(S, { now, log, ha, music, plants, links, backups, maps, restoreLater, updater, storageLimit, trustProxy: /^cloudflare$/i.test(String(env.PLENTY_TRUST_PROXY ?? '').trim()) ? 'cloudflare' : /^(1|true|yes)$/i.test(String(env.PLENTY_TRUST_PROXY ?? '').trim()) });
  // PLENTY_REQUIRE_ENCRYPTION=1: phones must use the encrypted link for everything (every app since 0.2.0 does).
  const requireEncryption = /^(1|true|yes)$/i.test(String(env.PLENTY_REQUIRE_ENCRYPTION ?? ''));
  if (!S.house()) log(`plenty-connect: not set up yet. Open the web page and use this setup code: ${S.setupCode()}`);
  // Locked out? `docker exec plenty-connect touch /data/reset-passphrase`: within a minute (or at the next start) a
  // one-time recovery code goes to the log, for setting a new passphrase from the web page's sign-in screen.
  const resetFile = join(dataDir, 'reset-passphrase');
  const checkReset = () => {
    if (!existsSync(resetFile) || !S.house()) return;
    try {
      unlinkSync(resetFile);
    } catch {
      return log('plenty-connect: found reset-passphrase but could not remove it, so no recovery code was made. Check the data folder\'s permissions.');
    }
    const code = handle.startRecovery();
    log(`plenty-connect: RECOVERY CODE ${code} (good for an hour, once). Open the web page, tap "Forgot your passphrase?", and use it to set a new passphrase.`);
  };
  checkReset();
  // Every minute: Home Assistant, calendar links when due, and the nightly backup.
  let busy = false;
  const work = async () => {
    if (busy) return;
    busy = true;
    try {
      checkReset();
      await ha.cycle();
      await links.tick();
      backups.tick();
      // big files' uploads nobody carried on with for a week
      S.dropStaleUploads(now() - 7 * 86_400_000);
      // people in the recycle bin whose 30 days are up: their data goes for good
      for (const p of S.purgeLeavers()) {
        music.forgetPerson(p.person);
        S.note('person-deleted', { ...p, by: 'after 30 days' });
        log(`plenty-connect: deleted a removed person's data after 30 days (${p.records} things)`);
      }
    } catch (e) {
      log('plenty-connect: background work failed', e);
    } finally {
      busy = false;
    }
  };
  const timer = timers ? setInterval(work, 60_000) : null;
  timer?.unref();

  // `box`: the answer key when the phone sent an encrypted request (box.mjs); the answer is encrypted too.
  const send = (res, status, obj, extra = {}, box = null) => {
    let body = Buffer.from(JSON.stringify(obj));
    const headers = { ...SECURITY, ...hsts(res.req), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra };
    if (box) {
      body = sealBox(box, body);
      headers['X-Plenty-Box'] = 'v1';
      headers['Content-Type'] = 'application/octet-stream';
    }
    headers['Content-Length'] = body.length;
    res.writeHead(status, headers);
    res.end(body);
  };

  const server = createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://x');
    } catch {
      return send(res, 400, { error: 'bad-url', message: "That address isn't valid." });
    }
    // Bodies are read only when a route wants them, with a size limit.
    let used = false;
    const readBody = (limit) => new Promise((resolve, reject) => {
      if (used) return resolve(Buffer.alloc(0));
      used = true;
      const chunks = [];
      let size = 0;
      let over = false;
      const tooBig = () => {
        // answered with 413 { error: "too-big" } (not a dropped connection, which a phone reads as "unreachable"):
        // what's still coming is read and thrown away so the phone gets the answer, up to a point
        over = true;
        chunks.length = 0;
        reject(new HttpError(413, 'too-big', 'That is too big to send in one go.'));
      };
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > limit) tooBig();
      req.on('data', (c) => {
        size += c.length;
        if (over) {
          if (size > limit + 64 * 1024 * 1024) req.destroy();
          return;
        }
        if (size > limit) tooBig();
        else chunks.push(c);
      });
      req.on('end', () => {
        if (!over) resolve(Buffer.concat(chunks));
      });
      req.on('error', reject);
    });

    if (url.pathname.startsWith('/api/')) {
      // An encrypted request: open the body, and encrypt the answer.
      let box = null;
      try {
        const phoneKey = parseBoxHeader(req.headers[BOX_HEADER]);
        if (phoneKey) box = boxKeys(S.boxKey.priv, S.boxKey.pub, phoneKey);
      } catch {
        return send(res, 400, { error: 'box', message: "That request's encryption couldn't be read. Update the app, or join the server again." });
      }
      const read = box
        ? async (limit) => {
            const blob = await readBody(limit + 28);
            if (!blob.length) return blob;
            try {
              return openBox(box.req, blob);
            } catch {
              throw new HttpError(400, 'box', "That request's encryption couldn't be read. Update the app, or join the server again.");
            }
          }
        : readBody;
      try {
        const out = await handle(req, res, url, read, { boxed: !!box, requireBox: requireEncryption });
        if (out && out.$handled) return;
        if (out && out.$file) {
          const file = box ? sealBox(box.res, out.$file) : out.$file;
          const headers = { ...SECURITY, ...hsts(req), 'Content-Type': box ? 'application/octet-stream' : out.type, 'Content-Length': file.length, 'Cache-Control': 'no-store' };
          if (box) headers['X-Plenty-Box'] = 'v1';
          if (out.name) headers['Content-Disposition'] = `attachment; filename="${out.name.replace(/[^A-Za-z0-9._-]/g, '_')}"`;
          res.writeHead(200, headers);
          return res.end(file);
        }
        return send(res, 200, out ?? { ok: true }, {}, box?.res);
      } catch (e) {
        if (res.headersSent) return res.destroy();
        if (e instanceof HttpError) return send(res, e.status, { ...(e.extra ?? {}), error: e.code, message: e.message }, e.code === 'too-big' ? { Connection: 'close' } : {}, box?.res);
        log('plenty-connect: error', req.method, url.pathname, e);
        return send(res, 500, { error: 'server', message: 'Something went wrong on the server. Check its log.' }, {}, box?.res);
      }
    }
    // The web page: files from public/, and index.html for everything else.
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method', message: 'Not allowed.' });
    let decoded;
    try {
      decoded = decodeURIComponent(url.pathname);
    } catch {
      return send(res, 400, { error: 'bad-url', message: "That address isn't valid." });
    }
    let path = normalize(decoded).replace(/^(\.\.[/\\])+/, '');
    let file = join(PUBLIC, path);
    if (!file.startsWith(PUBLIC + '/') || !existsSync(file) || statSync(file).isDirectory()) file = join(PUBLIC, 'index.html');
    if (!existsSync(file)) return send(res, 404, { error: 'not-found', message: 'Nothing here.' });
    let body = readFileSync(file);
    // the page's script and styles carry the server's version, so a browser never keeps last version's for an hour
    if (file.endsWith('index.html')) body = Buffer.from(body.toString('utf8').replace(/(\/app\.(?:js|css))"/g, `$1?v=${VERSION}"`));
    res.writeHead(200, { ...SECURITY, ...hsts(req), 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Content-Length': body.length, 'Cache-Control': extname(file) === '.html' ? 'no-cache' : 'public, max-age=3600' });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  server.requestTimeout = 120_000;
  server.on('close', () => timer && clearInterval(timer));
  return { server, store: S, ha, links, backups, maps, work, handle, checkReset };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const port = Number(process.env.PORT ?? 8787);
  const dataDir = process.env.DATA_DIR ?? '/data';
  // restart: to put a backup back. Docker (restart: unless-stopped) starts it again straight away.
  let stop = () => process.exit(0);
  const { server, store } = makeServer({ dataDir, restart: () => stop(75) });
  server.listen(port, () => console.error(`Plenty Connect ${VERSION} on port ${port}, data in ${dataDir}`));
  stop = (code = 0) => {
    server.close(() => {
      store.close();
      process.exit(code);
    });
    server.closeAllConnections?.();
    setTimeout(() => process.exit(code), 5000).unref();
  };
  process.on('SIGTERM', () => stop(0));
  process.on('SIGINT', () => stop(0));
}
