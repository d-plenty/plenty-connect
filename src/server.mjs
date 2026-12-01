// Plenty Connect: the household server for the Plenty apps. Runs with Node 22.13+ and nothing else.
//   PORT (8787)  DATA_DIR (/data)  PLENTY_DATA_KEY_FILE (optional, keeps the data key off the data disk)

import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './store.mjs';
import { makeApi, VERSION } from './api.mjs';
import { HttpError } from './auth.mjs';
import { makeHA } from './ha.mjs';
import { makeLinks } from './links.mjs';
import { makeBackups } from './backup.mjs';
import { makeMaps } from './maps.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(HERE, '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

export function makeServer({ dataDir, env = process.env, now = () => Date.now(), log = (...a) => console.error(...a), fetchFn = fetch, timers = true } = {}) {
  const S = openStore(dataDir, { env, now });
  const ha = makeHA(S, { now, log, fetchFn });
  const links = makeLinks(S, { now, log, fetchFn });
  const backups = makeBackups(S, { now, log });
  const maps = makeMaps(S, { now });
  const handle = makeApi(S, { now, log, ha, links, backups, maps });
  // Every minute: Home Assistant, calendar links when due, and the nightly backup.
  let busy = false;
  const work = async () => {
    if (busy) return;
    busy = true;
    try {
      await ha.cycle();
      await links.tick();
      backups.tick();
    } catch (e) {
      log('plenty-connect: background work failed', e);
    } finally {
      busy = false;
    }
  };
  const timer = timers ? setInterval(work, 60_000) : null;
  timer?.unref();

  const send = (res, status, obj, extra = {}) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(status, { ...SECURITY, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': body.length, ...extra });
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
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) {
          reject(new HttpError(413, 'too-big', 'That is too big to send in one go.'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });

    if (url.pathname.startsWith('/api/')) {
      try {
        const out = await handle(req, res, url, readBody);
        if (out && out.$handled) return;
        if (out && out.$file) {
          const headers = { ...SECURITY, 'Content-Type': out.type, 'Content-Length': out.$file.length, 'Cache-Control': 'no-store' };
          if (out.name) headers['Content-Disposition'] = `attachment; filename="${out.name.replace(/[^A-Za-z0-9._-]/g, '_')}"`;
          res.writeHead(200, headers);
          return res.end(out.$file);
        }
        return send(res, 200, out ?? { ok: true });
      } catch (e) {
        if (res.headersSent) return res.destroy();
        if (e instanceof HttpError) return send(res, e.status, { error: e.code, message: e.message });
        log('plenty-connect: error', req.method, url.pathname, e);
        return send(res, 500, { error: 'server', message: 'Something went wrong on the server. Check its log.' });
      }
    }
    // The web page: files from public/, and index.html for everything else.
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method', message: 'Not allowed.' });
    let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    let file = join(PUBLIC, path);
    if (!file.startsWith(PUBLIC) || !existsSync(file) || statSync(file).isDirectory()) file = join(PUBLIC, 'index.html');
    if (!existsSync(file)) return send(res, 404, { error: 'not-found', message: 'Nothing here.' });
    const body = readFileSync(file);
    res.writeHead(200, { ...SECURITY, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Content-Length': body.length, 'Cache-Control': extname(file) === '.html' ? 'no-cache' : 'public, max-age=3600' });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  server.requestTimeout = 120_000;
  server.on('close', () => timer && clearInterval(timer));
  return { server, store: S, ha, links, backups, maps, work };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const port = Number(process.env.PORT ?? 8787);
  const dataDir = process.env.DATA_DIR ?? '/data';
  const { server, store } = makeServer({ dataDir });
  server.listen(port, () => console.error(`Plenty Connect ${VERSION} on port ${port}, data in ${dataDir}`));
  const stop = () => {
    server.close(() => {
      store.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
